// functions/api/live/[id]/react.ts
// POST /api/live/:id/react — accepts batched reaction bursts (1..25) to reduce DB writes
import type { PagesFunction } from "@cloudflare/workers-types";
import {
  ALLOWED_LIVE_EMOJIS,
  buildLiveCors,
  ensureLiveSchema,
  isBlockedBetween,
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

  const body: any = await ctx.request.json().catch(() => ({}));
  const emoji = safeStr(body?.emoji) || "❤️";
  const count = Math.min(Math.max(safeInt(body?.count, 1), 1), 25);

  if (!ALLOWED_LIVE_EMOJIS.has(emoji)) {
    return json({ ok: false, error: "Unsupported reaction" }, 400);
  }

  const stream = await ctx.env.DB.prepare(
    `SELECT host_id, status FROM live_streams WHERE id = ? LIMIT 1`
  )
    .bind(streamId)
    .first<any>()
    .catch(() => null);

  if (!stream) return json({ ok: false, error: "Live stream not found" }, 404);
  if (stream.status !== "live") return json({ ok: false, error: "Stream has ended" }, 409);

  const hostId = safeInt(stream.host_id);
  if (me !== hostId) {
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
      return json({ ok: false, error: "Cannot react to this stream" }, 403);
    }
  }

  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `INSERT INTO live_reactions (stream_id, user_id, emoji, count) VALUES (?, ?, ?, ?)`
    ).bind(streamId, me, emoji, count),
    ctx.env.DB.prepare(
      `UPDATE live_streams SET likes_count = likes_count + ? WHERE id = ?`
    ).bind(count, streamId),
  ]);

  const totals = await ctx.env.DB.prepare(
    `SELECT likes_count FROM live_streams WHERE id = ? LIMIT 1`
  )
    .bind(streamId)
    .first<any>()
    .catch(() => null);

  return json({
    ok: true,
    emoji,
    count,
    likes_count: safeInt(totals?.likes_count, 0),
  });
};
