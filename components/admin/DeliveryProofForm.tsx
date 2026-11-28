import React, { useState } from "react";
import { Camera, CheckCircle2, Loader2 } from "lucide-react";
import toast from "react-hot-toast";
import { auth } from "@/lib/firebase";
import { prepareFiles, type OutgoingAttachment } from "@/lib/attachments";
import type { ShipmentRecord } from "@/types/tracking";

/** Admin card: who received the parcel plus an optional photo. Shown once the parcel is Delivered. */
export function DeliveryProofForm({
  shipment,
  onSaved,
}: {
  shipment: ShipmentRecord;
  onSaved: () => void;
}) {
  const proof = shipment.deliveryProof;
  const [receivedBy, setReceivedBy] = useState(proof?.receivedBy || shipment.receiver?.name || "");
  const [note, setNote] = useState(proof?.note || "");
  const [photo, setPhoto] = useState<OutgoingAttachment | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      const res = await fetch("/api/admin/delivery-proof", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          code: shipment.code,
          receivedBy,
          note,
          photo: photo ? { name: photo.name, type: photo.type, data: photo.data } : undefined,
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.error || "Could not save the delivery proof.");
      toast.success("Delivery proof saved");
      setPhoto(null);
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the delivery proof.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ad-card">
      <div className="ad-ch">
        <b>Delivery proof</b>
        <small>{proof ? "Saved · you can update it" : "Who received it, plus a photo"}</small>
      </div>
      <div className="ad-cb">
        <form className="ad-form" onSubmit={save}>
          <div className="g2">
            <div className="fw">
              <label className="lbl" htmlFor="dp-by">Received by</label>
              <input id="dp-by" className="field" value={receivedBy} onChange={(e) => setReceivedBy(e.target.value)} maxLength={40} required />
            </div>
            <div className="fw">
              <label className="lbl" htmlFor="dp-note">Note (optional)</label>
              <input id="dp-note" className="field" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. Left with reception" />
            </div>
          </div>
          <label className="sw-btn sw-btn-ghost" style={{ cursor: "pointer", width: "fit-content" }}>
            {photo ? <CheckCircle2 className="w-4 h-4" /> : <Camera className="w-4 h-4" />}
            {photo ? photo.name : proof?.hasPhoto ? "Replace delivery photo" : "Add delivery photo"}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              style={{ display: "none" }}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                try {
                  const [p] = await prepareFiles([f], []);
                  setPhoto(p);
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Could not use this photo.");
                }
              }}
            />
          </label>
          <button className="sw-btn sw-btn-em" disabled={busy} style={{ width: "fit-content" }}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
            Save delivery proof
          </button>
        </form>
      </div>
    </div>
  );
}
