// functions/api/reels/[id]/analytics.ts
import type { PagesFunction } from "@cloudflare/workers-types";
import {
  computeAndPersistContentAnalytics,
  resolveContentMeta,
} from "../../../utils/_contentAnalytics";

type Env = { DB: D1Database };

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,OPTIONS",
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

export const onRequestGet: PagesFunction<Env> = async ({ request, env, params }) => {
  try {
    if (!env.DB) return json({ success: false, error: "DB binding missing" }, 500);

    const reelId = toNum((params as any)?.id, 0);
    if (!reelId) return json({ success: false, error: "Invalid reel id" }, 400);

    const url = new URL(request.url);
    const viewerId =
      toNum(request.headers.get("x-user-id"), 0) ||
      toNum(url.searchParams.get("user_id"), 0);

    if (!viewerId) return json({ success: false, error: "Login required" }, 401);

    const meta = await resolveContentMeta(env, "reel", reelId);
    if (!meta) return json({ success: false, error: "Reel not found" }, 404);
    if (meta.ownerId !== viewerId) {
      return json({ success: false, error: "Not allowed" }, 403);
    }

    const analytics = await computeAndPersistContentAnalytics(env, "reel", reelId, meta);
    const author = await env.DB.prepare(
      `SELECT gender, nationality FROM users WHERE id = ? LIMIT 1`
    )
      .bind(meta.ownerId)
      .first<{ gender: string | null; nationality: string | null }>()
      .catch(() => null);

    return json({
      success: true,
      reel_id: reelId,
      analytics: analytics
        ? {
            ...analytics,
            author: {
              gender: (author?.gender || "").toLowerCase() || null,
              country: (author?.nationality || "").toUpperCase() || null,
            },
          }
        : null,
    });
  } catch (err: any) {
    return json(
      { success: false, error: err?.message || "Failed to fetch reel analytics" },
      500
    );
  }
};
