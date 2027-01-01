// functions/api/live/[id].ts
// GET   /api/live/:id — stream details, real viewer count, follow/mod status
// PATCH /api/live/:id — host heartbeat or title update
// POST  /api/live/:id — host ends live stream & persists R2 recording URL
import type { PagesFunction } from "@cloudflare/workers-types";
import {
  buildLiveCors,
  countActiveViewers,
  ensureLiveSchema,
  isSafeHttpMediaUrl,
  safeInt,
  safeStr,
} from "../../utils/_liveSchema";

type Env = { DB: D1Database };

export const onRequest: PagesFunction<Env> = async (ctx) => {
  const isGet = ctx.request.method === "GET";
  const cors = buildLiveCors(ctx.request, "GET,PATCH,POST,DELETE,OPTIONS", isGet);
  const json = (data: any, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });

  if (ctx.request.method === "OPTIONS") return new Response("", { status: 204, headers: cors });
  if (!ctx.env.DB) return json({ ok: false, error: "DB binding missing" }, 500);

  const streamId = safeStr((ctx.params as any)?.id).trim().slice(0, 128);
  if (!streamId) return json({ ok: false, error: "Missing stream id" }, 400);

  const ready = await ensureLiveSchema(ctx.env.DB);
  if (!ready) return json({ ok: false, error: "Failed to initialize live storage" }, 500);

  const me = safeInt(ctx.request.headers.get("x-user-id"));

  const row = await ctx.env.DB.prepare(
    `SELECT
      ls.id, ls.host_id, ls.post_id, ls.title, ls.status, ls.thumbnail_url, ls.recording_url,
      ls.peak_viewers, ls.likes_count, ls.started_at, ls.ended_at, ls.updated_at,
      COALESCE(NULLIF(TRIM(u.name), ''), u.username, 'Creator') AS host_name,
      u.username AS host_username,
      u.profile_image_url AS host_avatar,
      COALESCE(u.is_verified, 0) AS host_verified
     FROM live_streams ls
     LEFT JOIN users u ON u.id = ls.host_id
     WHERE ls.id = ?
     LIMIT 1`
  )
    .bind(streamId)
    .first<any>()
    .catch(() => null);

  if (!row) return json({ ok: false, error: "Live stream not found" }, 404);
  const hostId = safeInt(row.host_id);

  if (ctx.request.method === "GET") {
    const viewerCount =
      row.status === "live" ? await countActiveViewers(ctx.env.DB, streamId, hostId) : 0;

    let isFollowing = false;
    let isMod = false;
    let isKicked = false;

    if (me > 0) {
      if (me !== hostId) {
        const followRow = await ctx.env.DB.prepare(
          `SELECT 1 FROM user_follows WHERE follower_id = ? AND following_id = ? LIMIT 1`
        )
          .bind(me, hostId)
          .first()
          .catch(() => null);
        isFollowing = Boolean(followRow);

        const modRow = await ctx.env.DB.prepare(
          `SELECT 1 FROM live_moderators WHERE stream_id = ? AND user_id = ? LIMIT 1`
        )
          .bind(streamId, me)
          .first()
          .catch(() => null);
        isMod = Boolean(modRow);

        const kickRow = await ctx.env.DB.prepare(
          `SELECT is_kicked FROM live_viewers WHERE stream_id = ? AND user_id = ? LIMIT 1`
        )
          .bind(streamId, me)
          .first<any>()
          .catch(() => null);
        isKicked = Boolean(kickRow?.is_kicked);
      }
    }

    const commentCountRow = await ctx.env.DB.prepare(
      `SELECT COUNT(*) AS c FROM live_comments WHERE stream_id = ? AND is_deleted = 0`
    )
      .bind(streamId)
      .first<any>()
      .catch(() => null);

    return json({
      ok: true,
      stream: {
        ...row,
        host_verified: Boolean(row.host_verified),
        viewer_count: viewerCount,
        comments_count: safeInt(commentCountRow?.c, 0),
        is_host: me > 0 && me === hostId,
        is_moderator: isMod || (me > 0 && me === hostId),
        is_following: isFollowing,
        is_kicked: isKicked,
      },
    });
  }

  // Mutations require host authentication
  if (!me) return json({ ok: false, error: "Authentication required" }, 401);
  if (me !== hostId) return json({ ok: false, error: "Only the broadcaster can modify this stream" }, 403);

  const body: any = await ctx.request.json().catch(() => ({}));

  const linkedPostId = safeInt(row.post_id, 0);

  if (ctx.request.method === "PATCH") {
    const nextTitle = typeof body?.title === "string" ? body.title.trim().slice(0, 120) : null;
    const nextThumb = isSafeHttpMediaUrl(body?.thumbnail_url);

    if (nextTitle !== null || nextThumb !== null) {
      await ctx.env.DB.prepare(
        `UPDATE live_streams
         SET title = COALESCE(?, title),
             thumbnail_url = COALESCE(?, thumbnail_url),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
        .bind(nextTitle, nextThumb, streamId)
        .run();

      if (linkedPostId > 0) {
        if (nextTitle !== null) {
          await ctx.env.DB.prepare(`UPDATE posts SET content = ? WHERE id = ? AND user_id = ?`)
            .bind(nextTitle || null, linkedPostId, hostId)
            .run()
            .catch(() => {});
        }
        if (nextThumb !== null && !row.recording_url) {
          const metaJson = JSON.stringify([
            { type: "live", thumb: nextThumb, live_stream_id: streamId },
          ]);
          await ctx.env.DB.prepare(
            `UPDATE posts SET media_url = ?, media_urls = ?, media_meta = ? WHERE id = ? AND user_id = ?`
          )
            .bind(nextThumb, JSON.stringify([nextThumb]), metaJson, linkedPostId, hostId)
            .run()
            .catch(() => {});
        }
      }

      return json({
        ok: true,
        ...(nextTitle !== null ? { title: nextTitle } : {}),
        ...(nextThumb !== null ? { thumbnail_url: nextThumb } : {}),
      });
    }

    await ctx.env.DB.prepare(
      `UPDATE live_streams SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`
    )
      .bind(streamId)
      .run();
    return json({ ok: true });
  }

  if (ctx.request.method === "POST") {
    const action = safeStr(body?.action).toLowerCase();
    const safeRecUrl = isSafeHttpMediaUrl(body?.recording_url);

    const syncRecordingToPost = async (recUrl: string) => {
      if (linkedPostId <= 0) return;
      const thumb =
        isSafeHttpMediaUrl(row.thumbnail_url) ||
        isSafeHttpMediaUrl(row.host_avatar) ||
        null;
      const metaJson = JSON.stringify([
        { type: "video", thumb, feed: recUrl, full: recUrl, live_stream_id: streamId },
      ]);
      await ctx.env.DB.prepare(
        `UPDATE posts
         SET media_url = ?, media_urls = ?, media_types = ?, media_meta = ?
         WHERE id = ? AND user_id = ?`
      )
        .bind(recUrl, JSON.stringify([recUrl]), JSON.stringify(["video/webm"]), metaJson, linkedPostId, hostId)
        .run()
        .catch(() => {});
    };

    if (action === "save_recording" && safeRecUrl) {
      await ctx.env.DB.prepare(
        `UPDATE live_streams SET recording_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
      )
        .bind(safeRecUrl, streamId)
        .run();
      await syncRecordingToPost(safeRecUrl);
      return json({ ok: true, recording_url: safeRecUrl, post_id: linkedPostId || null });
    }

    if (action === "end") {
      await ctx.env.DB.prepare(
        `UPDATE live_streams
         SET status = 'ended',
             ended_at = COALESCE(ended_at, CURRENT_TIMESTAMP),
             recording_url = COALESCE(?, recording_url),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
        .bind(safeRecUrl, streamId)
        .run();

      if (safeRecUrl) {
        await syncRecordingToPost(safeRecUrl);
      }

      // Remove transient WebRTC signaling payloads once the broadcast ends
      await ctx.env.DB.prepare(`DELETE FROM live_signals WHERE stream_id = ?`)
        .bind(streamId)
        .run()
        .catch(() => {});

      const commentsRow = await ctx.env.DB.prepare(
        `SELECT COUNT(*) AS c FROM live_comments WHERE stream_id = ? AND is_deleted = 0 AND kind = 'comment'`
      )
        .bind(streamId)
        .first<any>()
        .catch(() => null);

      const summary = await ctx.env.DB.prepare(
        `SELECT id, post_id, title, status, peak_viewers, likes_count, thumbnail_url, recording_url, started_at, ended_at
         FROM live_streams WHERE id = ? LIMIT 1`
      )
        .bind(streamId)
        .first<any>()
        .catch(() => null);

      return json({
        ok: true,
        stream: {
          ...(summary || row),
          comments_count: safeInt(commentsRow?.c, 0),
        },
      });
    }

    return json({ ok: false, error: "Unsupported action" }, 400);
  }

  if (ctx.request.method === "DELETE") {
    const stmts: D1PreparedStatement[] = [
      ctx.env.DB.prepare(`DELETE FROM live_signals WHERE stream_id = ?`).bind(streamId),
      ctx.env.DB.prepare(`DELETE FROM live_reactions WHERE stream_id = ?`).bind(streamId),
      ctx.env.DB.prepare(`DELETE FROM live_comments WHERE stream_id = ?`).bind(streamId),
      ctx.env.DB.prepare(`DELETE FROM live_moderators WHERE stream_id = ?`).bind(streamId),
      ctx.env.DB.prepare(`DELETE FROM live_viewers WHERE stream_id = ?`).bind(streamId),
      ctx.env.DB.prepare(`DELETE FROM live_streams WHERE id = ?`).bind(streamId),
    ];
    if (linkedPostId > 0) {
      stmts.push(
        ctx.env.DB.prepare(`UPDATE posts SET is_deleted = 1 WHERE id = ? AND user_id = ?`).bind(
          linkedPostId,
          hostId
        )
      );
    }
    await ctx.env.DB.batch(stmts);
    return json({ ok: true, deleted_id: streamId });
  }

  return json({ ok: false, error: "Method not allowed" }, 405);
};
