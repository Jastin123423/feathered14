// functions/api/live/streams.ts
// GET  /api/live/streams — list currently active real live streams
// POST /api/live/streams — start a new live broadcast (authenticated)
import type { PagesFunction } from "@cloudflare/workers-types";
import {
  buildLiveCors,
  ensureLiveSchema,
  isSafeHttpMediaUrl,
  safeInt,
  safeStr,
} from "../../utils/_liveSchema";
import { withNewContentId } from "../../utils/ids";

type Env = { DB: D1Database };

const newStreamId = () =>
  `live_${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;

export const onRequest: PagesFunction<Env> = async (ctx) => {
  const isGet = ctx.request.method === "GET";
  const cors = buildLiveCors(ctx.request, "GET,POST,OPTIONS", isGet);
  const json = (data: any, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });

  if (ctx.request.method === "OPTIONS") return new Response("", { status: 204, headers: cors });
  if (!ctx.env.DB) return json({ ok: false, error: "DB binding missing" }, 500);

  const ready = await ensureLiveSchema(ctx.env.DB);
  if (!ready) return json({ ok: false, error: "Failed to initialize live storage" }, 500);

  if (ctx.request.method === "GET") {
    const url = new URL(ctx.request.url);
    const statusParam = safeStr(url.searchParams.get("status")).trim().toLowerCase();
    const wantEnded = statusParam === "ended";
    const hostFilter = safeInt(url.searchParams.get("host_id"), 0);
    const limit = Math.min(Math.max(safeInt(url.searchParams.get("limit"), 30), 1), 50);

    // Clean up abandoned live streams whose host stopped sending heartbeats for > 2 minutes
    await ctx.env.DB.prepare(
      `UPDATE live_streams
       SET status = 'ended', ended_at = COALESCE(ended_at, CURRENT_TIMESTAMP)
       WHERE status = 'live' AND updated_at < datetime('now', '-120 seconds')`
    )
      .run()
      .catch(() => {});

    const conditions = [wantEnded ? "ls.status = 'ended' AND ls.recording_url IS NOT NULL" : "ls.status = 'live'"];
    const bindings: any[] = [];
    if (hostFilter > 0) {
      conditions.push("ls.host_id = ?");
      bindings.push(hostFilter);
    }
    bindings.push(limit);

    const orderBy = wantEnded ? "ls.ended_at DESC, ls.started_at DESC" : "viewer_count DESC, ls.started_at DESC";

    const res = await ctx.env.DB.prepare(
      `SELECT
        ls.id,
        ls.host_id,
        ls.post_id,
        ls.title,
        ls.status,
        ls.thumbnail_url,
        ls.recording_url,
        ls.peak_viewers,
        ls.likes_count,
        ls.started_at,
        ls.ended_at,
        ls.updated_at,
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
      WHERE ${conditions.join(" AND ")}
      ORDER BY ${orderBy}
      LIMIT ?`
    )
      .bind(...bindings)
      .all<any>()
      .catch(() => ({ results: [] }));

    const streams = (res.results || []).map((row: any) => ({
      ...row,
      host_verified: Boolean(row.host_verified),
      thumbnail_url: isSafeHttpMediaUrl(row.thumbnail_url) || isSafeHttpMediaUrl(row.host_avatar) || null,
      viewer_count: wantEnded ? 0 : Math.max(0, safeInt(row.viewer_count, 0)),
    }));

    return json({ ok: true, streams });
  }

  if (ctx.request.method === "POST") {
    const me = safeInt(ctx.request.headers.get("x-user-id"));
    if (!me) return json({ ok: false, error: "Authentication required" }, 401);

    const userRow = await ctx.env.DB.prepare(
      `SELECT id, COALESCE(NULLIF(TRIM(name), ''), username, 'Creator') AS name,
              username, profile_image_url, COALESCE(is_verified, 0) AS is_verified
       FROM users WHERE id = ? LIMIT 1`
    )
      .bind(me)
      .first<any>()
      .catch(() => null);

    if (!userRow) return json({ ok: false, error: "User not found" }, 404);

    const body: any = await ctx.request.json().catch(() => ({}));
    const title = safeStr(body?.title).trim().slice(0, 120);
    const thumbnailUrl =
      isSafeHttpMediaUrl(body?.thumbnail_url) ||
      isSafeHttpMediaUrl(userRow.profile_image_url) ||
      null;

    // End any previous active live stream from this same host
    await ctx.env.DB.prepare(
      `UPDATE live_streams
       SET status = 'ended', ended_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE host_id = ? AND status = 'live'`
    )
      .bind(me)
      .run()
      .catch(() => {});

    const id = newStreamId();

    // Create a linked normal posts row so reactions, Discuss, and Share work natively
    // on the feed and profile cards with zero custom card logic.
    let postId: number | null = null;
    try {
      const mediaMetaJson = JSON.stringify([
        { type: "live", thumb: thumbnailUrl, live_stream_id: id },
      ]);
      const mediaUrlsJson = JSON.stringify(thumbnailUrl ? [thumbnailUrl] : []);
      const mediaTypesJson = JSON.stringify(thumbnailUrl ? ["image/jpeg"] : []);
      const { id: allocatedId } = await withNewContentId(async (pid) => {
        return await ctx.env.DB.prepare(
          `INSERT INTO posts
             (id, user_id, content, media_url, media_type, media_urls, media_types, media_meta, visibility)
           VALUES (?, ?, ?, ?, 'live', ?, ?, ?, 'public')`
        )
          .bind(pid, me, title || null, thumbnailUrl, mediaUrlsJson, mediaTypesJson, mediaMetaJson)
          .run();
      });
      postId = allocatedId;
    } catch {
      try {
        const { id: allocatedId } = await withNewContentId(async (pid) => {
          return await ctx.env.DB.prepare(
            `INSERT INTO posts (id, user_id, content, media_url, media_type)
             VALUES (?, ?, ?, ?, 'live')`
          )
            .bind(pid, me, title || null, thumbnailUrl)
            .run();
        });
        postId = allocatedId;
      } catch {
        postId = null;
      }
    }

    await ctx.env.DB.prepare(
      `INSERT INTO live_streams (id, host_id, post_id, title, status, thumbnail_url, peak_viewers, likes_count)
       VALUES (?, ?, ?, ?, 'live', ?, 0, 0)`
    )
      .bind(id, me, postId, title, thumbnailUrl)
      .run();

    const stream = {
      id,
      host_id: me,
      post_id: postId,
      title,
      status: "live",
      thumbnail_url: thumbnailUrl,
      recording_url: null,
      viewer_count: 0,
      peak_viewers: 0,
      likes_count: 0,
      host_name: userRow.name,
      host_username: userRow.username,
      host_avatar: userRow.profile_image_url,
      host_verified: Boolean(userRow.is_verified),
      started_at: new Date().toISOString(),
    };

    return json({ ok: true, stream }, 201);
  }

  return json({ ok: false, error: "Method not allowed" }, 405);
};
