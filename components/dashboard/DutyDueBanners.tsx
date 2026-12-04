import React from "react";
import { AlertTriangle, CreditCard } from "lucide-react";
import { DueCountdown } from "@/components/DueCountdown";
import { DeadlineCountdown } from "@/components/DeadlineCountdown";
import { useShipWell } from "@/components/providers/ShipWellProvider";
import { formatUsd, type ShipmentAlert, type ShipmentRecord } from "@/types/tracking";

/**
 * Pinned at the top of every account page. One card per unpaid customs charge:
 * says what it is, where the parcel is held, what was negotiated, what to do next.
 */
export function DutyDueBanners({
  items,
  preview = false,
}: {
  items: Array<{ shipment: ShipmentRecord; alert: ShipmentAlert }>;
  preview?: boolean;
}) {
  const { openAction, refreshOpenAlerts } = useShipWell();
  const duty = items.filter((x) => x.alert.kind === "duty" && x.alert.status === "open");
  if (duty.length === 0) return null;

  return (
    <div style={{ display: "grid", gap: 12, marginBottom: 16 }}>
      {duty.map(({ shipment, alert }) => {
        const cur = alert.currency || "USD";
        const held = Boolean(shipment.hold) || alert.holdShipment;
        const place = alert.heldAt || (shipment.hold as { location?: string } | null | undefined)?.location || "";
        const neg = alert.negotiation;
        const saved = neg ? Math.max(0, neg.originalAmount - alert.amount) : 0;
        const link = alert.payMode === "link" && Boolean(alert.payLinkUrl);
        return (
          <div
            key={`${shipment.code}_${alert.id}`}
            className="dx-alert"
            style={{ alignItems: "flex-start", flexWrap: "wrap", gap: 12 }}
          >
            <div className="ai">
              <span className="ic">
                <AlertTriangle className="w-5 h-5" />
              </span>
            </div>
            <div className="t" style={{ flex: "1 1 240px", minWidth: 0 }}>
              <b>
                {held
                  ? "Your parcel is held at customs. Payment needed to release it"
                  : "A customs charge is due on your parcel"}
              </b>
              <small style={{ display: "block", marginTop: 4, lineHeight: 1.55 }}>
                {shipment.code} · {alert.chargeType || "Customs charge"} ·{" "}
                <strong>{formatUsd(alert.amount, cur)}</strong>
                {place ? ` · Held at ${place}` : ""}
              </small>
              {neg ? (
                <small
                  style={{ display: "block", marginTop: 6, lineHeight: 1.55, color: "var(--em)", fontWeight: 600 }}
                >
                  Good news: the amount was negotiated with {neg.with}.{" "}
                  <s style={{ opacity: 0.7 }}>{formatUsd(neg.originalAmount, cur)}</s> → {formatUsd(alert.amount, cur)}
                  {saved > 0 ? ` (you save ${formatUsd(saved, cur)})` : ""}.
                  {neg.note ? ` ${neg.note}` : ""}
                </small>
              ) : alert.message ? (
                <small style={{ display: "block", marginTop: 6, lineHeight: 1.55 }}>{alert.message}</small>
              ) : null}
              {alert.deadlineAt ? (
                <div style={{ marginTop: 8 }}>
                  <DeadlineCountdown deadlineAt={alert.deadlineAt} action={alert.deadlineAction} />
                </div>
              ) : null}
              {alert.dueAt ? (
                <div style={{ marginTop: 6 }}>
                  <DueCountdown dueAt={alert.dueAt} />
                </div>
              ) : null}
              <small style={{ display: "block", marginTop: 6, lineHeight: 1.55 }}>
                {alert.payMode === "manual"
                  ? "Tap Pay to see the payment details, then upload your receipt. ShipWell confirms it"
                  : link
                  ? "Pay through our secure payment link. ShipWell confirms your payment (usually within a few hours)"
                  : "Pay by card online, or choose a bank transfer or other method and upload your receipt. We confirm it for you"}
                {held ? ", and your parcel is released as soon as it is confirmed." : "."}
              </small>
            </div>
            <button
              type="button"
              className="sw-btn sw-btn-em"
              style={{ flex: "0 0 auto" }}
              onClick={() => {
                if (!preview) openAction(shipment, alert, () => void refreshOpenAlerts());
              }}
            >
              <CreditCard className="w-4 h-4" />
              Pay {formatUsd(alert.amount, cur)}
            </button>
          </div>
        );
      })}
    </div>
  );
}
