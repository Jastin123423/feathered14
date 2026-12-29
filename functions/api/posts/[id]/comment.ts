import type { PagesFunction } from "@cloudflare/workers-types";
import { createNotification } from "../../../utils/createNotification";
import {
  normalizeStoredImageUrl,
  parseCommentCreateInput,
} from "../../../utils/_commentImage";
import { notifyMentionedUsers } from "../../../utils/_mentions";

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

const toIntOrNull = (v: any) => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (s.startsWith("tmp-")) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const toNum = (v: any, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request, env, params, waitUntil } = context;
  try {
    if (!env.DB) return json({ success: false, error: "DB binding missing" }, 500);

    const postId = Number((params as any)?.id);
    if (!Number.isFinite(postId) || postId <= 0) {
      return json({ success: false, error: "Invalid post id" }, 400);
    }

    const parsed = await parseCommentCreateInput(request, env);
    if (!parsed.ok) {
      return json(
        { success: false, error: parsed.error || "Invalid comment payload" },
        parsed.status || 400
      );
    }

    const { text, image_url } = parsed;
    const headerUserId = toNum(request.headers.get("x-user-id"), 0);
    const bodyUserId = toNum(parsed.user_id_raw, 0);
    const userId = headerUserId || bodyUserId || 0;

    const parentCommentId = toIntOrNull(parsed.parent_comment_id_raw);

    if (!Number.isFinite(userId) || userId <= 0) {
      return json({ success: false, error: "user_id is required" }, 400);
    }
    if (!text && !image_url) {
      return json({ success: false, error: "text or image_url is required" }, 400);
    }
    if (text && text.length > 2000) {
      return json({ success: false, error: "Comment is too long" }, 400);
    }

    /* --------------------------------------------------
       Ensure post exists
    ---------------------------------------------------*/
    const post = await env.DB.prepare(
      `SELECT id, user_id, content FROM posts WHERE id = ? LIMIT 1`
    ).bind(postId).first();

    if (!post) {
      return json({ success: false, error: "Post not found" }, 404);
    }

    /* --------------------------------------------------
       Ensure parent comment belongs to this post
    ---------------------------------------------------*/
    let parentComment: any = null;

    if (parentCommentId) {
      parentComment = await env.DB.prepare(
        `SELECT id, post_id, user_id
         FROM post_comments
         WHERE id = ? AND COALESCE(is_deleted, 0) = 0
         LIMIT 1`
      ).bind(parentCommentId).first();

      if (!parentComment) {
        return json({ success: false, error: "Parent comment not found" }, 404);
      }
      if (Number((parentComment as any).post_id) !== postId) {
        return json(
          { success: false, error: "Parent comment does not belong to this post" },
          400
        );
      }
    }

    /* --------------------------------------------------
       Insert comment (text + optional image_url)
    ---------------------------------------------------*/
    const insert = await env.DB.prepare(
      `INSERT INTO post_comments (post_id, user_id, text, image_url, parent_comment_id)
       VALUES (?, ?, ?, ?, ?)`
    )
      .bind(postId, userId, text || "", image_url, parentCommentId)
      .run();

    const insertedId = Number(insert.meta?.last_row_id);

    if (!Number.isFinite(insertedId) || insertedId <= 0) {
      return json({ success: false, error: "Failed to create comment" }, 500);
    }

    /* --------------------------------------------------
       NOTIFICATION LOGIC
    ---------------------------------------------------*/
    const postOwnerId = toNum((post as any)?.user_id, 0);
    const notificationPreview =
      text || (image_url ? (parentCommentId ? "Replied with a photo" : "Commented with a photo") : "");
    const notifCtx = { waitUntil } as any;

    if (parentCommentId && parentComment) {
      const parentOwnerId = toNum((parentComment as any)?.user_id, 0);
      if (parentOwnerId && parentOwnerId !== userId) {
        await createNotification(
          env,
          parentOwnerId,
          userId,
          "reply",
          "post_comment",
          parentCommentId,
          `feathered_reply`,
          notificationPreview,
          notifCtx
        );
      }
    } else if (postOwnerId && postOwnerId !== userId) {
      await createNotification(
        env,
        postOwnerId,
        userId,
        "comment",
        "post",
        postId,
        `feathered_comment`,
        notificationPreview,
        notifCtx
      );
    }

    if (text || Array.isArray(parsed.rawFields?.mentioned_user_ids) || Array.isArray(parsed.rawFields?.mentions)) {
      await notifyMentionedUsers({
        env,
        actorId: userId,
        text,
        entityType: "post",
        entityId: postId,
        parentId: insertedId,
        commentId: insertedId,
        explicitMentionIds: parsed.rawFields?.mentioned_user_ids ?? parsed.rawFields?.mentions,
        waitUntil,
      });
    }

    /* --------------------------------------------------
       Return inserted comment
    ---------------------------------------------------*/
    const comment: any = await env.DB.prepare(
      `SELECT
          pc.id,
          pc.post_id,
          pc.user_id,
          pc.text,
          pc.image_url,
          pc.created_at,
          pc.updated_at,
          pc.parent_comment_id,
          u.username AS author_name,
          u.name AS author_full_name,
          u.profile_image_url AS author_image,
          u.is_verified AS author_is_verified,
          u.role AS author_role
       FROM post_comments pc
       LEFT JOIN users u ON u.id = pc.user_id
       WHERE pc.id = ?`
    )
      .bind(insertedId)
      .first();

    const normalizedComment = comment
      ? {
          ...comment,
          image_url: normalizeStoredImageUrl(comment.image_url),
        }
      : null;

    return json({ success: true, comment: normalizedComment }, 201);
  } catch (err: any) {
    return json(
      { success: false, error: err?.message || "Failed to create comment" },
      500
    );
  }
};
