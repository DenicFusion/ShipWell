import type express from "express";
import { Timestamp } from "firebase-admin/firestore";
import { getAdminDb, verifyFirebaseAdminAuth } from "./firebase-admin.ts";
import { normalizeEmail } from "../../types/tracking.ts";

/**
 * Customer dashboard data through our own server. Used where Firestore's direct connection
 * is blocked (mainland China). Read-only; each caller only gets their own parcels.
 */
function plain(v: unknown): unknown {
  if (v instanceof Timestamp) return v.toMillis();
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = plain(x);
    return o;
  }
  return v;
}

export function registerMeDataRoutes(
  app: express.Express,
  deps: { handleServerError: (res: express.Response, err: unknown, fallback: string, step?: string) => void }
) {
  app.get("/api/me/dashboard", async (req, res) => {
    try {
      const a = await verifyFirebaseAdminAuth(req.headers);
      if (!a || !a.email) {
        res.status(401).json({ error: "Sign in required." });
        return;
      }
      const db = getAdminDb();
      const email = normalizeEmail(a.email);
      const [profile, sentSnap, incSnap, thrUid, thrEmail] = await Promise.all([
        db.collection("users").doc(a.uid).get(),
        db.collection("shipments").where("senderId", "==", a.uid).get(),
        a.emailVerified
          ? db.collection("shipments").where("receiverEmail", "==", email).get()
          : Promise.resolve(null),
        db.collection("supportThreads").where("uid", "==", a.uid).get(),
        a.emailVerified
          ? db.collection("supportThreads").where("userEmail", "==", email).get()
          : Promise.resolve(null),
      ]);
      const load = async (d: FirebaseFirestore.QueryDocumentSnapshot) => {
        const [ev, al, inv] = await Promise.all([
          d.ref.collection("events").orderBy("ts", "asc").get(),
          d.ref.collection("alerts").get(),
          d.ref.collection("invites").get(),
        ]);
        return {
          ...(plain(d.data()) as Record<string, unknown>),
          events: ev.docs.map((x) => ({ ...(plain(x.data()) as object), id: x.id })),
          alerts: al.docs.map((x) => {
            const r = plain(x.data()) as Record<string, unknown>;
            return {
              ...r,
              id: x.id,
              createdAtMs: typeof r.createdAt === "number" ? r.createdAt : undefined,
              resolvedAtMs: typeof r.resolvedAt === "number" ? r.resolvedAt : undefined,
            };
          }),
          invites: inv.docs.map((x) => ({ ...(plain(x.data()) as object), id: x.id })),
        };
      };
      const [sent, incoming] = await Promise.all([
        Promise.all(sentSnap.docs.map(load)),
        Promise.all((incSnap?.docs || []).map(load)),
      ]);
      const unread = new Set<string>();
      for (const s of [thrUid, thrEmail]) {
        s?.docs.forEach((d) => {
          if (d.data()?.unreadUser) unread.add(d.id);
        });
      }
      res.set("Cache-Control", "no-store");
      res.json({
        ok: true,
        profile: profile.exists ? plain(profile.data()) : null,
        sent,
        incoming,
        unreadSupport: unread.size,
      });
    } catch (err) {
      deps.handleServerError(res, err, "Could not load your dashboard.", "me_dashboard");
    }
  });
}
