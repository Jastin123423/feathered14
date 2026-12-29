

import type { PagesFunction } from "@cloudflare/workers-types";
import { createNotification } from "../../../utils/createNotification";
import { notifyMentionedUsers } from "../../../utils/_mentions";

type Env = { DB: D1Database };

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { status: 204, headers: cors });

export const onRequestPost: PagesFunction<Env> = async ({ request, env, params, waitUntil }) => {
  const comment_id = Number((params as any)?.id);
  const body = await request.json();
  const user_id = Number(body.user_id);
  const text = String(body.text || "").trim();

  if (!comment_id || !user_id || !text) {
    return Response.json({ error: "Invalid data" }, { headers: cors });
  }

  // Get parent comment to find product_id and owner
  const parentComment = await env.DB.prepare(`
    SELECT product_id, user_id FROM product_comments WHERE id = ?
  `)
    .bind(comment_id)
    .first();

  if (!parentComment) {
    return Response.json({ error: "Parent comment not found" }, { headers: cors });
  }

  // Insert reply
  const result = await env.DB.prepare(`
    INSERT INTO product_comments (product_id, user_id, parent_comment_id, text)
    VALUES (?, ?, ?, ?)
    RETURNING id
  `)
    .bind(parentComment.product_id, user_id, comment_id, text)
    .first();

  // Increment product comments count
  await env.DB.prepare(`
    UPDATE products 
    SET comments_count = comments_count + 1 
    WHERE id = ?
  `)
    .bind(parentComment.product_id)
    .run();

  // Notify parent comment author
  if (parentComment.user_id !== user_id) {
    await createNotification(
      env,
      Number(parentComment.user_id),     // recipient_id
      user_id,                           // actor_id
      "reply",                           // type
      "product_comment",                 // entity_type
      comment_id,                        // entity_id
      `reply_comment_${comment_id}`,     // group_key
      text,
      { waitUntil } as any
    );
  }

  if (text || Array.isArray(body.mentioned_user_ids) || Array.isArray(body.mentions)) {
    await notifyMentionedUsers({
      env,
      actorId: user_id,
      text,
      entityType: "product",
      entityId: Number(parentComment.product_id),
      parentId: Number((result as any)?.id || 0) || null,
      commentId: Number((result as any)?.id || 0) || null,
      explicitMentionIds: body.mentioned_user_ids ?? body.mentions,
      waitUntil,
    });
  }

  // Get full reply with user details
  const reply = await env.DB.prepare(`
    SELECT 
      pc.id,
      pc.user_id,
      pc.text,
      pc.parent_comment_id,
      pc.created_at,
      pc.likes_count,
      users.name as author_name,
      users.username as author_username,
      users.profile_image_url as author_image,
      0 as liked_by_me
    FROM product_comments pc
    JOIN users ON users.id = pc.user_id
    WHERE pc.id = ?
  `)
    .bind(result.id)
    .first();

  return Response.json({
    success: true,
    reply
  }, { headers: cors });
};
