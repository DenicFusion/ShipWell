import { auth } from "@/lib/firebase";
import { StepError } from "@/lib/error-logger";

export interface PreparedPhoto {
  previewUrl: string;
  blob: Blob;
  fallbackDataUrl: string;
}

const MAX_FALLBACK_UPLOAD_BYTES = 680 * 1024;

function resolveUploadMimeType(file: File): string {
  const direct = String(file.type || "").trim().toLowerCase();
  if (direct) return direct;
  const name = String(file.name || "").toLowerCase();
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".webp")) return "image/webp";
  if (name.endsWith(".gif")) return "image/gif";
  if (name.endsWith(".pdf")) return "application/pdf";
  return "";
}

function blobToBase64(blob: Blob): Promise<string> {
  return blob.arrayBuffer().then((buf) => {
    let bin = "";
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  });
}

async function compressImageForFallback(
  file: Blob,
  maxBytes = MAX_FALLBACK_UPLOAD_BYTES
): Promise<{ blob: Blob; type: string; dataUrl: string }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(file);

    img.onload = () => {
      try {
        let maxSide = 1400;
        let quality = 0.82;
        const attempt = () => {
          const ratio = Math.min(1, maxSide / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * ratio));
          const h = Math.max(1, Math.round(img.height * ratio));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            URL.revokeObjectURL(objUrl);
            reject(new Error("Canvas unavailable"));
            return;
          }
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL("image/jpeg", quality);
          canvas.toBlob(
            (blob) => {
              if (!blob) {
                URL.revokeObjectURL(objUrl);
                reject(new Error("Could not encode image."));
                return;
              }
              if (blob.size <= maxBytes || (maxSide <= 480 && quality <= 0.52)) {
                URL.revokeObjectURL(objUrl);
                resolve({ blob, type: "image/jpeg", dataUrl });
                return;
              }
              maxSide = Math.max(480, Math.round(maxSide * 0.72));
              quality = Math.max(0.5, quality - 0.1);
              attempt();
            },
            "image/jpeg",
            quality
          );
        };
        attempt();
      } catch (err) {
        URL.revokeObjectURL(objUrl);
        reject(err);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      reject(
        new Error(
          "Could not process this image format in your browser. Try a JPG, PNG, WebP, or PDF (or configure Cloudinary in Admin Settings)."
        )
      );
    };

    img.src = objUrl;
  });
}

async function getIdTokenOrThrow(step: string): Promise<string> {
  const token = await auth.currentUser?.getIdToken().catch(() => "");
  if (!token) {
    throw new StepError(step, "UNAUTHENTICATED", "Please sign in again before uploading.");
  }
  return token;
}

interface CloudinarySignResponse {
  ok?: boolean;
  configured?: boolean;
  uploadUrl?: string;
  cloudName?: string;
  apiKey?: string;
  timestamp?: number;
  signature?: string;
  folder?: string;
  publicId?: string;
  error?: string;
}

async function tryUploadToCloudinary(params: {
  step: string;
  kind: "payment_proof" | "payment_method_asset" | "id_attachment" | "shipment_photo" | "draft_photo";
  file: Blob;
  fileName: string;
  paymentId?: string;
  methodId?: string;
  code?: string;
  alertId?: string;
  draftId?: string;
}): Promise<string | null> {
  const token = await auth.currentUser?.getIdToken().catch(() => "");
  if (!token) return null;

  let signRes: Response;
  try {
    signRes = await fetch("/api/uploads/cloudinary-sign", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        kind: params.kind,
        paymentId: params.paymentId,
        methodId: params.methodId,
        code: params.code,
        alertId: params.alertId,
        draftId: params.draftId,
      }),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    return null;
  }

  if (!signRes.ok) {
    if (signRes.status === 401 || signRes.status === 403) {
      const errBody = (await signRes.json().catch(() => ({}))) as { error?: string };
      throw new StepError(
        params.step,
        "UPLOAD_FORBIDDEN",
        errBody.error || "Permission denied for file upload."
      );
    }
    return null;
  }

  const sign = (await signRes.json().catch(() => ({}))) as CloudinarySignResponse;
  if (!sign.configured || !sign.uploadUrl || !sign.apiKey || !sign.signature) {
    return null;
  }

  const form = new FormData();
  form.append("file", params.file, params.fileName);
  form.append("api_key", sign.apiKey);
  form.append("timestamp", String(sign.timestamp));
  form.append("signature", sign.signature);
  if (sign.folder) form.append("folder", sign.folder);
  if (sign.publicId) form.append("public_id", sign.publicId);

  let uploadRes: Response;
  try {
    uploadRes = await fetch(sign.uploadUrl, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(25000),
    });
  } catch (err) {
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError" || /timed out/i.test(err.message));
    throw new StepError(
      params.step,
      isTimeout ? "CLOUDINARY_TIMEOUT" : "CLOUDINARY_NETWORK_ERROR",
      isTimeout
        ? "Cloudinary upload timed out. Please check your connection and try again."
        : "Could not reach Cloudinary upload server."
    );
  }

  const uploadJson = (await uploadRes.json().catch(() => ({}))) as {
    secure_url?: string;
    url?: string;
    error?: { message?: string };
  };
  if (!uploadRes.ok || (!uploadJson.secure_url && !uploadJson.url)) {
    throw new StepError(
      params.step,
      "CLOUDINARY_UPLOAD_FAILED",
      uploadJson.error?.message || `Cloudinary rejected upload (HTTP ${uploadRes.status}).`
    );
  }
  return String(uploadJson.secure_url || uploadJson.url);
}

