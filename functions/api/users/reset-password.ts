// functions/api/users/reset-password.ts
import type { PagesFunction } from "@cloudflare/workers-types";
import { hashPassword } from "./_password";
import {
  checkAndRecordRateLimit,
  ensurePasswordResetTables,
  getClientIp,
  hashResetToken,
  isValidRawTokenFormat,
} from "../../utils/_passwordReset";

type Env = {
  DB: D1Database;
};

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const json = (
  data: Record<string, unknown>,
  status = 200,
  extraHeaders: Record<string, string> = {}
) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Pragma: "no-cache",
      "Referrer-Policy": "no-referrer",
      ...extraHeaders,
    },
  });

const INVALID_TOKEN_MESSAGE =
  "This password reset link is invalid or has expired. Please request a new one.";

const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const GET_MAX_REQUESTS = 15;
const POST_MAX_REQUESTS = 10;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { status: 204, headers: corsHeaders });

/**
 * GET /api/users/reset-password?token=...
 * Checks whether a reset token is currently valid and unexpired without exposing user info.
 */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  try {
    await ensurePasswordResetTables(env.DB);

    const clientIp = getClientIp(request);
    const ipLimit = await checkAndRecordRateLimit(
      env.DB,
      `reset_check_ip:${clientIp}`,
      GET_MAX_REQUESTS,
      RATE_WINDOW_MS
    );
    if (!ipLimit.allowed) {
      return json(
        {
          valid: false,
          error: "Too many attempts. Please wait a few minutes and try again.",
        },
        429,
        { "Retry-After": String(ipLimit.retryAfterSeconds) }
      );
    }

    const url = new URL(request.url);
    const rawToken = String(url.searchParams.get("token") || "").trim();

    if (!isValidRawTokenFormat(rawToken)) {
      return json({ valid: false, error: INVALID_TOKEN_MESSAGE }, 400);
    }

    const tokenHash = await hashResetToken(rawToken);
    const now = Date.now();

    const record = await env.DB
      .prepare(
        `SELECT id, expires_at, used_at
         FROM password_reset_tokens
         WHERE token_hash = ?
         LIMIT 1`
      )
      .bind(tokenHash)
      .first<{ id: number; expires_at: number; used_at: number | null }>();

    if (!record || record.used_at !== null || Number(record.expires_at) <= now) {
      return json({ valid: false, error: INVALID_TOKEN_MESSAGE }, 400);
    }

    return json({ valid: true }, 200);
  } catch (err: any) {
    console.error("[reset-password GET] Unexpected error:", err?.message || err);
    return json(
      { valid: false, error: "Unable to verify reset link right now." },
      500
    );
  }
};

/**
 * POST /api/users/reset-password
 * Atomically consumes a valid single-use reset token and updates the user's password hash.
 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  try {
    await ensurePasswordResetTables(env.DB);

    const clientIp = getClientIp(request);
    const ipLimit = await checkAndRecordRateLimit(
      env.DB,
      `reset_submit_ip:${clientIp}`,
      POST_MAX_REQUESTS,
      RATE_WINDOW_MS
    );
    if (!ipLimit.allowed) {
      return json(
        {
          error: "Too many password reset attempts. Please wait a few minutes and try again.",
        },
        429,
        { "Retry-After": String(ipLimit.retryAfterSeconds) }
      );
    }

    const body: any = await request.json().catch(() => ({}));
    const rawToken = String(body?.token ?? "").trim();
    const newPassword = String(body?.password ?? "").trim();
    const confirmPassword =
      body?.confirmPassword !== undefined
        ? String(body.confirmPassword).trim()
        : undefined;

    if (!isValidRawTokenFormat(rawToken)) {
      return json({ error: INVALID_TOKEN_MESSAGE }, 400);
    }

    if (!newPassword || newPassword.length < MIN_PASSWORD_LENGTH) {
      return json(
        {
          error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
        },
        400
      );
    }

    if (newPassword.length > MAX_PASSWORD_LENGTH) {
      return json(
        {
          error: `Password must be ${MAX_PASSWORD_LENGTH} characters or fewer.`,
        },
        400
      );
    }

    if (confirmPassword !== undefined && newPassword !== confirmPassword) {
      return json({ error: "Passwords do not match." }, 400);
    }

    const tokenHash = await hashResetToken(rawToken);
    const now = Date.now();

    const record = await env.DB
      .prepare(
        `SELECT id, user_id, expires_at, used_at
         FROM password_reset_tokens
         WHERE token_hash = ?
         LIMIT 1`
      )
      .bind(tokenHash)
      .first<{
        id: number;
        user_id: number;
        expires_at: number;
        used_at: number | null;
      }>();

    if (!record || record.used_at !== null || Number(record.expires_at) <= now) {
      return json({ error: INVALID_TOKEN_MESSAGE }, 400);
    }

    // Atomically mark token as used BEFORE updating password to prevent concurrent reuse
    const consumeResult = await env.DB
      .prepare(
        `UPDATE password_reset_tokens
         SET used_at = ?
         WHERE id = ? AND used_at IS NULL AND expires_at > ?`
      )
      .bind(now, record.id, now)
      .run();

    if (Number(consumeResult.meta?.changes || 0) !== 1) {
      return json({ error: INVALID_TOKEN_MESSAGE }, 400);
    }

    // Hash the new password with the existing PBKDF2-SHA256 helper (salted, 100k iterations)
    const passwordHash = await hashPassword(newPassword);

    const updateResult = await env.DB
      .prepare("UPDATE users SET password_hash = ? WHERE id = ?")
      .bind(passwordHash, record.user_id)
      .run();

    if (Number(updateResult.meta?.changes || 0) !== 1) {
      return json({ error: "Unable to update account password." }, 400);
    }

    // Invalidate any other unused reset tokens belonging to this user
    await env.DB
      .prepare(
        "UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL"
      )
      .bind(now, record.user_id)
      .run()
      .catch(() => {});

    return json(
      {
        success: true,
        message:
          "Your password has been reset successfully. You can now log in with your new password.",
      },
      200
    );
  } catch (err: any) {
    console.error("[reset-password POST] Unexpected error:", err?.message || err);
    return json(
      { error: "Unable to reset password right now. Please try again later." },
      500
    );
  }
};
