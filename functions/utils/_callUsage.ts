// functions/utils/_callUsage.ts
// Lightweight, privacy-safe call connectivity & TURN cost logging helper.
// Never logs audio, video, SDP, IP addresses, or TURN credentials.

export const CALL_ADMIN_ROLES = new Set(["admin", "superadmin", "moderator", "owner"]);

let tableInitialized = false;

export async function ensureCallUsageTable(db?: D1Database): Promise<boolean> {
  if (!db) return false;
  if (tableInitialized) return true;
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS call_usage_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          call_id TEXT NOT NULL,
          user_id INTEGER NOT NULL,
          event TEXT NOT NULL,
          call_mode TEXT NOT NULL DEFAULT 'video',
          connection_type TEXT NOT NULL DEFAULT 'unknown',
          candidate_type TEXT NOT NULL DEFAULT 'unknown',
          protocol TEXT NOT NULL DEFAULT 'unknown',
          turn_fallback_used INTEGER NOT NULL DEFAULT 0,
          duration_sec INTEGER NOT NULL DEFAULT 0,
          bytes_sent INTEGER NOT NULL DEFAULT 0,
          bytes_received INTEGER NOT NULL DEFAULT 0,
          relay_bytes_sent INTEGER NOT NULL DEFAULT 0,
          relay_bytes_received INTEGER NOT NULL DEFAULT 0,
          ice_restarts INTEGER NOT NULL DEFAULT 0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`
      )
      .run();
    await db
      .prepare(
        `CREATE INDEX IF NOT EXISTS idx_call_usage_logs_call_id ON call_usage_logs (call_id)`
      )
      .run()
      .catch(() => {});
    await db
      .prepare(
        `CREATE INDEX IF NOT EXISTS idx_call_usage_logs_created_at ON call_usage_logs (created_at)`
      )
      .run()
      .catch(() => {});
    tableInitialized = true;
    return true;
  } catch {
    return false;
  }
}

export type CallUsageEntry = {
  call_id: string;
  user_id: number;
  event: "connected" | "path_changed" | "turn_requested" | "turn_reused" | "ended";
  call_mode?: "voice" | "video";
  connection_type?: "direct" | "relay" | "failed" | "unknown";
  candidate_type?: "host" | "srflx" | "prflx" | "relay" | "unknown";
  protocol?: "udp" | "tcp" | "tls" | "unknown";
  turn_fallback_used?: boolean;
  duration_sec?: number;
  bytes_sent?: number;
  bytes_received?: number;
  relay_bytes_sent?: number;
  relay_bytes_received?: number;
  ice_restarts?: number;
};

const clampInt = (v: unknown, max = 10_000_000_000): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.floor(n), max);
};

export async function recordCallUsage(
  db: D1Database | undefined,
  entry: CallUsageEntry
): Promise<void> {
  const safeEntry = {
    call_id: String(entry.call_id || "").slice(0, 128),
    user_id: clampInt(entry.user_id, 1_000_000_000),
    event: entry.event,
    call_mode: entry.call_mode === "voice" ? "voice" : "video",
    connection_type: entry.connection_type || "unknown",
    candidate_type: entry.candidate_type || "unknown",
    protocol: entry.protocol || "unknown",
    turn_fallback_used: entry.turn_fallback_used ? 1 : 0,
    duration_sec: clampInt(entry.duration_sec, 86_400 * 7),
    bytes_sent: clampInt(entry.bytes_sent),
    bytes_received: clampInt(entry.bytes_received),
    relay_bytes_sent: clampInt(entry.relay_bytes_sent),
    relay_bytes_received: clampInt(entry.relay_bytes_received),
    ice_restarts: clampInt(entry.ice_restarts, 50),
  };

  // Structured log visible in Cloudflare Pages real-time/Workers logs
  console.log(
    JSON.stringify({
      tag: "call_usage",
      ...safeEntry,
      ts: new Date().toISOString(),
    })
  );

  if (!db || !safeEntry.call_id || !safeEntry.user_id) return;

  const ready = await ensureCallUsageTable(db);
  if (!ready) return;

  await db
    .prepare(
      `INSERT INTO call_usage_logs (
        call_id, user_id, event, call_mode, connection_type, candidate_type,
        protocol, turn_fallback_used, duration_sec, bytes_sent, bytes_received,
        relay_bytes_sent, relay_bytes_received, ice_restarts
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      safeEntry.call_id,
      safeEntry.user_id,
      safeEntry.event,
      safeEntry.call_mode,
      safeEntry.connection_type,
      safeEntry.candidate_type,
      safeEntry.protocol,
      safeEntry.turn_fallback_used,
      safeEntry.duration_sec,
      safeEntry.bytes_sent,
      safeEntry.bytes_received,
      safeEntry.relay_bytes_sent,
      safeEntry.relay_bytes_received,
      safeEntry.ice_restarts
    )
    .run()
    .catch(() => {});
}

export function buildCallCors(
  request: Request,
  methods: string,
  allowWildcardForPublic = false
): Record<string, string> {
  const origin = request.headers.get("Origin") || "";
  const isAllowedOrigin = (() => {
    if (!origin) return false;
    try {
      const u = new URL(origin);
      const host = u.hostname.toLowerCase();
      if (host === "localhost" || host === "127.0.0.1") return true;
      if (host === "featheredsocial.site" || host.endsWith(".featheredsocial.site")) return true;
      if (host.endsWith(".pages.dev")) return true;
      if (host.endsWith(".run.app")) return true;
      if (u.protocol === "capacitor:") return true;
      return false;
    } catch {
      return false;
    }
  })();

  const allowOrigin = isAllowedOrigin
    ? origin
    : allowWildcardForPublic
      ? "*"
      : "https://featheredsocial.site";

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": "Content-Type, Authorization, x-user-id",
    Vary: "Origin",
  };
}
