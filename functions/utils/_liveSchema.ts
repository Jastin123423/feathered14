// functions/utils/_liveSchema.ts
// Auto-initializes D1 tables for live streaming (streams, real active viewers,
// live comments, batched reactions, moderators, and WebRTC live signaling).
// Never logs media, SDP, or credentials.

export const LIVE_ADMIN_ROLES = new Set(["admin", "superadmin", "moderator", "owner"]);
export const ALLOWED_LIVE_EMOJIS = new Set(["❤️", "👍", "😂", "🔥", "👏"]);

let liveSchemaReady = false;

export async function ensureLiveSchema(db?: D1Database): Promise<boolean> {
  if (!db) return false;
  if (liveSchemaReady) return true;
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS live_streams (
          id TEXT PRIMARY KEY,
          host_id INTEGER NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'live',
          recording_url TEXT,
          peak_viewers INTEGER NOT NULL DEFAULT 0,
          likes_count INTEGER NOT NULL DEFAULT 0,
          started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          ended_at DATETIME,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`
      )
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS live_viewers (
          stream_id TEXT NOT NULL,
          user_id INTEGER NOT NULL,
          last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
          is_kicked INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (stream_id, user_id)
        )`
      )
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS live_comments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          stream_id TEXT NOT NULL,
          user_id INTEGER NOT NULL,
          text TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'comment',
          is_deleted INTEGER NOT NULL DEFAULT 0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`
      )
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS live_reactions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          stream_id TEXT NOT NULL,
          user_id INTEGER NOT NULL,
          emoji TEXT NOT NULL,
          count INTEGER NOT NULL DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`
      )
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS live_moderators (
          stream_id TEXT NOT NULL,
          user_id INTEGER NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (stream_id, user_id)
        )`
      )
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS live_signals (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          stream_id TEXT NOT NULL,
          from_user_id INTEGER NOT NULL,
          to_user_id INTEGER NOT NULL,
          type TEXT NOT NULL,
          payload TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`
      )
      .run();

    // Helpful indexes for fast real-time polling
    await Promise.all([
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_live_streams_status ON live_streams (status, started_at)`).run().catch(() => {}),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_live_streams_host_status ON live_streams (host_id, status)`).run().catch(() => {}),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_live_viewers_active ON live_viewers (stream_id, is_kicked, last_seen)`).run().catch(() => {}),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_live_comments_poll ON live_comments (stream_id, id)`).run().catch(() => {}),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_live_comments_stream_deleted ON live_comments (stream_id, is_deleted, id)`).run().catch(() => {}),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_live_reactions_poll ON live_reactions (stream_id, id)`).run().catch(() => {}),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_live_signals_poll ON live_signals (stream_id, to_user_id, id)`).run().catch(() => {}),
    ]);

    liveSchemaReady = true;
    return true;
  } catch {
    return false;
  }
}

export function buildLiveCors(
  request: Request,
  methods: string,
  allowWildcardForPublicRead = false
): Record<string, string> {
  const origin = request.headers.get("Origin") || "";
  const allowed = (() => {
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

  const allowOrigin = allowed
    ? origin
    : allowWildcardForPublicRead
      ? "*"
      : "https://featheredsocial.site";

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": "Content-Type, Authorization, x-user-id",
    Vary: "Origin",
  };
}

export const safeInt = (v: unknown, fb = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.floor(n) : fb;
};

export const safeStr = (v: unknown): string => (typeof v === "string" ? v : "");

export async function isBlockedBetween(
  db: D1Database,
  userA: number,
  userB: number
): Promise<boolean> {
  if (!userA || !userB) return false;
  try {
    const row = await db
      .prepare(
        `SELECT 1 FROM user_blocks
         WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)
         LIMIT 1`
      )
      .bind(userA, userB, userB, userA)
      .first();
    return Boolean(row);
  } catch {
    return false;
  }
}

export async function countActiveViewers(
  db: D1Database,
  streamId: string,
  hostId: number
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS c
       FROM live_viewers
       WHERE stream_id = ?
         AND is_kicked = 0
         AND user_id != ?
         AND last_seen >= datetime('now', '-20 seconds')`
    )
    .bind(streamId, hostId)
    .first<any>()
    .catch(() => null);
  return Math.max(0, safeInt(row?.c, 0));
}
