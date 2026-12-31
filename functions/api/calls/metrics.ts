// functions/api/calls/metrics.ts
// Privacy-safe call connectivity & TURN bandwidth cost monitoring endpoint.
// - POST: Records direct vs TURN relay path and byte totals per call (never audio/video/SDP/secrets).
// - GET:  Returns aggregate direct vs relay stats (admins see all calls; users see their own).
import type { PagesFunction } from "@cloudflare/workers-types";
import {
  buildCallCors,
  CALL_ADMIN_ROLES,
  ensureCallUsageTable,
  recordCallUsage,
  type CallUsageEntry,
} from "../../utils/_callUsage";

type Env = { DB: D1Database };

const safeNum = (v: unknown, fb = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.floor(n) : fb;
};

const safeStr = (v: unknown) => (typeof v === "string" ? v.trim() : "");

const VALID_EVENTS = new Set<CallUsageEntry["event"]>([
  "connected",
  "path_changed",
  "turn_requested",
  "turn_reused",
  "ended",
]);

const VALID_CONN_TYPES = new Set(["direct", "relay", "failed", "unknown"]);
const VALID_CAND_TYPES = new Set(["host", "srflx", "prflx", "relay", "unknown"]);
const VALID_PROTOCOLS = new Set(["udp", "tcp", "tls", "unknown"]);