export async function prepareShipmentPhoto(file: File): Promise<PreparedPhoto> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Only image files (JPG, PNG, WebP) are allowed.");
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error("Each photo must be under 5 MB.");
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(file);

    img.onload = () => {
      try {
        const maxSide = 900;
        const ratio = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * ratio));
        const h = Math.max(1, Math.round(img.height * ratio));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas unavailable");

        // Drawing onto canvas strips EXIF / GPS metadata before upload
        ctx.drawImage(img, 0, 0, w, h);
        const fallbackDataUrl = canvas.toDataURL("image/jpeg", 0.72);
        canvas.toBlob(
          (blob) => {
            URL.revokeObjectURL(objUrl);
            if (!blob) {
              reject(new Error("Could not encode photo."));
              return;
            }
            const previewUrl = URL.createObjectURL(blob);
            resolve({ previewUrl, blob, fallbackDataUrl });
          },
          "image/jpeg",
          0.72
        );
      } catch (err) {
        URL.revokeObjectURL(objUrl);
        reject(err);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      reject(new Error("Could not process image."));
    };

    img.src = objUrl;
  });
}

export async function uploadShipmentPhotoBlob(params: {
  code: string;
  index: number;
  blob: Blob;
  fallbackDataUrl?: string;
}): Promise<string> {
  const cloudUrl = await tryUploadToCloudinary({
    step: "upload_shipment_photo",
    kind: "shipment_photo",
    code: params.code,
    file: params.blob,
    fileName: `photo_${params.index + 1}_${Date.now()}.jpg`,
  }).catch(() => null);

  if (cloudUrl) return cloudUrl;

  if (params.fallbackDataUrl && params.fallbackDataUrl.length <= 320000) {
    return params.fallbackDataUrl;
  }

  const compressed = await compressImageForFallback(params.blob, 220 * 1024);
  if (compressed.dataUrl.length <= 340000) {
    return compressed.dataUrl;
  }
  throw new StepError("upload_shipment_photo", "PHOTO_TOO_LARGE", "Item photo is too large.");
}

export async function uploadIdAttachment(params: {
  code: string;
  alertId: string;
  file: File;
}): Promise<{ name: string; url?: string }> {
  const { code, alertId, file } = params;
  const resolvedType = resolveUploadMimeType(file);
  const isAllowed =
    resolvedType.startsWith("image/") || resolvedType === "application/pdf";
  if (!isAllowed) {
    throw new Error("Please upload a JPG, PNG, WebP, or PDF document.");
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error("Document must be 10 MB or smaller.");
  }

  const cloudUrl = await tryUploadToCloudinary({
    step: "upload_id_attachment",
    kind: "id_attachment",
    code,
    alertId,
    file,
    fileName: file.name,
  });

  if (cloudUrl) {
    return { name: file.name, url: cloudUrl };
  }

  const token = await getIdTokenOrThrow("upload_id_attachment");
  let uploadBlob: Blob = file;
  let mime = resolvedType;
  let uploadName = file.name;

  if (resolvedType.startsWith("image/")) {
    const compressed = await compressImageForFallback(file, MAX_FALLBACK_UPLOAD_BYTES);
    uploadBlob = compressed.blob;
    mime = compressed.type;
    uploadName = file.name.replace(/\.[^.]+$/, "") + ".jpg";
  } else if (file.size > MAX_FALLBACK_UPLOAD_BYTES) {
    throw new StepError(
      "upload_id_attachment",
      "PDF_TOO_LARGE",
      "PDF exceeds 680 KB. Configure Cloudinary in Admin Settings for PDFs up to 10 MB, or upload a photo."
    );
  }

  const data = await blobToBase64(uploadBlob);
  const res = await fetch(`/api/shipments/${encodeURIComponent(code)}/upload-id`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      alertId,
      name: uploadName,
      type: mime,
      data,
    }),
    signal: AbortSignal.timeout(15000),
  });
  const json = (await res.json().catch(() => ({}))) as {
    url?: string;
    name?: string;
    error?: string;
    code?: string;
  };
  if (!res.ok || !json.url) {
    throw new StepError(
      "upload_id_attachment",
      json.code || "UPLOAD_FAILED",
      json.error || "Could not upload ID document."
    );
  }
  return { name: json.name || file.name, url: json.url };
}

export async function computeFileSha256(file: Blob): Promise<string> {
  try {
    const buf = await file.arrayBuffer();
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const hash = await crypto.subtle.digest("SHA-256", buf);
      return Array.from(new Uint8Array(hash))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
  } catch {
    // ignore hash failure
  }
  return "";
}

