import crypto from "node:crypto";
import type express from "express";
import { FieldValue } from "firebase-admin/firestore";
import {
  isValidTrackingCode,
  normalizeEmail,
  type ManualPaymentRecord,
  type ShipmentRecord,
} from "../../types/tracking.ts";
import {
  AdminSdkUnavailableError,
  getAdminDb,
  isAdminIamError,
  verifyFirebaseAdminAuth,
} from "./firebase-admin.ts";
import { loadSettingsBundle } from "./settings-store.ts";

const ALLOWED_PROOF_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
]);

const ALLOWED_ASSET_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

const MAX_FALLBACK_FILE_BYTES = 720 * 1024; // Fits safely inside Firestore 1 MiB document limit

function safeSegment(raw: string, fallback = "item", max = 64): string {
  const clean = String(raw || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, max);
  return clean || fallback;
}

function safeFileName(raw: string, fallback = "file"): string {
  return String(raw || fallback)
    .replace(/[\r\n"\\]/g, "_")
    .replace(/[^a-zA-Z0-9._ -]/g, "_")
    .trim()
    .slice(0, 120) || fallback;
}

function timingSafeMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface ResolvedCloudinaryConfig {
  configured: boolean;
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  folderPrefix: string;
}

export async function getCloudinaryConfig(): Promise<ResolvedCloudinaryConfig> {
  const { publicSettings, secrets } = await loadSettingsBundle();
  const cloudName = String(publicSettings.cloudinary?.cloudName || "").trim();
  const apiKey = String(publicSettings.cloudinary?.apiKey || "").trim();
  const apiSecret = String(secrets.cloudinaryApiSecret || "").trim();
  const folderPrefix = safeSegment(
    publicSettings.cloudinary?.folderPrefix || "shipwell",
    "shipwell",
    40
  );
  return {
    configured: Boolean(cloudName && apiKey && apiSecret),
    cloudName,
    apiKey,
    apiSecret,
    folderPrefix,
  };
}

export function signCloudinaryParams(
  params: Record<string, string | number>,
  apiSecret: string
): string {
  const toSign = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== "")
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return crypto
    .createHash("sha1")
    .update(`${toSign}${apiSecret}`)
    .digest("hex");
}

function decodeValidatedBase64File(
  rawData: unknown,
  rawType: unknown,
  allowedTypes: Set<string>
): { type: string; base64: string; bytes: number } {
  const type = String(rawType || "").trim().toLowerCase();
  if (!allowedTypes.has(type)) {
    throw Object.assign(
      new Error("Unsupported file type. Allowed formats: JPG, PNG, WebP, GIF, or PDF."),
      { status: 400 }
    );
  }
  const cleanB64 = String(rawData || "").replace(/^data:[^;]+;base64,/, "").trim();
  if (!cleanB64) {
    throw Object.assign(new Error("Empty file payload."), { status: 400 });
  }
  const buf = Buffer.from(cleanB64, "base64");
  if (buf.length === 0) {
    throw Object.assign(new Error("Invalid encoded file."), { status: 400 });
  }
  if (buf.length > MAX_FALLBACK_FILE_BYTES) {
    throw Object.assign(
      new Error(
        `File is ${Math.round(buf.length / 1024)} KB (fallback limit is 720 KB). Configure Cloudinary in Admin Settings for files up to 10 MB.`
      ),
      { status: 413 }
    );
  }
  return {
    type,
    base64: buf.toString("base64"),
    bytes: buf.length,
  };
}

export function registerUploadRoutes(
  app: express.Express,
  deps: {
    handleServerError: (
      res: express.Response,
      err: unknown,
      fallback: string,
      step?: string
    ) => void;
  }
): void {
  const { handleServerError } = deps;

  /**
   * Generate a short-lived signed Cloudinary upload payload so the browser can upload
   * screenshots, PDFs (up to 10 MB), ID documents, and parcel photos directly to Cloudinary.
   * Returns `{ configured: false }` cleanly when Cloudinary is not yet set up so the client
   * can use the built-in server fallback immediately without hanging.
   */
  app.post("/api/uploads/cloudinary-sign", async (req, res) => {
    try {
      const actor = await verifyFirebaseAdminAuth(req.headers);
      if (!actor) {
        res.status(401).json({ error: "Please log in before uploading files." });
        return;
      }

      const body = (req.body || {}) as {
        kind?: string;
        paymentId?: string;
        methodId?: string;
        code?: string;
        alertId?: string;
        draftId?: string;
      };
      const kind = String(body.kind || "");

      if (kind === "payment_method_asset") {
        if (!actor.isAdmin) {
          res.status(403).json({ error: "Admin access required." });
          return;
        }
      } else if (kind === "payment_proof") {
        const paymentId = safeSegment(body.paymentId || "", "", 100);
        if (paymentId && paymentId !== "preview_payment") {
          try {
            const paySnap = await getAdminDb().collection("payments").doc(paymentId).get();
            if (paySnap.exists) {
              const pay = paySnap.data() as ManualPaymentRecord;
              const isOwner =
                pay.uid === actor.uid ||
                normalizeEmail(pay.userEmail || "") === actor.email ||
                actor.isAdmin;
              if (!isOwner) {
                res.status(403).json({ error: "You do not have access to upload proof for this payment." });
                return;
              }
            }
          } catch (err) {
            if (!isAdminIamError(err)) throw err;
          }
        }
      } else if (kind === "id_attachment") {
        const code = String(body.code || "").trim().toUpperCase();
        if (!isValidTrackingCode(code)) {
          res.status(400).json({ error: "Valid tracking code required." });
          return;
        }
      } else if (kind !== "shipment_photo" && kind !== "draft_photo") {
        res.status(400).json({ error: "Unsupported upload kind." });
        return;
      }

      const cfg = await getCloudinaryConfig();
      if (!cfg.configured) {
        res.json({ ok: true, configured: false });
        return;
      }

      const prefix = cfg.folderPrefix;
      const rand = crypto.randomBytes(5).toString("hex");
      let folder = `${prefix}/uploads/${safeSegment(actor.uid, "user", 48)}`;
      let publicId = `file_${Date.now()}_${rand}`;

      if (kind === "payment_proof") {
        const pid = safeSegment(body.paymentId || "general", "general", 64);
        folder = `${prefix}/payment-proofs/${safeSegment(actor.uid, "user", 48)}/${pid}`;
        publicId = `proof_${Date.now()}_${rand}`;
      } else if (kind === "payment_method_asset") {
        const mid = safeSegment(body.methodId || "method", "method", 64);
        folder = `${prefix}/payment-methods/${mid}`;
        publicId = `asset_${Date.now()}_${rand}`;
      } else if (kind === "id_attachment") {
        const code = safeSegment(String(body.code || "").toUpperCase(), "ship", 32);
        const aid = safeSegment(body.alertId || "id", "id", 48);
        folder = `${prefix}/id-docs/${code}`;
        publicId = `${aid}_${Date.now()}_${rand}`;
      } else if (kind === "shipment_photo") {
        const code = safeSegment(String(body.code || "").toUpperCase(), "ship", 32);
        folder = `${prefix}/shipments/${code}`;
        publicId = `photo_${Date.now()}_${rand}`;
      } else if (kind === "draft_photo") {
        const did = safeSegment(body.draftId || "draft", "draft", 48);
        folder = `${prefix}/drafts/${safeSegment(actor.uid, "user", 48)}/${did}`;
        publicId = `draft_${Date.now()}_${rand}`;
      }

      const timestamp = Math.floor(Date.now() / 1000);
      const signature = signCloudinaryParams({ folder, public_id: publicId, timestamp }, cfg.apiSecret);

      res.json({
        ok: true,
        configured: true,
        uploadUrl: `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/auto/upload`,
        cloudName: cfg.cloudName,
        apiKey: cfg.apiKey,
        timestamp,
        signature,
        folder,
        publicId,
      });
    } catch (err) {
      handleServerError(res, err, "Could not prepare file upload.", "cloudinary_sign");
    }
  });

  /**
   * Cloudinary blocks public delivery of PDFs by default (HTTP 401). These two routes hand out a
   * short-lived signed link that redirects to a signed Cloudinary download, so receipts always open.
   */
  const linkSig = (u: string, exp: number, secret: string) =>
    crypto.createHmac("sha256", secret).update(`${u}|${exp}`).digest("hex");

  app.post("/api/files/link", async (req, res) => {
    try {
      const actor = await verifyFirebaseAdminAuth(req.headers);
      if (!actor) {
        res.status(401).json({ error: "Please log in to open this file." });
        return;
      }
      const cfg = await getCloudinaryConfig();
      const u = String((req.body || {}).url || "").trim();
      if (!cfg.configured || !u.startsWith(`https://res.cloudinary.com/${cfg.cloudName}/`)) {
        res.json({ ok: true, url: u });
        return;
      }
      const exp = Date.now() + 10 * 60 * 1000;
      res.json({
        ok: true,
        url: `/api/files/open?u=${encodeURIComponent(u)}&e=${exp}&s=${linkSig(u, exp, cfg.apiSecret)}`,
      });
    } catch (err) {
      handleServerError(res, err, "Could not open this file.", "file_link");
    }
  });

  app.get("/api/files/open", async (req, res) => {
    try {
      const cfg = await getCloudinaryConfig();
      const u = String(req.query.u || "");
      const exp = Number(req.query.e || 0);
      const sig = String(req.query.s || "");
      if (!cfg.configured || exp < Date.now() || !timingSafeMatch(sig, linkSig(u, exp, cfg.apiSecret))) {
        res.status(403).send("This link has expired. Go back and tap the file again.");
        return;
      }
      const m = u.match(/^https:\/\/res\.cloudinary\.com\/([^/]+)\/(image|raw|video)\/upload\/(?:v\d+\/)?([^?#]+)/);
      if (!m || m[1] !== cfg.cloudName) {
        res.status(400).send("Unsupported file.");
        return;
      }
      const resourceType = m[2];
      let publicId = decodeURIComponent(m[3]);
      let format = "";
      if (resourceType !== "raw") {
        const dot = publicId.lastIndexOf(".");
        if (dot > 0) {
          format = publicId.slice(dot + 1);
          publicId = publicId.slice(0, dot);
        }
      }
      const params: Record<string, string | number> = {
        public_id: publicId,
        timestamp: Math.floor(Date.now() / 1000),
        type: "upload",
        ...(format ? { format } : {}),
      };
      const signature = signCloudinaryParams(params, cfg.apiSecret);
      const qs = new URLSearchParams({
        ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
        api_key: cfg.apiKey,
        signature,
      });
      res.redirect(
        302,
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/${resourceType}/download?${qs}`
      );
    } catch (err) {
      handleServerError(res, err, "Could not open this file.", "file_open");
    }
  });

  /** Admin connection test for Cloudinary credentials */
  app.post("/api/admin/settings/test-cloudinary", async (req, res) => {
    try {
      const actor = await verifyFirebaseAdminAuth(req.headers);
      if (!actor?.isAdmin) {
        res.status(actor ? 403 : 401).json({ error: "Admin authorization required." });
        return;
      }
      const cfg = await getCloudinaryConfig();
      if (!cfg.configured) {
        res.status(400).json({
          error: "Enter Cloud Name, API Key, and API Secret (or set CLOUDINARY_* env vars) first.",
        });
        return;
      }
      const auth = Buffer.from(`${cfg.apiKey}:${cfg.apiSecret}`, "utf8").toString("base64");
      const r = await fetch(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/resources/image?max_results=1`,
        {
          headers: { Authorization: `Basic ${auth}` },
          signal: AbortSignal.timeout(8000),
        }
      );
      if (!r.ok) {
        const errBody = await r.json().catch(() => ({})) as { error?: { message?: string } };
        throw Object.assign(
          new Error(errBody?.error?.message || `Cloudinary responded with HTTP ${r.status}.`),
          { status: 400 }
        );
      }
      res.json({
        ok: true,
        message: `Connected to Cloudinary cloud "${cfg.cloudName}"`,
      });
    } catch (err) {
      handleServerError(res, err, "Cloudinary connection test failed.", "test_cloudinary");
    }
  });

  /** Built-in Firestore-backed fallback for payment proof uploads (when Cloudinary is not configured) */
  app.post("/api/payments/:paymentId/upload-proof", async (req, res) => {
    try {
      const actor = await verifyFirebaseAdminAuth(req.headers);
      if (!actor) {
        res.status(401).json({ error: "Please log in before uploading payment proof." });
        return;
      }
      const paymentId = safeSegment(String(req.params.paymentId || ""), "", 120);
      if (!paymentId) {
        res.status(400).json({ error: "Invalid payment ID." });
        return;
      }

      let db;
      try {
        db = getAdminDb();
      } catch (err) {
        if (isAdminIamError(err)) {
          throw new AdminSdkUnavailableError("Uploading payment proof requires server database access.");
        }
        throw err;
      }

      const payRef = db.collection("payments").doc(paymentId);
      const paySnap = await payRef.get();
      if (!paySnap.exists) {
        res.status(404).json({ error: "Payment record not found." });
        return;
      }
      const pay = paySnap.data() as ManualPaymentRecord;
      const isOwner =
        pay.uid === actor.uid ||
        normalizeEmail(pay.userEmail || "") === actor.email ||
        actor.isAdmin;
      if (!isOwner) {
        res.status(403).json({ error: "You do not have permission to upload proof for this payment." });
        return;
      }
      if (
        pay.status !== "awaiting_payment" &&
        pay.status !== "rejected" &&
        pay.status !== "info_requested"
      ) {
        res.status(400).json({
          error: `Proof cannot be uploaded while payment is ${pay.status}.`,
        });
        return;
      }

      const body = (req.body || {}) as { name?: string; type?: string; data?: string };
      const file = decodeValidatedBase64File(body.data, body.type, ALLOWED_PROOF_MIME);
      const name = safeFileName(body.name || "receipt", "receipt");
      const accessToken = crypto.randomBytes(24).toString("base64url");

      await payRef.collection("proofFiles").doc("main").set({
        type: file.type,
        name,
        data: file.base64,
        bytes: file.bytes,
        uid: actor.uid,
        accessToken,
        at: Date.now(),
        createdAt: FieldValue.serverTimestamp(),
      });

      const url = `/api/payments/proof-file?id=${encodeURIComponent(paymentId)}&token=${encodeURIComponent(accessToken)}`;
      res.json({ ok: true, url, name });
    } catch (err) {
      handleServerError(res, err, "Unable to upload payment receipt.", "upload_proof_fallback");
    }
  });

  app.get("/api/payments/proof-file", async (req, res) => {
    try {
      const paymentId = safeSegment(String(req.query.id || ""), "", 120);
      const token = String(req.query.token || "").trim();
      if (!paymentId) {
        res.status(400).json({ error: "Missing payment ID." });
        return;
      }

      const db = getAdminDb();
      const payRef = db.collection("payments").doc(paymentId);
      const [paySnap, fileSnap] = await Promise.all([
        payRef.get(),
        payRef.collection("proofFiles").doc("main").get(),
      ]);
      if (!paySnap.exists || !fileSnap.exists) {
        res.status(404).json({ error: "Receipt file not found." });
        return;
      }

      const file = fileSnap.data() as {
        type?: string;
        name?: string;
        data?: string;
        accessToken?: string;
      };
      const tokenAuthorized = Boolean(file.accessToken && timingSafeMatch(token, file.accessToken));
      if (!tokenAuthorized) {
        const actor = await verifyFirebaseAdminAuth(req.headers);
        const pay = paySnap.data() as ManualPaymentRecord;
        const userAuthorized =
          Boolean(actor) &&
          (actor!.isAdmin ||
            pay.uid === actor!.uid ||
            normalizeEmail(pay.userEmail || "") === actor!.email);
        if (!userAuthorized) {
          res.status(403).json({ error: "Not authorized to view this receipt." });
          return;
        }
      }

      const contentType = ALLOWED_PROOF_MIME.has(String(file.type || ""))
        ? String(file.type)
        : "application/octet-stream";
      const fileName = safeFileName(file.name || "receipt", "receipt");
      res.setHeader("Content-Type", contentType);
      res.setHeader("Content-Disposition", `inline; filename="${fileName}"`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, max-age=300");
      res.send(Buffer.from(String(file.data || ""), "base64"));
    } catch (err) {
      handleServerError(res, err, "Could not load receipt file.", "get_proof_file");
    }
  });

  /** Built-in Firestore-backed fallback for payment method icons & QR images */
  app.post("/api/uploads/method-asset", async (req, res) => {
    try {
      const actor = await verifyFirebaseAdminAuth(req.headers);
      if (!actor?.isAdmin) {
        res.status(actor ? 403 : 401).json({ error: "Admin access required." });
        return;
      }
      const body = (req.body || {}) as {
        methodId?: string;
        kind?: "icon" | "qr";
        name?: string;
        type?: string;
        data?: string;
      };
      const file = decodeValidatedBase64File(body.data, body.type, ALLOWED_ASSET_MIME);
      const assetId = `${safeSegment(body.methodId || "pm", "pm", 36)}_${body.kind === "qr" ? "qr" : "icon"}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
      await getAdminDb().collection("publicAssets").doc(assetId).set({
        type: file.type,
        name: safeFileName(body.name || "asset", "asset"),
        data: file.base64,
        createdBy: actor.uid,
        at: Date.now(),
        createdAt: FieldValue.serverTimestamp(),
      });
      res.json({
        ok: true,
        url: `/api/uploads/asset?id=${encodeURIComponent(assetId)}`,
      });
    } catch (err) {
      handleServerError(res, err, "Unable to upload asset.", "upload_method_asset");
    }
  });

  app.get("/api/uploads/asset", async (req, res) => {
    try {
      const id = String(req.query.id || "").trim();
      if (!/^[a-zA-Z0-9_-]{4,100}$/.test(id)) {
        res.status(400).json({ error: "Invalid asset ID." });
        return;
      }
      const snap = await getAdminDb().collection("publicAssets").doc(id).get();
      if (!snap.exists) {
        res.status(404).json({ error: "Asset not found." });
        return;
      }
      const asset = snap.data() as { type?: string; data?: string };
      const contentType = ALLOWED_ASSET_MIME.has(String(asset.type || ""))
        ? String(asset.type)
        : "image/png";
      res.setHeader("Content-Type", contentType);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.send(Buffer.from(String(asset.data || ""), "base64"));
    } catch (err) {
      handleServerError(res, err, "Could not load asset.", "get_method_asset");
    }
  });

  /** Built-in Firestore-backed fallback for receiver/sender ID document uploads */
  app.post("/api/shipments/:code/upload-id", async (req, res) => {
    try {
      const actor = await verifyFirebaseAdminAuth(req.headers);
      if (!actor) {
        res.status(401).json({ error: "Please log in before uploading documents." });
        return;
      }
      const code = String(req.params.code || "").trim().toUpperCase();
      if (!isValidTrackingCode(code)) {
        res.status(400).json({ error: "Valid tracking code is required." });
        return;
      }
      const db = getAdminDb();
      const shipRef = db.collection("shipments").doc(code);
      const shipSnap = await shipRef.get();
      if (!shipSnap.exists) {
        res.status(404).json({ error: "Shipment not found." });
        return;
      }
      const ship = shipSnap.data() as ShipmentRecord;
      const isParty =
        actor.isAdmin ||
        ship.senderId === actor.uid ||
        (actor.emailVerified && normalizeEmail(ship.receiverEmail || "") === actor.email);
      if (!isParty) {
        res.status(403).json({ error: "Not authorized for this shipment." });
        return;
      }

      const body = (req.body || {}) as {
        alertId?: string;
        name?: string;
        type?: string;
        data?: string;
      };
      const alertId = safeSegment(body.alertId || "id", "id", 80);
      const file = decodeValidatedBase64File(body.data, body.type, ALLOWED_PROOF_MIME);
      const name = safeFileName(body.name || "document", "document");
      const accessToken = crypto.randomBytes(24).toString("base64url");

      await shipRef.collection("idFiles").doc(alertId).set({
        type: file.type,
        name,
        data: file.base64,
        bytes: file.bytes,
        uid: actor.uid,
        accessToken,
        at: Date.now(),
        createdAt: FieldValue.serverTimestamp(),
      });

      const url = `/api/shipments/id-file?code=${encodeURIComponent(code)}&alertId=${encodeURIComponent(alertId)}&token=${encodeURIComponent(accessToken)}`;
      res.json({ ok: true, url, name });
    } catch (err) {
      handleServerError(res, err, "Unable to upload ID document.", "upload_id_fallback");
    }
  });

  app.get("/api/shipments/id-file", async (req, res) => {
    try {
      const code = String(req.query.code || "").trim().toUpperCase();
      const alertId = safeSegment(String(req.query.alertId || ""), "", 80);
      const token = String(req.query.token || "").trim();
      if (!isValidTrackingCode(code) || !alertId) {
        res.status(400).json({ error: "Invalid request parameters." });
        return;
      }

      const db = getAdminDb();
      const shipRef = db.collection("shipments").doc(code);
      const [shipSnap, fileSnap] = await Promise.all([
        shipRef.get(),
        shipRef.collection("idFiles").doc(alertId).get(),
      ]);
      if (!shipSnap.exists || !fileSnap.exists) {
        res.status(404).json({ error: "Document not found." });
        return;
      }

      const file = fileSnap.data() as {
        type?: string;
        name?: string;
        data?: string;
        accessToken?: string;
      };
      const tokenAuthorized = Boolean(file.accessToken && timingSafeMatch(token, file.accessToken));
      if (!tokenAuthorized) {
        const actor = await verifyFirebaseAdminAuth(req.headers);
        const ship = shipSnap.data() as ShipmentRecord;
        const userAuthorized =
          Boolean(actor) &&
          (actor!.isAdmin ||
            ship.senderId === actor!.uid ||
            (actor!.emailVerified && normalizeEmail(ship.receiverEmail || "") === actor!.email));
        if (!userAuthorized) {
          res.status(403).json({ error: "Not authorized to view this document." });
          return;
        }
      }

      const contentType = ALLOWED_PROOF_MIME.has(String(file.type || ""))
        ? String(file.type)
        : "application/octet-stream";
      const fileName = safeFileName(file.name || "document", "document");
      res.setHeader("Content-Type", contentType);
      res.setHeader("Content-Disposition", `inline; filename="${fileName}"`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, max-age=300");
      res.send(Buffer.from(String(file.data || ""), "base64"));
    } catch (err) {
      handleServerError(res, err, "Could not load ID document.", "get_id_file");
    }
  });
}
