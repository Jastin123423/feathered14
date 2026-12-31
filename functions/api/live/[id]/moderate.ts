// functions/api/live/[id]/moderate.ts
// POST /api/live/:id/moderate — kick, block (using existing user_blocks), or toggle moderator
import type { PagesFunction } from "@cloudflare/workers-types";
import {
  buildLiveCors,
  ensureLiveSchema,
  safeInt,
  safeStr,
} from "../../../utils/_liveSchema";

type Env = { DB: D1Database };

export const onRequest: PagesFunction<Env> = async (ctx) => {
  const cors = buildLiveCors(ctx.request, "POST,OPTIONS", false);
  const json = (data: any, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });

  if (ctx.request.method === "OPTIONS") return new Response("", { status: 204, headers: cors });
  if (ctx.request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);
  if (!ctx.env.DB) return json({ ok: false, error: "DB binding missing" }, 500);

  const me = safeInt(ctx.request.headers.get("x-user-id"));
  if (!me) return json({ ok: false, error: "Authentication required" }, 401);

  const streamId = safeStr((ctx.params as any)?.id).trim().slice(0, 128);
  if (!streamId) return json({ ok: false, error: "Missing stream id" }, 400);

  const ready = await ensureLiveSchema(ctx.env.DB);
  if (!ready) return json({ ok: false, error: "Failed to initialize live storage" }, 500);

  const stream = await ctx.env.DB.prepare(
    `SELECT host_id FROM live_streams WHERE id = ? LIMIT 1`
  )
    .bind(streamId)
    .first<any>()
    .catch(() => null);

  if (!stream) return json({ ok: false, error: "Live stream not found" }, 404);
  const hostId = safeInt(stream.host_id);
  const isHost = me === hostId;

  let isMod = isHost;
  if (!isMod) {
    const modRow = await ctx.env.DB.prepare(
      `SELECT 1 FROM live_moderators WHERE stream_id = ? AND user_id = ? LIMIT 1`
    )
      .bind(streamId, me)
      .first()
      .catch(() => null);
    isMod = Boolean(modRow);
  }
  if (!isMod) return json({ ok: false, error: "Moderator access required" }, 403);

  const body: any = await ctx.request.json().catch(() => ({}));
  const targetUserId = safeInt(body?.target_user_id, 0);
  const action = safeStr(body?.action).toLowerCase();

  if (!targetUserId || targetUserId === hostId) {
    return json({ ok: false, error: "Invalid target user" }, 400);
  }

  if (action === "kick" || action === "block") {
    await ctx.env.DB.prepare(
      `INSERT INTO live_viewers (stream_id, user_id, last_seen, is_kicked)
       VALUES (?, ?, CURRENT_TIMESTAMP, 1)
       ON CONFLICT(stream_id, user_id) DO UPDATE SET is_kicked = 1`
    )
      .bind(streamId, targetUserId)
      .run();

    if (action === "block" && isHost) {
      await ctx.env.DB.prepare(
        `INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id) VALUES (?, ?)`
      )
        .bind(hostId, targetUserId)
        .run()
        .catch(() => {});
    }

    return json({ ok: true, action, target_user_id: targetUserId });
  }

  if (action === "promote_mod" || action === "demote_mod") {
    if (!isHost) {
      return json({ ok: false, error: "Only the broadcaster can manage moderators" }, 403);
    }
    if (action === "promote_mod") {
      await ctx.env.DB.prepare(
        `INSERT OR IGNORE INTO live_moderators (stream_id, user_id) VALUES (?, ?)`
      )
        .bind(streamId, targetUserId)
        .run();
    } else {
      await ctx.env.DB.prepare(
        `DELETE FROM live_moderators WHERE stream_id = ? AND user_id = ?`
      )
        .bind(streamId, targetUserId)
        .run();
    }
    return json({ ok: true, action, target_user_id: targetUserId });
  }

  return json({ ok: false, error: "Unsupported moderation action" }, 400);
};
