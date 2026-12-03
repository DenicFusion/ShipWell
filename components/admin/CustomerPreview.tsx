import React, { useEffect, useState } from "react";
import { X, Eye, Lock } from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import { DutyDueBanners } from "@/components/dashboard/DutyDueBanners";
import { CustomsLedger } from "@/components/tracking/CustomsLedger";
import {
  formatUsd,
  type PaymentMethodRecord,
  type ShipmentAlert,
  type ShipmentRecord,
} from "@/types/tracking";

/**
 * Admin-only, read-only picture of what the customer sees for this parcel:
 * the pinned reminder, the customs ledger and the payment screen they get after tapping Pay.
 * Nothing in here can be clicked through to a real payment.
 */
export function CustomerPreview({
  shipment,
  onClose,
}: {
  shipment: ShipmentRecord;
  onClose: () => void;
}) {
  const [methods, setMethods] = useState<PaymentMethodRecord[]>([]);
  useEffect(() => {
    apiFetch<{ ok: boolean; methods: PaymentMethodRecord[] }>(
      "/api/payment-methods?appliesTo=customs",
      { step: "preview_methods" }
    )
      .then((r) => setMethods(Array.isArray(r.methods) ? r.methods : []))
      .catch(() => setMethods([]));
  }, []);

  const open = (shipment.alerts || []).filter((a) => a.kind === "duty" && a.status === "open");
  const items = open.map((alert) => ({ shipment, alert }));

  const methodsFor = (a: ShipmentAlert) => {
    if (a.payMode === "link") return [];
    if (a.payMode === "manual") return methods.filter((m) => m.id === a.payMethodId);
    return methods.filter((m) => m.enabled);
  };

  return (
    <div
      className="md"
      role="dialog"
      aria-modal="true"
      style={{ alignItems: "flex-start", overflowY: "auto" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="md-c wide" style={{ maxWidth: 760, width: "100%" }}>
        <button type="button" className="md-x" onClick={onClose} aria-label="Close preview">
          <X className="w-4 h-4" />
        </button>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
          <Eye className="w-4 h-4" />
          <b>Customer preview · {shipment.code}</b>
        </div>
        <small style={{ display: "flex", gap: 6, alignItems: "center", color: "var(--muted)", marginBottom: 16 }}>
          <Lock className="w-3 h-3" /> Read only. This is exactly what the customer sees. Nothing here can be paid or changed.
        </small>

        <div style={{ pointerEvents: "none", userSelect: "text" }}>
          {items.length === 0 ? (
            <p style={{ color: "var(--muted)", fontSize: 13.5 }}>
              No unpaid customs charge on this parcel, so the customer sees no payment reminder.
            </p>
          ) : (
            <>
              <h4 style={{ margin: "0 0 8px", fontSize: 12, letterSpacing: ".08em", textTransform: "uppercase" }}>
                1 · Reminder pinned on their account
              </h4>
              <DutyDueBanners items={items} preview />
              <h4 style={{ margin: "18px 0 8px", fontSize: 12, letterSpacing: ".08em", textTransform: "uppercase" }}>
                2 · Payment screen after they tap Pay
              </h4>
              {open.map((a) => {
                const list = methodsFor(a);
                return (
                  <div key={a.id} className="panel-b" style={{ marginBottom: 12 }}>
                    <b>
                      {a.chargeType || "Customs charge"} · {formatUsd(a.amount, a.currency || "USD")}
                    </b>
                    {a.payMode === "link" ? (
                      <p style={{ margin: "8px 0 0", fontSize: 13.5 }}>
                        One button: <b>Pay {formatUsd(a.amount, a.currency || "USD")}</b>, which opens{" "}
                        <span style={{ overflowWrap: "anywhere" }}>{a.payLinkUrl}</span>. No payment methods are shown.
                      </p>
                    ) : list.length === 0 ? (
                      <p style={{ margin: "8px 0 0", fontSize: 13.5 }}>
                        {a.payMode === "manual"
                          ? "The method chosen for this charge was not found. Pick another one."
                          : "Standard checkout (card / site methods)."}
                      </p>
                    ) : (
                      <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
                        <small style={{ color: "var(--muted)" }}>
                          {a.payMode === "manual"
                            ? "They go straight to this method, then upload their receipt."
                            : `Site checkout: they pick from ${list.length} method${list.length === 1 ? "" : "s"}.`}
                        </small>
                        {list.map((m) => (
                          <div key={m.id} style={{ border: "1px solid var(--border)", borderRadius: 14, padding: 14 }}>
                            <b>{m.name}</b>
                            {m.subtitle ? <small style={{ display: "block", color: "var(--muted)" }}>{m.subtitle}</small> : null}
                            {(m.details || []).map((d, i) => (
                              <div
                                key={i}
                                style={{ display: "flex", justifyContent: "space-between", gap: 12, marginTop: 6, fontSize: 13 }}
                              >
                                <span style={{ color: "var(--muted)", flexShrink: 0 }}>{d.label}</span>
                                <b style={{ overflowWrap: "anywhere", textAlign: "right" }}>{d.value}</b>
                              </div>
                            ))}
                            {m.instructions ? (
                              <p style={{ margin: "8px 0 0", fontSize: 12.5, color: "var(--muted)" }}>{m.instructions}</p>
                            ) : null}
                            {m.payLinkUrl ? (
                              <small style={{ display: "block", marginTop: 6 }}>Has a “Pay now” link button.</small>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </>
          )}
          {(shipment.alerts || []).some((a) => a.kind === "duty") && (
            <>
              <h4 style={{ margin: "18px 0 8px", fontSize: 12, letterSpacing: ".08em", textTransform: "uppercase" }}>
                3 · Customs ledger on their tracking page
              </h4>
              <CustomsLedger shipment={shipment} viewerRole="receiver" isAdmin={false} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
