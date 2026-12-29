// Shared Web-API link metadata extractor & URL safety validator.
// Works identically in Cloudflare Pages Functions (Workers runtime) and Vite Node dev middleware.

export interface LinkPreviewData {
  url: string;
  title: string;
  description: string;
  image: string | null;
  domain: string;
  site_name: string;
  favicon: string | null;
  is_fallback_icon?: boolean;
}

export interface LinkPreviewValidationResult {
  ok: boolean;
  url?: URL;
  error?: string;
}

const MAX_URL_LENGTH = 2048;
const MAX_REDIRECT_HOPS = 5;
const FETCH_TIMEOUT_MS = 6500;
const MAX_HTML_BYTES = 524_288; // 512 KB hard cap
const EARLY_STOP_AFTER_HEAD_BYTES = 196_608; // 192 KB if </head> already seen & metadata found

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const CRAWLER_UA =
  "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)";

const CRAWLER_FIRST_HOSTS = new Set([
  "facebook.com",
  "www.facebook.com",
  "m.facebook.com",
  "web.facebook.com",
  "fb.watch",
  "fb.com",
  "instagram.com",
  "www.instagram.com",
  "x.com",
  "twitter.com",
  "www.twitter.com",
  "tiktok.com",
  "www.tiktok.com",
  "vm.tiktok.com",
  "threads.net",
  "www.threads.net",
]);

/* =========================================================
   1. Strict Public HTTP(S) URL Validation
   ========================================================= */

function isPrivateOrReservedIPv4(octets: number[]): boolean {
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = octets;
  // 0.0.0.0/8 (unspecified / current network)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC 1918 private)
  if (a === 10) return true;
  // 100.64.0.0/10 (Carrier-grade NAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC 1918 private)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IETF protocol assignments) & 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  // 192.88.99.0/24 (6to4 relay)
  if (a === 192 && b === 88 && c === 99) return true;
  // 192.168.0.0/16 (RFC 1918 private)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) return true;
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved / broadcast)
  if (a >= 224) return true;
  return false;
}

