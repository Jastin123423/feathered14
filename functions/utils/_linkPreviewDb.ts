// Helpers for safely sanitizing, storing, and extracting link_preview data on posts.

export interface StoredLinkPreview {
  url: string;
  title: string;
  description: string;
  image: string | null;
  domain: string;
  site_name: string;
  favicon: string | null;
  is_fallback_icon?: boolean;
}

const isSafeHttpUrl = (v: unknown): v is string => {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const u = new URL(trimmed);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
};

const cleanStr = (v: unknown, maxLen: number): string => {
  if (typeof v !== "string") return "";
  return v.replace(/[\u0000-\u001F\u007F]+/g, " ").trim().slice(0, maxLen);
};

export function sanitizeLinkPreview(raw: any): StoredLinkPreview | null {
  if (!raw) return null;
  let obj = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object") return null;

  const url = typeof obj.url === "string" ? obj.url.trim() : "";
  if (!isSafeHttpUrl(url)) return null;

  let fallbackDomain = "";
  try {
    fallbackDomain = new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return null;
  }

  const domain = cleanStr(obj.domain, 120) || fallbackDomain;
  const site_name = cleanStr(obj.site_name, 100) || domain;
  const title = cleanStr(obj.title, 200) || domain;
  const description = cleanStr(obj.description, 320);
  const image = isSafeHttpUrl(obj.image) ? obj.image.trim() : null;
  const favicon = isSafeHttpUrl(obj.favicon) ? obj.favicon.trim() : null;

  return {
    url,
    title,
    description,
    image,
    domain,
    site_name,
    favicon,
    is_fallback_icon: Boolean(obj.is_fallback_icon),
  };
}

/**
 * Extracts link_preview from either:
 * 1) row.link_preview (JSON string or object column), OR
 * 2) fallback entry inside row.media_meta: { type: "link_preview", link_preview: { ... } }
 *    (stored without top-level url/feed/full/thumb so legacy media parsers ignore it!)
 */
export function extractLinkPreviewFromRow(row: any): StoredLinkPreview | null {
  if (!row || typeof row !== "object") return null;

  if (row.link_preview) {
    const direct = sanitizeLinkPreview(row.link_preview);
    if (direct) return direct;
  }

  const rawMeta = row.media_meta;
  let arr: any[] = [];
  if (Array.isArray(rawMeta)) {
    arr = rawMeta;
  } else if (typeof rawMeta === "string" && rawMeta.trim().startsWith("[")) {
    try {
      const parsed = JSON.parse(rawMeta);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {}
  }

  for (const item of arr) {
    if (item && typeof item === "object" && item.type === "link_preview") {
      const candidate = item.link_preview || item.data;
      const clean = sanitizeLinkPreview(candidate);
      if (clean) return clean;
    }
  }

  return null;
}

export function isNonMediaMetaItem(item: any): boolean {
  if (!item || typeof item !== "object") return false;
  const t = String(item.type || "").toLowerCase();
  return t === "background" || t === "link_preview";
}
