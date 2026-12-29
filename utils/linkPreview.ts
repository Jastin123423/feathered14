import { LinkPreview } from '../types';

const URL_EXTRACT_REGEX = /\bhttps?:\/\/[^\s<>"'`]+/i;
const TRAILING_PUNCTUATION_REGEX = /[.,!?;:'"<>)\]}]+$/;

const CLIENT_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_CLIENT_CACHE_ENTRIES = 100;

interface ClientCacheEntry {
  data: LinkPreview | null;
  expiresAt: number;
}

const previewMemoryCache = new Map<string, ClientCacheEntry>();
const inFlightRequests = new Map<string, Promise<LinkPreview | null>>();

export function isSafeHttpUrl(raw?: string | null): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Extracts the first valid HTTP/HTTPS URL from post text, stripping trailing
 * punctuation (commas, periods, closing parentheses, quotes) while preserving
 * balanced parentheses inside URLs like Wikipedia links.
 */
export function extractFirstUrl(text: string): string | null {
  if (!text || typeof text !== 'string') return null;
  const match = text.match(URL_EXTRACT_REGEX);
  if (!match) return null;

  let candidate = match[0].trim();

  // Trim trailing punctuation, keeping balanced parentheses (e.g. Wikipedia URLs)
  while (candidate.length > 0 && TRAILING_PUNCTUATION_REGEX.test(candidate)) {
    const lastChar = candidate[candidate.length - 1];
    if (lastChar === ')') {
      const opens = (candidate.match(/\(/g) || []).length;
      const closes = (candidate.match(/\)/g) || []).length;
      if (closes <= opens) break;
    }
    candidate = candidate.slice(0, -1);
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || !parsed.hostname.includes('.')) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function normalizeLinkPreviewObject(raw: any): LinkPreview | null {
  if (!raw) return null;
  let obj = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;

  const url = typeof obj.url === 'string' ? obj.url.trim() : '';
  if (!isSafeHttpUrl(url)) return null;

  let fallbackDomain = '';
  try {
    fallbackDomain = new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return null;
  }

  const domain =
    typeof obj.domain === 'string' && obj.domain.trim()
      ? obj.domain.trim()
      : fallbackDomain;

  const site_name =
    typeof obj.site_name === 'string' && obj.site_name.trim()
      ? obj.site_name.trim()
      : domain;

  const title =
    typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : domain;

  const description =
    typeof obj.description === 'string' ? obj.description.trim() : '';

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

function getFromClientCache(url: string): { hit: boolean; data: LinkPreview | null } {
  const entry = previewMemoryCache.get(url);
  if (entry) {
    if (Date.now() <= entry.expiresAt) {
      return { hit: true, data: entry.data };
    }
    previewMemoryCache.delete(url);
  }

  try {
    const stored = sessionStorage.getItem(`feathered_lp:${url}`);
    if (stored) {
      const parsed: ClientCacheEntry = JSON.parse(stored);
      if (parsed && Date.now() <= parsed.expiresAt) {
        previewMemoryCache.set(url, parsed);
        return { hit: true, data: parsed.data };
      }
      sessionStorage.removeItem(`feathered_lp:${url}`);
    }
  } catch {
    // Ignore storage quota/availability errors
  }

  return { hit: false, data: null };
}

function saveToClientCache(url: string, data: LinkPreview | null) {
  const entry: ClientCacheEntry = {
    data,
    expiresAt: Date.now() + (data ? CLIENT_CACHE_TTL_MS : 60_000),
  };

  if (previewMemoryCache.size >= MAX_CLIENT_CACHE_ENTRIES) {
    const oldest = previewMemoryCache.keys().next().value;
    if (oldest) previewMemoryCache.delete(oldest);
  }
  previewMemoryCache.set(url, entry);

  if (data) {
    try {
      sessionStorage.setItem(`feathered_lp:${url}`, JSON.stringify(entry));
    } catch {
      // Ignore storage quota errors
    }
  }
}

/**
 * Fetches link preview metadata from /api/link-preview with caching,
 * in-flight request deduplication, and AbortSignal cancellation.
 */
export async function fetchLinkPreview(
  url: string,
  signal?: AbortSignal
): Promise<LinkPreview | null> {
  if (!isSafeHttpUrl(url)) return null;

  const normalizedUrl = new URL(url).toString();
  const cached = getFromClientCache(normalizedUrl);
  if (cached.hit) return cached.data;

  // Reuse identical in-flight request when no external abort has fired
  const existingPromise = inFlightRequests.get(normalizedUrl);
  if (existingPromise) {
    if (!signal) return existingPromise;
    return await new Promise<LinkPreview | null>((resolve) => {
      if (signal.aborted) {
        resolve(null);
        return;
      }
      const onAbort = () => resolve(null);
      signal.addEventListener('abort', onAbort, { once: true });
      existingPromise.then(
        (res) => {
          signal.removeEventListener('abort', onAbort);
          resolve(signal.aborted ? null : res);
        },
        () => {
          signal.removeEventListener('abort', onAbort);
          resolve(null);
        }
      );
    });
  }

  const requestPromise = (async (): Promise<LinkPreview | null> => {
    try {
      const res = await fetch(
        `/api/link-preview?url=${encodeURIComponent(normalizedUrl)}`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal,
        }
      );

      if (!res.ok) {
        return null;
      }

      const payload = await res.json();
      if (!payload?.success) return null;

      const rawData = payload.data ?? payload;
      const preview = normalizeLinkPreviewObject({
        ...rawData,
        url: rawData?.url || normalizedUrl,
      });

      if (preview) {
        saveToClientCache(normalizedUrl, preview);
      }
      return preview;
    } catch (err: any) {
      if (err?.name === 'AbortError') return null;
      return null;
    } finally {
      inFlightRequests.delete(normalizedUrl);
    }
  })();

  inFlightRequests.set(normalizedUrl, requestPromise);
  return requestPromise;
}