function parseIpv4IfLiteral(host: string): number[] | null {
  if (!/^[0-9.]+$/.test(host)) return null;
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function isObfuscatedNumericIp(host: string): boolean {
  // Pure decimal integer (e.g. 2130706433) or hex (0x7f000001)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) return true;
  // Shorthand or octal/hex dotted IP (e.g. 127.1, 0177.0.0.1, 0x7f.0.0.1)
  if (/^([0-9]+|0x[0-9a-f]+)(\.([0-9]+|0x[0-9a-f]+)){1,3}$/i.test(host)) {
    const parts = host.split(".");
    if (parts.length !== 4) return true;
    if (parts.some((p) => /^0x/i.test(p) || (p.length > 1 && p.startsWith("0")))) {
      return true;
    }
  }
  return false;
}

function isPrivateOrReservedIPv6(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host.includes(":")) return false;

  // Strip zone index if present (e.g. fe80::1%eth0)
  const noZone = host.split("%")[0];

  // Unspecified or loopback
  if (noZone === "::" || noZone === "::1" || /^0+(:0+)*(:0*1)?$/.test(noZone)) {
    return true;
  }

  // IPv4-mapped / IPv4-compatible IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (noZone.startsWith("::ffff:") || noZone.startsWith("0:0:0:0:0:ffff:")) {
    const tail = noZone.slice(noZone.lastIndexOf(":") + 1);
    const v4 = parseIpv4IfLiteral(tail);
    if (v4) return isPrivateOrReservedIPv4(v4);
    // Hex-encoded IPv4 tail like ::ffff:7f00:0001
    const hexMatch = noZone.match(/ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      return isPrivateOrReservedIPv4([(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255]);
    }
    return true;
  }

  // Expand first hextet to check reserved prefixes
  const firstSegment = noZone.split(":")[0];
  const firstHextet = firstSegment ? parseInt(firstSegment, 16) : 0;
  if (Number.isNaN(firstHextet)) return true;

  // fc00::/7 (Unique local address: fc00..fdff)
  if ((firstHextet & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (Link-local: fe80..febf)
  if ((firstHextet & 0xffc0) === 0xfe80) return true;
  // fec0::/10 (Deprecated site-local)
  if ((firstHextet & 0xffc0) === 0xfec0) return true;
  // ff00::/8 (Multicast)
  if ((firstHextet & 0xff00) === 0xff00) return true;
  // 100::/64 (Discard-only)
  if (firstHextet === 0x0100) return true;
  // 2002::/16 (6to4) & 64:ff9b::/96 (NAT64)
  if (firstHextet === 0x2002 || firstHextet === 0x0064) return true;
  // 2001:db8::/32 (Documentation)
  if (noZone.startsWith("2001:db8:") || noZone.startsWith("2001:0db8:")) return true;

  return false;
}

export function validatePublicHttpUrl(rawInput: string): LinkPreviewValidationResult {
  const trimmed = String(rawInput || "").trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    return { ok: false, error: "Invalid URL length" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Malformed URL" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Only HTTP and HTTPS links are supported" };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: "URLs with embedded credentials are not allowed" };
  }

  if (parsed.port && parsed.port !== "80" && parsed.port !== "443") {
    return { ok: false, error: "Non-standard ports are not allowed" };
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host.length > 253) {
    return { ok: false, error: "Invalid hostname" };
  }

  // Block localhost and internal suffixes
  if (
    host === "localhost" ||
    host === "metadata" ||
    host === "metadata.google.internal" ||
    host === "metadata.goog" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".arpa") ||
    host.endsWith(".lan") ||
    host.endsWith(".localdomain")
  ) {
    return { ok: false, error: "Private or local hostnames are not allowed" };
  }

  // IPv6 check
  if (host.includes(":") || host.startsWith("[")) {
    if (isPrivateOrReservedIPv6(host)) {
      return { ok: false, error: "Private IPv6 addresses are not allowed" };
    }
    return { ok: true, url: parsed };
  }

  // Obfuscated numeric IP check
  if (isObfuscatedNumericIp(host)) {
    return { ok: false, error: "Numeric or obfuscated IP addresses are not allowed" };
  }

  // Standard IPv4 literal check
  const ipv4 = parseIpv4IfLiteral(host);
  if (ipv4) {
    if (isPrivateOrReservedIPv4(ipv4)) {
      return { ok: false, error: "Private IPv4 addresses are not allowed" };
    }
    return { ok: true, url: parsed };
  }

  // Require at least one dot (blocks single-label internal service names like http://redis/)
  if (!host.includes(".")) {
    return { ok: false, error: "Hostname must be a public domain" };
  }

  return { ok: true, url: parsed };
}

/* =========================================================
   2. Safe HTML Entity Decoding & Text Cleaning
   ========================================================= */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
  bull: "\u2022",
  middot: "\u00B7",
  copy: "\u00A9",
  reg: "\u00AE",
  trade: "\u2122",
  laquo: "\u00AB",
  raquo: "\u00BB",
  times: "\u00D7",
  euro: "\u20AC",
  pound: "\u00A3",
  yen: "\u00A5",
};

export function decodeHtmlEntities(input: string): string {
  if (!input) return "";
  return input
    .replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity) => {
      if (entity[0] === "#") {
        const isHex = entity[1] === "x" || entity[1] === "X";
        const codePoint = parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
        if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
          try {
            return String.fromCodePoint(codePoint);
          } catch {
            return match;
          }
        }
        return match;
      }
      return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
    })
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanText(raw: string | null | undefined, maxLen: number): string {
  if (!raw) return "";
  const decoded = decodeHtmlEntities(String(raw));
  if (decoded.length <= maxLen) return decoded;
  return decoded.slice(0, maxLen - 1).trimEnd() + "\u2026";
}

function cleanDomain(hostname: string): string {
  return String(hostname || "")
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/^m\./, "");
}

function resolveSafePublicUrl(candidate: string | null | undefined, baseUrl: string): string | null {
  if (!candidate) return null;
  const trimmed = decodeHtmlEntities(String(candidate)).trim();
  if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("javascript:")) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    const check = validatePublicHttpUrl(resolved.toString());
    return check.ok && check.url ? check.url.toString() : null;
  } catch {
    return null;
  }
}

