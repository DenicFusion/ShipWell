import React, { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { signInWithEmailAndPassword } from "firebase/auth";
import { CheckCircle2, Loader2, ShieldCheck } from "lucide-react";
import toast from "react-hot-toast";
import { PasswordInput } from "@/components/PasswordInput";
import { Navbar } from "@/components/Navbar";
import { auth } from "@/lib/firebase";
import { apiFetch } from "@/lib/api-client";
import { handleNetworkAuthError, retryNetwork } from "@/lib/auth-proxy";

export default function SetupAccountPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const token = params.get("token") || "";
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"loading" | "ready" | "bad">("loading");
  const [msg, setMsg] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiFetch<{ email: string }>(`/api/account/setup?token=${encodeURIComponent(token)}`, {
      step: "account_setup_get",
    })
      .then((r) => {
        setEmail(r.email);
        setState("ready");
      })
      .catch((e) => {
        setMsg(e instanceof Error ? e.message : "This link is not valid.");
        setState("bad");
      });
  }, [token]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 6) return setMsg("Password must be at least 6 characters.");
    if (password !== confirm) return setMsg("The two passwords do not match.");
    setMsg("");
    setBusy(true);
    try {
      await apiFetch("/api/account/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
        step: "account_setup_post",
      });
      await retryNetwork(() => signInWithEmailAndPassword(auth, email, password));
      toast.success("Your account is ready");
      navigate("/dashboard", { replace: true });
    } catch (err) {
      const net = handleNetworkAuthError(err);
      if (net) {
        setMsg(net);
        setBusy(false);
        return;
      }
      setMsg(err instanceof Error ? err.message : "Could not save your password.");
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen" style={{ background: "var(--bg)", color: "var(--text)" }}>
      <Navbar />
      <main style={{ maxWidth: 440, margin: "0 auto", padding: "110px 16px 48px" }}>
        {state === "loading" && (
          <div style={{ textAlign: "center" }}>
            <Loader2 className="w-6 h-6 animate-spin" style={{ margin: "0 auto" }} />
          </div>
        )}
        {state === "bad" && (
          <div className="sw-card" style={{ padding: 24, textAlign: "center" }}>
            <h1 style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>Link not valid</h1>
            <p style={{ color: "var(--muted)", fontSize: 14 }}>{msg}</p>
          </div>
        )}
        {state === "ready" && (
          <form onSubmit={submit} className="sw-card" style={{ padding: 24, display: "grid", gap: 14 }}>
            <div style={{ textAlign: "center" }}>
              <CheckCircle2 className="w-8 h-8" style={{ margin: "0 auto 8px", color: "var(--em, #10b981)" }} />
              <h1 style={{ fontSize: 21, fontWeight: 700 }}>Email confirmed</h1>
              <p style={{ color: "var(--muted)", fontSize: 14, marginTop: 6 }}>
                Choose a password for <b style={{ wordBreak: "break-all" }}>{email}</b>. You will use it to sign in next time.
              </p>
            </div>
            <PasswordInput
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="New password"
              autoComplete="new-password"
              minLength={6}
              required
            />
            <PasswordInput
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="Repeat password"
              autoComplete="new-password"
              minLength={6}
              required
            />
            {msg && <p style={{ color: "#f87171", fontSize: 13 }}>{msg}</p>}
            <button type="submit" disabled={busy} className="sw-btn sw-btn-primary" style={{ justifyContent: "center" }}>
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              Save password and continue
            </button>
          </form>
        )}
      </main>
    </div>
  );
}
