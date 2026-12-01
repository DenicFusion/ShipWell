import crypto from "node:crypto";
import type express from "express";
import { FieldValue } from "firebase-admin/firestore";
import { buildAccountSetupEmail, buildPasswordUpdatedEmail } from "../email/templates.ts";
import { dispatchTransactionalEmail } from "../email/sender.ts";
import { getAdminAuth, getAdminDb, verifyFirebaseAdminAuth } from "./firebase-admin.ts";
import { notifyAdmins } from "./admin-push.ts";
import { ADMIN_EMAIL, normalizeEmail } from "../../types/tracking.ts";

/**
 * Admin-created customer accounts. The admin enters a name and email; the customer gets a
 * link, opens it (which verifies the email) and chooses her own password. Works even where
 * Firebase's sign-up screen cannot be reached.
 */
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 40);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TTL = 7 * 24 * 3600 * 1000;

/** Marks "this email has an account" so parcel pages stop saying "waiting to sign up". */
async function markAccount(email: string) {
  try {
    const h = crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
    await getAdminDb().collection("accountStatus").doc(h).set({ exists: true, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  } catch {
    /* best effort */
  }
}

const publicBase = (origin: string) => origin.replace(/^https?:\/\/(admin|webmail)\./, "https://");

/** Makes a one-time setup link for a user and emails it. Returns the link and whether the email went out. */
async function issueSetup(opts: {
  uid: string;
  email: string;
  name: string;
  origin: string;
  createdBy: string;
  auto?: boolean;
}): Promise<{ setupUrl: string; emailed: boolean }> {
  const db = getAdminDb();
  const token = crypto.randomBytes(32).toString("base64url");
  const old = await db.collection("accountSetupTokens").where("uid", "==", opts.uid).get();
  const batch = db.batch();
  old.docs.forEach((d) => batch.delete(d.ref));
  batch.set(db.collection("accountSetupTokens").doc(sha(token)), {
    uid: opts.uid,
    email: opts.email,
    expiresAt: Date.now() + TTL,
    createdAt: FieldValue.serverTimestamp(),
  });
  batch.set(db.collection("accountSetups").doc(opts.uid), {
    email: opts.email,
    name: opts.name,
    status: "pending",
    createdBy: opts.createdBy,
    ...(opts.auto ? { autoSent: true } : {}),
    updatedAt: FieldValue.serverTimestamp(),
  });
  await batch.commit();
  const setupUrl = `${publicBase(opts.origin)}/setup-account?token=${token}`;
  let emailed = false;
  try {
    const mail = await dispatchTransactionalEmail(
      opts.email,
      buildAccountSetupEmail({ setupUrl, name: opts.name, baseUrl: opts.origin }),
      {}
    );
    emailed = mail.status === "sent";
  } catch {
    emailed = false;
  }
  return { setupUrl, emailed };
}

/** A half-made account has a login but no saved profile. Finish it: write the profile, email a link, alert the admin. */
async function healHalfAccount(u: { uid: string; email?: string; displayName?: string }, origin: string) {
  const email = normalizeEmail(u.email || "");
  if (!email || email === normalizeEmail(ADMIN_EMAIL)) return false;
  const db = getAdminDb();
  const prior = await db.collection("accountSetups").doc(u.uid).get();
  if (prior.exists) return false; // already handled once
  const name = (u.displayName || email.split("@")[0]).replace(/[<>"\\\r\n\t]/g, "").trim().slice(0, 60) || "ShipWell Customer";
  await db.collection("users").doc(u.uid).set(
    {
      uid: u.uid,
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
  const r = await issueSetup({ uid: u.uid, email, name, origin, createdBy: "auto", auto: true });
  await notifyAdmins({
    title: "Half-made account found",
    body: `${name} (${email}) signed up but her profile was not saved. ${r.emailed ? "A setup link was emailed to her." : "Email failed, copy the link from Customers."}`,
    url: "/customers",
    tag: `half-${u.uid}`,
    audience: "owner",
  });
  return true;
}

interface Deps {
  handleServerError: (res: express.Response, err: unknown, fallback: string, step?: string) => void;
  getOrigin: (req: express.Request) => string;
}

export function registerAccountSetupRoutes(app: express.Express, deps: Deps) {
  const { handleServerError, getOrigin } = deps;

  app.post("/api/admin/create-customer", async (req, res) => {
    try {
      const adm = await verifyFirebaseAdminAuth(req.headers);
      if (!adm || !adm.isAdmin) {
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
      const { setupUrl, emailed } = await issueSetup({ uid, email, name, origin: getOrigin(req), createdBy: adm.email || "admin" });
      res.json({ ok: true, emailed, setupUrl });
    } catch (err) {
      handleServerError(res, err, "Could not create the account.", "create_customer");
    }
  });

  /** Called by the app right after sign-in/sign-up: heals the signed-in user's own half-made account. */
  app.post("/api/account/check", async (req, res) => {
    try {
      const a = await verifyFirebaseAdminAuth(req.headers);
      if (!a) {
        res.json({ ok: true, healed: false });
        return;
      }
      const profile = await getAdminDb().collection("users").doc(a.uid).get();
      if (profile.exists) {
        res.json({ ok: true, healed: false });
        return;
      }
      const rec = await getAdminAuth().getUser(a.uid);
      const healed = await healHalfAccount(rec, getOrigin(req));
      res.json({ ok: true, healed });
    } catch (err) {
      handleServerError(res, err, "Account check failed.", "account_check");
    }
  });

  /** Admin Customers page load: finds any login that has no profile and heals it. */
  app.post("/api/admin/sweep-half-accounts", async (req, res) => {
    try {
      const adm = await verifyFirebaseAdminAuth(req.headers);
      if (!adm || !adm.isAdmin) {
        res.status(403).json({ error: "Admins only." });
        return;
      }
      const db = getAdminDb();
      const list = await getAdminAuth().listUsers(1000);
      const cutoff = Date.now() - 10 * 60 * 1000;
      let healed = 0;
      for (const u of list.users) {
        if (!u.email || new Date(u.metadata.creationTime).getTime() > cutoff) continue;
        const profile = await db.collection("users").doc(u.uid).get();
        if (profile.exists) continue;
        if (await healHalfAccount(u, getOrigin(req))) healed++;
      }
      res.json({ ok: true, healed });
    } catch (err) {
      handleServerError(res, err, "Sweep failed.", "sweep_half");
    }
  });

  /** Admin tracker: who was sent a setup link, who opened it, who finished. */
  app.get("/api/admin/account-setups", async (req, res) => {
    try {
      const adm = await verifyFirebaseAdminAuth(req.headers);
      if (!adm || !adm.isAdmin) {
        res.status(403).json({ error: "Admins only." });
        return;
      }
      const snap = await getAdminDb().collection("accountSetups").get();
      snap.docs.forEach((d) => {
        const x = d.data();
        if (x.status === "done" && x.email) void markAccount(String(x.email));
      });
      const items = snap.docs
        .map((d) => {
          const x = d.data() as Record<string, unknown>;
          const ts = (v: unknown) =>
            typeof v === "number" ? v : (v as { toMillis?: () => number })?.toMillis?.() || 0;
          return {
            uid: d.id,
            email: String(x.email || ""),
            name: String(x.name || ""),
            status: x.status === "done" ? "done" : "pending",
            auto: x.autoSent === true,
            openedAt: ts(x.openedAt),
            completedAt: ts(x.completedAt),
            updatedAt: ts(x.updatedAt),
          };
        })
        .sort((a, b) => (b.completedAt || b.updatedAt) - (a.completedAt || a.updatedAt))
        .slice(0, 50);
      res.json({ ok: true, items });
    } catch (err) {
      handleServerError(res, err, "Could not load the list.", "account_setups_list");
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
      await getAdminDb()
        .collection("accountSetups")
        .doc(t.uid)
        .set({ openedAt: Date.now() }, { merge: true })
        .catch(() => undefined);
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
      await markAccount(t.email);
      await getAdminDb()
        .collection("accountSetups")
        .doc(t.uid)
        .set({ status: "done", completedAt: Date.now() }, { merge: true });
      const setup = await getAdminDb().collection("accountSetups").doc(t.uid).get();
      const name = String(setup.data()?.name || "ShipWell Customer");
      try {
        await dispatchTransactionalEmail(
          t.email,
          buildPasswordUpdatedEmail({ name, baseUrl: publicBase(getOrigin(req)) }),
          {}
        );
      } catch {
        /* the password is already saved; the confirmation email is best-effort */
      }
      await notifyAdmins({
        title: "Password created",
        body: `${name} (${t.email}) set her password and can sign in now.`,
        url: "/customers",
        tag: `setup-done-${t.uid}`,
        audience: "owner",
      });
      res.json({ ok: true, email: t.email });
    } catch (err) {
      handleServerError(res, err, "Could not save your password.", "account_setup_post");
    }
  });
}
