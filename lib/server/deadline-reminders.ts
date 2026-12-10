import { getAdminDb } from "./firebase-admin.ts";
import { dispatchTransactionalEmail } from "../email/sender.ts";
import { buildDeadlineEmail } from "../email/templates.ts";
import { notifyAdmins } from "./admin-push.ts";
import { formatUsd, type ShipmentAlert, type ShipmentRecord } from "../../types/tracking.ts";

/**
 * Customs deadline reminders.
 * - 24 hours before an unpaid charge's deadline, the billed party gets one reminder email.
 * - When a deadline passes with the charge still unpaid, the owner gets one push.
 * `deadlineWatch` is a server-only index (no Firestore rules needed): one doc per charge with a deadline.
 */

const DAY = 86400_000;
const watchId = (code: string, alertId: string) => `${code}__${alertId}`;

/** Records (or clears) the watch entry for a charge, from the charge's current state. */
export async function watchDeadline(code: string, alertId: string): Promise<void> {
  try {
    const db = getAdminDb();
    const snap = await db.collection("shipments").doc(code).collection("alerts").doc(alertId).get();
    const al = snap.exists ? (snap.data() as ShipmentAlert) : null;
    const ref = db.collection("deadlineWatch").doc(watchId(code, alertId));
    if (!al || !al.deadlineAt || al.status === "resolved" || al.payment?.status === "paid") {
      await ref.delete().catch(() => undefined);
      return;
    }
    await ref.set({ code, alertId, deadlineAt: Number(al.deadlineAt) }, { merge: true });
  } catch {
    /* best effort */
  }
}

let lastRun = 0;
let backfilled = false;

async function backfill(): Promise<void> {
  const db = getAdminDb();
  const ships = await db.collection("shipments").limit(400).get();
  for (const s of ships.docs) {
    const alerts = await s.ref.collection("alerts").where("status", "==", "open").get().catch(() => null);
    if (!alerts) continue;
    for (const a of alerts.docs) {
      const al = a.data() as ShipmentAlert;
      if (al.deadlineAt && al.kind === "duty") {
        await db
          .collection("deadlineWatch")
          .doc(watchId(s.id, a.id))
          .set({ code: s.id, alertId: a.id, deadlineAt: Number(al.deadlineAt) }, { merge: true });
      }
    }
  }
}

/** Safe to call often; does real work at most every 10 minutes unless forced. */
export async function runDeadlineReminders(baseUrl?: string, force = false): Promise<{ reminded: number; passed: number }> {
  const now = Date.now();
  if (!force && now - lastRun < 10 * 60 * 1000) return { reminded: 0, passed: 0 };
  lastRun = now;
  const db = getAdminDb();
  if (!backfilled) {
    backfilled = true;
    await backfill().catch(() => undefined);
  }

  const due = await db.collection("deadlineWatch").where("deadlineAt", "<=", now + 7 * DAY).limit(100).get();
  let reminded = 0;
  let passed = 0;

  for (const w of due.docs) {
    const { code, alertId, deadlineAt } = w.data() as { code: string; alertId: string; deadlineAt: number };
    try {
      const shipRef = db.collection("shipments").doc(code);
      const [shipSnap, alertSnap] = await Promise.all([shipRef.get(), shipRef.collection("alerts").doc(alertId).get()]);
      const al = alertSnap.exists ? (alertSnap.data() as ShipmentAlert) : null;
      if (!shipSnap.exists || !al || al.status === "resolved" || al.payment?.status === "paid" || al.deadlineAt !== deadlineAt) {
        // Paid, removed or changed: drop it (a changed deadline is re-registered when it is edited).
        if (al && al.deadlineAt && al.deadlineAt !== deadlineAt && al.status !== "resolved") {
          await w.ref.set({ deadlineAt: al.deadlineAt }, { merge: true });
        } else {
          await w.ref.delete();
        }
        continue;
      }
      const shipment = shipSnap.data() as ShipmentRecord;
      const chargeName = String(al.chargeType || al.title || "Customs charge");

      if (deadlineAt <= now) {
        if ((al as { deadlinePassedNotified?: number }).deadlinePassedNotified !== deadlineAt) {
          const toP = al.to === "sender" ? shipment.senderEmail : shipment.receiverEmail;
          const toNameP = al.to === "sender" ? shipment.sender?.name : shipment.receiver?.name;
          if (toP) {
            await dispatchTransactionalEmail(
              toP,
              buildDeadlineEmail({
                baseUrl,
                trackingCode: code,
                recipientName: toNameP || "Customer",
                chargeType: chargeName,
                amountFormatted: formatUsd(Number(al.amount || 0), String(al.currency || "USD")),
                deadlineAt,
                action: (al.deadlineAction as "returned" | "seized" | "disposed" | "") || "",
                expired: true,
              }),
              { template: "charge_deadline_passed", category: "payments", code, createdBy: "deadline-reminder" }
            ).catch(() => undefined);
          }
          await notifyAdmins({
            title: "Customs deadline passed",
            body: `${code}: ${chargeName} (${formatUsd(Number(al.amount || 0), String(al.currency || "USD"))}) is still unpaid.`,
            url: `/shipments/${code}`,
            tag: `deadline-passed-${code}-${alertId}`,
            audience: "owner",
          });
          await alertSnap.ref.update({ deadlinePassedNotified: deadlineAt });
          passed++;
        }
        await w.ref.delete();
        continue;
      }

      const lead = Math.min(Math.max(Number(al.remindHoursBefore) || 24, 1), 168) * 3600_000;
      if (deadlineAt - now > lead) continue;
      if ((al as { deadlineReminderFor?: number }).deadlineReminderFor === deadlineAt) continue;
      const to = al.to === "sender" ? shipment.senderEmail : shipment.receiverEmail;
      const toName = al.to === "sender" ? shipment.sender?.name : shipment.receiver?.name;
      if (!to) continue;
      const r = await dispatchTransactionalEmail(
        to,
        buildDeadlineEmail({
          baseUrl,
          trackingCode: code,
          recipientName: toName || "Customer",
          chargeType: chargeName,
          amountFormatted: formatUsd(Number(al.amount || 0), String(al.currency || "USD")),
          deadlineAt,
          action: (al.deadlineAction as "returned" | "seized" | "disposed" | "") || "",
          reminder: true,
        }),
        { template: "charge_deadline_reminder", category: "payments", code, createdBy: "deadline-reminder" }
      );
      if (r.status === "sent" || r.status === "queued_preview") {
        await alertSnap.ref.update({ deadlineReminderFor: deadlineAt });
        reminded++;
      }
    } catch {
      /* try again on the next run */
    }
  }
  return { reminded, passed };
}
