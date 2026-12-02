import React, { useEffect, useState } from "react";
import { Clock } from "lucide-react";

function left(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${sec}s`;
  return `${m}m ${sec}s`;
}

/** Live "time left to pay" countdown for a charge deadline set by ShipWell. */
export function DueCountdown({ dueAt, compact }: { dueAt?: number | null; compact?: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!dueAt) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [dueAt]);
  if (!dueAt) return null;
  const ms = dueAt - now;
  const over = ms <= 0;
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        fontSize: compact ? 12 : 13,
        fontWeight: 700,
        color: over ? "var(--rose-t, #f87171)" : ms < 6 * 3600_000 ? "var(--amber)" : "var(--em)",
      }}
    >
      <Clock className="w-3.5 h-3.5" />
      {over ? "Payment window ended. Contact support to extend it." : `Time left to pay: ${left(ms)}`}
    </span>
  );
}
