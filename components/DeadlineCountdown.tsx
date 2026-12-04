import React, { useEffect, useState } from "react";
import { Hourglass } from "lucide-react";

function left(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${d}d ${h}h ${m}m ${sec}s`;
}

export const DEADLINE_CONSEQUENCE: Record<string, string> = {
  returned: "the parcel may be returned to the sender",
  seized: "the parcel may be seized by customs",
  disposed: "the parcel may be disposed of by customs",
};

/** Live clearance-deadline countdown, e.g. 4d 20h 32m 7s, with what happens if it runs out. */
export function DeadlineCountdown({
  deadlineAt,
  action,
  compact,
}: {
  deadlineAt?: number | null;
  action?: string;
  compact?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!deadlineAt) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [deadlineAt]);
  if (!deadlineAt) return null;
  const ms = deadlineAt - now;
  const over = ms <= 0;
  const color = over ? "var(--rose-t, #f87171)" : ms < 24 * 3600_000 ? "var(--amber)" : "var(--em)";
  const consequence = action ? DEADLINE_CONSEQUENCE[action] : "";
  return (
    <span style={{ display: "block", fontSize: compact ? 12 : 13, lineHeight: 1.55 }}>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 700, color }}>
        <Hourglass className="w-3.5 h-3.5" />
        {over ? "Customs deadline passed. Contact support now." : "Customs deadline"}
        {!over && (
          <span className="mono" style={{ fontVariantNumeric: "tabular-nums" }}>
            {left(ms)}
          </span>
        )}
      </span>
      <span style={{ display: "block", color: "var(--muted)", fontSize: compact ? 11.5 : 12.5 }}>
        Pay before{" "}
        {new Date(deadlineAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
        {consequence ? `, or ${consequence}` : ""}.
      </span>
    </span>
  );
}
