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
