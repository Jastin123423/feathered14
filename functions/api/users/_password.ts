// functions/api/users/_password.ts
//
// PBKDF2 password hashing for Cloudflare Workers.
// Stored format: pbkdf2$<saltHex>$<hashHex>

const hex = (arr: Uint8Array) =>
  Array.from(arr)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

const hexToBytes = (hexStr: string): Uint8Array => {
  const matches = hexStr.match(/.{2}/g);
  if (!matches) return new Uint8Array(0);
  return new Uint8Array(matches.map((b) => parseInt(b, 16)));
};

export const hashPassword = async (password: string): Promise<string> => {
  const enc = new TextEncoder();

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const salt = crypto.getRandomValues(new Uint8Array(16));

  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations: 100_000,
      hash: "SHA-256",
    },
    keyMaterial,
    256
  );

  return `pbkdf2$${hex(salt)}$${hex(new Uint8Array(bits))}`;
};

export const sha256Hex = async (value: string): Promise<string> => {
  const enc = new TextEncoder();
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(value));
  return hex(new Uint8Array(buf));
};

export const timingSafeEqualHex = (a: string, b: string): boolean => {
  const left = String(a || "");
  const right = String(b || "");
  if (left.length === 0 || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
};

export const verifyPassword = async (
  password: string,
  stored: string
): Promise<boolean> => {
  try {
    const parts = String(stored || "").split("$");
    if (parts.length !== 3) return false;

    const [scheme, saltHex, hashHex] = parts;
    if (scheme !== "pbkdf2" || !saltHex || !hashHex) return false;

    const salt = hexToBytes(saltHex);
    const enc = new TextEncoder();

    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      enc.encode(password),
      "PBKDF2",
      false,
      ["deriveBits"]
    );

    const bits = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt,
        iterations: 100_000,
        hash: "SHA-256",
      },
      keyMaterial,
      256
    );

    const computed = hex(new Uint8Array(bits));
    return timingSafeEqualHex(computed, hashHex);
  } catch {
    return false;
  }
};

/**
 * Verifies a password against either the PBKDF2 format (`pbkdf2$salt$hash`)
 * or existing legacy SHA-256 hex hashes stored by signup.ts.
 */
export const verifyStoredPassword = async (
  password: string,
  stored: string
): Promise<boolean> => {
  const hash = String(stored || "");
  if (!hash || hash.startsWith("BRAND_ACCOUNT_")) {
    return false;
  }

  if (hash.startsWith("pbkdf2$")) {
    return verifyPassword(password, hash);
  }

  // Legacy SHA-256 hex format (64 lowercase hex characters)
  if (/^[a-f0-9]{64}$/i.test(hash)) {
    const incomingHash = await sha256Hex(password);
    return timingSafeEqualHex(incomingHash, hash.toLowerCase());
  }

  return false;
};
