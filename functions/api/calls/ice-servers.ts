// functions/api/calls/ice-servers.ts
// Direct-first ICE configuration endpoint:
// - Default / ?mode=stun: Returns STUN-only servers (zero TURN API calls, zero relay cost).
// - ?mode=turn: Authenticated endpoint that generates short-lived Cloudflare Realtime TURN
//   credentials ONLY when direct P2P fails, with credential caching & cost logging.
// Permanent secrets (CF_TURN_KEY_ID, CF_TURN_API_TOKEN) remain strictly server-side.
import type { PagesFunction } from "@cloudflare/workers-types";
import { buildCallCors, recordCallUsage } from "../../utils/_callUsage";

type Env = {
  DB?: D1Database;
  TURN_URL?: string;
  TURN_URLS?: string;
  TURN_USERNAME?: string;
  TURN_CREDENTIAL?: string;
  CF_TURN_KEY_ID?: string;
  CF_TURN_API_TOKEN?: string;
};

type CachedTurnEntry = {
  iceServers: RTCIceServer[];
  transports: { udp: boolean; tcp: boolean; tls: boolean };
  expiresAt: number;
  ttl: number;
};

// Short-lived in-memory isolate cache to avoid regenerating TURN credentials
// for the same call or repeated retries during a single call.
const turnCache = new Map<string, CachedTurnEntry>();
const MAX_CACHE_ENTRIES = 250;

// Short-lived credential TTL (30 minutes) balances session stability across
// network switches with rapid expiry of unused credentials.
const TURN_CREDENTIAL_TTL_SEC = 1800;
const CACHE_SAFETY_BUFFER_MS = 120_000;

const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
  { urls: ["stun:stun2.l.google.com:19302", "stun:stun3.l.google.com:19302"] },
  { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:443"] },
  { urls: "stun:global.stun.twilio.com:3478" },
];

const safeNum = (v: unknown, fb = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.floor(n) : fb;
};

const safeStr = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function pruneTurnCache(now: number) {
  if (turnCache.size < MAX_CACHE_ENTRIES) return;
  for (const [k, v] of turnCache.entries()) {
    if (v.expiresAt <= now) turnCache.delete(k);
  }
  if (turnCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = turnCache.keys().next().value;
    if (firstKey) turnCache.delete(firstKey);
  }
}

/**
 * Normalizes TURN URLs so WebRTC prefers lower-overhead transports first:
 * 1) UDP (3478, 443)  2) TCP (3478, 80)  3) TLS (turns:5349, turns:443)
 */
function normalizeTurnServers(rawList: any[]): {
  servers: RTCIceServer[];
  transports: { udp: boolean; tcp: boolean; tls: boolean };
} {
  let udp = false;
  let tcp = false;
  let tls = false;
  const servers: RTCIceServer[] = [];

  for (const item of rawList) {
    if (!item || !item.urls) continue;
    const rawUrls = (Array.isArray(item.urls) ? item.urls : [item.urls])
      .map((u: any) => String(u || "").trim())
      .filter(Boolean);

    const turnUrls = rawUrls.filter((u) => /^turns?:/i.test(u));
    if (turnUrls.length === 0) continue;

    const udpUrls = turnUrls.filter(
      (u) => /^turn:/i.test(u) && (!/transport=/i.test(u) || /transport=udp/i.test(u))
    );
    const tcpUrls = turnUrls.filter(
      (u) => /^turn:/i.test(u) && /transport=tcp/i.test(u)
    );
    const tlsUrls = turnUrls.filter((u) => /^turns:/i.test(u));

    if (udpUrls.length) udp = true;
    if (tcpUrls.length) tcp = true;
    if (tlsUrls.length) tls = true;

    const ordered = [...new Set([...udpUrls, ...tcpUrls, ...tlsUrls])];
    const entry: RTCIceServer = {
      urls: ordered.length === 1 ? ordered[0] : ordered,
    };
    if (item.username) entry.username = String(item.username);
    if (item.credential) entry.credential = String(item.credential);
    servers.push(entry);
  }

  return { servers, transports: { udp, tcp, tls } };
}

