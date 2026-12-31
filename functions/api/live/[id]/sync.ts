// functions/api/live/[id]/sync.ts
// Single lightweight polling endpoint for real-time live viewer count, comments,
// batched reactions, deletions, moderation list, and WebRTC signaling.
// Replaces multiple separate polling loops to preserve battery & weak mobile data.
import type { PagesFunction } from "@cloudflare/workers-types";
import {
  buildLiveCors,
  countActiveViewers,
  ensureLiveSchema,
  safeInt,
  safeStr,
} from "../../../utils/_liveSchema";

type Env = { DB: D1Database };

export const onRequest: PagesFunction<Env> = async (ctx) => {
  const cors = buildLiveCors(ctx.request, "GET,OPTIONS", true);
  const json = (data: any, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });

  if (ctx.request.method === "OPTIONS") return new Response("", { status: 204, headers: cors });
  if (ctx.request.method !== "GET") return json({ ok: false, error: "Method not allowed" }, 405);
  if (!ctx.env.DB) return json({ ok: false, error: "DB binding missing" }, 500);

  const streamId = safeStr((ctx.params as any)?.id).trim().slice(0, 128);
  if (!streamId) return json({ ok: false, error: "Missing stream id" }, 400);

  const ready = await ensureLiveSchema(ctx.env.DB);
  if (!ready) return json({ ok: false, error: "Failed to initialize live storage" }, 500);

  const url = new URL(ctx.request.url);
  const me = safeInt(ctx.request.headers.get("x-user-id"));
  const afterCommentId = Math.max(0, safeInt(url.searchParams.get("afterCommentId"), 0));
  const afterReactionId = Math.max(0, safeInt(url.searchParams.get("afterReactionId"), 0));
  const afterSignalId = Math.max(0, safeInt(url.searchParams.get("afterSignalId"), 0));

  const stream = await ctx.env.DB.prepare(
    `SELECT id, host_id, title, status, peak_viewers, likes_count, recording_url, started_at, ended_at
     FROM live_streams WHERE id = ? LIMIT 1`
  )
    .bind(streamId)
    .first<any>()
    .catch(() => null);

  if (!stream) return json({ ok: false, error: "Live stream not found" }, 404);
  const hostId = safeInt(stream.host_id);
  const isHost = me > 0 && me === hostId;

  let isKicked = false;
  let isMod = isHost;

  if (me > 0 && stream.status === "live") {
    if (isHost) {
      await ctx.env.DB.prepare(
        `UPDATE live_streams SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`
      )
        .bind(streamId)
        .run()
        .catch(() => {});
    } else {
      const existingViewer = await ctx.env.DB.prepare(
        `SELECT is_kicked FROM live_viewers WHERE stream_id = ? AND user_id = ? LIMIT 1`
      )
        .bind(streamId, me)
        .first<any>()
        .catch(() => null);

      isKicked = Boolean(existingViewer?.is_kicked);

      if (!isKicked) {
        await ctx.env.DB.prepare(
          `INSERT INTO live_viewers (stream_id, user_id, last_seen, is_kicked)
           VALUES (?, ?, CURRENT_TIMESTAMP, 0)
           ON CONFLICT(stream_id, user_id) DO UPDATE SET last_seen = CURRENT_TIMESTAMP`
        )
          .bind(streamId, me)
          .run()
          .catch(() => {});
      }

      const modRow = await ctx.env.DB.prepare(
        `SELECT 1 FROM live_moderators WHERE stream_id = ? AND user_id = ? LIMIT 1`
      )
        .bind(streamId, me)
        .first()
        .catch(() => null);
      isMod = Boolean(modRow);
    }
  }

  const viewerCount =
    stream.status === "live" ? await countActiveViewers(ctx.env.DB, streamId, hostId) : 0;

  let peakViewers = safeInt(stream.peak_viewers, 0);
  if (isHost && viewerCount > peakViewers) {
    peakViewers = viewerCount;
    await ctx.env.DB.prepare(
      `UPDATE live_streams SET peak_viewers = ? WHERE id = ? AND peak_viewers < ?`
    )
      .bind(peakViewers, streamId, peakViewers)
      .run()
      .catch(() => {});
  }

  if (isKicked) {
    return json({
      ok: true,
      status: stream.status,
      kicked: true,
      viewer_count: viewerCount,
      comments: [],
      reactions: [],
      signals: [],
    });
  }

  // Initial load returns most recent 40 comments; incremental fetches return up to 40 newer rows
  const commentsRes = afterCommentId === 0
    ? await ctx.env.DB.prepare(
        `SELECT * FROM (
          SELECT
            lc.id, lc.stream_id, lc.user_id, lc.text, lc.kind, lc.created_at,
            COALESCE(NULLIF(TRIM(u.name), ''), u.username, 'User') AS user_name,
            u.username AS user_username,
            u.profile_image_url AS user_avatar,
            COALESCE(u.is_verified, 0) AS user_verified,
            CASE WHEN lc.user_id = ? THEN 1 ELSE 0 END AS is_host,
            CASE WHEN lm.user_id IS NOT NULL THEN 1 ELSE 0 END AS is_moderator
          FROM live_comments lc
          LEFT JOIN users u ON u.id = lc.user_id
          LEFT JOIN live_moderators lm ON lm.stream_id = lc.stream_id AND lm.user_id = lc.user_id
          WHERE lc.stream_id = ? AND lc.is_deleted = 0
          ORDER BY lc.id DESC
          LIMIT 40
        ) ORDER BY id ASC`
      )
        .bind(hostId, streamId)
        .all<any>()
        .catch(() => ({ results: [] }))
    : await ctx.env.DB.prepare(
        `SELECT
          lc.id, lc.stream_id, lc.user_id, lc.text, lc.kind, lc.created_at,
          COALESCE(NULLIF(TRIM(u.name), ''), u.username, 'User') AS user_name,
          u.username AS user_username,
          u.profile_image_url AS user_avatar,
          COALESCE(u.is_verified, 0) AS user_verified,
          CASE WHEN lc.user_id = ? THEN 1 ELSE 0 END AS is_host,
          CASE WHEN lm.user_id IS NOT NULL THEN 1 ELSE 0 END AS is_moderator
         FROM live_comments lc
         LEFT JOIN users u ON u.id = lc.user_id
         LEFT JOIN live_moderators lm ON lm.stream_id = lc.stream_id AND lm.user_id = lc.user_id
         WHERE lc.stream_id = ? AND lc.is_deleted = 0 AND lc.id > ?
         ORDER BY lc.id ASC
         LIMIT 40`
      )
        .bind(hostId, streamId, afterCommentId)
        .all<any>()
        .catch(() => ({ results: [] }));

  const deletedRes = await ctx.env.DB.prepare(
    `SELECT id FROM live_comments WHERE stream_id = ? AND is_deleted = 1 ORDER BY id DESC LIMIT 40`
  )
    .bind(streamId)
    .all<any>()
    .catch(() => ({ results: [] }));

  const reactionsRes = await ctx.env.DB.prepare(
    `SELECT id, user_id, emoji, count, created_at
     FROM live_reactions
     WHERE stream_id = ? AND id > ?
     ORDER BY id ASC
     LIMIT 40`
  )
    .bind(streamId, afterReactionId)
    .all<any>()
    .catch(() => ({ results: [] }));

  const reactionTotalsRes = await ctx.env.DB.prepare(
    `SELECT emoji, SUM(count) AS total
     FROM live_reactions
     WHERE stream_id = ?
     GROUP BY emoji`
  )
    .bind(streamId)
    .all<any>()
    .catch(() => ({ results: [] }));

  let signals: any[] = [];
  let signalCursor = afterSignalId;
  if (me > 0) {
    const signalsRes = await ctx.env.DB.prepare(
      `SELECT id, from_user_id, to_user_id, type, payload, created_at
       FROM live_signals
       WHERE stream_id = ? AND to_user_id = ? AND id > ?
       ORDER BY id ASC
       LIMIT 60`
    )
      .bind(streamId, me, afterSignalId)
      .all<any>()
      .catch(() => ({ results: [] }));

    signals = (signalsRes.results || []).map((r: any) => {
      let parsed: any = null;
      if (r.payload) {
        try {
          parsed = JSON.parse(r.payload);
        } catch {
          parsed = null;
        }
      }
      return { ...r, payload: parsed };
    });
    if (signals.length > 0) {
      signalCursor = safeInt(signals[signals.length - 1].id, afterSignalId);
    }
  }

  let activeViewers: any[] | undefined;
  if (isMod) {
    const viewersRes = await ctx.env.DB.prepare(
      `SELECT
        lv.user_id, lv.last_seen,
        COALESCE(NULLIF(TRIM(u.name), ''), u.username, 'Viewer') AS name,
        u.username,
        u.profile_image_url AS avatar,
        COALESCE(u.is_verified, 0) AS is_verified,
        CASE WHEN lm.user_id IS NOT NULL THEN 1 ELSE 0 END AS is_moderator
       FROM live_viewers lv
       LEFT JOIN users u ON u.id = lv.user_id
       LEFT JOIN live_moderators lm ON lm.stream_id = lv.stream_id AND lm.user_id = lv.user_id
       WHERE lv.stream_id = ?
         AND lv.is_kicked = 0
         AND lv.user_id != ?
         AND lv.last_seen >= datetime('now', '-25 seconds')
       ORDER BY lv.last_seen DESC
       LIMIT 30`
    )
      .bind(streamId, hostId)
      .all<any>()
      .catch(() => ({ results: [] }));
    activeViewers = (viewersRes.results || []).map((v: any) => ({
      ...v,
      is_verified: Boolean(v.is_verified),
      is_moderator: Boolean(v.is_moderator),
    }));
  }

  const comments = (commentsRes.results || []).map((c: any) => ({
    ...c,
    user_verified: Boolean(c.user_verified),
    is_host: Boolean(c.is_host),
    is_moderator: Boolean(c.is_moderator),
  }));
  const commentCursor = comments.length > 0
    ? safeInt(comments[comments.length - 1].id, afterCommentId)
    : afterCommentId;

  const reactions = reactionsRes.results || [];
  const reactionCursor = reactions.length > 0
    ? safeInt(reactions[reactions.length - 1].id, afterReactionId)
    : afterReactionId;

  const reactionTotals: Record<string, number> = {};
  for (const r of reactionTotalsRes.results || []) {
    reactionTotals[String(r.emoji)] = safeInt(r.total, 0);
  }

  return json({
    ok: true,
    status: stream.status,
    title: stream.title,
    recording_url: stream.recording_url,
    viewer_count: viewerCount,
    peak_viewers: peakViewers,
    likes_count: safeInt(stream.likes_count, 0),
    is_moderator: isMod,
    kicked: false,
    comments,
    comment_cursor: commentCursor,
    deleted_comment_ids: (deletedRes.results || []).map((r: any) => safeInt(r.id)).filter(Boolean),
    reactions,
    reaction_cursor: reactionCursor,
    reaction_totals: reactionTotals,
    signals,
    signal_cursor: signalCursor,
    ...(activeViewers ? { active_viewers: activeViewers } : {}),
  });
};
