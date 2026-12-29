import type { PagesFunction } from "@cloudflare/workers-types";
import { createNotification } from "../utils/createNotification";
import {
  normalizeStoredImageUrl,
  parseCommentCreateInput,
  toCommentIntOrNull,
} from "../utils/_commentImage";
import { notifyMentionedUsers } from "../utils/_mentions";

type Env = { DB: D1Database; R2?: R2Bucket };

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-user-id",
};

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { status: 204, headers: cors });

const json = (data: any, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

const toNum = (v: any, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env, waitUntil }) => {
  try {
    if (!env.DB) return json({ success: false, error: "DB binding missing (DB)" }, 500);

    const parsed = await parseCommentCreateInput(request, env);
    if (!parsed.ok) {
      return json(
        { success: false, error: parsed.error || "Invalid comment payload" },
        parsed.status || 400
      );
    }

    const headerUserId = toNum(request.headers.get("x-user-id"), 0);
    const bodyUserId = toNum(parsed.user_id_raw, 0);
    const user_id = headerUserId || bodyUserId || 0;

    const song_id = toNum(parsed.rawFields.song_id ?? parsed.rawFields.songId, 0);
    const parent_comment_id = toCommentIntOrNull(parsed.parent_comment_id_raw);
    const text = parsed.text;
    const image_url = parsed.image_url;

    if (!user_id || !song_id) {
      return json({ success: false, error: "user_id and song_id are required" }, 400);
    }
    if (!text && !image_url) {
      return json({ success: false, error: "text or image_url is required" }, 400);
    }
    if (text && text.length > 2000) {
      return json({ success: false, error: "Comment is too long" }, 400);
    }

    const song = await env.DB.prepare(
      `SELECT id, uploader_id FROM songs WHERE id = ? LIMIT 1`
    )
      .bind(song_id)
      .first<any>();

    if (!song) {
      return json({ success: false, error: "Song not found" }, 404);
    }

    const user = await env.DB.prepare(`SELECT id FROM users WHERE id = ? LIMIT 1`)
      .bind(user_id)
      .first();

    if (!user) {
      return json({ success: false, error: "User not found" }, 404);
    }

    let parentComment: any = null;
    if (parent_comment_id) {
      parentComment = await env.DB.prepare(
        `SELECT id, song_id, user_id
         FROM song_comments
         WHERE id = ? AND COALESCE(is_deleted, 0) = 0
         LIMIT 1`
      )
        .bind(parent_comment_id)
        .first<any>();

      if (!parentComment) {
        return json({ success: false, error: "Parent comment not found" }, 404);
      }
      if (toNum(parentComment.song_id, 0) !== song_id) {
        return json(
          { success: false, error: "Parent comment does not belong to this song" },
          400
        );
      }
    }

    const ins = await env.DB.prepare(
      `INSERT INTO song_comments (user_id, song_id, parent_comment_id, text, image_url)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind(user_id, song_id, parent_comment_id, text || "", image_url)
      .run();

    const commentId = toNum(ins.meta?.last_row_id, 0);

    const comment: any = await env.DB.prepare(
      `SELECT
         sc.id, sc.song_id, sc.user_id, sc.parent_comment_id,
         sc.text, sc.image_url, sc.created_at, sc.updated_at,
         u.name, u.username, u.profile_image_url, u.role, u.is_verified
       FROM song_comments sc
       LEFT JOIN users u ON u.id = sc.user_id
       WHERE sc.id = ?
       LIMIT 1`
    )
      .bind(commentId)
      .first();

    const songOwnerId = toNum(song.uploader_id, 0);
    const replyPreview = text || (image_url ? "Replied with a photo" : "replied to your comment");
    const commentPreview = text || (image_url ? "Commented with a photo" : "commented on your song");
    const notifCtx = { waitUntil } as any;

    if (parent_comment_id && parentComment) {
      const parentOwnerId = toNum(parentComment.user_id, 0);
      if (parentOwnerId && parentOwnerId !== user_id) {
        try {
          await createNotification(
            env,
            parentOwnerId,
            user_id,
            "reply",
            "comment",
            parent_comment_id,
            `song_comment:${parent_comment_id}:reply`,
            replyPreview,
            notifCtx
          );
        } catch (_) {}
      }
    } else if (songOwnerId && songOwnerId !== user_id) {
      try {
        await createNotification(
          env,
          songOwnerId,
          user_id,
          "discuss",
          "song",
          song_id,
          `song:${song_id}:discuss`,
          commentPreview,
          notifCtx
        );
      } catch (_) {}
    }

    if (text || Array.isArray(parsed.rawFields?.mentioned_user_ids) || Array.isArray(parsed.rawFields?.mentions)) {
      await notifyMentionedUsers({
        env,
        actorId: user_id,
        text,
        entityType: "song",
        entityId: song_id,
        parentId: commentId,
        commentId,
        explicitMentionIds: parsed.rawFields?.mentioned_user_ids ?? parsed.rawFields?.mentions,
        waitUntil,
      });
    }

    const commentsCountRow = await env.DB.prepare(
      `SELECT COUNT(*) AS count
       FROM song_comments
       WHERE song_id = ? AND COALESCE(is_deleted, 0) = 0`
    )
      .bind(song_id)
      .first();
    const commentsCount = toNum((commentsCountRow as any)?.count, 0);

    const normalizedComment = comment
      ? { ...comment, image_url: normalizeStoredImageUrl(comment.image_url) }
      : null;

    return json(
      {
        success: true,
        comment: normalizedComment,
        comments_count: commentsCount,
        comment_count: commentsCount,
      },
      201
    );
  } catch (e: any) {
    return json({ success: false, error: e?.message || "Failed to add song comment" }, 500);
  }
};
