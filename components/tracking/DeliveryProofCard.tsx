import React, { useEffect, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { auth } from "@/lib/firebase";
import type { ShipmentRecord } from "@/types/tracking";

/** Customer-facing proof of delivery: receiver name, time, note and photo. */
export function DeliveryProofCard({ shipment }: { shipment: ShipmentRecord }) {
  const proof = shipment.deliveryProof;
  const [url, setUrl] = useState("");

  useEffect(() => {
    if (!proof?.hasPhoto) return;
    let alive = true;
    let obj = "";
    (async () => {
      try {
        const token = await auth.currentUser?.getIdToken();
        const r = await fetch(`/api/shipments/proof-photo?code=${encodeURIComponent(shipment.code)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!r.ok) return;
        obj = URL.createObjectURL(await r.blob());
        if (alive) setUrl(obj);
      } catch {
        /* photo is optional */
      }
    })();
    return () => {
      alive = false;
      if (obj) URL.revokeObjectURL(obj);
    };
  }, [shipment.code, proof?.hasPhoto, proof?.at]);

  if (!proof) return null;
  return (
    <div
      style={{
        border: "1px solid rgba(16,185,129,.35)",
        background: "rgba(16,185,129,.07)",
        borderRadius: 16,
        padding: 16,
        display: "grid",
        gap: 10,
        minWidth: 0,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700 }}>
        <CheckCircle2 className="w-5 h-5" style={{ color: "var(--em)" }} />
        Proof of delivery
      </div>
      <div style={{ fontSize: 14, overflowWrap: "anywhere" }}>
        Received by <b>{proof.receivedBy}</b> on{" "}
        {new Date(proof.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
        {proof.note ? ` · ${proof.note}` : ""}
      </div>
      {url && (
        <a href={url} target="_blank" rel="noopener noreferrer">
          <img src={url} alt="Delivery photo" style={{ width: "100%", maxWidth: 360, borderRadius: 12, display: "block" }} />
        </a>
      )}
    </div>
  );
}
