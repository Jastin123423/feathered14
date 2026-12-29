// functions/utils/_contentAnalytics.ts
// Unified engagement & audience analytics engine for:
//   - Image Posts & Video Posts (posts table -> also synced to post_analytics)
//   - Reels / Short Videos (reels table)
//   - Music / Songs (songs table)
//   - Stories (stories table)

export type AnalyticsEnv = { DB: D1Database };

export type ContentType = "post" | "reel" | "song" | "story";
export type EngagementEventType =
  | "view"
  | "play"
  | "complete"
  | "watch_time"
  | "image_open"
  | "click";

export interface CountryStat {
  code: string;
  views: number;
  pct: number;
}

export interface GenderStat {
  gender: string;
  views: number;
  pct: number;
}

export interface UnifiedContentAnalytics {
  content_type: ContentType;
  content_id: number;
  content_kind: string;
  total_views: number;
  unique_viewers: number;
  total_plays: number;
  total_completions: number;
  completion_rate: number;
  avg_watch_seconds: number;
  average_view_time: number;
  total_watch_seconds: number;
  total_image_opens: number;
  total_clicks: number;
  total_reactions: number;
  views_with_reactions: number;
  reaction_breakdown: Record<string, number>;
  total_comments: number;
  total_shares: number;
  total_engagements: number;
  total_interactions: number;
  engagement_rate: number;
  top_country: string | null;
  top_country_pct: number;
  male_pct: number;
  female_pct: number;
  other_pct: number;
  unknown_pct: number;
  countries: CountryStat[];
  genders: GenderStat[];
  updated_at: string;
}

export interface ContentMeta {
  ownerId: number;
  contentKind: string;
  liveCounterViews: number;
  liveShares: number;
  liveLikes: number;
}

const ALLOWED_EVENTS = new Set<EngagementEventType>([
  "view",
  "play",
  "complete",
  "watch_time",
  "image_open",
  "click",
]);

const toNum = (v: any, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const clampSeconds = (v: any): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(86400, Math.round(n * 100) / 100);
};

export function normalizeContentType(raw: any): ContentType | null {
  const s = String(raw || "").trim().toLowerCase();
  if (
    s === "post" ||
    s === "posts" ||
    s === "image" ||
    s === "image_post" ||
    s === "video_post"
  ) {
    return "post";
  }
  if (s === "reel" || s === "reels" || s === "video") return "reel";
  if (s === "song" || s === "songs" || s === "music" || s === "audio") return "song";
  if (s === "story" || s === "stories") return "story";
  return null;
}

export function normalizeEventType(raw: any): EngagementEventType | null {
  const s = String(raw || "").trim().toLowerCase() as EngagementEventType;
  return ALLOWED_EVENTS.has(s) ? s : null;
}

export function getCountryFromRequest(request: Request): string | null {
  const cc = (request.headers.get("cf-ipcountry") || "").toUpperCase().trim();
  if (!cc || cc === "XX" || cc === "T1" || cc.length !== 2) return null;
  return cc;
}

export async function getViewerDemographics(
  env: AnalyticsEnv,
  request: Request,
  viewerId: number
): Promise<{
  country_code: string | null;
  country_src: string | null;
  gender: string;
}> {
  let profileGender: string | null = null;
  let profileNat: string | null = null;

  if (viewerId > 0) {
    try {
      const row = await env.DB.prepare(
        `SELECT gender, nationality FROM users WHERE id = ? LIMIT 1`
      )
        .bind(viewerId)
        .first<{ gender: string | null; nationality: string | null }>();

      const g = (row?.gender || "").toLowerCase().trim();
      profileGender = g === "male" || g === "female" || g === "other" ? g : null;

      const nat = (row?.nationality || "").toUpperCase().trim();
      profileNat = /^[A-Z]{2}$/.test(nat) ? nat : null;
    } catch {
      // swallow
    }
  }

  const ipCountry = getCountryFromRequest(request);
  const country_code = profileNat || ipCountry || null;
  const country_src = profileNat ? "profile" : ipCountry ? "ip" : null;
  const gender = profileGender || "unknown";

  return { country_code, country_src, gender };
}

/* =========================================================
   Lazy idempotent schema initialization (runs once/isolate)
   ========================================================= */
let schemaInitPromise: Promise<void> | null = null;

