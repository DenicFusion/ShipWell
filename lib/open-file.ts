import { auth } from "@/lib/firebase";
import { apiFetch } from "@/lib/api-client";

/** Opens an uploaded file. Cloudinary PDFs need a signed link (they return 401 when opened directly). */
export async function openUploadedFile(url: string): Promise<void> {
  let target = url;
  if (/^https:\/\/res\.cloudinary\.com\//.test(url)) {
    try {
      const token = await auth.currentUser?.getIdToken();
      const r = await apiFetch<{ ok: boolean; url: string }>("/api/files/link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ url }),
        step: "file_link",
      });
      if (r?.url) target = r.url;
    } catch {
      /* fall back to the raw URL */
    }
  }
  const w = window.open(target, "_blank", "noopener");
  if (!w) window.location.assign(target);
}

async function signedTarget(url: string): Promise<string> {
  try {
    const token = await auth.currentUser?.getIdToken();
    const r = await apiFetch<{ ok: boolean; url: string }>("/api/files/link", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ url }),
      step: "file_link",
    });
    return r?.url || url;
  } catch {
    return url;
  }
}

function clickLink(href: string, name?: string) {
  const a = document.createElement("a");
  a.href = href;
  if (name) a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Saves an uploaded file to the device. */
export async function downloadUploadedFile(url: string, name = "file"): Promise<void> {
  if (/^https:\/\/res\.cloudinary\.com\//.test(url)) {
    const isPdf = /\.pdf(\?|$)/i.test(url) || /\.pdf$/i.test(name);
    if (isPdf) {
      clickLink(await signedTarget(url), name);
    } else {
      clickLink(url.replace("/upload/", "/upload/fl_attachment/"), name);
    }
    return;
  }
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error("bad");
    const obj = URL.createObjectURL(await r.blob());
    clickLink(obj, name);
    setTimeout(() => URL.revokeObjectURL(obj), 30_000);
  } catch {
    clickLink(url, name);
  }
}