export async function uploadPaymentProof(params: {
  uid: string;
  paymentId: string;
  file: File;
}): Promise<{ url: string; name: string; hash: string }> {
  const { paymentId, file } = params;
  const resolvedType = resolveUploadMimeType(file);
  const isAllowed =
    resolvedType.startsWith("image/") || resolvedType === "application/pdf";
  if (!isAllowed) {
    throw new StepError(
      "upload_proof",
      "INVALID_FILE_TYPE",
      "Proof must be an image (JPG, PNG, WebP) or PDF file."
    );
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new StepError(
      "upload_proof",
      "FILE_TOO_LARGE",
      "Payment proof file must be 10 MB or smaller."
    );
  }

  const hash = await computeFileSha256(file);

  // Primary: direct signed upload to Cloudinary when configured
  const cloudUrl = await tryUploadToCloudinary({
    step: "upload_proof",
    kind: "payment_proof",
    paymentId,
    file,
    fileName: file.name,
  });

  if (cloudUrl) {
    return { url: cloudUrl, name: file.name, hash };
  }

  // Built-in server fallback when Cloudinary is not configured yet
  const token = await getIdTokenOrThrow("upload_proof");
  let uploadBlob: Blob = file;
  let mime = resolvedType;
  let uploadName = file.name;

  if (resolvedType.startsWith("image/")) {
    const compressed = await compressImageForFallback(file, MAX_FALLBACK_UPLOAD_BYTES);
    uploadBlob = compressed.blob;
    mime = compressed.type;
    uploadName = file.name.replace(/\.[^.]+$/, "") + ".jpg";
  } else if (file.size > MAX_FALLBACK_UPLOAD_BYTES) {
    throw new StepError(
      "upload_proof",
      "PDF_TOO_LARGE",
      "PDF exceeds 680 KB. Configure Cloudinary in Admin Settings for PDFs up to 10 MB, or upload a screenshot image."
    );
  }

  const data = await blobToBase64(uploadBlob);
  let res: Response;
  try {
    res = await fetch(`/api/payments/${encodeURIComponent(paymentId)}/upload-proof`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        name: uploadName,
        type: mime,
        data,
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new StepError(
      "upload_proof",
      "NETWORK_ERROR",
      "Network error while uploading receipt. Please try again."
    );
  }

  const json = (await res.json().catch(() => ({}))) as {
    url?: string;
    name?: string;
    error?: string;
    code?: string;
  };
  if (!res.ok || !json.url) {
    throw new StepError(
      "upload_proof",
      json.code || "UPLOAD_FAILED",
      json.error || "Could not upload payment proof."
    );
  }

  return { url: json.url, name: json.name || file.name, hash };
}

export async function uploadPaymentMethodAsset(params: {
  methodId: string;
  kind: "icon" | "qr";
  file: File;
}): Promise<string> {
  const resolvedType = resolveUploadMimeType(params.file);
  if (!resolvedType.startsWith("image/")) {
    throw new Error("Only image files (PNG, JPG, WebP) are allowed.");
  }
  if (params.file.size > 5 * 1024 * 1024) {
    throw new Error("Asset image must be 5 MB or smaller.");
  }

  const cloudUrl = await tryUploadToCloudinary({
    step: "upload_method_asset",
    kind: "payment_method_asset",
    methodId: params.methodId,
    file: params.file,
    fileName: params.file.name,
  });

  if (cloudUrl) return cloudUrl;

  const token = await getIdTokenOrThrow("upload_method_asset");
  const compressed = await compressImageForFallback(params.file, MAX_FALLBACK_UPLOAD_BYTES);
  const data = await blobToBase64(compressed.blob);

  const res = await fetch("/api/uploads/method-asset", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      methodId: params.methodId,
      kind: params.kind,
      name: params.file.name,
      type: compressed.type,
      data,
    }),
    signal: AbortSignal.timeout(15000),
  });
  const json = (await res.json().catch(() => ({}))) as {
    url?: string;
    error?: string;
    code?: string;
  };
  if (!res.ok || !json.url) {
    throw new StepError(
      "upload_method_asset",
      json.code || "UPLOAD_FAILED",
      json.error || "Could not upload asset image."
    );
  }
  return json.url;
}

export async function uploadDraftPhoto(params: {
  uid: string;
  draftId: string;
  file: File;
}): Promise<{ url: string; storagePath: string; name: string }> {
  const prepared = await prepareShipmentPhoto(params.file);
  const cloudUrl = await tryUploadToCloudinary({
    step: "upload_draft_photo",
    kind: "draft_photo",
    draftId: params.draftId,
    file: prepared.blob,
    fileName: params.file.name,
  }).catch(() => null);

  URL.revokeObjectURL(prepared.previewUrl);
  return {
    url: cloudUrl || prepared.fallbackDataUrl,
    storagePath: "",
    name: params.file.name,
  };
}

export async function deleteStorageUrlSafe(_url: string): Promise<void> {
  // Media is stored on Cloudinary or server-managed subcollections; no client Storage delete required.
  return;
}
