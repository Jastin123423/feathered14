import type { PagesFunction } from "@cloudflare/workers-types";
import {
  recordEngagementEvent,
  resolveContentMeta,
} from "../../../utils/_contentAnalytics";

type Env = { DB: D1Database };

const cors = () => ({
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-user-id",
});

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { status: 204, headers: cors() });

const toNum = (v: any, fallback = 0) => {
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
    const songId = toNum((params as any)?.id, 0);
    if (!songId) {
      return Response.json({ error: "Invalid song id" }, { status: 400, headers: cors() });
    }

    const body = await request.json().catch(() => ({} as any));
    const viewerId =
      toNum(request.headers.get("x-user-id"), 0) || toNum(body?.user_id, 0);
    const user_id = viewerId > 0 ? viewerId : null;

    const meta = await resolveContentMeta(env, "song", songId);
    if (!meta) {
      return Response.json({ error: "Song not found" }, { status: 404, headers: cors() });
    }

    // 1) Insert legacy play event
    await env.DB.prepare(
      `INSERT INTO song_plays (song_id, user_id) VALUES (?, ?)`
    )
      .bind(songId, user_id)
      .run();

    // 2) Increment counter
    await env.DB.prepare(
      `UPDATE songs SET plays_count = COALESCE(plays_count, 0) + 1 WHERE id = ?`
    )
      .bind(songId)
      .run();

    // 3) Record demographics & optional listen duration/completion (skips uploader self-plays)
    await recordEngagementEvent(
      env,
      request,
      {
        contentType: "song",
        contentId: songId,
        viewerId,
        eventType: "play",
        watchSeconds: body?.watch_seconds ?? body?.listen_seconds,
        durationSeconds: body?.duration_seconds,
        completed: Boolean(body?.completed),
        ownerId: meta.ownerId,
        contentKind: meta.contentKind,
      },
      { waitUntil }
    );

    // 4) Return new count
    const row = await env.DB.prepare(
      `SELECT plays_count FROM songs WHERE id = ?`
    )
      .bind(songId)
      .first();

    return Response.json(
      { success: true, plays_count: Number((row as any)?.plays_count || 0) },
      { headers: cors() }
    );
  } catch (e: any) {
    return Response.json(
      { error: e?.message || "Server error" },
      { status: 500, headers: cors() }
    );
  }
};
