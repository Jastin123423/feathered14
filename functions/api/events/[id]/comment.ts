import type { PagesFunction } from "@cloudflare/workers-types";
import { createNotification } from "../../../utils/createNotification";
import {
  normalizeStoredImageUrl,
  parseCommentCreateInput,
  toCommentIntOrNull,
} from "../../../utils/_commentImage";
import { notifyMentionedUsers } from "../../../utils/_mentions";

type Env = { DB: D1Database; R2?: R2Bucket };

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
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

export const onRequestPost: PagesFunction<Env> = async ({ request, env, params, waitUntil }) => {
  try {
    if (!env.DB) return json({ success: false, error: "DB binding missing" }, 500);

    const eventId = toNum((params as any)?.id, 0);
    if (!eventId) return json({ success: false, error: "Invalid event id" }, 400);

    const parsed = await parseCommentCreateInput(request, env);
    if (!parsed.ok) {
      return json(
        { success: false, error: parsed.error || "Invalid comment payload" },
        parsed.status || 400
      );
    }

    const headerUserId = toNum(request.headers.get("x-user-id"), 0);
    const bodyUserId = toNum(parsed.user_id_raw, 0);
    const userId = headerUserId || bodyUserId;

    const text = parsed.text;
    const image_url = parsed.image_url;
    const parentCommentId = toCommentIntOrNull(parsed.parent_comment_id_raw);

    if (!userId) return json({ success: false, error: "user_id is required" }, 400);
    if (!text && !image_url) {
      return json({ success: false, error: "text or image_url is required" }, 400);
    }
    if (text && text.length > 2000) {
      return json({ success: false, error: "Comment is too long" }, 400);
    }

    // ✅ creator_id
    const event = await env.DB
      .prepare(`SELECT id, creator_id FROM events WHERE id=? LIMIT 1`)
      .bind(eventId)
      .first<any>();

    if (!event) return json({ success: false, error: "Event not found" }, 404);

    const user = await env.DB
      .prepare(`SELECT id FROM users WHERE id=? LIMIT 1`)
      .bind(userId)
      .first();

    if (!user) return json({ success: false, error: "User not found" }, 404);

    let parentComment: any = null;

    if (parentCommentId) {
      parentComment = await env.DB
        .prepare(
          `SELECT id, event_id, user_id
           FROM event_comments
           WHERE id=? AND COALESCE(is_deleted, 0)=0
           LIMIT 1`
        )
        .bind(parentCommentId)
        .first<any>();

      if (!parentComment) {
        return json({ success: false, error: "Parent comment not found" }, 404);
      }

      if (toNum(parentComment.event_id, 0) !== eventId) {
        return json(
          { success: false, error: "Parent comment does not belong to this event" },
          400
        );
      }
    }

    const ins = await env.DB
      .prepare(
        `INSERT INTO event_comments (event_id, user_id, parent_comment_id, text, image_url)
         VALUES (?, ?, ?, ?, ?)`
      )
      .bind(eventId, userId, parentCommentId, text || "", image_url)
      .run();

    const commentId = toNum(ins.meta?.last_row_id, 0);

    const comment: any = await env.DB
      .prepare(
        `SELECT
           ec.id, ec.event_id, ec.user_id, ec.parent_comment_id,
           ec.text, ec.image_url, ec.created_at, ec.updated_at,
           u.name, u.username, u.profile_image_url, u.role, u.is_verified
         FROM event_comments ec
         LEFT JOIN users u ON u.id = ec.user_id
         WHERE ec.id = ?
         LIMIT 1`
      )
      .bind(commentId)
      .first();

    const eventOwnerId = toNum(event.creator_id, 0);
    const replyPreview = text || (image_url ? "Replied with a photo" : "replied to your comment");
    const commentPreview = text || (image_url ? "Commented with a photo" : "commented on your event");
    const notifCtx = { waitUntil } as any;

    // 🔔 Notify (self-guarded)
    if (parentCommentId && parentComment) {
      const parentOwnerId = toNum(parentComment.user_id, 0);
      if (parentOwnerId && parentOwnerId !== userId) {
        try {
          await createNotification(
            env,
            parentOwnerId,
            userId,
            "reply",
            "event_comment",
            parentCommentId,
            `event_comment:${parentCommentId}:reply`,
            replyPreview,
            notifCtx
          );
        } catch (_) {}
      }
    } else {
      if (eventOwnerId && eventOwnerId !== userId) {
        try {
          await createNotification(
            env,
            eventOwnerId,
            userId,
            "discuss",
            "event",
            eventId,
            `event:${eventId}:discuss`,
            commentPreview,
            notifCtx
          );
        } catch (_) {}
      }
    }

    if (text || Array.isArray(parsed.rawFields?.mentioned_user_ids) || Array.isArray(parsed.rawFields?.mentions)) {
      await notifyMentionedUsers({
        env,
        actorId: userId,
        text,
        entityType: "event",
        entityId: eventId,
        parentId: commentId,
        commentId,
        explicitMentionIds: parsed.rawFields?.mentioned_user_ids ?? parsed.rawFields?.mentions,
        waitUntil,
      });
    }

    const normalizedComment = comment
      ? { ...comment, image_url: normalizeStoredImageUrl(comment.image_url) }
      : null;

    return json({ success: true, comment: normalizedComment }, 201);
  } catch (err: any) {
    return json(
      { success: false, error: err?.message || "Failed to add event comment" },
      500
    );
  }
};
