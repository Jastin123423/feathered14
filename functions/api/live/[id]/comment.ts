// functions/api/live/[id]/comment.ts
// POST   /api/live/:id/comment — send a live comment or follow notice (rate-limited)
// DELETE /api/live/:id/comment?comment_id=X — host, moderator, or author deletes comment
import type { PagesFunction } from "@cloudflare/workers-types";
import {
  buildLiveCors,
  ensureLiveSchema,
  isBlockedBetween,
  safeInt,
  safeStr,
} from "../../../utils/_liveSchema";

type Env = { DB: D1Database };

export const onRequest: PagesFunction<Env> = async (ctx) => {
  const cors = buildLiveCors(ctx.request, "POST,DELETE,OPTIONS", false);
  const json = (data: any, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });

  if (ctx.request.method === "OPTIONS") return new Response("", { status: 204, headers: cors });
  if (!ctx.env.DB) return json({ ok: false, error: "DB binding missing" }, 500);

  const me = safeInt(ctx.request.headers.get("x-user-id"));
  if (!me) return json({ ok: false, error: "Authentication required" }, 401);

  const streamId = safeStr((ctx.params as any)?.id).trim().slice(0, 128);
  if (!streamId) return json({ ok: false, error: "Missing stream id" }, 400);

  const ready = await ensureLiveSchema(ctx.env.DB);
  if (!ready) return json({ ok: false, error: "Failed to initialize live storage" }, 500);

  const stream = await ctx.env.DB.prepare(
    `SELECT host_id, status FROM live_streams WHERE id = ? LIMIT 1`
  )
    .bind(streamId)
    .first<any>()
    .catch(() => null);

  if (!stream) return json({ ok: false, error: "Live stream not found" }, 404);
  const hostId = safeInt(stream.host_id);
  const isHost = me === hostId;

  if (ctx.request.method === "POST") {
    if (stream.status !== "live") {
      return json({ ok: false, error: "This live stream has ended" }, 409);
    }

    if (!isHost) {
      const kickRow = await ctx.env.DB.prepare(
        `SELECT is_kicked FROM live_viewers WHERE stream_id = ? AND user_id = ? LIMIT 1`
      )
        .bind(streamId, me)
        .first<any>()
        .catch(() => null);
      if (kickRow?.is_kicked) {
        return json({ ok: false, error: "You have been removed from this live stream" }, 403);
      }
      if (await isBlockedBetween(ctx.env.DB, hostId, me)) {
        return json({ ok: false, error: "Cannot comment on this stream" }, 403);
      }
    }

    const body: any = await ctx.request.json().catch(() => ({}));
    const rawKind = safeStr(body?.kind).toLowerCase();
    const kind = rawKind === "follow" ? "follow" : "comment";
    const text =
      kind === "follow"
        ? "followed the host"
        : safeStr(body?.text).replace(/\s+/g, " ").trim().slice(0, 280);

    if (!text) return json({ ok: false, error: "Comment cannot be empty" }, 400);

    // Lightweight rate limit: prevent rapid spam floods
    if (kind === "comment" && !isHost) {
      const recent = await ctx.env.DB.prepare(
        `SELECT created_at FROM live_comments
         WHERE stream_id = ? AND user_id = ? AND kind = 'comment'
         ORDER BY id DESC LIMIT 1`
      )
        .bind(streamId, me)
        .first<any>()
        .catch(() => null);

      if (recent?.created_at) {
        const rawTs = String(recent.created_at).replace(" ", "T");
        const prevMs = new Date(rawTs.endsWith("Z") ? rawTs : `${rawTs}Z`).getTime();
        if (Number.isFinite(prevMs) && Date.now() - prevMs < 700) {
          return json({ ok: false, error: "Slow down a moment before commenting again" }, 429);
        }
      }
    }

    // Deduplicate follow notice per user per stream
    if (kind === "follow") {
      const dup = await ctx.env.DB.prepare(
        `SELECT id FROM live_comments WHERE stream_id = ? AND user_id = ? AND kind = 'follow' LIMIT 1`
      )
        .bind(streamId, me)
        .first<any>()
        .catch(() => null);
      if (dup?.id) return json({ ok: true, duplicate: true });
    }

    const inserted = await ctx.env.DB.prepare(
      `INSERT INTO live_comments (stream_id, user_id, text, kind) VALUES (?, ?, ?, ?)`
    )
      .bind(streamId, me, text, kind)
      .run();

    const userRow = await ctx.env.DB.prepare(
      `SELECT COALESCE(NULLIF(TRIM(name), ''), username, 'User') AS user_name,
              username AS user_username,
              profile_image_url AS user_avatar,
              COALESCE(is_verified, 0) AS user_verified
       FROM users WHERE id = ? LIMIT 1`
    )
      .bind(me)
      .first<any>()
      .catch(() => null);

    const modRow = !isHost
      ? await ctx.env.DB.prepare(
          `SELECT 1 FROM live_moderators WHERE stream_id = ? AND user_id = ? LIMIT 1`
        )
          .bind(streamId, me)
          .first()
          .catch(() => null)
      : true;

    const commentId = safeInt((inserted as any)?.meta?.last_row_id, 0);

    return json(
      {
        ok: true,
        comment: {
          id: commentId,
          stream_id: streamId,
          user_id: me,
          text,
          kind,
          user_name: userRow?.user_name || "User",
          user_username: userRow?.user_username || "",
          user_avatar: userRow?.user_avatar || null,
          user_verified: Boolean(userRow?.user_verified),
          is_host: isHost,
          is_moderator: Boolean(modRow) || isHost,
          created_at: new Date().toISOString(),
        },
      },
      201
    );
  }

  if (ctx.request.method === "DELETE") {
    const url = new URL(ctx.request.url);
    const commentId = safeInt(
      url.searchParams.get("comment_id") ?? url.searchParams.get("commentId"),
      0
    );
    if (!commentId) return json({ ok: false, error: "Missing comment_id" }, 400);

    const commentRow = await ctx.env.DB.prepare(
      `SELECT user_id FROM live_comments WHERE id = ? AND stream_id = ? LIMIT 1`
    )
      .bind(commentId, streamId)
      .first<any>()
      .catch(() => null);

    if (!commentRow) return json({ ok: false, error: "Comment not found" }, 404);

    let canDelete = isHost || safeInt(commentRow.user_id) === me;
    if (!canDelete) {
      const modRow = await ctx.env.DB.prepare(
        `SELECT 1 FROM live_moderators WHERE stream_id = ? AND user_id = ? LIMIT 1`
      )
        .bind(streamId, me)
        .first()
        .catch(() => null);
      canDelete = Boolean(modRow);
    }

    if (!canDelete) return json({ ok: false, error: "Forbidden" }, 403);

    await ctx.env.DB.prepare(
      `UPDATE live_comments SET is_deleted = 1 WHERE id = ? AND stream_id = ?`
    )
      .bind(commentId, streamId)
      .run();

    return json({ ok: true, deleted_id: commentId });
  }

  return json({ ok: false, error: "Method not allowed" }, 405);
};
