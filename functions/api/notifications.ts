import type { PagesFunction } from '@cloudflare/workers-types';

import { sendPushForNotification } from '../utils/pushNotifications';

type Env = {
  DB: D1Database;
  FIREBASE_SERVICE_ACCOUNT_JSON: string;
  FCM_KV?: KVNamespace;
};

/* ==============================
   CONSTANTS
================================*/
const ALLOWED_TYPES = new Set([
  'like',
  'comment',
  'reply',
  'follow',
  'share',
]);

const ALLOWED_ENTITY_TYPES = new Set([
  'post',
  'reel',
  'product',
  'group_post',
  'event',
  'user',
]);

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 50;

/* ==============================
   HELPERS
================================*/
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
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

/**
 * Parse x-user-id header. Returns null if missing/invalid.
 * NOTE: this is still spoofable if there's no auth layer above.
 * Replace with real JWT/session verification when ready.
 */
const getCallerId = (request: Request): number | null => {
  const raw = request.headers.get('x-user-id');
  if (!raw) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** Clamp pagination params to safe bounds. */
const parsePagination = (url: URL) => {
  const limitRaw = Number(url.searchParams.get('limit'));
  const offsetRaw = Number(url.searchParams.get('offset'));

  const limit = Number.isFinite(limitRaw) && limitRaw > 0
    ? Math.min(Math.floor(limitRaw), MAX_LIMIT)
    : DEFAULT_LIMIT;

  const offset = Number.isFinite(offsetRaw) && offsetRaw > 0
    ? Math.floor(offsetRaw)
    : 0;

  return { limit, offset };
};

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { status: 204, headers: cors });

/* ==============================
   GET NOTIFICATIONS
   GET /api/notifications?limit=10&offset=0
   Returns: { items: [...], limit, offset, hasMore }
================================*/
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  try {
    const userId = getCallerId(request);
    if (!userId) return json({ error: 'Missing or invalid user id' }, 401);

    const url = new URL(request.url);
    const { limit, offset } = parsePagination(url);

    // Fetch one extra row to detect hasMore
    const { results } = await env.DB.prepare(`
      SELECT
        n.id,
        n.recipient_id,
        n.actor_id,
        n.type,
        n.entity_type,
        n.entity_id,
        n.parent_id,
        n.group_key,
        n.message,
        n.actors_json,
        n.actors_count,
        n.is_read,
        n.created_at,
        n.updated_at,
        u.username      AS actor_username,
        u.name          AS actor_name,
        u.profile_image_url AS actor_profile_image_url
      FROM notifications n
      LEFT JOIN users u ON u.id = n.actor_id
      WHERE n.recipient_id = ?
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT ? OFFSET ?
    `)
      .bind(userId, limit + 1, offset)
      .all();

    const rows = results || [];
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;

    return json({ items, limit, offset, hasMore });
  } catch (err) {
    console.error('GET notifications failed:', err);
    return json({ error: 'Failed to fetch notifications' }, 500);
  }
};

