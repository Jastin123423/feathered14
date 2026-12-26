// functions/utils/_passwordReset.ts
// Shared secure token generation, SHA-256 token hashing, D1 table setup, and rate limiting.

export const PASSWORD_RESET_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const TRUSTED_APP_ORIGIN = "https://featheredsocial.site";

export const GENERIC_FORGOT_PASSWORD_MESSAGE =
  "If an account with that email exists, we've sent a password reset link. Please check your inbox and spam folder.";

const hex = (arr: Uint8Array) =>
  Array.from(arr)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

export function generateSecureResetToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32)); // 256 bits of entropy
  return hex(bytes);
}

export async function hashResetToken(rawToken: string): Promise<string> {
  const enc = new TextEncoder();
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(rawToken));
  return hex(new Uint8Array(buf));
}

export function isValidRawTokenFormat(token: string): boolean {
  return /^[a-f0-9]{64}$/.test(token);
}

export function isValidEmailAddress(email: string): boolean {
  if (!email || email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

export function getClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp && cfIp.trim()) return cfIp.trim().slice(0, 64);

  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded && forwarded.trim()) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }

  return "unknown";
}

/**
 * Resolves the reset link origin strictly from trusted configuration,
 * never from untrusted Host or Origin headers (prevents host-header poisoning).
 */
export function resolveTrustedAppOrigin(configuredAppUrl?: string): string {
  const candidate = String(configuredAppUrl || "").trim();
  if (candidate) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "https:") {
        return parsed.origin;
      }
      if (
        parsed.protocol === "http:" &&
        (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
      ) {
        return parsed.origin;
      }
    } catch {
      // Fall back to default production domain
    }
  }
  return TRUSTED_APP_ORIGIN;
}

export async function ensurePasswordResetTables(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        created_at INTEGER NOT NULL,
        request_ip TEXT
      )`
    )
    .run();

  await db
    .prepare(
      `CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_id
       ON password_reset_tokens(user_id)`
    )
    .run();

  await db
    .prepare(
      `CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_expires_at
       ON password_reset_tokens(expires_at)`
    )
    .run();

  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS password_reset_rate_limits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bucket_key TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`
    )
    .run();

  await db
    .prepare(
      `CREATE INDEX IF NOT EXISTS idx_password_reset_rate_limits_bucket
       ON password_reset_rate_limits(bucket_key, created_at)`
    )
    .run();
}

export async function checkAndRecordRateLimit(
  db: D1Database,
  bucketKey: string,
  maxRequests: number,
  windowMs: number
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const now = Date.now();
  const windowStart = now - windowMs;
  const cleanupCutoff = now - 60 * 60 * 1000; // prune rows older than 1 hour

  // Opportunistic cleanup of expired rate-limit entries
  await db
    .prepare("DELETE FROM password_reset_rate_limits WHERE created_at < ?")
    .bind(cleanupCutoff)
    .run()
    .catch(() => {});

  const row = await db
    .prepare(
      `SELECT COUNT(*) AS cnt, MIN(created_at) AS oldest
       FROM password_reset_rate_limits
       WHERE bucket_key = ? AND created_at >= ?`
    )
    .bind(bucketKey, windowStart)
    .first<{ cnt: number; oldest: number | null }>();

  const count = Number(row?.cnt || 0);
  if (count >= maxRequests) {
    const oldest = Number(row?.oldest || now);
    const retryAfterMs = Math.max(1000, oldest + windowMs - now);
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }

  await db
    .prepare(
      "INSERT INTO password_reset_rate_limits (bucket_key, created_at) VALUES (?, ?)"
    )
    .bind(bucketKey, now)
    .run();

  return { allowed: true, retryAfterSeconds: 0 };
}
