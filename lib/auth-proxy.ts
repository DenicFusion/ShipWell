/**
 * Sign-in through shipwell.cc instead of Google's servers.
 * Google services are blocked in mainland China, so Firebase Auth fails there with
 * "auth/network-request-failed". In proxy mode the Firebase SDK sends its sign-in
 * requests to our own domain, and our server forwards them to Google.
 */
const FLAG = "sw_auth_proxy";
const TRIED = "sw_auth_proxy_tried";

const CHINA_ZONES = new Set([
  "Asia/Shanghai",
  "Asia/Chongqing",
  "Asia/Harbin",
  "Asia/Urumqi",
  "Asia/Kashgar",
  "PRC",
]);

function read(key: string, storage: "local" | "session" = "local"): string {
  try {
    return (storage === "local" ? localStorage : sessionStorage).getItem(key) || "";
  } catch {
    return "";
  }
}

export function shouldUseAuthProxy(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const q = new URLSearchParams(window.location.search).get("authproxy");
    if (q === "1") {
      localStorage.setItem(FLAG, "1");
      return true;
    }
    if (q === "0") {
      localStorage.removeItem(FLAG);
      return false;
    }
  } catch {
    /* ignore */
  }
  if (read(FLAG) === "1") return true;
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (CHINA_ZONES.has(tz)) return true;
  } catch {
    /* ignore */
  }
  return false;
}

/**
 * Call when a sign-in request fails with auth/network-request-failed.
 * Switches to proxy mode and reloads once. Returns a message to show.
 */
export function handleNetworkAuthError(err: unknown): string | null {
  const code = (err as { code?: string })?.code || "";
  if (code !== "auth/network-request-failed") return null;
  if (!shouldUseAuthProxy() && read(TRIED, "session") !== "1") {
    try {
      localStorage.setItem(FLAG, "1");
      sessionStorage.setItem(TRIED, "1");
    } catch {
      /* ignore */
    }
    window.setTimeout(() => window.location.reload(), 600);
    return "Switching to a connection that works in your region… the page will reload, then please try again.";
  }
  return "We could not reach the sign-in service. Please check your connection and try again. If you are in mainland China, a VPN may help.";
}

/** Retries a sign-in call a few times when the connection drops (common on unstable networks). */
export async function retryNetwork<T>(fn: () => Promise<T>): Promise<T> {
  const waits = [1200, 2500, 4000];
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const code = (err as { code?: string })?.code || "";
      if (code !== "auth/network-request-failed" || i >= waits.length) throw err;
      await new Promise((r) => setTimeout(r, waits[i]));
    }
  }
}
