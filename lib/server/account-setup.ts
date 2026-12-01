import crypto from "node:crypto";
import type express from "express";
import { FieldValue } from "firebase-admin/firestore";
import { buildAccountSetupEmail } from "../email/templates.ts";
import { dispatchTransactionalEmail } from "../email/sender.ts";
import { getAdminAuth, getAdminDb, verifyFirebaseAdminAuth } from "./firebase-admin.ts";
import { normalizeEmail } from "../../types/tracking.ts";

/**
 * Admin-created customer accounts. The admin enters a name and email; the customer gets a
 * link, opens it (which verifies the email) and chooses her own password. Works even where
 * Firebase's sign-up screen cannot be reached.
 */
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 40);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TTL = 7 * 24 * 3600 * 1000;

interface Deps {
  handleServerError: (res: express.Response, err: unknown, fallback: string, step?: string) => void;
  getOrigin: (req: express.Request) => string;
}

export function registerAccountSetupRoutes(app: express.Express, deps: Deps) {
  const { handleServerError, getOrigin } = deps;

  app.post("/api/admin/create-customer", async (req, res) => {
    try {
      const a = await verifyFirebaseAdminAuth(req.headers);
      if (!a || !a.isAdmin) {
        res.status(403).json({ error: "Admins only." });
        return;
      }
      const b = (req.body || {}) as Record<string, unknown>;
      const email = normalizeEmail(String(b.email || ""));
      const name = String(b.name || "").replace(/[<>"\\\r\n\t]/g, "").trim().slice(0, 60);
      if (!EMAIL_RE.test(email)) {
        res.status(400).json({ error: "Enter a valid email address." });
        return;
      }
      if (!name) {
        res.status(400).json({ error: "Enter the customer's name." });
        return;
      }
      const auth = getAdminAuth();
      const db = getAdminDb();
      let uid = "";
      try {
        const existing = await auth.getUserByEmail(email);
        const pending = await db.collection("accountSetups").doc(existing.uid).get();
        const profile = await db.collection("users").doc(existing.uid).get();
        // Half-made accounts (signed up but profile never saved, or never verified) can be finished here.
        const incomplete =
          (pending.exists && pending.data()?.status === "pending") ||
          !profile.exists ||
          !existing.emailVerified;
        if (!incomplete) {
          res.status(409).json({ error: "This email already has an active account. Ask her to use Forgot password." });
          return;
        }
        if (!profile.exists) {
          await db.collection("users").doc(existing.uid).set({
            uid: existing.uid,
            name,
            email,
            phone: "",
            company: "",
            prefs: { onway: true, scan: true, action: true },
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        uid = existing.uid;
      } catch (err) {
        if ((err as { code?: string })?.code !== "auth/user-not-found") throw err;
        const created = await auth.createUser({
          email,
          displayName: name,
          emailVerified: false,
          password: crypto.randomBytes(24).toString("base64url"),
        });
        uid = created.uid;
        await db.collection("users").doc(uid).set(
          {
            uid,
            name,
            email,
            phone: "",
            company: "",
            prefs: { onway: true, scan: true, action: true },
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      }
      const token = crypto.randomBytes(32).toString("base64url");
      const old = await db.collection("accountSetupTokens").where("uid", "==", uid).get();
      const batch = db.batch();
      old.docs.forEach((d) => batch.delete(d.ref));
      batch.set(db.collection("accountSetupTokens").doc(sha(token)), {
        uid,
        email,
        expiresAt: Date.now() + TTL,
        createdAt: FieldValue.serverTimestamp(),
      });
      batch.set(db.collection("accountSetups").doc(uid), {
        email,
        name,
        status: "pending",
        createdBy: a.email,
        updatedAt: FieldValue.serverTimestamp(),
      });
      await batch.commit();

      const setupUrl = `${getOrigin(req).replace(/^https?:\/\/(admin|webmail)\./, "https://")}/setup-account?token=${token}`;
      let emailed = false;
      try {
        const mail = await dispatchTransactionalEmail(
          email,
          buildAccountSetupEmail({ setupUrl, name, baseUrl: getOrigin(req) }),
          {}
        );
        emailed = mail.status === "sent";
      } catch {
        emailed = false;
      }
      res.json({ ok: true, emailed, setupUrl });
    } catch (err) {
      handleServerError(res, err, "Could not create the account.", "create_customer");
    }
  });

  const lookup = async (token: string) => {
    if (!token || token.length < 20) return null;
    const snap = await getAdminDb().collection("accountSetupTokens").doc(sha(token)).get();
    if (!snap.exists) return null;
    const d = snap.data() as { uid: string; email: string; expiresAt: number };
    if (!d.expiresAt || d.expiresAt < Date.now()) return null;
    return { ref: snap.ref, ...d };
  };

  app.get("/api/account/setup", async (req, res) => {
    try {
      const t = await lookup(String(req.query.token || ""));
      if (!t) {
        res.status(404).json({ error: "This link has expired or was already used. Ask ShipWell for a new one." });
        return;
      }
      res.json({ ok: true, email: t.email });
    } catch (err) {
      handleServerError(res, err, "Could not open this link.", "account_setup_get");
    }
  });

  app.post("/api/account/setup", async (req, res) => {
    try {
      const b = (req.body || {}) as Record<string, unknown>;
      const password = String(b.password || "");
      if (password.length < 6 || password.length > 128) {
        res.status(400).json({ error: "Password must be at least 6 characters." });
        return;
      }
      const t = await lookup(String(b.token || ""));
      if (!t) {
        res.status(404).json({ error: "This link has expired or was already used. Ask ShipWell for a new one." });
        return;
      }
      await getAdminAuth().updateUser(t.uid, { password, emailVerified: true });
      await t.ref.delete();
      await getAdminDb()
        .collection("accountSetups")
        .doc(t.uid)
        .set({ status: "done", completedAt: FieldValue.serverTimestamp() }, { merge: true });
      res.json({ ok: true, email: t.email });
    } catch (err) {
      handleServerError(res, err, "Could not save your password.", "account_setup_post");
    }
  });
}
