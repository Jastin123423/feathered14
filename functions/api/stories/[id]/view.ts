// functions/api/stories/[id]/view.ts
import type { PagesFunction } from "@cloudflare/workers-types";
import {
  recordEngagementEvent,
  resolveContentMeta,
} from "../../../utils/_contentAnalytics";

type Env = { DB: D1Database };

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

const toInt = (v: any, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export const onRequestPost: PagesFunction<Env> = async ({
  request,
  env,
  params,
  waitUntil,
}) => {
  try {
    if (!env.DB) return json({ success: false, error: "DB binding missing (DB)" }, 500);

    const storyId = toInt((params as any)?.id, 0);
    if (!storyId) return json({ success: false, error: "Invalid story id" }, 400);

    const body = await request.json().catch(() => ({} as any));
    const userId =
      toInt(request.headers.get("x-user-id"), 0) || toInt(body.user_id, 0);
    if (!userId) return json({ success: false, error: "user_id is required" }, 400);

    const meta = await resolveContentMeta(env, "story", storyId);
    if (!meta) return json({ success: false, error: "Story not found" }, 404);

    // Pre-check to know if it was first time
    const already = await env.DB.prepare(
      `SELECT 1 as ok FROM story_views WHERE story_id = ? AND user_id = ? LIMIT 1`
    )
      .bind(storyId, userId)
      .first();

    // Insert or refresh created_at (treat created_at as last viewed time)
    await env.DB.prepare(`
      INSERT INTO story_views (story_id, user_id, created_at)
      VALUES (?, ?, datetime('now'))
      ON CONFLICT(story_id, user_id)
      DO UPDATE SET created_at = datetime('now')
    `)
      .bind(storyId, userId)
      .run();

    // Log unified analytics event (demographics + optional watch time / completion; skips self-view)
    await recordEngagementEvent(
      env,
      request,
      {
        contentType: "story",
        contentId: storyId,
        viewerId: userId,
        eventType: "view",
        watchSeconds: body?.watch_seconds,
        durationSeconds: body?.duration_seconds,
        completed: Boolean(body?.completed),
        ownerId: meta.ownerId,
        contentKind: meta.contentKind,
      },
      { waitUntil }
    );

    const countRow = await env.DB.prepare(
      `SELECT COUNT(*) as views_count FROM story_views WHERE story_id = ?`
    )
      .bind(storyId)
      .first();

    return json({
      success: true,
      viewed: !already,
      views_count: Number((countRow as any)?.views_count ?? 0),
    });
  } catch (err: any) {
    return json(
      { success: false, error: "Backend crash", message: String(err?.message ?? err) },
      500
    );
  }
};
