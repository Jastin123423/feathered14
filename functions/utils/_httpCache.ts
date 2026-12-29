// functions/utils/_httpCache.ts
// Lightweight Cloudflare Workers conditional HTTP ETag / 304 Not Modified helper

export function withCacheCorsHeaders(
  baseCors: Record<string, string>
): Record<string, string> {
  const existingAllow = baseCors["Access-Control-Allow-Headers"] || "Content-Type";
  const allowSet = new Set(
    existingAllow
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  allowSet.add("If-None-Match");
  allowSet.add("If-Modified-Since");

  const existingExpose = baseCors["Access-Control-Expose-Headers"] || "";
  const exposeSet = new Set(
    existingExpose
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  exposeSet.add("ETag");
  exposeSet.add("Last-Modified");

  return {
    ...baseCors,
    "Access-Control-Allow-Headers": Array.from(allowSet).join(", "),
    "Access-Control-Expose-Headers": Array.from(exposeSet).join(", "),
  };
}

async function computeWeakETag(body: string): Promise<string> {
  try {
    const encoded = new TextEncoder().encode(body);
    const hashBuffer = await crypto.subtle.digest("SHA-256", encoded);
    const bytes = new Uint8Array(hashBuffer);
    let hex = "";
    // 12 bytes (24 hex chars) is collision-free and compact
    for (let i = 0; i < 12; i++) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return `W/"${hex}"`;
  } catch {
    // Ultra-fast FNV-1a fallback if subtle crypto is unavailable
    let h = 0x811c9dc5;
    for (let i = 0; i < body.length; i++) {
      h ^= body.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return `W/"${(h >>> 0).toString(16)}-${body.length}"`;
  }
}

function normalizeTag(tag: string): string {
  return tag.trim().replace(/^W\//i, "");
}

function matchesIfNoneMatch(headerVal: string | null, etag: string): boolean {
  if (!headerVal) return false;
  const trimmed = headerVal.trim();
  if (trimmed === "*") return true;
  const target = normalizeTag(etag);
  return trimmed
    .split(",")
    .map((part) => normalizeTag(part))
    .some((candidate) => candidate === target);
}

/**
 * Serializes `data` as JSON, computes a weak SHA-256 ETag, and returns
 * `304 Not Modified` (0-byte body) when `If-None-Match` matches.
 */
export async function jsonWithETag(
  request: Request | undefined,
  data: unknown,
  baseCors: Record<string, string>,
  status = 200
): Promise<Response> {
  const headers = withCacheCorsHeaders(baseCors);
  const body = JSON.stringify(data);

  if (status !== 200 || !request) {
    return new Response(body, {
      status,
      headers: {
        ...headers,
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });
  }

  const etag = await computeWeakETag(body);
  const lastModified = new Date().toUTCString();
  const ifNoneMatch = request.headers.get("If-None-Match");

  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ...headers,
        ETag: etag,
        "Last-Modified": lastModified,
        "Cache-Control": "private, no-cache",
      },
    });
  }

  return new Response(body, {
    status: 200,
    headers: {
      ...headers,
      "Content-Type": "application/json",
      ETag: etag,
      "Last-Modified": lastModified,
      "Cache-Control": "private, no-cache",
    },
  });
}
