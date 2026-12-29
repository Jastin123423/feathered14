// functions/api/analytics.ts
// Unified engagement tracking & owner-only analytics API for:
//   - post (image posts, video posts, text posts)
//   - reel (short videos / reels)
//   - song (music tracks)
//   - story (stories)
import type { PagesFunction } from "@cloudflare/workers-types";
import {
  computeAndPersistContentAnalytics,
  getCreatorEngagementSummary,
  normalizeContentType,
  normalizeEventType,
  recordEngagementEvent,
  resolveContentMeta,
} from "../utils/_contentAnalytics";

type Env = { DB: D1Database };

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-user-id",
};

const json = (data: any, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      ...cors,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });

const toNum = (v: any, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { status: 204, headers: cors });

/* =========================================================
   GET /api/analytics
   - ?summary=1                  -> creator summary across image posts, videos, music, stories
   - ?content_type=...&content_id=... -> owner-only unified analytics for a single item
   ========================================================= */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  try {
    if (!env.DB) return json({ success: false, error: "DB binding missing" }, 500);

    const url = new URL(request.url);
    const viewerId =
      toNum(request.headers.get("x-user-id"), 0) ||
      toNum(url.searchParams.get("user_id"), 0);

    if (!viewerId) {
      return json({ success: false, error: "Login required" }, 401);
    }

    if (url.searchParams.get("summary") === "1") {
      const summary = await getCreatorEngagementSummary(env, viewerId);
      return json({ success: true, summary });
    }

    const contentType = normalizeContentType(
      url.searchParams.get("content_type") || url.searchParams.get("type")
    );
    const contentId = toNum(
      url.searchParams.get("content_id") || url.searchParams.get("id"),
      0
    );

    if (!contentType || !contentId) {
      return json(
        {
          success: false,
          error: "Valid content_type (post|reel|song|story) and content_id are required",
        },
        400
      );
    }

    const meta = await resolveContentMeta(env, contentType, contentId);
    if (!meta) return json({ success: false, error: "Content not found" }, 404);
    if (meta.ownerId !== viewerId) {
      return json({ success: false, error: "Not allowed" }, 403);
    }

    const analytics = await computeAndPersistContentAnalytics(
      env,
      contentType,
      contentId,
      meta
    );

    const author = await env.DB.prepare(
      `SELECT gender, nationality FROM users WHERE id = ? LIMIT 1`
    )
      .bind(meta.ownerId)
      .first<{ gender: string | null; nationality: string | null }>()
      .catch(() => null);

    return json({
      success: true,
      content_type: contentType,
      content_id: contentId,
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
      { success: false, error: err?.message || "Failed to load analytics" },
      500
    );
  }
};

/* =========================================================
   POST /api/analytics (and /api/analytics/track)
   Body: {
     content_type: 'post' | 'reel' | 'song' | 'story',
     content_id: number,
     event_type: 'view' | 'play' | 'complete' | 'watch_time' | 'image_open' | 'click',
     user_id?: number,
     watch_seconds?: number,
     duration_seconds?: number,
     completed?: boolean
   }
   ========================================================= */
export const onRequestPost: PagesFunction<Env> = async ({
  request,
  env,
  waitUntil,
}) => {
  try {
    if (!env.DB) return json({ success: false, error: "DB binding missing" }, 500);

    const body: any = await request.json().catch(() => ({}));
    const contentType = normalizeContentType(body?.content_type ?? body?.type);
    const contentId = toNum(body?.content_id ?? body?.id, 0);
    const eventType = normalizeEventType(body?.event_type ?? body?.event ?? "view");

    if (!contentType || !contentId) {
      return json(
        {
          success: false,
          error: "Valid content_type (post|reel|song|story) and content_id are required",
        },
        400
      );
    }

    if (!eventType) {
      return json(
        {
          success: false,
          error: "Invalid event_type",
        },
        400
      );
    }

    const viewerId =
      toNum(request.headers.get("x-user-id"), 0) || toNum(body?.user_id, 0);

    const meta = await resolveContentMeta(env, contentType, contentId);
    if (!meta) return json({ success: false, error: "Content not found" }, 404);

    // For post views via unified tracker, keep legacy post_views + posts.views in sync
    const syncLegacyPostView = contentType === "post" && eventType === "view";

    const recorded = await recordEngagementEvent(
      env,
      request,
      {
        contentType,
        contentId,
        viewerId,
        eventType,
        watchSeconds: body?.watch_seconds,
        durationSeconds: body?.duration_seconds,
        completed: Boolean(body?.completed),
        ownerId: meta.ownerId,
        contentKind: meta.contentKind,
        syncLegacyPostView,
      },
      { waitUntil }
    );

    return json({
      success: true,
      recorded,
      content_type: contentType,
      content_id: contentId,
      event_type: eventType,
    });
  } catch (err: any) {
    return json(
      { success: false, error: err?.message || "Failed to record engagement" },
      500
    );
  }
};
