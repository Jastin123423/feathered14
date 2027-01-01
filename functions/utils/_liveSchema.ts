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
          post_id INTEGER,
          title TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'live',
          thumbnail_url TEXT,
          recording_url TEXT,
          peak_viewers INTEGER NOT NULL DEFAULT 0,
          likes_count INTEGER NOT NULL DEFAULT 0,
          started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          ended_at DATETIME,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`
      )
      .run();

    // Safe additive column upgrades for already-provisioned databases
    await db.prepare(`ALTER TABLE live_streams ADD COLUMN post_id INTEGER`).run().catch(() => {});
    await db.prepare(`ALTER TABLE live_streams ADD COLUMN thumbnail_url TEXT`).run().catch(() => {});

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
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_live_streams_post_id ON live_streams (post_id)`).run().catch(() => {}),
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

export function isSafeHttpMediaUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > 1024) return null;
  return /^https?:\/\//i.test(s) ? s : null;
}

/**
 * Enriches /api/feeds and /api/posts/by-user responses with live-stream metadata
 * (`type: "live"`, `live_status`, `viewer_count`, `thumbnail_url`, `recording_url`)
 * and optionally injects active live streams that don't yet have a linked post row.
 */
export async function attachLiveMetadataToItems(
  db: D1Database | undefined,
  items: any[],
  opts?: {
    includeActiveStreams?: boolean;
    hostUserId?: number;
    pinActiveOnTop?: boolean;
  }
): Promise<any[]> {
  if (!db || !Array.isArray(items)) return items;

  const includeActive = Boolean(opts?.includeActiveStreams);
  const hostUserId = safeInt(opts?.hostUserId, 0);
  const pinActiveOnTop = Boolean(opts?.pinActiveOnTop);

  // Collect candidate post IDs from items that are posts
  const postIds = Array.from(
    new Set(
      items
        .filter((it) => {
          const src = String(it?.source || it?.item_type || "post");
          return src === "post" || src === "live" || !it?.source;
        })
        .map((it) => safeInt(it?.post_id ?? it?.id, 0))
        .filter((id) => id > 0)
    )
  ).slice(0, 100);

  if (postIds.length === 0 && !includeActive) return items;

  try {
    // Auto-expire abandoned live streams (> 120s without host heartbeat)
    if (includeActive) {
      await db
        .prepare(
          `UPDATE live_streams
           SET status = 'ended', ended_at = COALESCE(ended_at, CURRENT_TIMESTAMP)
           WHERE status = 'live' AND updated_at < datetime('now', '-120 seconds')`
        )
        .run()
        .catch(() => {});
    }

    const byPostId = new Map<number, any>();
    const byStreamId = new Map<string, any>();

    if (postIds.length > 0) {
      const placeholders = postIds.map(() => "?").join(",");
      const linkedRes = await db
        .prepare(
          `SELECT
            ls.id, ls.host_id, ls.post_id, ls.title, ls.status,
            ls.thumbnail_url, ls.recording_url, ls.peak_viewers, ls.likes_count,
            ls.started_at, ls.ended_at, ls.updated_at,
            COALESCE(NULLIF(TRIM(u.name), ''), u.username, 'Creator') AS host_name,
            u.username AS host_username,
            u.profile_image_url AS host_avatar,
            COALESCE(u.is_verified, 0) AS host_verified,
            (
              SELECT COUNT(*)
              FROM live_viewers lv
              WHERE lv.stream_id = ls.id
                AND lv.is_kicked = 0
                AND lv.user_id != ls.host_id
                AND lv.last_seen >= datetime('now', '-20 seconds')
            ) AS viewer_count
           FROM live_streams ls
           LEFT JOIN users u ON u.id = ls.host_id
           WHERE ls.post_id IN (${placeholders})`
        )
        .bind(...postIds)
        .all<any>()
        .catch(() => ({ results: [] }));

      for (const row of linkedRes.results || []) {
        const pid = safeInt(row.post_id, 0);
        if (pid > 0) byPostId.set(pid, row);
        if (row.id) byStreamId.set(String(row.id), row);
      }
    }

    // Fetch active live broadcasts (for page 1 injection & profile top-pinning)
    const activeRows: any[] = [];
    if (includeActive) {
      const activeQuery = hostUserId > 0
        ? db
            .prepare(
              `SELECT
                ls.id, ls.host_id, ls.post_id, ls.title, ls.status,
                ls.thumbnail_url, ls.recording_url, ls.peak_viewers, ls.likes_count,
                ls.started_at, ls.ended_at, ls.updated_at,
                COALESCE(NULLIF(TRIM(u.name), ''), u.username, 'Creator') AS host_name,
                u.username AS host_username,
                u.profile_image_url AS host_avatar,
                COALESCE(u.is_verified, 0) AS host_verified,
                (
                  SELECT COUNT(*)
                  FROM live_viewers lv
                  WHERE lv.stream_id = ls.id
                    AND lv.is_kicked = 0
                    AND lv.user_id != ls.host_id
                    AND lv.last_seen >= datetime('now', '-20 seconds')
                ) AS viewer_count,
                CASE WHEN ls.post_id IS NOT NULL THEN
                  (SELECT COUNT(*) FROM post_comments pc WHERE pc.post_id = ls.post_id AND COALESCE(pc.is_deleted, 0) = 0)
                ELSE
                  (SELECT COUNT(*) FROM live_comments lc WHERE lc.stream_id = ls.id AND lc.is_deleted = 0)
                END AS comments_count,
                CASE WHEN ls.post_id IS NOT NULL THEN
                  (SELECT COUNT(*) FROM post_reactions pr WHERE pr.post_id = ls.post_id)
                ELSE ls.likes_count END AS reactions_count
               FROM live_streams ls
               LEFT JOIN users u ON u.id = ls.host_id
               WHERE ls.status = 'live' AND ls.host_id = ?
               ORDER BY ls.started_at DESC
               LIMIT 5`
            )
            .bind(hostUserId)
        : db
            .prepare(
              `SELECT
                ls.id, ls.host_id, ls.post_id, ls.title, ls.status,
                ls.thumbnail_url, ls.recording_url, ls.peak_viewers, ls.likes_count,
                ls.started_at, ls.ended_at, ls.updated_at,
                COALESCE(NULLIF(TRIM(u.name), ''), u.username, 'Creator') AS host_name,
                u.username AS host_username,
                u.profile_image_url AS host_avatar,
                COALESCE(u.is_verified, 0) AS host_verified,
                (
                  SELECT COUNT(*)
                  FROM live_viewers lv
                  WHERE lv.stream_id = ls.id
                    AND lv.is_kicked = 0
                    AND lv.user_id != ls.host_id
                    AND lv.last_seen >= datetime('now', '-20 seconds')
                ) AS viewer_count,
                CASE WHEN ls.post_id IS NOT NULL THEN
                  (SELECT COUNT(*) FROM post_comments pc WHERE pc.post_id = ls.post_id AND COALESCE(pc.is_deleted, 0) = 0)
                ELSE
                  (SELECT COUNT(*) FROM live_comments lc WHERE lc.stream_id = ls.id AND lc.is_deleted = 0)
                END AS comments_count,
                CASE WHEN ls.post_id IS NOT NULL THEN
                  (SELECT COUNT(*) FROM post_reactions pr WHERE pr.post_id = ls.post_id)
                ELSE ls.likes_count END AS reactions_count
               FROM live_streams ls
               LEFT JOIN users u ON u.id = ls.host_id
               WHERE ls.status = 'live'
               ORDER BY viewer_count DESC, ls.started_at DESC
               LIMIT 10`
            );

      const activeRes = await activeQuery.all<any>().catch(() => ({ results: [] }));
      for (const row of activeRes.results || []) {
        activeRows.push(row);
        const pid = safeInt(row.post_id, 0);
        if (pid > 0) byPostId.set(pid, row);
        if (row.id) byStreamId.set(String(row.id), row);
      }
    }

    const applyLiveFields = (item: any, liveRow: any) => {
      const isLive = String(liveRow.status || "") === "live";
      const recUrl = isSafeHttpMediaUrl(liveRow.recording_url);
      const thumbUrl =
        isSafeHttpMediaUrl(liveRow.thumbnail_url) ||
        isSafeHttpMediaUrl(item?.thumbnail_url) ||
        isSafeHttpMediaUrl(liveRow.host_avatar) ||
        isSafeHttpMediaUrl(item?.author?.profile_image_url) ||
        null;
      const viewerCount = isLive ? Math.max(0, safeInt(liveRow.viewer_count, 0)) : 0;

      const updated: any = {
        ...item,
        type: "live",
        post_type: "live",
        live_stream_id: String(liveRow.id),
        live_status: isLive ? "live" : "ended",
        is_live: isLive,
        is_live_replay: !isLive && Boolean(recUrl),
        viewer_count: viewerCount,
        peak_viewers: Math.max(0, safeInt(liveRow.peak_viewers, 0)),
        live_likes_count: Math.max(0, safeInt(liveRow.likes_count, 0)),
        thumbnail_url: thumbUrl,
        thumbnail: thumbUrl,
        thumb_url: thumbUrl,
        recording_url: recUrl,
        started_at: liveRow.started_at ?? item?.started_at ?? item?.created_at,
        ended_at: liveRow.ended_at ?? null,
      };

      if (recUrl) {
        updated.media_url = recUrl;
        updated.video_url = recUrl;
        updated.media_urls = [recUrl];
        updated.media_types = ["video/webm"];
        updated.media_meta = [
          {
            type: "video",
            thumb: thumbUrl,
            feed: recUrl,
            full: recUrl,
            live_stream_id: String(liveRow.id),
          },
        ];
      } else {
        // Keep video_url empty while live so inline player never attempts to stream a thumbnail image
        updated.media_type = "live";
        updated.media_url = thumbUrl;
        updated.video_url = null;
        updated.media_urls = thumbUrl ? [thumbUrl] : [];
        updated.media_types = thumbUrl ? ["image/jpeg"] : [];
        updated.media_meta = [
          {
            type: "live",
            thumb: thumbUrl,
            live_stream_id: String(liveRow.id),
          },
        ];
      }

      return updated;
    };

    const presentPostIds = new Set<number>();
    const presentStreamIds = new Set<string>();

    const enriched = items.map((item) => {
      const pid = safeInt(item?.post_id ?? item?.id, 0);
      const rawSid = item?.live_stream_id ? String(item.live_stream_id) : "";
      const liveRow = (pid > 0 && byPostId.get(pid)) || (rawSid && byStreamId.get(rawSid)) || null;
      if (pid > 0) presentPostIds.add(pid);
      if (liveRow?.id) presentStreamIds.add(String(liveRow.id));
      if (!liveRow) return item;
      return applyLiveFields(item, liveRow);
    });

    // Inject active streams that aren't already represented in this page
    const injected: any[] = [];
    if (includeActive && activeRows.length > 0) {
      for (const row of activeRows) {
        const sid = String(row.id);
        const pid = safeInt(row.post_id, 0);
        if (presentStreamIds.has(sid) || (pid > 0 && presentPostIds.has(pid))) continue;

        const hostVerified = Boolean(row.host_verified);
        const authorObj = {
          id: safeInt(row.host_id, 0),
          name: row.host_name || "Creator",
          username: row.host_username || "",
          avatar_url: row.host_avatar || "",
          profile_image_url: row.host_avatar || "",
          is_verified: hostVerified,
          verified: hostVerified,
          role: "user",
        };
        const thumbUrl =
          isSafeHttpMediaUrl(row.thumbnail_url) ||
          isSafeHttpMediaUrl(row.host_avatar) ||
          null;

        injected.push(
          applyLiveFields(
            {
              id: pid > 0 ? pid : sid,
              post_id: pid > 0 ? pid : undefined,
              user_id: safeInt(row.host_id, 0),
              owner_id: safeInt(row.host_id, 0),
              source: "post",
              item_type: "post",
              feed_key: pid > 0 ? `post:${pid}` : `live:${sid}`,
              content: safeStr(row.title) || "",
              description: safeStr(row.title) || "",
              visibility: "public",
              created_at: row.started_at || new Date().toISOString(),
              author: authorObj,
              user: authorObj,
              author_name: authorObj.name,
              author_username: authorObj.username,
              author_image: authorObj.profile_image_url,
              is_verified: hostVerified,
              verified: hostVerified,
              comments_count: safeInt(row.comments_count, 0),
              reactions_count: safeInt(row.reactions_count, 0),
              shares: 0,
              shares_count: 0,
              views: safeInt(row.viewer_count, 0),
              thumbnail_url: thumbUrl,
            },
            row
          )
        );
      }
    }

    const combined = [...injected, ...enriched];
    if (pinActiveOnTop) {
      combined.sort((a, b) => {
        const aLive = a?.is_live || a?.live_status === "live" ? 1 : 0;
        const bLive = b?.is_live || b?.live_status === "live" ? 1 : 0;
        if (aLive !== bLive) return bLive - aLive;
        return 0;
      });
    }
    return combined;
  } catch {
    return items;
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