export const onRequest: PagesFunction<Env> = async (ctx) => {
  const url = new URL(ctx.request.url);
  const modeParam = safeStr(url.searchParams.get("mode")).toLowerCase();
  const wantsTurn = modeParam === "turn" || url.searchParams.get("turn") === "1";

  const cors = buildCallCors(ctx.request, "GET,OPTIONS", !wantsTurn);
  const json = (data: any, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: {
        ...cors,
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });

  if (ctx.request.method === "OPTIONS") {
    return new Response("", { status: 204, headers: cors });
  }
  if (ctx.request.method !== "GET") {
    return json({ error: "Method not allowed" }, 405);
  }

  // Stage 1: STUN-only path (direct P2P first, zero TURN credentials minted)
  if (!wantsTurn) {
    return json({
      ok: true,
      mode: "stun",
      iceServers: DEFAULT_STUN_SERVERS,
      has_turn: false,
      transports: { udp: false, tcp: false, tls: false },
      iceCandidatePoolSize: 2,
    });
  }

  // Stage 2: TURN fallback requires an authenticated caller
  const me = safeNum(ctx.request.headers.get("x-user-id"));
  if (!me) {
    return json({ error: "Authentication required for TURN credentials" }, 401);
  }

  const callId = safeStr(url.searchParams.get("call_id")).slice(0, 128);
  const callMode: "voice" | "video" =
    safeStr(url.searchParams.get("call_mode")) === "voice" ? "voice" : "video";

  // Verify the requester is actually a participant of an active call when call_id is given
  if (callId && ctx.env.DB) {
    const callRow = await ctx.env.DB.prepare(
      `SELECT caller_id, callee_id, status FROM calls WHERE id=? LIMIT 1`
    )
      .bind(callId)
      .first<any>()
      .catch(() => null);

    if (!callRow) {
      return json({ error: "Call not found" }, 404);
    }
    const caller = safeNum(callRow.caller_id);
    const callee = safeNum(callRow.callee_id);
    if (me !== caller && me !== callee) {
      return json({ error: "Forbidden" }, 403);
    }
    const status = safeStr(callRow.status);
    if (status === "ended" || status === "declined" || status === "missed") {
      return json({ error: "Call already ended", call_status: status }, 409);
    }
  }

  const now = Date.now();
  const cacheKey = callId ? `call:${callId}:${me}` : `user:${me}`;
  const cached = turnCache.get(cacheKey);
  if (cached && cached.expiresAt - CACHE_SAFETY_BUFFER_MS > now) {
    const logPromise = recordCallUsage(ctx.env.DB, {
      call_id: callId || `user-${me}`,
      user_id: me,
      event: "turn_reused",
      call_mode: callMode,
      connection_type: "unknown",
      turn_fallback_used: true,
    });
    if (typeof ctx.waitUntil === "function") ctx.waitUntil(logPromise);
    else await logPromise;

    return json({
      ok: true,
      mode: "turn",
      iceServers: [...DEFAULT_STUN_SERVERS, ...cached.iceServers],
      has_turn: true,
      cached: true,
      ttl: cached.ttl,
      expires_at: new Date(cached.expiresAt).toISOString(),
      transports: cached.transports,
      // Keep candidate pool small when TURN is enabled to minimize idle allocations
      iceCandidatePoolSize: 2,
    });
  }

  let turnServers: RTCIceServer[] = [];
  let transports = { udp: false, tcp: false, tls: false };
  let provider = "none";

  // 1) Cloudflare Realtime TURN (uses server-side CF_TURN_KEY_ID & CF_TURN_API_TOKEN)
  const cfKeyId = safeStr(ctx.env?.CF_TURN_KEY_ID);
  const cfToken = safeStr(ctx.env?.CF_TURN_API_TOKEN);
  if (cfKeyId && cfToken) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const resp = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(cfKeyId)}/credentials/generate-ice-servers`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cfToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ ttl: TURN_CREDENTIAL_TTL_SEC }),
          signal: controller.signal,
        }
      );

      if (resp.ok) {
        const data: any = await resp.json().catch(() => null);
        const rawList = Array.isArray(data?.iceServers)
          ? data.iceServers
          : data?.iceServers
            ? [data.iceServers]
            : [];
        const normalized = normalizeTurnServers(rawList);
        if (normalized.servers.length > 0) {
          turnServers = normalized.servers;
          transports = normalized.transports;
          provider = "cloudflare";
        }
      } else {
        console.log(
          JSON.stringify({
            tag: "turn_error",
            provider: "cloudflare",
            status: resp.status,
            call_id: callId || null,
            user_id: me,
          })
        );
      }
    } catch {
      console.log(
        JSON.stringify({
          tag: "turn_error",
          provider: "cloudflare",
          status: "network_or_timeout",
          call_id: callId || null,
          user_id: me,
        })
      );
    } finally {
      clearTimeout(timer);
    }
  }

  // 2) Optional static TURN fallback only if Cloudflare TURN returned nothing
  if (turnServers.length === 0) {
    const rawTurnUrls = safeStr(ctx.env?.TURN_URLS || ctx.env?.TURN_URL);
    const turnUser = safeStr(ctx.env?.TURN_USERNAME);
    const turnCred = safeStr(ctx.env?.TURN_CREDENTIAL);
    if (rawTurnUrls && turnUser && turnCred) {
      const urls = rawTurnUrls
        .split(",")
        .map((u) => u.trim())
        .filter((u) => /^turns?:/i.test(u));
      if (urls.length > 0) {
        const normalized = normalizeTurnServers([
          { urls, username: turnUser, credential: turnCred },
        ]);
        if (normalized.servers.length > 0) {
          turnServers = normalized.servers;
          transports = normalized.transports;
          provider = "static";
        }
      }
    }
  }

  if (turnServers.length === 0) {
    return json({
      ok: true,
      mode: "stun",
      iceServers: DEFAULT_STUN_SERVERS,
      has_turn: false,
      transports: { udp: false, tcp: false, tls: false },
      iceCandidatePoolSize: 2,
      turn_unavailable: true,
    });
  }

  const expiresAt = now + TURN_CREDENTIAL_TTL_SEC * 1000;
  pruneTurnCache(now);
  turnCache.set(cacheKey, {
    iceServers: turnServers,
    transports,
    expiresAt,
    ttl: TURN_CREDENTIAL_TTL_SEC,
  });

  // Never log username, credential, CF_TURN_KEY_ID, or CF_TURN_API_TOKEN
  console.log(
    JSON.stringify({
      tag: "turn_credentials_issued",
      provider,
      call_id: callId || null,
      user_id: me,
      ttl: TURN_CREDENTIAL_TTL_SEC,
      transports,
      ts: new Date().toISOString(),
    })
  );

  const logPromise = recordCallUsage(ctx.env.DB, {
    call_id: callId || `user-${me}`,
    user_id: me,
    event: "turn_requested",
    call_mode: callMode,
    connection_type: "unknown",
    turn_fallback_used: true,
  });
  if (typeof ctx.waitUntil === "function") ctx.waitUntil(logPromise);
  else await logPromise;

  return json({
    ok: true,
    mode: "turn",
    iceServers: [...DEFAULT_STUN_SERVERS, ...turnServers],
    has_turn: true,
    cached: false,
    ttl: TURN_CREDENTIAL_TTL_SEC,
    expires_at: new Date(expiresAt).toISOString(),
    transports,
    iceCandidatePoolSize: 2,
  });
};
