// functions/api/live/[id]/signal.ts
// POST /api/live/:id/signal — WebRTC signaling relay between host and individual viewers
import type { PagesFunction } from "@cloudflare/workers-types";
import {
  buildLiveCors,
  ensureLiveSchema,
  isBlockedBetween,
  safeInt,
  safeStr,
} from "../../../utils/_liveSchema";

type Env = { DB: D1Database };

const ALLOWED_TYPES = new Set(["join_request", "offer", "answer", "ice", "leave"]);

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
  const toUserId = safeInt(body?.to_user_id, 0);
  const type = safeStr(body?.type).trim();
  const payload = body?.payload ?? null;

  if (!toUserId || !ALLOWED_TYPES.has(type) || toUserId === me) {
    return json({ ok: false, error: "Bad request" }, 400);
  }

  const serialized = payload !== null && payload !== undefined ? JSON.stringify(payload) : null;
  if (serialized && serialized.length > 65536) {
    return json({ ok: false, error: "Signal payload too large" }, 413);
  }

  const stream = await ctx.env.DB.prepare(
    `SELECT host_id, status FROM live_streams WHERE id = ? LIMIT 1`
  )
    .bind(streamId)
    .first<any>()
    .catch(() => null);

  if (!stream) return json({ ok: false, error: "Live stream not found" }, 404);
  if (stream.status !== "live" && type !== "leave") {
    return json({ ok: false, error: "Stream has ended" }, 409);
  }

  const hostId = safeInt(stream.host_id);
  // Enforce star topology: viewers can only signal the host; host can signal any viewer
  if (me !== hostId && toUserId !== hostId) {
    return json({ ok: false, error: "Viewers can only signal the broadcaster" }, 403);
  }

  if (me !== hostId) {
    const kickRow = await ctx.env.DB.prepare(
      `SELECT is_kicked FROM live_viewers WHERE stream_id = ? AND user_id = ? LIMIT 1`
    )
      .bind(streamId, me)
      .first<any>()
      .catch(() => null);
    if (kickRow?.is_kicked) {
      return json({ ok: false, error: "Removed from stream" }, 403);
    }
    if (await isBlockedBetween(ctx.env.DB, hostId, me)) {
      return json({ ok: false, error: "Blocked" }, 403);
    }
  }

  await ctx.env.DB.prepare(
    `INSERT INTO live_signals (stream_id, from_user_id, to_user_id, type, payload)
     VALUES (?, ?, ?, ?, ?)`
  )
    .bind(streamId, me, toUserId, type, serialized)
    .run();

  return json({ ok: true });
};