/* =========================================================
   3. HTML Metadata Extraction (Exact Priority Order)
   ========================================================= */

function parseAttributes(tagStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex =
    /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(tagStr)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    if (!(key in attrs)) {
      attrs[key] = val;
    }
  }
  return attrs;
}

interface SchemaExtracted {
  images: string[];
  title?: string;
  description?: string;
  siteName?: string;
}

function extractImageFromSchemaValue(val: any, out: string[]) {
  if (!val) return;
  if (typeof val === "string") {
    out.push(val);
  } else if (Array.isArray(val)) {
    for (const item of val) extractImageFromSchemaValue(item, out);
  } else if (typeof val === "object") {
    if (typeof val.url === "string") out.push(val.url);
    else if (typeof val.contentUrl === "string") out.push(val.contentUrl);
    else if (typeof val["@id"] === "string" && /^https?:\/\//i.test(val["@id"])) {
      out.push(val["@id"]);
    }
  }
}

function extractSchemaOrg(html: string): SchemaExtracted {
  const result: SchemaExtracted = { images: [] };
  const scriptRegex =
    /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  let count = 0;

  while ((match = scriptRegex.exec(html)) !== null && count < 8) {
    count++;
    const rawJson = match[1].trim();
    if (!rawJson || rawJson.length > 100_000) continue;
    try {
      const parsed = JSON.parse(rawJson);
      const nodes: any[] = [];
      const pushNode = (node: any) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          node.forEach(pushNode);
          return;
        }
        nodes.push(node);
        if (Array.isArray(node["@graph"])) {
          node["@graph"].forEach(pushNode);
        }
      };
      pushNode(parsed);

      for (const node of nodes) {
        if (node.image) extractImageFromSchemaValue(node.image, result.images);
        if (node.thumbnailUrl) extractImageFromSchemaValue(node.thumbnailUrl, result.images);
        if (!result.title) {
          const t = node.headline || node.name;
          if (typeof t === "string" && t.trim()) result.title = t.trim();
        }
        if (!result.description && typeof node.description === "string" && node.description.trim()) {
          result.description = node.description.trim();
        }
        if (!result.siteName) {
          const pubName =
            typeof node.publisher === "object" && typeof node.publisher?.name === "string"
              ? node.publisher.name
              : typeof node.isPartOf === "object" && typeof node.isPartOf?.name === "string"
                ? node.isPartOf.name
                : null;
          if (pubName && pubName.trim()) result.siteName = pubName.trim();
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  return result;
}

export function extractMetadataFromHtml(html: string, finalUrl: string): LinkPreviewData {
  const parsedUrl = new URL(finalUrl);
  const domain = cleanDomain(parsedUrl.hostname);

  const metaByProp: Record<string, string[]> = {};
  const metaByName: Record<string, string[]> = {};
  const metaByItemprop: Record<string, string[]> = {};

  const metaRegex = /<meta\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRegex.exec(html)) !== null) {
    const attrs = parseAttributes(m[0]);
    const content = attrs.content?.trim();
    if (!content) continue;

    if (attrs.property) {
      const p = attrs.property.toLowerCase().trim();
      (metaByProp[p] ||= []).push(content);
    }
    if (attrs.name) {
      const n = attrs.name.toLowerCase().trim();
      (metaByName[n] ||= []).push(content);
    }
    if (attrs.itemprop) {
      const ip = attrs.itemprop.toLowerCase().trim();
      (metaByItemprop[ip] ||= []).push(content);
    }
  }

  // Extract <title>
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const htmlTitle = titleMatch ? titleMatch[1] : "";

  // Extract <link rel="...icon...">
  const iconCandidates: { href: string; priority: number }[] = [];
  const linkRegex = /<link\b[^>]*>/gi;
  let lm: RegExpExecArray | null;
  while ((lm = linkRegex.exec(html)) !== null) {
    const attrs = parseAttributes(lm[0]);
    const rel = (attrs.rel || "").toLowerCase();
    const href = attrs.href?.trim();
    if (!href || !rel.includes("icon")) continue;

    let priority = 10;
    if (rel.includes("apple-touch-icon")) priority = 1;
    else if (rel === "icon") priority = 2;
    else if (rel.includes("shortcut icon")) priority = 3;
    else if (rel.includes("mask-icon")) priority = 5;

    // Prefer larger declared sizes
    const sizeMatch = (attrs.sizes || "").match(/(\d+)x(\d+)/);
    if (sizeMatch) {
      const w = parseInt(sizeMatch[1], 10);
      if (w >= 120) priority -= 0.5;
    }
    iconCandidates.push({ href, priority });
  }
  iconCandidates.sort((a, b) => a.priority - b.priority);

  // Extract Schema.org JSON-LD
  const schema = extractSchemaOrg(html);

  const firstMeta = (...keys: string[]): string | null => {
    for (const k of keys) {
      const v = metaByProp[k]?.[0] || metaByName[k]?.[0];
      if (v && v.trim()) return v.trim();
    }
    return null;
  };

  // --- Title Priority: 1) og:title, 2) twitter:title, 3) HTML <title>, 4) Schema.org, 5) domain ---
  const rawTitle =
    firstMeta("og:title") ||
    firstMeta("twitter:title") ||
    htmlTitle ||
    schema.title ||
    metaByItemprop["name"]?.[0] ||
    domain;

  // --- Description Priority: 1) og:description, 2) twitter:description, 3) meta description, 4) Schema.org ---
  const rawDescription =
    firstMeta("og:description") ||
    firstMeta("twitter:description") ||
    firstMeta("description") ||
    schema.description ||
    metaByItemprop["description"]?.[0] ||
    "";

  // --- Website Name Priority: 1) og:site_name, 2) Schema publisher, 3) domain ---
  const rawSiteName =
    firstMeta("og:site_name") ||
    schema.siteName ||
    domain;

  // --- Resolve Favicon ---
  let favicon: string | null = null;
  for (const cand of iconCandidates) {
    const resolved = resolveSafePublicUrl(cand.href, finalUrl);
    if (resolved) {
      favicon = resolved;
      break;
    }
  }
  if (!favicon) {
    favicon = resolveSafePublicUrl("/favicon.ico", `${parsedUrl.protocol}//${parsedUrl.host}`);
  }

  // --- Image Priority: 1) og:image, 2) twitter:image, 3) Schema.org image, 4) favicon fallback ---
  const imageCandidateList: string[] = [
    ...(metaByProp["og:image:secure_url"] || []),
    ...(metaByProp["og:image:url"] || []),
    ...(metaByProp["og:image"] || []),
    ...(metaByName["og:image"] || []),
    ...(metaByName["twitter:image:src"] || []),
    ...(metaByProp["twitter:image:src"] || []),
    ...(metaByName["twitter:image"] || []),
    ...(metaByProp["twitter:image"] || []),
    ...schema.images,
    ...(metaByItemprop["image"] || []),
  ];

  let resolvedImage: string | null = null;
  let isFallbackIcon = false;
  for (const cand of imageCandidateList) {
    const safeImg = resolveSafePublicUrl(cand, finalUrl);
    if (safeImg) {
      resolvedImage = safeImg;
      break;
    }
  }

  if (!resolvedImage && favicon) {
    resolvedImage = favicon;
    isFallbackIcon = true;
  }

  return {
    url: finalUrl,
    title: cleanText(rawTitle, 180) || domain,
    description: cleanText(rawDescription, 300),
    image: resolvedImage,
    domain,
    site_name: cleanText(rawSiteName, 80) || domain,
    favicon,
    is_fallback_icon: isFallbackIcon,
  };
}

