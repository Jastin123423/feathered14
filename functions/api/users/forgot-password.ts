// functions/api/users/forgot-password.ts
import type { PagesFunction } from "@cloudflare/workers-types";
import { sendPasswordResetEmail } from "../../utils/_brevo";
import {
  PASSWORD_RESET_TTL_MS,
  GENERIC_FORGOT_PASSWORD_MESSAGE,
  checkAndRecordRateLimit,
  ensurePasswordResetTables,
  generateSecureResetToken,
  getClientIp,
  hashResetToken,
  isValidEmailAddress,
  resolveTrustedAppOrigin,
} from "../../utils/_passwordReset";

type Env = {
  DB: D1Database;
  BREVO_API_KEY: string;
  APP_URL?: string;
};

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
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

const IP_MAX_REQUESTS = 5;
const EMAIL_MAX_REQUESTS = 3;
const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { status: 204, headers: corsHeaders });

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  try {
    if (!env.BREVO_API_KEY || !env.BREVO_API_KEY.trim()) {
      console.error("[forgot-password] BREVO_API_KEY is not configured in environment.");
      return json(
        { error: "Password reset service is temporarily unavailable. Please try again later." },
        503
      );
    }

    await ensurePasswordResetTables(env.DB);

    // Rate limit by client IP before processing
    const clientIp = getClientIp(request);
    const ipLimit = await checkAndRecordRateLimit(
      env.DB,
      `forgot_ip:${clientIp}`,
      IP_MAX_REQUESTS,
      RATE_WINDOW_MS
    );
    if (!ipLimit.allowed) {
      return json(
        {
          error:
            "Too many password reset requests. Please wait a few minutes before trying again.",
        },
        429,
        { "Retry-After": String(ipLimit.retryAfterSeconds) }
      );
    }

    const body: any = await request.json().catch(() => ({}));
    const email = String(body?.email ?? "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "");

    if (!isValidEmailAddress(email)) {
      return json({ error: "Please enter a valid email address." }, 400);
    }

    // Per-email rate limit (using hashed email key).
    // Returns the same generic 200 message on limit to prevent email enumeration.
    const emailHash = await hashResetToken(email);
    const emailLimit = await checkAndRecordRateLimit(
      env.DB,
      `forgot_email:${emailHash}`,
      EMAIL_MAX_REQUESTS,
      RATE_WINDOW_MS
    );
    if (!emailLimit.allowed) {
      return json(
        { success: true, message: GENERIC_FORGOT_PASSWORD_MESSAGE },
        200
      );
    }

    const user = await env.DB
      .prepare(
        "SELECT id, username, name, email, password_hash, role FROM users WHERE lower(email) = ? LIMIT 1"
      )
      .bind(email)
      .first<{
        id: number;
        username?: string | null;
        name?: string | null;
        email: string;
        password_hash?: string | null;
        role?: string | null;
      }>();

    // Prevent email enumeration: return identical response when account does not exist
    // or is a synthetic/brand account that does not use email password login.
    const storedHash = String(user?.password_hash || "");
    const isSyntheticAccount =
      !user ||
      storedHash.startsWith("BRAND_ACCOUNT_") ||
      String(user.email || "").endsWith("@phone.local");

    if (isSyntheticAccount) {
      return json(
        { success: true, message: GENERIC_FORGOT_PASSWORD_MESSAGE },
        200
      );
    }

    const now = Date.now();
    const expiresAt = now + PASSWORD_RESET_TTL_MS;
    const rawToken = generateSecureResetToken();
    const tokenHash = await hashResetToken(rawToken);

    // Invalidate any previously issued unused reset tokens for this user
    await env.DB
      .prepare(
        "UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL"
      )
      .bind(now, user.id)
      .run();

    // Clean up old expired tokens (older than 24h)
    await env.DB
      .prepare("DELETE FROM password_reset_tokens WHERE expires_at < ?")
      .bind(now - 24 * 60 * 60 * 1000)
      .run()
      .catch(() => {});

    // Persist ONLY the SHA-256 hash of the token (never the raw token)
    const insertResult = await env.DB
      .prepare(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, used_at, created_at, request_ip)
         VALUES (?, ?, ?, NULL, ?, ?)`
      )
      .bind(user.id, tokenHash, expiresAt, now, clientIp)
      .run();

    const insertedTokenId = insertResult.meta?.last_row_id;
    const appOrigin = resolveTrustedAppOrigin(env.APP_URL);
    const resetUrl = `${appOrigin}/reset-password?token=${rawToken}`;

    const recipientName =
      String(user.name || "").trim() ||
      String(user.username || "").trim() ||
      "Feathered Member";

    const emailResult = await sendPasswordResetEmail({
      apiKey: env.BREVO_API_KEY.trim(),
      toEmail: user.email,
      toName: recipientName,
      resetUrl,
    });

    if (!emailResult.ok) {
      // Remove dangling token if email failed to send; log sanitized details server-side
      if (insertedTokenId) {
        await env.DB
          .prepare("DELETE FROM password_reset_tokens WHERE id = ?")
          .bind(insertedTokenId)
          .run()
          .catch(() => {});
      }
      console.error(
        `[forgot-password] Brevo email delivery failed (HTTP ${emailResult.status}): ${emailResult.error || "Unknown error"}`
      );
    }

    // Always return identical generic message to prevent email enumeration
    return json(
      { success: true, message: GENERIC_FORGOT_PASSWORD_MESSAGE },
      200
    );
  } catch (err: any) {
    console.error("[forgot-password] Unexpected error:", err?.message || err);
    return json(
      { error: "Unable to process your request right now. Please try again later." },
      500
    );
  }
};