export async function ensureAnalyticsTables(env: AnalyticsEnv): Promise<void> {
  if (!schemaInitPromise) {
    schemaInitPromise = (async () => {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS content_engagement_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          content_type TEXT NOT NULL,
          content_kind TEXT,
          content_id INTEGER NOT NULL,
          viewer_id INTEGER,
          event_type TEXT NOT NULL,
          watch_seconds REAL DEFAULT 0,
          duration_seconds REAL DEFAULT 0,
          completed INTEGER DEFAULT 0,
          country_code TEXT,
          country_src TEXT,
          gender TEXT DEFAULT 'unknown',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`
      ).run();

      await env.DB.prepare(
        `CREATE INDEX IF NOT EXISTS idx_cee_type_id_event
         ON content_engagement_events (content_type, content_id, event_type)`
      ).run();

      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS content_analytics (
          content_type TEXT NOT NULL,
          content_id INTEGER NOT NULL,
          content_kind TEXT,
          total_views INTEGER DEFAULT 0,
          unique_viewers INTEGER DEFAULT 0,
          total_plays INTEGER DEFAULT 0,
          total_completions INTEGER DEFAULT 0,
          completion_rate REAL DEFAULT 0,
          avg_watch_seconds REAL DEFAULT 0,
          total_watch_seconds REAL DEFAULT 0,
          total_image_opens INTEGER DEFAULT 0,
          total_clicks INTEGER DEFAULT 0,
          total_reactions INTEGER DEFAULT 0,
          total_comments INTEGER DEFAULT 0,
          total_shares INTEGER DEFAULT 0,
          total_engagements INTEGER DEFAULT 0,
          engagement_rate REAL DEFAULT 0,
          top_country TEXT,
          top_country_pct REAL DEFAULT 0,
          male_pct REAL DEFAULT 0,
          female_pct REAL DEFAULT 0,
          other_pct REAL DEFAULT 0,
          unknown_pct REAL DEFAULT 0,
          country_json TEXT,
          gender_json TEXT,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (content_type, content_id)
        )`
      ).run();

      // Safely extend existing post_analytics table without touching its FK or existing columns
      const alterColumns = [
        "ALTER TABLE post_analytics ADD COLUMN content_kind TEXT",
        "ALTER TABLE post_analytics ADD COLUMN unique_viewers INTEGER DEFAULT 0",
        "ALTER TABLE post_analytics ADD COLUMN total_plays INTEGER DEFAULT 0",
        "ALTER TABLE post_analytics ADD COLUMN total_completions INTEGER DEFAULT 0",
        "ALTER TABLE post_analytics ADD COLUMN completion_rate REAL DEFAULT 0",
        "ALTER TABLE post_analytics ADD COLUMN avg_watch_seconds REAL DEFAULT 0",
        "ALTER TABLE post_analytics ADD COLUMN total_watch_seconds REAL DEFAULT 0",
        "ALTER TABLE post_analytics ADD COLUMN total_image_opens INTEGER DEFAULT 0",
        "ALTER TABLE post_analytics ADD COLUMN total_clicks INTEGER DEFAULT 0",
        "ALTER TABLE post_analytics ADD COLUMN total_reactions INTEGER DEFAULT 0",
        "ALTER TABLE post_analytics ADD COLUMN total_comments INTEGER DEFAULT 0",
        "ALTER TABLE post_analytics ADD COLUMN total_shares INTEGER DEFAULT 0",
        "ALTER TABLE post_analytics ADD COLUMN total_engagements INTEGER DEFAULT 0",
        "ALTER TABLE post_analytics ADD COLUMN engagement_rate REAL DEFAULT 0",
      ];
      for (const sql of alterColumns) {
        try {
          await env.DB.prepare(sql).run();
        } catch {
          // Column already exists or table not yet created — ignore safely
        }
      }
    })().catch((err) => {
      schemaInitPromise = null;
      throw err;
    });
  }
  await schemaInitPromise;
}

/* =========================================================
   Detect content kind & verify content ownership
   ========================================================= */
export function detectPostContentKind(row: any): "image" | "video" | "text" {
  const mt = String(row?.media_type || "").toLowerCase();
  const mts = String(row?.media_types || "").toLowerCase();
  const murl = String(row?.media_url || "").toLowerCase();
  const murls = String(row?.media_urls || "").toLowerCase();

  const looksVideo = (s: string) =>
    s.includes("video") ||
    s.includes(".mp4") ||
    s.includes(".webm") ||
    s.includes(".mov") ||
    s.includes(".m4v") ||
    s.includes(".m3u8") ||
    s.includes("mode=video");

  if (looksVideo(mt) || looksVideo(mts) || looksVideo(murl) || looksVideo(murls)) {
    return "video";
  }

  const hasMediaUrl =
    (murl.trim().length > 0 && murl.trim() !== "null") ||
    (murls.trim().length > 2 && murls.trim() !== "[]" && murls.trim() !== "null");

  if (mt.includes("image") || mts.includes("image") || hasMediaUrl) {
    return "image";
  }
  return "text";
}

export async function resolveContentMeta(
  env: AnalyticsEnv,
  contentType: ContentType,
  contentId: number
): Promise<ContentMeta | null> {
  if (!contentId || contentId <= 0) return null;

  if (contentType === "post") {
    const row = await env.DB.prepare(
      `SELECT id, user_id, COALESCE(views, 0) AS views, COALESCE(shares, 0) AS shares,
              media_type, media_types, media_url, media_urls
       FROM posts
       WHERE id = ? AND COALESCE(is_deleted, 0) = 0
       LIMIT 1`
    )
      .bind(contentId)
      .first<any>();
    if (!row) return null;
    return {
      ownerId: toNum(row.user_id, 0),
      contentKind: detectPostContentKind(row),
      liveCounterViews: toNum(row.views, 0),
      liveShares: toNum(row.shares, 0),
      liveLikes: 0,
    };
  }

  if (contentType === "reel") {
    const row = await env.DB.prepare(
      `SELECT id, user_id, COALESCE(views, 0) AS views, COALESCE(shares, 0) AS shares
       FROM reels
       WHERE id = ?
       LIMIT 1`
    )
      .bind(contentId)
      .first<any>();
    if (!row) return null;
    return {
      ownerId: toNum(row.user_id, 0),
      contentKind: "video",
      liveCounterViews: toNum(row.views, 0),
      liveShares: toNum(row.shares, 0),
      liveLikes: 0,
    };
  }

  if (contentType === "song") {
    const row = await env.DB.prepare(
      `SELECT id, uploader_id, COALESCE(plays_count, 0) AS plays_count,
              COALESCE(likes_count, 0) AS likes_count
       FROM songs
       WHERE id = ?
       LIMIT 1`
    )
      .bind(contentId)
      .first<any>();
    if (!row) return null;
    return {
      ownerId: toNum(row.uploader_id, 0),
      contentKind: "music",
      liveCounterViews: toNum(row.plays_count, 0),
      liveShares: 0,
      liveLikes: toNum(row.likes_count, 0),
    };
  }

  if (contentType === "story") {
    const row = await env.DB.prepare(
      `SELECT id, user_id, type
       FROM stories
       WHERE id = ?
       LIMIT 1`
    )
      .bind(contentId)
      .first<any>();
    if (!row) return null;
    const rawType = String(row.type || "text").toLowerCase();
    const kind =
      rawType === "video"
        ? "story_video"
        : rawType === "image"
          ? "story_image"
          : "story_text";
    return {
      ownerId: toNum(row.user_id, 0),
      contentKind: kind,
      liveCounterViews: 0,
      liveShares: 0,
      liveLikes: 0,
    };
  }

  return null;
}

/* =========================================================
   Record a single engagement event (non-blocking with waitUntil)
   ========================================================= */
export interface RecordEngagementParams {
  contentType: ContentType;
  contentId: number;
  viewerId: number;
  eventType: EngagementEventType;
  watchSeconds?: number;
  durationSeconds?: number;
  completed?: boolean;
  ownerId?: number;
  contentKind?: string;
  /** When true and contentType === 'post' && eventType === 'view', also write to post_views & increment posts.views */
  syncLegacyPostView?: boolean;
}

