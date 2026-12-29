import type { PagesFunction } from "@cloudflare/workers-types";
import {
  normalizeEventType,
  recordEngagementEvent,
  resolveContentMeta,
} from "../../../utils/_contentAnalytics";

type Env = { DB: D1Database };

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-user-id",
};

const json = (data: any, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

const toNum = (v: any, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { status: 204, headers: cors });

export const onRequestPost: PagesFunction<Env> = async ({
  request,
  params,
  env,
  waitUntil,
}) => {
  try {
    const reelId = toNum(params.id, 0);
    if (!reelId) {
      return json({ success: false, error: "Invalid reel id" }, 400);
    }

    const body: any = await request.json().catch(() => ({}));
    const viewerId =
      toNum(request.headers.get("x-user-id"), 0) || toNum(body?.user_id, 0);
    const eventType = normalizeEventType(body?.event_type ?? "view") || "view";

    const meta = await resolveContentMeta(env, "reel", reelId);
    if (!meta) {
      return json({ success: false, error: "Reel not found" }, 404);
    }

    const isSelf = viewerId > 0 && viewerId === meta.ownerId;

    if (!isSelf) {
      if (eventType === "view" || eventType === "play") {
        await env.DB.prepare(
          `UPDATE reels SET views = COALESCE(views, 0) + 1 WHERE id = ?`
        )
          .bind(reelId)
          .run();
      }

      await recordEngagementEvent(
        env,
        request,
        {
          contentType: "reel",
          contentId: reelId,
          viewerId,
          eventType,
          watchSeconds: body?.watch_seconds,
          durationSeconds: body?.duration_seconds,
          completed: Boolean(body?.completed),
          ownerId: meta.ownerId,
          contentKind: meta.contentKind,
        },
        { waitUntil }
      );
    }

    const row = await env.DB.prepare(
      `SELECT COALESCE(views, 0) as views FROM reels WHERE id = ?`
    )
      .bind(reelId)
      .first();

    return json({
      success: true,
      reel_id: reelId,
      views: Number((row as any)?.views || 0),
    });
  } catch (e: any) {
    return json({ success: false, error: e?.message || "Server error" }, 500);
  }
};