export const onRequest: PagesFunction<Env> = async (ctx) => {
  const cors = buildCallCors(ctx.request, "GET,POST,OPTIONS", false);
  const json = (data: any, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: {
        ...cors,
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });

  if (ctx.request.method === "OPTIONS") {
    return new Response("", { status: 204, headers: cors });
  }

  const me = safeNum(ctx.request.headers.get("x-user-id"));
  if (!me) return json({ error: "Missing x-user-id" }, 401);

  if (ctx.request.method === "POST") {
    const body: any = await ctx.request.json().catch(() => ({}));
    const call_id = safeStr(body?.call_id).slice(0, 128);
    const eventRaw = safeStr(body?.event) as CallUsageEntry["event"];
    if (!call_id || !VALID_EVENTS.has(eventRaw)) {
      return json({ error: "Bad request" }, 400);
    }

    // Verify caller participated in the call
    const callRow = await ctx.env.DB.prepare(
      `SELECT caller_id, callee_id FROM calls WHERE id=? LIMIT 1`
    )
      .bind(call_id)
      .first<any>();

    if (!callRow) return json({ error: "Call not found" }, 404);
    const caller = safeNum(callRow.caller_id);
    const callee = safeNum(callRow.callee_id);
    if (me !== caller && me !== callee) return json({ error: "Forbidden" }, 403);

    const connRaw = safeStr(body?.connection_type).toLowerCase();
    const candRaw = safeStr(body?.candidate_type).toLowerCase();
    const protoRaw = safeStr(body?.protocol).toLowerCase();

    await recordCallUsage(ctx.env.DB, {
      call_id,
      user_id: me,
      event: eventRaw,
      call_mode: body?.call_mode === "voice" ? "voice" : "video",
      connection_type: (VALID_CONN_TYPES.has(connRaw) ? connRaw : "unknown") as any,
      candidate_type: (VALID_CAND_TYPES.has(candRaw) ? candRaw : "unknown") as any,
      protocol: (VALID_PROTOCOLS.has(protoRaw) ? protoRaw : "unknown") as any,
      turn_fallback_used: Boolean(body?.turn_fallback_used),
      duration_sec: safeNum(body?.duration_sec, 0),
      bytes_sent: safeNum(body?.bytes_sent, 0),
      bytes_received: safeNum(body?.bytes_received, 0),
      relay_bytes_sent: safeNum(body?.relay_bytes_sent, 0),
      relay_bytes_received: safeNum(body?.relay_bytes_received, 0),
      ice_restarts: safeNum(body?.ice_restarts, 0),
    });

    return json({ ok: true });
  }

  if (ctx.request.method === "GET") {
    const url = new URL(ctx.request.url);
    const days = Math.min(Math.max(safeNum(url.searchParams.get("days"), 7), 1), 90);
    const ready = await ensureCallUsageTable(ctx.env.DB);
    if (!ready) {
      return json({ ok: true, days, summary: { total_calls: 0, direct_calls: 0, relay_calls: 0 } });
    }

    const userRow = await ctx.env.DB.prepare(
      `SELECT role FROM users WHERE id=? LIMIT 1`
    )
      .bind(me)
      .first<any>()
      .catch(() => null);
    const role = safeStr(userRow?.role).toLowerCase();
    const isAdmin = CALL_ADMIN_ROLES.has(role);

    const whereClause = isAdmin
      ? `created_at >= datetime('now', ?)`
      : `created_at >= datetime('now', ?) AND user_id = ?`;
    const dateExpr = `-${days} days`;
    const bindArgs: any[] = isAdmin ? [dateExpr] : [dateExpr, me];

    const summaryRes = await ctx.env.DB.prepare(
      `SELECT
        COUNT(DISTINCT CASE WHEN event IN ('connected', 'ended') THEN call_id END) AS total_calls,
        COUNT(DISTINCT CASE WHEN event = 'connected' AND connection_type = 'direct' THEN call_id END) AS direct_calls,
        COUNT(DISTINCT CASE WHEN event IN ('connected', 'path_changed', 'ended') AND (connection_type = 'relay' OR turn_fallback_used = 1) THEN call_id END) AS relay_calls,
        SUM(CASE WHEN event = 'turn_requested' THEN 1 ELSE 0 END) AS turn_credential_requests,
        SUM(CASE WHEN event = 'turn_reused' THEN 1 ELSE 0 END) AS turn_credential_reuses,
        SUM(CASE WHEN event = 'ended' THEN bytes_sent + bytes_received ELSE 0 END) AS total_bytes,
        SUM(CASE WHEN event = 'ended' THEN relay_bytes_sent + relay_bytes_received ELSE 0 END) AS total_relay_bytes,
        SUM(CASE WHEN event = 'ended' THEN duration_sec ELSE 0 END) AS total_duration_sec
      FROM call_usage_logs
      WHERE ${whereClause}`
    )
      .bind(...bindArgs)
      .first<any>()
      .catch(() => null);

    const protoRes = await ctx.env.DB.prepare(
      `SELECT protocol, COUNT(DISTINCT call_id) AS calls
       FROM call_usage_logs
       WHERE ${whereClause} AND event IN ('connected', 'path_changed')
       GROUP BY protocol`
    )
      .bind(...bindArgs)
      .all<any>()
      .catch(() => ({ results: [] }));

    const modeRes = await ctx.env.DB.prepare(
      `SELECT call_mode, connection_type, COUNT(DISTINCT call_id) AS calls
       FROM call_usage_logs
       WHERE ${whereClause} AND event = 'ended'
       GROUP BY call_mode, connection_type`
    )
      .bind(...bindArgs)
      .all<any>()
      .catch(() => ({ results: [] }));

    const recentRes = await ctx.env.DB.prepare(
      `SELECT call_id, event, call_mode, connection_type, candidate_type, protocol,
              turn_fallback_used, duration_sec, bytes_sent, bytes_received,
              relay_bytes_sent, relay_bytes_received, ice_restarts, created_at
       FROM call_usage_logs
       WHERE ${whereClause}
       ORDER BY id DESC
       LIMIT 25`
    )
      .bind(...bindArgs)
      .all<any>()
      .catch(() => ({ results: [] }));

    const totalCalls = safeNum(summaryRes?.total_calls, 0);
    const relayCalls = safeNum(summaryRes?.relay_calls, 0);
    const directCalls = Math.max(0, safeNum(summaryRes?.direct_calls, 0));
    const totalRelayBytes = safeNum(summaryRes?.total_relay_bytes, 0);
    const totalBytes = safeNum(summaryRes?.total_bytes, 0);
    const relayMb = Number((totalRelayBytes / (1024 * 1024)).toFixed(2));
    const relayGb = Number((totalRelayBytes / (1024 * 1024 * 1024)).toFixed(4));

    return json({
      ok: true,
      days,
      scope: isAdmin ? "global" : "self",
      summary: {
        total_calls: totalCalls,
        direct_calls: directCalls,
        relay_calls: relayCalls,
        direct_pct: totalCalls > 0 ? Number(((directCalls / totalCalls) * 100).toFixed(1)) : 0,
        relay_pct: totalCalls > 0 ? Number(((relayCalls / totalCalls) * 100).toFixed(1)) : 0,
        turn_credential_requests: safeNum(summaryRes?.turn_credential_requests, 0),
        turn_credential_reuses: safeNum(summaryRes?.turn_credential_reuses, 0),
        total_bytes: totalBytes,
        total_relay_bytes: totalRelayBytes,
        estimated_relay_mb: relayMb,
        estimated_relay_gb: relayGb,
        total_duration_sec: safeNum(summaryRes?.total_duration_sec, 0),
      },
      by_protocol: protoRes?.results || [],
      by_mode: modeRes?.results || [],
      recent: recentRes?.results || [],
    });
  }

  return json({ error: "Method not allowed" }, 405);
};
