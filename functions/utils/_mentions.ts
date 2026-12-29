import { createNotification } from "./createNotification";

const MAX_MENTIONS_PER_ITEM = 20;
const MAX_CANDIDATE_LEN = 64;

export const MENTION_NOTIFICATION_MESSAGE = "Mentioned you, See what is all about";

export interface MentionSlot {
  /** 1-word handle/name candidate (lowercase, without leading @) */
  one: string;
  /** Optional 2-word full-name candidate (lowercase) */
  two?: string;
  /** Optional 3-word full-name candidate (lowercase) */
  three?: string;
}

const stripTrailingPunct = (s: string) =>
  s.replace(/[.,!?;:)\]}"']+$/g, "").trim();

/**
 * Extracts @mention candidates from free text safely (linear scan, no ReDoS).
 * Ignores email addresses (requires @ at start of string or after non-identifier char).
 * Supports both @username handles (@jastin_beda) and multi-word full names (@Jastin Beda).
 */
export function extractMentionSlots(rawText: unknown): MentionSlot[] {
  if (typeof rawText !== "string") return [];
  const text = rawText.trim();
  if (!text || !text.includes("@")) return [];

  const slots: MentionSlot[] = [];
  // Match '@' preceded by start-of-string or a non-word/non-email char
  const atRegex = /(^|[^A-Za-z0-9._%+-])@([A-Za-z0-9._-]{1,50})/g;
  let match: RegExpExecArray | null;

  while ((match = atRegex.exec(text)) !== null) {
    if (slots.length >= MAX_MENTIONS_PER_ITEM) break;

    const firstRaw = stripTrailingPunct(match[2] || "");
    if (!firstRaw || firstRaw.length > MAX_CANDIDATE_LEN) continue;

    const one = firstRaw.toLowerCase();
    const slot: MentionSlot = { one };

    // Inspect up to 2 following space-separated words for full-name mentions like "@Jastin Beda"
    const afterIndex = match.index + match[0].length;
    const remainder = text.slice(afterIndex, afterIndex + 80);
    const tailMatch = remainder.match(/^([ \t]+([A-Za-z0-9'’-]{1,32}))(?:([ \t]+([A-Za-z0-9'’-]{1,32})))?/);

    if (tailMatch) {
      const w2 = stripTrailingPunct(tailMatch[2] || "");
      if (w2 && !w2.startsWith("@")) {
        const two = `${one} ${w2.toLowerCase()}`;
        if (two.length <= MAX_CANDIDATE_LEN) {
          slot.two = two;
        }
        const w3 = stripTrailingPunct(tailMatch[4] || "");
        if (w3 && !w3.startsWith("@")) {
          const three = `${two} ${w3.toLowerCase()}`;
          if (three.length <= MAX_CANDIDATE_LEN) {
            slot.three = three;
          }
        }
      }
    }

    slots.push(slot);
  }

  return slots;
}

/**
 * Resolves mentioned user IDs from text @mentions and optional explicit user ID list.
 * Runs at most 1 parameterized DB lookup per request.
 */
