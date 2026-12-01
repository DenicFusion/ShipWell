import React, { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { AdminShell } from "@/components/admin/AdminShell";
import { adminPath } from "@/lib/host";
import { apiFetch } from "@/lib/api-client";
import { auth } from "@/lib/firebase";

interface Ship {
  code: string;
  status?: string;
  eta?: number;
  senderEmail?: string;
  receiverEmail?: string;
  sender?: { name?: string };
  receiver?: { name?: string };
  events?: { id: string; ts: number; title?: string; label?: string; location?: string }[];
  alerts?: { id: string; status?: string; title?: string }[];
}
interface View {
  profile: { name?: string; email?: string; phone?: string } | null;
  sent: Ship[];
  incoming: Ship[];
  unreadSupport: number;
  account: {
    email: string;
    emailVerified: boolean;
    disabled: boolean;
    createdAt: string;
    lastSignIn: string;
    providers: string[];
    setup: { status: string; opened: boolean } | null;
  };
}

const row: React.CSSProperties = { display: "flex", justifyContent: "space-between", gap: 12, padding: "9px 0", borderBottom: "1px solid var(--border)", fontSize: 13.5, minWidth: 0 };

export default function AdminCustomerViewPage() {
  const { uid = "" } = useParams();
  const [data, setData] = useState<View | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const token = await auth.currentUser?.getIdToken();
        setData(
          await apiFetch<View>(`/api/admin/customer-view?uid=${encodeURIComponent(uid)}`, {
            headers: { Authorization: `Bearer ${token}` },
            step: "customer_view",
          })
        );
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Could not load this customer.");
      }
    })();
  }, [uid]);

  const issues: string[] = [];
  if (data) {
    if (!data.profile) issues.push("No saved profile (half-made account).");
    if (!data.account.emailVerified) issues.push("Email is not verified, so incoming parcels will not show.");
    if (data.account.disabled) issues.push("Account is disabled.");
    if (!data.account.lastSignIn) issues.push("Has never signed in.");
    if (data.account.setup?.status === "pending")
      issues.push(data.account.setup.opened ? "Opened the setup link but has not set a password." : "Setup link not opened yet.");
  }

  const list = (title: string, items: Ship[]) => (
    <div className="ad-card" style={{ marginBottom: 14 }}>
      <div className="ad-ch">
        <b>{title}</b>
        <small>{items.length}</small>
      </div>
      <div style={{ padding: "4px 16px 12px" }}>
        {items.length === 0 && <div style={{ ...row, color: "var(--muted)" }}>None</div>}
        {items.map((s) => {
          const last = (s.events || [])[(s.events || []).length - 1];
          const open = (s.alerts || []).filter((a) => a.status === "open").length;
          return (
            <div key={s.code} style={{ ...row, display: "block" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                <Link to={adminPath(`shipment/${s.code}`)} style={{ color: "var(--em)", fontWeight: 700, wordBreak: "break-all" }}>
                  {s.code}
                </Link>
                <b>{s.status || "—"}</b>
              </div>
              <div style={{ color: "var(--muted)", fontSize: 12.5, marginTop: 3 }}>
                {s.sender?.name || "Sender"} → {s.receiver?.name || "Receiver"}
                {s.eta ? ` · ETA ${new Date(s.eta).toLocaleDateString()}` : ""}
                {open ? ` · ${open} open alert${open > 1 ? "s" : ""}` : ""}
              </div>
              {last && (
                <div style={{ color: "var(--muted)", fontSize: 12.5 }}>
                  Latest: {last.title || last.label || "Update"}
                  {last.location ? `, ${last.location}` : ""} · {new Date(last.ts).toLocaleString()}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <AdminShell title="Customer view" awaitingReviewCount={0} openAlertsCount={0}>
      <div style={{ maxWidth: 760 }}>
        <Link to={adminPath("customers")} style={{ color: "var(--em)", fontSize: 13 }}>
          ← Customers
        </Link>
        {!data && !err && (
          <div style={{ padding: 40, textAlign: "center" }}>
            <Loader2 className="w-5 h-5 animate-spin" style={{ margin: "0 auto" }} />
          </div>
        )}
        {err && <p style={{ color: "#f87171", marginTop: 16 }}>{err}</p>}
        {data && (
          <>
            <div className="ad-card" style={{ margin: "14px 0" }}>
              <div className="ad-ch">
                <b>{data.profile?.name || data.account.email}</b>
                <small>Read-only, exactly the data she sees</small>
              </div>
              <div style={{ padding: "4px 16px 12px" }}>
                <div style={row}><span>Email</span><b style={{ wordBreak: "break-all" }}>{data.account.email}</b></div>
                <div style={row}><span>Email verified</span><b>{data.account.emailVerified ? "Yes" : "No"}</b></div>
                <div style={row}><span>Created</span><b>{data.account.createdAt}</b></div>
                <div style={row}><span>Last sign-in</span><b>{data.account.lastSignIn || "Never"}</b></div>
                <div style={row}><span>Unread support replies</span><b>{data.unreadSupport}</b></div>
              </div>
            </div>
            <div className="ad-card" style={{ marginBottom: 14 }}>
              <div className="ad-ch"><b>Health check</b></div>
              <div style={{ padding: "10px 16px 14px", display: "grid", gap: 8, fontSize: 13.5 }}>
                {issues.length === 0 ? (
                  <span style={{ color: "var(--em)", display: "flex", gap: 8, alignItems: "center" }}>
                    <CheckCircle2 className="w-4 h-4" /> No problems found. Her dashboard should work.
                  </span>
                ) : (
                  issues.map((i) => (
                    <span key={i} style={{ color: "#d97706", display: "flex", gap: 8, alignItems: "center" }}>
                      <AlertTriangle className="w-4 h-4" style={{ flexShrink: 0 }} /> {i}
                    </span>
                  ))
                )}
              </div>
            </div>
            {list("Parcels she is receiving", data.incoming)}
            {list("Parcels she sent", data.sent)}
          </>
        )}
      </div>
    </AdminShell>
  );
}
