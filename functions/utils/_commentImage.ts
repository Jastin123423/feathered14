// Shared validation and R2 upload helpers for post comment images.

const PUBLIC_MEDIA_BASE = "https://media.featheredsocial.site";
const LONG_CACHE_CONTROL = "public, max-age=31536000, immutable";
const MAX_COMMENT_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_URL_LENGTH = 2048;

export interface CommentEnv {
  DB: D1Database;
  R2?: R2Bucket;
}

type DetectedImageFormat = {
  ext: "jpg" | "png" | "webp" | "gif" | "avif";
  mime: string;
};

/**
 * Sniffs binary magic bytes to verify the uploaded file is a genuine raster image.
 * Explicitly blocks SVG, HTML, scripts, and disguised non-image files.
 */
function detectImageFormatFromBytes(bytes: Uint8Array): DetectedImageFormat | null {
  if (!bytes || bytes.byteLength < 12) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { ext: "png", mime: "image/png" };
  }

  // GIF: GIF87a or GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return { ext: "gif", mime: "image/gif" };
  }

  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ext: "webp", mime: "image/webp" };
  }

  // AVIF / HEIF ISO BMFF: ....ftyp followed by avif/avis
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (brand === "avif" || brand === "avis") {
      return { ext: "avif", mime: "image/avif" };
    }
  }

  return null;
}

export function normalizeStoredImageUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function validateCommentImageUrl(raw: unknown): {
  ok: boolean;
  url: string | null;
  error?: string;
} {
  if (raw === null || raw === undefined) {
    return { ok: true, url: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, url: null, error: "image_url must be a string" };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, url: null };
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    return { ok: false, url: null, error: "image_url is too long" };
  }
  if (trimmed.startsWith("data:")) {
    return {
      ok: false,
      url: null,
      error: "Base64 data URLs are not supported; upload the image file instead",
    };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, url: null, error: "image_url must be an http or https URL" };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, url: null, error: "Invalid image_url" };
  }
}

export async function uploadCommentImageBytesToR2(
  env: { R2?: R2Bucket },
  bytes: Uint8Array
): Promise<{
  ok: boolean;
  url?: string;
  key?: string;
  mime_type?: string;
  size_bytes?: number;
  error?: string;
  status?: number;
}> {
  if (!env.R2) {
    return { ok: false, status: 500, error: "R2 binding missing (env.R2)" };
  }

  if (!bytes || bytes.byteLength === 0) {
    return { ok: false, status: 400, error: "Image file is empty" };
  }

  if (bytes.byteLength > MAX_COMMENT_IMAGE_BYTES) {
    return { ok: false, status: 413, error: "Image must be 10MB or smaller" };
  }

  const detected = detectImageFormatFromBytes(bytes);
  if (!detected) {
    return {
      ok: false,
      status: 400,
      error: "Unsupported image format. Please upload JPG, PNG, WebP, GIF, or AVIF.",
    };
  }

  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

  const key = `comments/images/${Date.now()}-${rand}.${detected.ext}`;

  await env.R2.put(key, bytes, {
    httpMetadata: {
      contentType: detected.mime,
      cacheControl: LONG_CACHE_CONTROL,
    },
    customMetadata: {
      file_type: "image",
      mime_type: detected.mime,
      source: "comment",
    },
  });

  return {
    ok: true,
    url: `${PUBLIC_MEDIA_BASE}/${key}`,
    key,
    mime_type: detected.mime,
    size_bytes: bytes.byteLength,
  };
}

export async function uploadCommentImageFileToR2(
  env: { R2?: R2Bucket },
  file: File
) {
  if (file.size > MAX_COMMENT_IMAGE_BYTES) {
    return { ok: false, status: 413, error: "Image must be 10MB or smaller" };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return uploadCommentImageBytesToR2(env, bytes);
}

export function toCommentIntOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (s.startsWith("tmp-")) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export interface ParsedCommentInput {
  ok: boolean;
  status?: number;
  error?: string;
  text: string;
  image_url: string | null;
  user_id_raw: unknown;
  parent_comment_id_raw: unknown;
  rawFields: Record<string, unknown>;
}

/**
 * Parses a POST comment request from either:
 * 1) multipart/form-data (fields: text/content, image/file/photo, image_url/imageUrl/media_url/photo_url, user_id, parent_comment_id/parent_id, plus extra fields)
 * 2) application/json   (fields: text/content, image_url/imageUrl/media_url/photo_url, user_id, parent_comment_id/parent_id, plus extra fields)
 */
export async function parseCommentCreateInput(
  request: Request,
  env: { R2?: R2Bucket }
): Promise<ParsedCommentInput> {
  const ct = (request.headers.get("content-type") || "").toLowerCase();

  if (ct.includes("multipart/form-data")) {
    const form = await request.formData();
    const rawFields: Record<string, unknown> = {};
    form.forEach((value, key) => {
      if (typeof value === "string") {
        rawFields[key] = value;
      }
    });

    const rawText = form.get("text") ?? form.get("content") ?? "";
    const text = typeof rawText === "string" ? rawText.trim() : "";
    const user_id_raw = form.get("user_id") ?? form.get("userId");
    const parent_comment_id_raw =
      form.get("parent_comment_id") ?? form.get("parentCommentId") ?? form.get("parent_id");

    const fileCandidate = form.get("image") ?? form.get("file") ?? form.get("photo");
    let image_url: string | null = null;

    if (fileCandidate instanceof File && fileCandidate.size > 0) {
      const uploaded = await uploadCommentImageFileToR2(env, fileCandidate);
      if (!uploaded.ok || !uploaded.url) {
        return {
          ok: false,
          status: uploaded.status || 400,
          error: uploaded.error || "Failed to upload comment image",
          text,
          image_url: null,
          user_id_raw,
          parent_comment_id_raw,
          rawFields,
        };
      }
      image_url = uploaded.url;
    } else {
      const rawUrlField =
        form.get("image_url") ??
        form.get("imageUrl") ??
        form.get("media_url") ??
        form.get("photo_url");
      if (typeof rawUrlField === "string") {
        const checked = validateCommentImageUrl(rawUrlField);
        if (!checked.ok) {
          return {
            ok: false,
            status: 400,
            error: checked.error,
            text,
            image_url: null,
            user_id_raw,
            parent_comment_id_raw,
            rawFields,
          };
        }
        image_url = checked.url;
      }
    }

    return {
      ok: true,
      text,
      image_url,
      user_id_raw,
      parent_comment_id_raw,
      rawFields,
    };
  }

  const body: any = await request.json().catch(() => ({}));
  const rawFields: Record<string, unknown> =
    body && typeof body === "object" ? body : {};
  const text = String(body?.text ?? body?.content ?? "").trim();
  const rawImageUrl =
    body?.image_url ?? body?.imageUrl ?? body?.media_url ?? body?.photo_url ?? null;

  const checked = validateCommentImageUrl(rawImageUrl);
  if (!checked.ok) {
    return {
      ok: false,
      status: 400,
      error: checked.error,
      text,
      image_url: null,
      user_id_raw: body?.user_id ?? body?.userId,
      parent_comment_id_raw:
        body?.parent_comment_id ?? body?.parentCommentId ?? body?.parent_id,
      rawFields,
    };
  }

  return {
    ok: true,
    text,
    image_url: checked.url,
    user_id_raw: body?.user_id ?? body?.userId,
    parent_comment_id_raw:
      body?.parent_comment_id ?? body?.parentCommentId ?? body?.parent_id,
    rawFields,
  };
}
