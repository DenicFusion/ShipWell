import express from "express";

/**
 * Pass-through for Firebase Auth's two Google hosts, so browsers that cannot reach Google
 * (mainland China) can still sign in through our own domain. Only these two hosts are
 * forwarded; the Firebase web API key in the URL is public by design.
 */
const HOSTS = new Set(["identitytoolkit.googleapis.com", "securetoken.googleapis.com"]);
const ORIGIN = "https://shipwell.cc";

export function registerAuthProxy(app: express.Express) {
  app.all(
    /^\/(identitytoolkit|securetoken)\.googleapis\.com\/.*/,
    express.urlencoded({ extended: false, limit: "64kb" }),
    async (req, res) => {
      try {
        const host = req.path.split("/")[1] || "";
        if (!HOSTS.has(host) || (req.method !== "POST" && req.method !== "GET")) {
          res.status(404).json({ error: "Not found" });
          return;
        }
        const target = `https://${host}${req.originalUrl.slice(host.length + 1)}`;
        const type = String(req.headers["content-type"] || "");
        let body: string | undefined;
        if (req.method === "POST") {
          if (type.includes("json")) body = JSON.stringify(req.body ?? {});
          else body = new URLSearchParams(req.body as Record<string, string>).toString();
        }
        const upstream = await fetch(target, {
          method: req.method,
          headers: {
            "Content-Type": type || "application/json",
            Referer: `${ORIGIN}/`,
            Origin: ORIGIN,
            ...(req.headers["x-firebase-locale"]
              ? { "X-Firebase-Locale": String(req.headers["x-firebase-locale"]) }
              : {}),
            ...(req.headers["x-client-version"]
              ? { "X-Client-Version": String(req.headers["x-client-version"]) }
              : {}),
          },
          body,
          signal: AbortSignal.timeout(15000),
        });
        const text = await upstream.text();
        res.status(upstream.status);
        res.setHeader("Content-Type", upstream.headers.get("content-type") || "application/json");
        res.setHeader("Cache-Control", "no-store");
        res.send(text);
      } catch {
        res.status(502).json({ error: { message: "Sign-in service unreachable." } });
      }
    }
  );
}