/* =========================================================
   4. Safe Streaming Fetch with Redirect Validation
   ========================================================= */

async function fetchWithSafeRedirects(
  initialUrl: URL,
  userAgent: string,
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<{ response: Response; finalUrl: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let currentUrl = initialUrl;

  try {
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const response = await fetch(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": userAgent,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
          "Cache-Control": "no-cache",
        },
      });

      if (
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308
      ) {
        const location = response.headers.get("location");
        try {
          await response.body?.cancel();
        } catch {}

        if (!location || hop === MAX_REDIRECT_HOPS) {
          return { response, finalUrl: currentUrl.toString() };
        }

        let nextRaw: string;
        try {
          nextRaw = new URL(location, currentUrl.toString()).toString();
        } catch {
          throw new Error("Invalid redirect location");
        }

        const validation = validatePublicHttpUrl(nextRaw);
        if (!validation.ok || !validation.url) {
          throw new Error(validation.error || "Redirect blocked");
        }

        currentUrl = validation.url;
        continue;
      }

      return { response, finalUrl: currentUrl.toString() };
    }

    throw new Error("Too many redirects");
  } finally {
    clearTimeout(timer);
  }
}

async function readHtmlWithCap(response: Response): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    return text.slice(0, MAX_HTML_BYTES);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let totalBytes = 0;
  let html = "";

  try {
    while (totalBytes < MAX_HTML_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      const remaining = MAX_HTML_BYTES - totalBytes;
      const chunk = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      totalBytes += chunk.byteLength;
      html += decoder.decode(chunk, { stream: true });

      // Stop reading early once </head> is complete and we have core OpenGraph/meta tags
      if (totalBytes >= EARLY_STOP_AFTER_HEAD_BYTES && /<\/head>/i.test(html)) {
        break;
      }
      if (
        /<\/head>/i.test(html) &&
        /og:image|twitter:image/i.test(html) &&
        /og:title|twitter:title|<title/i.test(html) &&
        totalBytes >= 32_768
      ) {
        break;
      }
    }
    html += decoder.decode();
  } finally {
    try {
      await reader.cancel();
    } catch {}
  }

  return html;
}