export async function recordEngagementEvent(
  env: AnalyticsEnv,
  request: Request,
  params: RecordEngagementParams,
  ctx?: { waitUntil: (p: Promise<any>) => void }
): Promise<boolean> {
  const { contentType, contentId, viewerId, eventType } = params;
  if (!contentId || contentId <= 0) return false;
  if (!ALLOWED_EVENTS.has(eventType)) return false;

  let ownerId = params.ownerId;
  let contentKind = params.contentKind;

  if (ownerId === undefined || !contentKind) {
    const meta = await resolveContentMeta(env, contentType, contentId);
    if (!meta) return false;
    ownerId = meta.ownerId;
    contentKind = meta.contentKind;
  }

  // Skip self-views / self-engagements
  if (viewerId > 0 && ownerId > 0 && viewerId === ownerId) {
    return false;
  }

  const watchSeconds = clampSeconds(params.watchSeconds);
  const durationSeconds = clampSeconds(params.durationSeconds);
  const isCompleted =
    params.completed === true ||
    eventType === "complete" ||
    (durationSeconds > 0 && watchSeconds >= durationSeconds * 0.85)
      ? 1
      : 0;

  const doWork = (async () => {
    try {
      await ensureAnalyticsTables(env);
      const demo = await getViewerDemographics(env, request, viewerId);

      const statements: D1PreparedStatement[] = [
        env.DB.prepare(
          `INSERT INTO content_engagement_events
             (content_type, content_kind, content_id, viewer_id, event_type,
              watch_seconds, duration_seconds, completed,
              country_code, country_src, gender)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          contentType,
          contentKind || null,
          contentId,
          viewerId > 0 ? viewerId : null,
          eventType,
          watchSeconds,
          durationSeconds,
          isCompleted,
          demo.country_code,
          demo.country_src,
          demo.gender
        ),
      ];

      if (
        params.syncLegacyPostView &&
        contentType === "post" &&
        eventType === "view"
      ) {
        statements.push(
          env.DB.prepare(
            `INSERT INTO post_views
               (post_id, viewer_id, country_code, country_src, gender)
             VALUES (?, ?, ?, ?, ?)`
          ).bind(
            contentId,
            viewerId > 0 ? viewerId : null,
            demo.country_code,
            demo.country_src,
            demo.gender
          ),
          env.DB.prepare(
            `UPDATE posts SET views = COALESCE(views, 0) + 1 WHERE id = ?`
          ).bind(contentId)
        );
      }

      await env.DB.batch(statements);
    } catch {
      // Analytics must never crash content delivery
    }
  })();

  if (ctx) ctx.waitUntil(doWork);
  else await doWork;

  return true;
}

/* =========================================================
   Safe count helpers
   ========================================================= */
async function safeCount(
  env: AnalyticsEnv,
  sql: string,
  ...binds: any[]
): Promise<number> {
  try {
    const row = await env.DB.prepare(sql).bind(...binds).first<{ c: number }>();
    return toNum(row?.c, 0);
  } catch {
    return 0;
  }
}

async function safeReactionBreakdown(
  env: AnalyticsEnv,
  sql: string,
  ...binds: any[]
): Promise<{ total: number; breakdown: Record<string, number> }> {
  try {
    const rows = await env.DB.prepare(sql)
      .bind(...binds)
      .all<{ rtype: string; c: number }>();
    const breakdown: Record<string, number> = {};
    let total = 0;
    for (const r of rows.results || []) {
      const k = String(r.rtype || "like").toLowerCase().trim() || "like";
      const c = toNum(r.c, 0);
      if (c > 0) {
        breakdown[k] = (breakdown[k] || 0) + c;
        total += c;
      }
    }
    return { total, breakdown };
  } catch {
    return { total: 0, breakdown: {} };
  }
}

function buildDemographics(
  rows: Array<{ cc: string; g: string; c: number }>
): {
  total: number;
  top_country: string | null;
  top_country_pct: number;
  male_pct: number;
  female_pct: number;
  other_pct: number;
  unknown_pct: number;
  countries: CountryStat[];
  genders: GenderStat[];
} {
  const countryMap = new Map<string, number>();
  const genderMap = new Map<string, number>();
  let total = 0;

  for (const r of rows) {
    const c = toNum(r.c, 0);
    if (c <= 0) continue;
    total += c;
    const cc = String(r.cc || "XX").toUpperCase();
    const g = String(r.g || "unknown").toLowerCase();
    countryMap.set(cc, (countryMap.get(cc) || 0) + c);
    genderMap.set(g, (genderMap.get(g) || 0) + c);
  }

  const pct = (n: number) => (total > 0 ? Math.round((n / total) * 10000) / 100 : 0);

  const countries = [...countryMap.entries()]
    .map(([code, views]) => ({ code, views, pct: pct(views) }))
    .sort((a, b) => b.views - a.views);

  const genders = [...genderMap.entries()]
    .map(([gender, views]) => ({ gender, views, pct: pct(views) }))
    .sort((a, b) => b.views - a.views);

  const top = countries[0] || null;
  return {
    total,
    top_country: top?.code ?? null,
    top_country_pct: top?.pct ?? 0,
    male_pct: pct(genderMap.get("male") || 0),
    female_pct: pct(genderMap.get("female") || 0),
    other_pct: pct(genderMap.get("other") || 0),
    unknown_pct: pct(genderMap.get("unknown") || 0),
    countries,
    genders,
  };
}

/* =========================================================
   Compute & persist unified analytics for any content item
   ========================================================= */
export async function computeAndPersistContentAnalytics(
  env: AnalyticsEnv,
  contentType: ContentType,
  contentId: number,
  metaOverride?: ContentMeta
): Promise<UnifiedContentAnalytics | null> {
  await ensureAnalyticsTables(env);

  const meta = metaOverride || (await resolveContentMeta(env, contentType, contentId));
  if (!meta) return null;

  // 1) Aggregate unified engagement events
  const eventSummary = await env.DB.prepare(
    `SELECT
       SUM(CASE WHEN event_type = 'view' THEN 1 ELSE 0 END) AS views,
       SUM(CASE WHEN event_type = 'play' THEN 1 ELSE 0 END) AS plays,
       SUM(CASE WHEN event_type = 'complete' OR completed = 1 THEN 1 ELSE 0 END) AS completions,
       SUM(CASE WHEN event_type = 'image_open' THEN 1 ELSE 0 END) AS image_opens,
       SUM(CASE WHEN event_type = 'click' THEN 1 ELSE 0 END) AS clicks,
       COUNT(DISTINCT CASE WHEN viewer_id IS NOT NULL AND viewer_id > 0 THEN viewer_id END) AS unique_viewers,
       COALESCE(SUM(CASE WHEN watch_seconds > 0 THEN watch_seconds ELSE 0 END), 0) AS total_watch_seconds,
       SUM(CASE WHEN watch_seconds > 0 THEN 1 ELSE 0 END) AS watch_samples
     FROM content_engagement_events
     WHERE content_type = ? AND content_id = ?`
  )
    .bind(contentType, contentId)
    .first<any>();

  const evViews = toNum(eventSummary?.views, 0);
  const evPlays = toNum(eventSummary?.plays, 0);
  const totalCompletions = toNum(eventSummary?.completions, 0);
  const totalImageOpens = toNum(eventSummary?.image_opens, 0);
  const totalClicks = toNum(eventSummary?.clicks, 0);
  const evUniqueViewers = toNum(eventSummary?.unique_viewers, 0);
  const totalWatchSeconds =
    Math.round(toNum(eventSummary?.total_watch_seconds, 0) * 100) / 100;
  const watchSamples = toNum(eventSummary?.watch_samples, 0);

  // 2) Demographics & legacy view sources by contentType
  let demoRows: Array<{ cc: string; g: string; c: number }> = [];
  let totalViews = evViews;
  let uniqueViewers = evUniqueViewers;
  let totalPlays = evPlays;

  if (contentType === "post") {
    const pvRows = await env.DB.prepare(
      `SELECT COALESCE(country_code, 'XX') AS cc,
              COALESCE(gender, 'unknown') AS g,
              COUNT(*) AS c
       FROM post_views
       WHERE post_id = ?
       GROUP BY cc, g`
    )
      .bind(contentId)
      .all<{ cc: string; g: string; c: number }>()
      .catch(() => ({ results: [] }));

    const pvUnique = await safeCount(
      env,
      `SELECT COUNT(DISTINCT viewer_id) AS c FROM post_views
       WHERE post_id = ? AND viewer_id IS NOT NULL AND viewer_id > 0`,
      contentId
    );

    if ((pvRows.results || []).length > 0) {
      demoRows = pvRows.results || [];
      const pvTotal = demoRows.reduce((acc, r) => acc + toNum(r.c, 0), 0);
      totalViews = Math.max(pvTotal, meta.liveCounterViews, evViews);
      uniqueViewers = Math.max(pvUnique, evUniqueViewers);
    } else {
      const ceeRows = await env.DB.prepare(
        `SELECT COALESCE(country_code, 'XX') AS cc,
                COALESCE(gender, 'unknown') AS g,
                COUNT(*) AS c
         FROM content_engagement_events
         WHERE content_type = 'post' AND content_id = ? AND event_type IN ('view', 'play')
         GROUP BY cc, g`
      )
        .bind(contentId)
        .all<{ cc: string; g: string; c: number }>()
        .catch(() => ({ results: [] }));
      demoRows = ceeRows.results || [];
      totalViews = Math.max(evViews, meta.liveCounterViews);
    }
    if (meta.contentKind === "video") {
      totalPlays = Math.max(evPlays, totalCompletions);
    }
  } else if (contentType === "reel") {
    const ceeRows = await env.DB.prepare(
      `SELECT COALESCE(country_code, 'XX') AS cc,
              COALESCE(gender, 'unknown') AS g,
              COUNT(*) AS c
       FROM content_engagement_events
       WHERE content_type = 'reel' AND content_id = ? AND event_type IN ('view', 'play')
       GROUP BY cc, g`
    )
      .bind(contentId)
      .all<{ cc: string; g: string; c: number }>()
      .catch(() => ({ results: [] }));
    demoRows = ceeRows.results || [];
    totalViews = Math.max(evViews, evPlays, meta.liveCounterViews);
    totalPlays = Math.max(evPlays, totalViews);
  } else if (contentType === "song") {
    const ceeRows = await env.DB.prepare(
      `SELECT COALESCE(country_code, 'XX') AS cc,
              COALESCE(gender, 'unknown') AS g,
              COUNT(*) AS c
       FROM content_engagement_events
       WHERE content_type = 'song' AND content_id = ? AND event_type IN ('play', 'view')
       GROUP BY cc, g`
    )
      .bind(contentId)
      .all<{ cc: string; g: string; c: number }>()
      .catch(() => ({ results: [] }));
    demoRows = ceeRows.results || [];

    const legacyUnique = await safeCount(
      env,
      `SELECT COUNT(DISTINCT user_id) AS c FROM song_plays
       WHERE song_id = ? AND user_id IS NOT NULL AND user_id > 0`,
      contentId
    );
    const legacyPlays = await safeCount(
      env,
      `SELECT COUNT(*) AS c FROM song_plays WHERE song_id = ?`,
      contentId
    );
    totalPlays = Math.max(evPlays, legacyPlays, meta.liveCounterViews);
    totalViews = Math.max(evViews, totalPlays);
    uniqueViewers = Math.max(evUniqueViewers, legacyUnique);

    // If no engagement events recorded yet, fall back to song_plays joined with users for demographics
    if (demoRows.length === 0 && legacyPlays > 0) {
      const spDemo = await env.DB.prepare(
        `SELECT COALESCE(UPPER(NULLIF(TRIM(u.nationality), '')), 'XX') AS cc,
                COALESCE(LOWER(NULLIF(TRIM(u.gender), '')), 'unknown') AS g,
                COUNT(*) AS c
         FROM song_plays sp
         LEFT JOIN users u ON u.id = sp.user_id
         WHERE sp.song_id = ?
         GROUP BY cc, g`
      )
        .bind(contentId)
        .all<{ cc: string; g: string; c: number }>()
        .catch(() => ({ results: [] }));
      demoRows = spDemo.results || [];
    }
  } else if (contentType === "story") {
    const svTotal = await safeCount(
      env,
      `SELECT COUNT(*) AS c FROM story_views WHERE story_id = ?`,
      contentId
    );
    const svUnique = await safeCount(
      env,
      `SELECT COUNT(DISTINCT user_id) AS c FROM story_views WHERE story_id = ? AND user_id > 0`,
      contentId
    );
    const ceeRows = await env.DB.prepare(
      `SELECT COALESCE(country_code, 'XX') AS cc,
              COALESCE(gender, 'unknown') AS g,
              COUNT(*) AS c
       FROM content_engagement_events
       WHERE content_type = 'story' AND content_id = ? AND event_type IN ('view', 'play')
       GROUP BY cc, g`
    )
      .bind(contentId)
      .all<{ cc: string; g: string; c: number }>()
      .catch(() => ({ results: [] }));

    if ((ceeRows.results || []).length > 0) {
      demoRows = ceeRows.results || [];
    } else if (svTotal > 0) {
      const svDemo = await env.DB.prepare(
        `SELECT COALESCE(UPPER(NULLIF(TRIM(u.nationality), '')), 'XX') AS cc,
                COALESCE(LOWER(NULLIF(TRIM(u.gender), '')), 'unknown') AS g,
                COUNT(*) AS c
         FROM story_views sv
         LEFT JOIN users u ON u.id = sv.user_id
         WHERE sv.story_id = ?
         GROUP BY cc, g`
      )
        .bind(contentId)
        .all<{ cc: string; g: string; c: number }>()
        .catch(() => ({ results: [] }));
      demoRows = svDemo.results || [];
    }

    totalViews = Math.max(svTotal, evViews);
    uniqueViewers = Math.max(svUnique, evUniqueViewers);
  }

  // 3) Live social engagement totals from authoritative tables
  let totalReactions = 0;
  let reactionBreakdown: Record<string, number> = {};
  let totalComments = 0;
  let totalShares = 0;

  if (contentType === "post") {
    const [rx, cm, sh] = await Promise.all([
      safeReactionBreakdown(
        env,
        `SELECT COALESCE(type, 'like') AS rtype, COUNT(*) AS c
         FROM post_reactions WHERE post_id = ? GROUP BY rtype`,
        contentId
      ),
      safeCount(
        env,
        `SELECT COUNT(*) AS c FROM post_comments
         WHERE post_id = ? AND COALESCE(is_deleted, 0) = 0`,
        contentId
      ),
      safeCount(
        env,
        `SELECT COUNT(*) AS c FROM post_shares WHERE post_id = ?`,
        contentId
      ),
    ]);
    totalReactions = rx.total;
    reactionBreakdown = rx.breakdown;
    totalComments = cm;
    totalShares = Math.max(sh, meta.liveShares);
  } else if (contentType === "reel") {
    const [rx, cm, sh] = await Promise.all([
      safeReactionBreakdown(
        env,
        `SELECT COALESCE(type, 'like') AS rtype, COUNT(*) AS c
         FROM reel_reactions WHERE reel_id = ? GROUP BY rtype`,
        contentId
      ),
      safeCount(
        env,
        `SELECT COUNT(*) AS c FROM reel_comments WHERE reel_id = ?`,
        contentId
      ),
      safeCount(
        env,
        `SELECT COUNT(*) AS c FROM reel_shares WHERE reel_id = ?`,
        contentId
      ),
    ]);
    totalReactions = rx.total;
    reactionBreakdown = rx.breakdown;
    totalComments = cm;
    totalShares = Math.max(sh, meta.liveShares);
  } else if (contentType === "song") {
    const [rx, legacyLikes, cm, sh] = await Promise.all([
      safeReactionBreakdown(
        env,
        `SELECT COALESCE(type, 'like') AS rtype, COUNT(*) AS c
         FROM song_reactions WHERE song_id = ? GROUP BY rtype`,
        contentId
      ),
      safeCount(
        env,
        `SELECT COUNT(*) AS c FROM song_likes WHERE song_id = ?`,
        contentId
      ),
      safeCount(
        env,
        `SELECT COUNT(*) AS c FROM song_comments
         WHERE song_id = ? AND COALESCE(is_deleted, 0) = 0`,
        contentId
      ),
      safeCount(
        env,
        `SELECT COUNT(*) AS c FROM song_shares WHERE song_id = ?`,
        contentId
      ),
    ]);
    totalReactions = Math.max(rx.total, legacyLikes, meta.liveLikes);
    reactionBreakdown =
      rx.total > 0
        ? rx.breakdown
        : totalReactions > 0
          ? { like: totalReactions }
          : {};
    totalComments = cm;
    totalShares = sh;
  } else if (contentType === "story") {
    const [rx, cm, sh] = await Promise.all([
      safeReactionBreakdown(
        env,
        `SELECT COALESCE(reaction, 'like') AS rtype, COUNT(*) AS c
         FROM story_reactions WHERE story_id = ? GROUP BY rtype`,
        contentId
      ),
      safeCount(
        env,
        `SELECT COUNT(*) AS c FROM story_comments
         WHERE story_id = ? AND COALESCE(is_deleted, 0) = 0`,
        contentId
      ),
      safeCount(
        env,
        `SELECT COUNT(*) AS c FROM story_shares WHERE story_id = ?`,
        contentId
      ),
    ]);
    totalReactions = rx.total;
    reactionBreakdown = rx.breakdown;
    totalComments = cm;
    totalShares = sh;
  }

  // 4) Derived rates
  const demo = buildDemographics(demoRows);
  const avgWatchSeconds =
    watchSamples > 0
      ? Math.round((totalWatchSeconds / watchSamples) * 100) / 100
      : 0;

  const completionBase =
    contentType === "song"
      ? Math.max(totalPlays, totalViews)
      : Math.max(totalViews, totalPlays);
  const completionRate =
    completionBase > 0
      ? Math.min(100, Math.round((totalCompletions / completionBase) * 10000) / 100)
      : 0;

  const totalEngagements = totalReactions + totalComments + totalShares;
  const totalInteractions =
    totalEngagements + totalImageOpens + totalCompletions + totalClicks;
  const reachBase = Math.max(totalViews, totalPlays, uniqueViewers);
  const engagementRate =
    reachBase > 0
      ? Math.round((totalEngagements / reachBase) * 10000) / 100
      : 0;

  const nowIso = new Date().toISOString();

  const analytics: UnifiedContentAnalytics = {
    content_type: contentType,
    content_id: contentId,
    content_kind: meta.contentKind,
    total_views: totalViews,
    unique_viewers: uniqueViewers,
    total_plays: totalPlays,
    total_completions: totalCompletions,
    completion_rate: completionRate,
    avg_watch_seconds: avgWatchSeconds,
    average_view_time: avgWatchSeconds,
    total_watch_seconds: totalWatchSeconds,
    total_image_opens: totalImageOpens,
    total_clicks: totalClicks,
    total_reactions: totalReactions,
    views_with_reactions: totalReactions,
    reaction_breakdown: reactionBreakdown,
    total_comments: totalComments,
    total_shares: totalShares,
    total_engagements: totalEngagements,
    total_interactions: totalInteractions,
    engagement_rate: engagementRate,
    top_country: demo.top_country,
    top_country_pct: demo.top_country_pct,
    male_pct: demo.male_pct,
    female_pct: demo.female_pct,
    other_pct: demo.other_pct,
    unknown_pct: demo.unknown_pct,
    countries: demo.countries,
    genders: demo.genders,
    updated_at: nowIso,
  };

  // 5) Persist into unified content_analytics table
  const countryJson = JSON.stringify(analytics.countries);
  const genderJson = JSON.stringify(analytics.genders);

  await env.DB.prepare(
    `INSERT INTO content_analytics (
       content_type, content_id, content_kind,
       total_views, unique_viewers, total_plays, total_completions, completion_rate,
       avg_watch_seconds, total_watch_seconds, total_image_opens, total_clicks,
       total_reactions, total_comments, total_shares, total_engagements, engagement_rate,
       top_country, top_country_pct,
       male_pct, female_pct, other_pct, unknown_pct,
       country_json, gender_json, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(content_type, content_id) DO UPDATE SET
       content_kind        = excluded.content_kind,
       total_views         = excluded.total_views,
       unique_viewers      = excluded.unique_viewers,
       total_plays         = excluded.total_plays,
       total_completions   = excluded.total_completions,
       completion_rate     = excluded.completion_rate,
       avg_watch_seconds   = excluded.avg_watch_seconds,
       total_watch_seconds = excluded.total_watch_seconds,
       total_image_opens   = excluded.total_image_opens,
       total_clicks        = excluded.total_clicks,
       total_reactions     = excluded.total_reactions,
       total_comments      = excluded.total_comments,
       total_shares        = excluded.total_shares,
       total_engagements   = excluded.total_engagements,
       engagement_rate     = excluded.engagement_rate,
       top_country         = excluded.top_country,
       top_country_pct     = excluded.top_country_pct,
       male_pct            = excluded.male_pct,
       female_pct          = excluded.female_pct,
       other_pct           = excluded.other_pct,
       unknown_pct         = excluded.unknown_pct,
       country_json        = excluded.country_json,
       gender_json         = excluded.gender_json,
       updated_at          = CURRENT_TIMESTAMP`
  )
    .bind(
      contentType,
      contentId,
      analytics.content_kind,
      analytics.total_views,
      analytics.unique_viewers,
      analytics.total_plays,
      analytics.total_completions,
      analytics.completion_rate,
      analytics.avg_watch_seconds,
      analytics.total_watch_seconds,
      analytics.total_image_opens,
      analytics.total_clicks,
      analytics.total_reactions,
      analytics.total_comments,
      analytics.total_shares,
      analytics.total_engagements,
      analytics.engagement_rate,
      analytics.top_country,
      analytics.top_country_pct,
      analytics.male_pct,
      analytics.female_pct,
      analytics.other_pct,
      analytics.unknown_pct,
      countryJson,
      genderJson
    )
    .run();

  // 6) Keep existing post_analytics table in sync for posts (FK-safe: post_id exists in posts)
  if (contentType === "post") {
    try {
      await env.DB.prepare(
        `INSERT INTO post_analytics (
           post_id, total_views, top_country, top_country_pct,
           male_pct, female_pct, other_pct, unknown_pct,
           country_json, gender_json,
           content_kind, unique_viewers, total_plays, total_completions, completion_rate,
           avg_watch_seconds, total_watch_seconds, total_image_opens, total_clicks,
           total_reactions, total_comments, total_shares, total_engagements, engagement_rate,
           updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(post_id) DO UPDATE SET
           total_views         = excluded.total_views,
           top_country         = excluded.top_country,
           top_country_pct     = excluded.top_country_pct,
           male_pct            = excluded.male_pct,
           female_pct          = excluded.female_pct,
           other_pct           = excluded.other_pct,
           unknown_pct         = excluded.unknown_pct,
           country_json        = excluded.country_json,
           gender_json         = excluded.gender_json,
           content_kind        = excluded.content_kind,
           unique_viewers      = excluded.unique_viewers,
           total_plays         = excluded.total_plays,
           total_completions   = excluded.total_completions,
           completion_rate     = excluded.completion_rate,
           avg_watch_seconds   = excluded.avg_watch_seconds,
           total_watch_seconds = excluded.total_watch_seconds,
           total_image_opens   = excluded.total_image_opens,
           total_clicks        = excluded.total_clicks,
           total_reactions     = excluded.total_reactions,
           total_comments      = excluded.total_comments,
           total_shares        = excluded.total_shares,
           total_engagements   = excluded.total_engagements,
           engagement_rate     = excluded.engagement_rate,
           updated_at          = CURRENT_TIMESTAMP`
      )
        .bind(
          contentId,
          analytics.total_views,
          analytics.top_country,
          analytics.top_country_pct,
          analytics.male_pct,
          analytics.female_pct,
          analytics.other_pct,
          analytics.unknown_pct,
          countryJson,
          genderJson,
          analytics.content_kind,
          analytics.unique_viewers,
          analytics.total_plays,
          analytics.total_completions,
          analytics.completion_rate,
          analytics.avg_watch_seconds,
          analytics.total_watch_seconds,
          analytics.total_image_opens,
          analytics.total_clicks,
          analytics.total_reactions,
          analytics.total_comments,
          analytics.total_shares,
          analytics.total_engagements,
          analytics.engagement_rate
        )
        .run();
    } catch {
      // Fallback to original columns if post_analytics has not been altered yet
      try {
        await env.DB.prepare(
          `INSERT INTO post_analytics (
             post_id, total_views, top_country, top_country_pct,
             male_pct, female_pct, other_pct, unknown_pct,
             country_json, gender_json, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(post_id) DO UPDATE SET
             total_views     = excluded.total_views,
             top_country     = excluded.top_country,
             top_country_pct = excluded.top_country_pct,
             male_pct        = excluded.male_pct,
             female_pct      = excluded.female_pct,
             other_pct       = excluded.other_pct,
             unknown_pct     = excluded.unknown_pct,
             country_json    = excluded.country_json,
             gender_json     = excluded.gender_json,
             updated_at      = CURRENT_TIMESTAMP`
        )
          .bind(
            contentId,
            analytics.total_views,
            analytics.top_country,
            analytics.top_country_pct,
            analytics.male_pct,
            analytics.female_pct,
            analytics.other_pct,
            analytics.unknown_pct,
            countryJson,
            genderJson
          )
          .run();
      } catch {
        // swallow
      }
    }
  }

  return analytics;
}

/* =========================================================
   Creator-level engagement summary across all 4 media types
   ========================================================= */
export async function getCreatorEngagementSummary(
  env: AnalyticsEnv,
  userId: number
) {
  await ensureAnalyticsTables(env);

  // 1) Posts breakdown (image vs video vs text)
  const postRows = await env.DB.prepare(
    `SELECT id, COALESCE(views, 0) AS views, COALESCE(shares, 0) AS shares,
            media_type, media_types, media_url, media_urls
     FROM posts
     WHERE user_id = ? AND COALESCE(is_deleted, 0) = 0`
  )
    .bind(userId)
    .all<any>()
    .catch(() => ({ results: [] }));

  const imagePostIds: number[] = [];
  const videoPostIds: number[] = [];
  let imagePostViews = 0;
  let videoPostViews = 0;
  let imagePostShares = 0;
  let videoPostShares = 0;

  for (const p of postRows.results || []) {
    const kind = detectPostContentKind(p);
    const id = toNum(p.id, 0);
    if (!id) continue;
    if (kind === "video") {
      videoPostIds.push(id);
      videoPostViews += toNum(p.views, 0);
      videoPostShares += toNum(p.shares, 0);
    } else if (kind === "image") {
      imagePostIds.push(id);
      imagePostViews += toNum(p.views, 0);
      imagePostShares += toNum(p.shares, 0);
    }
  }

  const [
    postRxTotal,
    postCmTotal,
    reelStats,
    reelRxTotal,
    reelCmTotal,
    reelShTotal,
    songStats,
    songRxTotal,
    songCmTotal,
    songShTotal,
    storyCount,
    storyViewsTotal,
    storyRxTotal,
    storyCmTotal,
    storyShTotal,
    eventAggRows,
  ] = await Promise.all([
    safeCount(
      env,
      `SELECT COUNT(*) AS c FROM post_reactions pr
       INNER JOIN posts p ON p.id = pr.post_id
       WHERE p.user_id = ? AND COALESCE(p.is_deleted, 0) = 0`,
      userId
    ),
    safeCount(
      env,
      `SELECT COUNT(*) AS c FROM post_comments pc
       INNER JOIN posts p ON p.id = pc.post_id
       WHERE p.user_id = ? AND COALESCE(p.is_deleted, 0) = 0 AND COALESCE(pc.is_deleted, 0) = 0`,
      userId
    ),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(COALESCE(views,0)),0) AS views,
              COALESCE(SUM(COALESCE(shares,0)),0) AS shares
       FROM reels WHERE user_id = ?`
    )
      .bind(userId)
      .first<any>()
      .catch(() => null),
    safeCount(
      env,
      `SELECT COUNT(*) AS c FROM reel_reactions rr
       INNER JOIN reels r ON r.id = rr.reel_id WHERE r.user_id = ?`,
      userId
    ),
    safeCount(
      env,
      `SELECT COUNT(*) AS c FROM reel_comments rc
       INNER JOIN reels r ON r.id = rc.reel_id WHERE r.user_id = ?`,
      userId
    ),
    safeCount(
      env,
      `SELECT COUNT(*) AS c FROM reel_shares rs
       INNER JOIN reels r ON r.id = rs.reel_id WHERE r.user_id = ?`,
      userId
    ),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(COALESCE(plays_count,0)),0) AS plays,
              COALESCE(SUM(COALESCE(likes_count,0)),0) AS likes
       FROM songs WHERE uploader_id = ?`
    )
      .bind(userId)
      .first<any>()
      .catch(() => null),
    safeCount(
      env,
      `SELECT COUNT(*) AS c FROM song_reactions sr
       INNER JOIN songs s ON s.id = sr.song_id WHERE s.uploader_id = ?`,
      userId
    ),
    safeCount(
      env,
      `SELECT COUNT(*) AS c FROM song_comments sc
       INNER JOIN songs s ON s.id = sc.song_id
       WHERE s.uploader_id = ? AND COALESCE(sc.is_deleted, 0) = 0`,
      userId
    ),
    safeCount(
      env,
      `SELECT COUNT(*) AS c FROM song_shares ss
       INNER JOIN songs s ON s.id = ss.song_id WHERE s.uploader_id = ?`,
      userId
    ),
    safeCount(env, `SELECT COUNT(*) AS c FROM stories WHERE user_id = ?`, userId),
    safeCount(
      env,
      `SELECT COUNT(*) AS c FROM story_views sv
       INNER JOIN stories s ON s.id = sv.story_id WHERE s.user_id = ?`,
      userId
    ),
    safeCount(
      env,
      `SELECT COUNT(*) AS c FROM story_reactions sr
       INNER JOIN stories s ON s.id = sr.story_id WHERE s.user_id = ?`,
      userId
    ),
    safeCount(
      env,
      `SELECT COUNT(*) AS c FROM story_comments sc
       INNER JOIN stories s ON s.id = sc.story_id
       WHERE s.user_id = ? AND COALESCE(sc.is_deleted, 0) = 0`,
      userId
    ),
    safeCount(
      env,
      `SELECT COUNT(*) AS c FROM story_shares ss
       INNER JOIN stories s ON s.id = ss.story_id WHERE s.user_id = ?`,
      userId
    ),
    env.DB.prepare(
      `SELECT content_type, content_kind,
              SUM(CASE WHEN event_type = 'image_open' THEN 1 ELSE 0 END) AS image_opens,
              SUM(CASE WHEN event_type = 'complete' OR completed = 1 THEN 1 ELSE 0 END) AS completions,
              COALESCE(SUM(CASE WHEN watch_seconds > 0 THEN watch_seconds ELSE 0 END), 0) AS watch_seconds
       FROM content_engagement_events
       WHERE (content_type = 'post' AND content_id IN (SELECT id FROM posts WHERE user_id = ? AND COALESCE(is_deleted,0)=0))
          OR (content_type = 'reel' AND content_id IN (SELECT id FROM reels WHERE user_id = ?))
          OR (content_type = 'song' AND content_id IN (SELECT id FROM songs WHERE uploader_id = ?))
          OR (content_type = 'story' AND content_id IN (SELECT id FROM stories WHERE user_id = ?))
       GROUP BY content_type, content_kind`
    )
      .bind(userId, userId, userId, userId)
      .all<any>()
      .catch(() => ({ results: [] })),
  ]);

  let imageOpens = 0;
  let videoWatchSeconds = 0;
  let videoCompletions = 0;
  let musicWatchSeconds = 0;
  let musicCompletions = 0;
  let storyWatchSeconds = 0;
  let storyCompletions = 0;

  for (const row of eventAggRows.results || []) {
    const ct = String(row.content_type || "");
    const ck = String(row.content_kind || "");
    if (ct === "post" && ck === "image") {
      imageOpens += toNum(row.image_opens, 0);
    } else if (ct === "reel" || (ct === "post" && ck === "video")) {
      videoWatchSeconds += toNum(row.watch_seconds, 0);
      videoCompletions += toNum(row.completions, 0);
    } else if (ct === "song") {
      musicWatchSeconds += toNum(row.watch_seconds, 0);
      musicCompletions += toNum(row.completions, 0);
    } else if (ct === "story") {
      storyWatchSeconds += toNum(row.watch_seconds, 0);
      storyCompletions += toNum(row.completions, 0);
    }
  }

  const totalVideoViews = videoPostViews + toNum(reelStats?.views, 0);
  const totalVideoEngagements =
    reelRxTotal + reelCmTotal + Math.max(reelShTotal, toNum(reelStats?.shares, 0)) + videoPostShares;

  const totalMusicPlays = toNum(songStats?.plays, 0);
  const totalMusicReactions = Math.max(songRxTotal, toNum(songStats?.likes, 0));
  const totalMusicEngagements = totalMusicReactions + songCmTotal + songShTotal;

  const totalStoryEngagements = storyRxTotal + storyCmTotal + storyShTotal;

  const imagePostTotalEngagements = postRxTotal + postCmTotal + imagePostShares;

  const calcRate = (eng: number, reach: number) =>
    reach > 0 ? Math.round((eng / reach) * 10000) / 100 : 0;

  return {
    user_id: userId,
    image_posts: {
      count: imagePostIds.length,
      views: imagePostViews,
      image_opens: imageOpens,
      reactions: postRxTotal,
      comments: postCmTotal,
      shares: imagePostShares,
      engagements: imagePostTotalEngagements,
      engagement_rate: calcRate(imagePostTotalEngagements, imagePostViews),
    },
    videos: {
      count: videoPostIds.length + toNum(reelStats?.cnt, 0),
      video_posts_count: videoPostIds.length,
      reels_count: toNum(reelStats?.cnt, 0),
      views: totalVideoViews,
      completions: videoCompletions,
      watch_seconds: Math.round(videoWatchSeconds * 100) / 100,
      reactions: reelRxTotal,
      comments: reelCmTotal,
      shares: Math.max(reelShTotal, toNum(reelStats?.shares, 0)) + videoPostShares,
      engagements: totalVideoEngagements,
      engagement_rate: calcRate(totalVideoEngagements, totalVideoViews),
    },
    music: {
      count: toNum(songStats?.cnt, 0),
      plays: totalMusicPlays,
      completions: musicCompletions,
      listen_seconds: Math.round(musicWatchSeconds * 100) / 100,
      reactions: totalMusicReactions,
      comments: songCmTotal,
      shares: songShTotal,
      engagements: totalMusicEngagements,
      engagement_rate: calcRate(totalMusicEngagements, totalMusicPlays),
    },
    stories: {
      count: storyCount,
      views: storyViewsTotal,
      completions: storyCompletions,
      watch_seconds: Math.round(storyWatchSeconds * 100) / 100,
      reactions: storyRxTotal,
      comments: storyCmTotal,
      shares: storyShTotal,
      engagements: totalStoryEngagements,
      engagement_rate: calcRate(totalStoryEngagements, storyViewsTotal),
    },
  };
}

/* =========================================================
   Purge analytics rows when content is deleted
   ========================================================= */
export async function purgeContentAnalytics(
  env: AnalyticsEnv,
  contentType: ContentType,
  contentId: number
): Promise<void> {
  try {
    await ensureAnalyticsTables(env);
    await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM content_engagement_events WHERE content_type = ? AND content_id = ?`
      ).bind(contentType, contentId),
      env.DB.prepare(
        `DELETE FROM content_analytics WHERE content_type = ? AND content_id = ?`
      ).bind(contentType, contentId),
    ]);
  } catch {
    // swallow — purge must not break delete flow
  }
}
