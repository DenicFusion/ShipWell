import React from "react";

const URL_RE = /((?:https?:\/\/|www\.)[^\s<>"']+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

/** Turns links and email addresses in plain text into tappable links. */
const ENT: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (t: string) =>
  t
    .replace(/&#(\d{1,6});/g, (m, d) => String.fromCodePoint(Number(d) || 32))
    .replace(/&([a-z]{2,6});/gi, (m, n) => ENT[n.toLowerCase()] ?? m);

export function Linkify({ text: rawText }: { text: string }) {
  const text = decode(rawText || "");
  const out: React.ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(URL_RE)) {
    const start = m.index ?? 0;
    let raw = m[0];
    // Keep trailing punctuation outside of the link.
    const trail = raw.match(/[).,;:!?]+$/)?.[0] || "";
    if (trail) raw = raw.slice(0, -trail.length);
    if (!raw) continue;
    if (start > last) out.push(text.slice(last, start));
    const isMail = !/^(https?:\/\/|www\.)/i.test(raw);
    const href = isMail ? `mailto:${raw}` : /^www\./i.test(raw) ? `https://${raw}` : raw;
    out.push(
      <a
        key={i++}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        style={{ color: "var(--em)", textDecoration: "underline", overflowWrap: "anywhere" }}
      >
        {raw}
      </a>
    );
    if (trail) out.push(trail);
    last = start + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}