/* =========================================================
   5. Special High-Reliability Extractors (YouTube oEmbed)
   ========================================================= */

function extractYouTubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
  if (host === "youtu.be") {
    const id = url.pathname.split("/").filter(Boolean)[0];
    return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
  }
  if (host === "youtube.com" || host === "music.youtube.com") {
    const v = url.searchParams.get("v");
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    const parts = url.pathname.split("/").filter(Boolean);
    if (
      parts.length >= 2 &&
      (parts[0] === "shorts" || parts[0] === "embed" || parts[0] === "live" || parts[0] === "v")
    ) {
      if (/^[a-zA-Z0-9_-]{11}$/.test(parts[1])) return parts[1];
    }
  }
  return null;
}

async function fetchYouTubePreview(url: URL, videoId: string): Promise<LinkPreviewData | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const canonical = `https://www.youtube.com/watch?v=${videoId}`;
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonical)}&format=json`;
    const res = await fetch(oembedUrl, {
      signal: controller.signal,
      headers: { "User-Agent": BROWSER_UA, Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    const title = cleanText(data?.title, 180);
    const author = cleanText(data?.author_name, 100);
    const thumb =
      resolveSafePublicUrl(data?.thumbnail_url, canonical) ||
      `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

    return {
      url: url.toString(),
      title: title || "YouTube Video",
      description: author ? `${author} \u2022 Watch on YouTube` : "Watch on YouTube",
      image: thumb,
      domain: "youtube.com",
      site_name: "YouTube",
      favicon: "https://www.youtube.com/favicon.ico",
      is_fallback_icon: false,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* =========================================================
   6. In-Memory LRU Cache + Main Public Fetcher
   ========================================================= */

interface CacheEntry {
  data: LinkPreviewData;
  expiresAt: number;
}

const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_CACHE_ENTRIES = 200;
const memoryCache = new Map<string, CacheEntry>();

function getCached(key: string): LinkPreviewData | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  // Refresh LRU order
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  return entry.data;
}

function setCached(key: string, data: LinkPreviewData) {
  if (memoryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey) memoryCache.delete(oldestKey);
  }
  memoryCache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
}