export async function resolveMentionedUserIds(
  env: { DB: D1Database },
  rawText: unknown,
  actorId: number,
  explicitMentionIds?: unknown
): Promise<number[]> {
  if (!env?.DB) return [];

  const resolvedIds = new Set<number>();

  // 1) Optional explicit mention IDs passed by client (validate existence in DB)
  const explicitIds: number[] = [];
  if (Array.isArray(explicitMentionIds)) {
    for (const raw of explicitMentionIds) {
      if (explicitIds.length >= MAX_MENTIONS_PER_ITEM) break;
      const id = Number(typeof raw === "object" && raw !== null ? (raw as any).id ?? (raw as any).user_id : raw);
      if (Number.isFinite(id) && id > 0 && id !== actorId && !explicitIds.includes(id)) {
        explicitIds.push(id);
      }
    }
  }

  if (explicitIds.length > 0) {
    try {
      const placeholders = explicitIds.map(() => "?").join(",");
      const { results } = await env.DB.prepare(
        `SELECT id FROM users WHERE id IN (${placeholders})`
      )
        .bind(...explicitIds)
        .all();
      for (const row of (results || []) as any[]) {
        const uid = Number(row.id);
        if (uid > 0 && uid !== actorId) resolvedIds.add(uid);
      }
    } catch (e) {
      console.error("[MENTIONS] Explicit ID lookup failed:", e);
    }
  }

  // 2) Extract @mention slots from text
  const slots = extractMentionSlots(rawText);
  if (slots.length === 0) {
    return Array.from(resolvedIds).slice(0, MAX_MENTIONS_PER_ITEM);
  }

  const candidateSet = new Set<string>();
  for (const s of slots) {
    candidateSet.add(s.one);
    if (s.two) candidateSet.add(s.two);
    if (s.three) candidateSet.add(s.three);
  }

  const candidates = Array.from(candidateSet).slice(0, MAX_MENTIONS_PER_ITEM * 3);
  if (candidates.length === 0) {
    return Array.from(resolvedIds).slice(0, MAX_MENTIONS_PER_ITEM);
  }

  try {
    const placeholders = candidates.map(() => "?").join(",");
    const { results } = await env.DB.prepare(
      `SELECT id,
              LTRIM(LOWER(TRIM(COALESCE(username, ''))), '@') AS username_norm,
              LOWER(TRIM(COALESCE(name, ''))) AS name_norm
       FROM users
       WHERE LTRIM(LOWER(TRIM(COALESCE(username, ''))), '@') IN (${placeholders})
          OR LOWER(TRIM(COALESCE(name, ''))) IN (${placeholders})`
    )
      .bind(...candidates, ...candidates)
      .all();

    const byUsername = new Map<string, number>();
    const byName = new Map<string, number>();

    for (const row of (results || []) as any[]) {
      const uid = Number(row.id);
      if (!Number.isFinite(uid) || uid <= 0) continue;
      const uNorm = String(row.username_norm || "").trim();
      const nNorm = String(row.name_norm || "").trim();
      if (uNorm && !byUsername.has(uNorm)) byUsername.set(uNorm, uid);
      if (nNorm && !byName.has(nNorm)) byName.set(nNorm, uid);
    }

    // Resolve each slot with longest-match priority so "@Jastin Beda" matches
    // "Jastin Beda" instead of another user named "jastin".
    for (const s of slots) {
      let matchedId = 0;
      if (s.three && byName.has(s.three)) {
        matchedId = byName.get(s.three)!;
      } else if (s.two && byName.has(s.two)) {
        matchedId = byName.get(s.two)!;
      } else if (byUsername.has(s.one)) {
        matchedId = byUsername.get(s.one)!;
      } else if (byName.has(s.one)) {
        matchedId = byName.get(s.one)!;
      }

      if (matchedId > 0 && matchedId !== actorId) {
        resolvedIds.add(matchedId);
      }
    }
  } catch (e) {
    console.error("[MENTIONS] User resolution query failed:", e);
  }

  return Array.from(resolvedIds).slice(0, MAX_MENTIONS_PER_ITEM);
}

export interface NotifyMentionsParams {
  env: any;
  actorId: number;
  text: unknown;
  /** Target content type to open when clicked: post | group_post | reel | story | event | song | product */
  entityType: "post" | "group_post" | "reel" | "story" | "event" | "song" | "product";
  /** Target content ID to open when clicked (e.g., post_id, group_post_id, event_id, etc.) */
  entityId: number;
  /** Optional parent_id stored on notification (e.g., group_id for group_post, or comment_id for comment) */
  parentId?: number | string | null;
  /** Optional comment ID to make group_key unique per comment */
  commentId?: number | null;
  /** Optional explicit user IDs passed by client */
  explicitMentionIds?: unknown;
  /** Optional Cloudflare Pages waitUntil function */
  waitUntil?: (promise: Promise<any>) => void;
}

/**
 * Finds all @mentioned users in post/comment text and sends each a mention
 * notification ("Mentioned you, See what is all about") pointing directly to
 * the post/comment's parent content so clicking opens where they were mentioned.
 */
export async function notifyMentionedUsers(params: NotifyMentionsParams): Promise<number[]> {
  const {
    env,
    actorId,
    text,
    entityType,
    entityId,
    parentId = null,
    commentId = null,
    explicitMentionIds,
    waitUntil,
  } = params;

  if (!env?.DB || !actorId || !entityId) return [];

  const recipientIds = await resolveMentionedUserIds(
    env,
    text,
    actorId,
    explicitMentionIds
  );
  if (recipientIds.length === 0) return [];

  const notifCtx = waitUntil ? ({ waitUntil } as any) : undefined;
  const groupKey = commentId
    ? `mention:${entityType}:${entityId}:c:${commentId}`
    : `mention:${entityType}:${entityId}`;

  for (const recipientId of recipientIds) {
    if (!recipientId || recipientId === actorId) continue;
    try {
      await createNotification(
        env,
        recipientId,
        actorId,
        "mention",
        entityType,
        entityId,
        groupKey,
        MENTION_NOTIFICATION_MESSAGE,
        notifCtx,
        parentId
      );
    } catch (e) {
      console.error("[MENTIONS] Failed to notify user", recipientId, e);
    }
  }

  return recipientIds;
}
