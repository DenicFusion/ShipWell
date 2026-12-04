import React, { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api-client";
import type { PaymentMethodRecord } from "@/types/tracking";

export interface PayConfig {
  mode: "site" | "link" | "manual";
  url: string;
  methodId: string;
  hours: string;
  deadlineDays: string;
  deadlineAction: string;
}

export const EMPTY_PAY: PayConfig = { mode: "site", url: "", methodId: "", hours: "", deadlineDays: "", deadlineAction: "returned" };

/** "How will the customer pay?" plus the time they have. Used on new charges and on negotiations. */
export function PayModeFields({
  value,
  onChange,
  idPrefix,
}: {
  value: PayConfig;
  onChange: (v: PayConfig) => void;
  idPrefix: string;
}) {
  const [methods, setMethods] = useState<PaymentMethodRecord[]>([]);
  useEffect(() => {
    apiFetch<{ methods: PaymentMethodRecord[] }>("/api/payment-methods?appliesTo=customs", {
      step: "paymode_methods",
    })
      .then((r) =>
        setMethods((r.methods || []).filter((m) => m.type !== "automatic" && m.type !== "cash"))
      )
      .catch(() => undefined);
  }, []);

  const opt = (mode: PayConfig["mode"], title: string, hint: string) => (
    <label
      className="chk"
      style={{ alignItems: "flex-start" }}
      htmlFor={`${idPrefix}-${mode}`}
    >
      <input
        id={`${idPrefix}-${mode}`}
        type="radio"
        name={`${idPrefix}-mode`}
        checked={value.mode === mode}
        onChange={() =>
          onChange({
            ...value,
            mode,
            methodId: mode === "manual" && !value.methodId && methods[0] ? methods[0].id : value.methodId,
          })
        }
      />
      <span>
        <b>{title}</b>
        <small style={{ display: "block", color: "var(--muted)" }}>{hint}</small>
      </span>
    </label>
  );

  return (
    <div style={{ display: "grid", gap: 8 }}>
      <label className="lbl">How will the customer pay?</label>
      {opt("site", "Site checkout", "Customer picks from your enabled payment methods (card, Bachs, etc.).")}
      {opt("link", "My payment link", "A Pay button opens your link. You confirm with Mark paid.")}
      {opt("manual", "Manual payment with proof", "Customer sees your bank or wallet details, pays and uploads a receipt. You approve it.")}
      {value.mode === "link" && (
        <input
          className="field"
          type="url"
          inputMode="url"
          value={value.url}
          onChange={(e) => onChange({ ...value, url: e.target.value })}
          placeholder="https://pay.example.com/your-link"
          required
        />
      )}
      {value.mode === "manual" &&
        (methods.length === 0 ? (
          <small style={{ color: "var(--amber)" }}>
            No manual method is enabled for customs yet. Add one in Settings, Payment methods (Bank transfer, Mobile money or Other), set it to apply to Customs or Both, then come back.
          </small>
        ) : (
          <select
            className="field"
            value={value.methodId || methods[0].id}
            onChange={(e) => onChange({ ...value, methodId: e.target.value })}
          >
            {methods.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        ))}
      <div className="fw">
        <label className="lbl" htmlFor={`${idPrefix}-hours`}>
          Time to pay, in hours (optional, shows a countdown to the customer)
        </label>
        <input
          id={`${idPrefix}-hours`}
          className="field mono"
          type="number"
          min="1"
          max="1440"
          step="1"
          value={value.hours}
          onChange={(e) => onChange({ ...value, hours: e.target.value })}
          placeholder="e.g. 72"
        />
      </div>
      <div className="fw">
        <label className="lbl" htmlFor={`${idPrefix}-dl`}>
          Customs deadline, in days (optional, e.g. 5 starts a 5d 0h 0m 0s countdown)
        </label>
        <input
          id={`${idPrefix}-dl`}
          className="field mono"
          type="number"
          min="0"
          max="90"
          step="0.5"
          value={value.deadlineDays}
          onChange={(e) => onChange({ ...value, deadlineDays: e.target.value })}
          placeholder="e.g. 5"
        />
        {value.deadlineDays ? (
          <select
            className="field"
            style={{ marginTop: 8 }}
            value={value.deadlineAction}
            onChange={(e) => onChange({ ...value, deadlineAction: e.target.value })}
          >
            <option value="returned">If unpaid: parcel may be returned to sender</option>
            <option value="seized">If unpaid: parcel may be seized by customs</option>
            <option value="disposed">If unpaid: parcel may be disposed of</option>
            <option value="none">No consequence stated</option>
          </select>
        ) : null}
      </div>
    </div>
  );
}