function buildFallbackPreview(url: URL): LinkPreviewData {
  const domain = cleanDomain(url.hostname);
  const favicon = `${url.protocol}//${url.host}/favicon.ico`;
  return {
    url: url.toString(),
    title: domain,
    description: "",
    image: favicon,
    domain,
    site_name: domain,
    favicon,
    is_fallback_icon: true,
  };
}

export async function fetchLinkPreviewMetadata(rawUrl: string): Promise<{
  ok: boolean;
  status: number;
  data?: LinkPreviewData;
  error?: string;
  cached?: boolean;
}> {
  const validation = validatePublicHttpUrl(rawUrl);
  if (!validation.ok || !validation.url) {
    return { ok: false, status: 400, error: validation.error || "Invalid URL" };
  }

  const targetUrl = validation.url;
  const cacheKey = targetUrl.toString();

  const cached = getCached(cacheKey);
  if (cached) {
    return { ok: true, status: 200, data: cached, cached: true };
  }

  // Fast path: YouTube oEmbed (reliable, fast, real video thumbnail & title)
  const ytId = extractYouTubeVideoId(targetUrl);
  if (ytId) {
    const ytData = await fetchYouTubePreview(targetUrl, ytId);
    if (ytData) {
      setCached(cacheKey, ytData);
      return { ok: true, status: 200, data: ytData };
    }
  }

  const hostLower = targetUrl.hostname.toLowerCase();
  const primaryUA = CRAWLER_FIRST_HOSTS.has(hostLower) ? CRAWLER_UA : BROWSER_UA;
  const fallbackUA = primaryUA === CRAWLER_UA ? BROWSER_UA : CRAWLER_UA;

  const attemptFetch = async (ua: string): Promise<LinkPreviewData | null> => {
    const { response, finalUrl } = await fetchWithSafeRedirects(targetUrl, ua);

    // Non-OK status: bail so retry can try alternate UA
    if (!response.ok) {
      try {
        await response.body?.cancel();
      } catch {}
      return null;
    }

    const contentType = (response.headers.get("content-type") || "").toLowerCase();

    // Direct image link
    if (contentType.startsWith("image/")) {
      try {
        await response.body?.cancel();
      } catch {}
      const parsedFinal = new URL(finalUrl);
      const domain = cleanDomain(parsedFinal.hostname);
      return {
        url: finalUrl,
        title: parsedFinal.pathname.split("/").filter(Boolean).pop() || domain,
        description: "",
        image: finalUrl,
        domain,
        site_name: domain,
        favicon: `${parsedFinal.protocol}//${parsedFinal.host}/favicon.ico`,
        is_fallback_icon: false,
      };
    }

    // Non-HTML binary (PDF, video, zip, etc.) -> return clean link card without downloading body
    if (
      contentType &&
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml") &&
      !contentType.includes("text/plain")
    ) {
      try {
        await response.body?.cancel();
      } catch {}
      const parsedFinal = new URL(finalUrl);
      return buildFallbackPreview(parsedFinal);
    }

    const html = await readHtmlWithCap(response);
    return extractMetadataFromHtml(html, finalUrl);
  };

  let extracted: LinkPreviewData | null = null;
  try {
    extracted = await attemptFetch(primaryUA);
  } catch {
    extracted = null;
  }

  // If first fetch was blocked or yielded neither a real image nor a meaningful title/description, retry once with alternate UA
  const needsRetry =
    !extracted ||
    (extracted.is_fallback_icon &&
      !extracted.description &&
      extracted.title.toLowerCase() === extracted.domain.toLowerCase());

  if (needsRetry) {
    try {
      const retryExtracted = await attemptFetch(fallbackUA);
      if (retryExtracted) {
        if (
          !extracted ||
          (!retryExtracted.is_fallback_icon && extracted.is_fallback_icon) ||
          (retryExtracted.description && !extracted.description) ||
          (retryExtracted.title !== retryExtracted.domain &&
            extracted.title === extracted.domain)
        ) {
          extracted = retryExtracted;
        }
      }
    } catch {
      // Keep primary result or fallback
    }
  }

  const finalData = extracted || buildFallbackPreview(targetUrl);
  setCached(cacheKey, finalData);
  return { ok: true, status: 200, data: finalData };
}