/* ==============================
   CREATE NOTIFICATION
   POST /api/notifications
   - Requires actor_id to match x-user-id (no spoofing)
   - Dedupes by (recipient_id, group_key) when group_key present
   - Pushes only when a NEW notification is created
================================*/
export const onRequestPost: PagesFunction<Env> = async ({
  request,
  env,
  waitUntil,
}) => {
  try {
    const callerId = getCallerId(request);
    if (!callerId) return json({ error: 'Missing or invalid user id' }, 401);

    let body: any;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'Invalid JSON body' }, 400);
    }

    const {
      recipient_id,
      actor_id,
      type,
      entity_type,
      entity_id,
      parent_id,
      group_key,
      message,
    } = body || {};

    // --- validate required fields ---
    if (!recipient_id || !actor_id || !type) {
      return json({ error: 'Missing required fields' }, 400);
    }

    const recipientIdNum = Number(recipient_id);
    const actorIdNum = Number(actor_id);

    if (!Number.isInteger(recipientIdNum) || recipientIdNum <= 0) {
      return json({ error: 'Invalid recipient_id' }, 400);
    }
    if (!Number.isInteger(actorIdNum) || actorIdNum <= 0) {
      return json({ error: 'Invalid actor_id' }, 400);
    }

    // --- SECURITY: actor must be the caller ---
    if (actorIdNum !== callerId) {
      return json({ error: 'actor_id does not match authenticated user' }, 403);
    }

    // --- self-notification guard ---
    if (recipientIdNum === actorIdNum) {
      return json({ success: true, skipped: true });
    }

    // --- validate enums ---
    if (typeof type !== 'string' || !ALLOWED_TYPES.has(type)) {
      return json({ error: 'Invalid notification type' }, 400);
    }
    if (entity_type != null && !ALLOWED_ENTITY_TYPES.has(entity_type)) {
      return json({ error: 'Invalid entity_type' }, 400);
    }

    // --- normalize IDs to strings (avoids JS int precision issues) ---
    const entityIdStr = entity_id != null ? String(entity_id) : null;
    const parentIdStr = parent_id != null ? String(parent_id) : null;
    const groupKeyStr = group_key ? String(group_key) : null;

    /* ---------- DEDUPE PATH ----------
       If group_key is provided, try to aggregate into an existing
       unread/grouped notification instead of creating a duplicate. */
    if (groupKeyStr) {
      const existing = await env.DB.prepare(`
        SELECT id, actor_id
        FROM notifications
        WHERE recipient_id = ? AND group_key = ?
        LIMIT 1
      `)
        .bind(recipientIdNum, groupKeyStr)
        .first<{ id: number; actor_id: number }>();

      if (existing) {
        // Bump aggregation metadata only. Do NOT push again.
        await env.DB.prepare(`
          UPDATE notifications
          SET
            actors_count = COALESCE(actors_count, 1) + 1,
            updated_at = CURRENT_TIMESTAMP,
            is_read = 0
          WHERE id = ?
        `)
          .bind(existing.id)
          .run();

        return json({ success: true, aggregated: true, id: existing.id });
      }
    }

    /* ---------- INSERT ---------- */
    const insertResult = await env.DB.prepare(`
      INSERT INTO notifications
      (
        recipient_id,
        actor_id,
        type,
        entity_type,
        entity_id,
        parent_id,
        group_key,
        message
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)
      .bind(
        recipientIdNum,
        actorIdNum,
        type,
        entity_type || null,
        entityIdStr,
        parentIdStr,
        groupKeyStr,
        message || null
      )
      .run();

    const changes = (insertResult as any)?.meta?.changes ?? 0;
    const newId = (insertResult as any)?.meta?.last_row_id ?? null;

    /* ---------- PUSH (only for genuinely new rows) ---------- */
    if (changes > 0) {
      waitUntil(
        sendPushForNotification(env, {
          recipient_id: recipientIdNum,
          actor_id: actorIdNum,
          type,
          entity_type: entity_type || null,
          entity_id: entityIdStr,
          parent_id: parentIdStr,
          group_key: groupKeyStr,
          message: message || null,
        }).catch((err) => {
          // waitUntil errors are otherwise silent — make them visible
          console.error('sendPushForNotification failed:', err);
        })
      );
    }

    return json({ success: true, id: newId });
  } catch (err) {
    console.error('CREATE notification failed:', err);
    return json({ error: 'Failed to create notification' }, 500);
  }
};

/* ==============================
   MARK AS READ
   PATCH /api/notifications          -> mark ALL read
   PATCH /api/notifications?id=123   -> mark ONE read
================================*/
export const onRequestPatch: PagesFunction<Env> = async ({ request, env }) => {
  try {
    const userId = getCallerId(request);
    if (!userId) return json({ error: 'Missing or invalid user id' }, 401);

    const url = new URL(request.url);
    const idRaw = url.searchParams.get('id');

    if (idRaw != null) {
      const id = Number(idRaw);
      if (!Number.isInteger(id) || id <= 0) {
        return json({ error: 'Invalid notification id' }, 400);
      }

      const result = await env.DB.prepare(`
        UPDATE notifications
        SET is_read = 1
        WHERE id = ? AND recipient_id = ?
      `)
        .bind(id, userId)
        .run();

      const changes = (result as any)?.meta?.changes ?? 0;
      if (changes === 0) {
        return json({ error: 'Notification not found' }, 404);
      }

      return json({ success: true, id });
    }

    // mark all
    const result = await env.DB.prepare(`
      UPDATE notifications
      SET is_read = 1
      WHERE recipient_id = ? AND (is_read = 0 OR is_read IS NULL)
    `)
      .bind(userId)
      .run();

    const changes = (result as any)?.meta?.changes ?? 0;
    return json({ success: true, updated: changes });
  } catch (err) {
    console.error('PATCH notifications failed:', err);
    return json({ error: 'Failed to mark notifications as read' }, 500);
  }
};

/* ==============================
   DELETE NOTIFICATION
   DELETE /api/notifications?id=123
================================*/
export const onRequestDelete: PagesFunction<Env> = async ({ request, env }) => {
  try {
    const userId = getCallerId(request);
    if (!userId) return json({ error: 'Missing or invalid user id' }, 401);

    const url = new URL(request.url);
    const idRaw = url.searchParams.get('id');
    const notificationId = Number(idRaw);

    if (!idRaw || !Number.isInteger(notificationId) || notificationId <= 0) {
      return json({ error: 'Missing or invalid notification id' }, 400);
    }

    const result = await env.DB.prepare(`
      DELETE FROM notifications
      WHERE id = ? AND recipient_id = ?
    `)
      .bind(notificationId, userId)
      .run();

    const changes = (result as any)?.meta?.changes ?? 0;
    if (changes === 0) {
      return json({ error: 'Notification not found' }, 404);
    }

    return json({ success: true, id: notificationId });
  } catch (err) {
    console.error('DELETE notification failed:', err);
    return json({ error: 'Failed to delete notification' }, 500);
  }
};
