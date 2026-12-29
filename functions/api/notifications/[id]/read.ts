import type { PagesFunction } from '@cloudflare/workers-types';

type Env = { DB: D1Database };

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-user-id',
};

const json = (data: any, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      ...cors,
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { status: 204, headers: cors });

export const onRequestPost: PagesFunction<Env> = async ({ request, env, params }) => {
  try {
    if (!env?.DB) return json({ error: 'DB binding missing' }, 500);

    const notificationId = Number((params as any)?.id || 0);
    const userId = Number(request.headers.get('x-user-id') || 0);

    if (!Number.isFinite(notificationId) || notificationId <= 0) {
      return json({ error: 'Invalid notification id' }, 400);
    }
    if (!Number.isFinite(userId) || userId <= 0) {
      return json({ error: 'Missing user id' }, 400);
    }

    await env.DB.prepare(
      `UPDATE notifications
       SET is_read = 1
       WHERE id = ? AND recipient_id = ?`
    )
      .bind(notificationId, userId)
      .run();

    return json({ success: true, id: notificationId });
  } catch (err: any) {
    return json({ error: err?.message || 'Failed to mark notification as read' }, 500);
  }
};
