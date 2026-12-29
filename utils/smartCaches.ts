// utils/smartCaches.ts
// 1. Smart Navigation Cache (SWR + In-Flight Deduplication for Profiles, Posts, Products, Notifications)
// 2. Unified Comment Preview Cache across all 7 content types (90s TTL, survives refresh, 0-comment short-circuit)
// 3. Session-Deduplicated View Tracking (skip self-views, cleared on logout)
// 4. Per-Tab / Per-View Scroll Position Restoration

export const SMART_NAV_TTL = {
  PROFILE: 3 * 60 * 1000,       // 3 minutes
  PROFILE_POSTS: 5 * 60 * 1000, // 5 minutes
  POST: 2 * 60 * 1000,          // 2 minutes
  PRODUCT: 3 * 60 * 1000,       // 3 minutes
  NOTIFICATIONS: 60 * 1000,     // 60 seconds
} as const;

export type CommentItemType =
  | 'post'
  | 'group_post'
  | 'product'
  | 'song'
  | 'event'
  | 'story'
  | 'reel';

interface NavEntry<T = any> {
  data: T;
  savedAt: number;
  ttlMs: number;
}

class SmartNavCache {
  private store = new Map<string, NavEntry>();
  private inflight = new Map<string, Promise<any>>();

  get<T>(key: string): { data: T; isFresh: boolean } | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    return {
      data: entry.data as T,
      isFresh: Date.now() - entry.savedAt < entry.ttlMs,
    };
  }

  set<T>(key: string, data: T, ttlMs: number): void {
    this.store.set(key, { data, savedAt: Date.now(), ttlMs });
  }

  invalidate(key: string): void {
    this.store.delete(key);
  }

  invalidatePrefix(prefix: string): void {
    Array.from(this.store.keys()).forEach((k) => {
      if (k.startsWith(prefix)) this.store.delete(k);
    });
  }

  /**
   * Stale-While-Revalidate fetch with in-flight deduplication.
   * Returns fresh cached value immediately, or stale value while refreshing in background.
   */
  async fetchSWR<T>(
    key: string,
    ttlMs: number,
    fetcher: () => Promise<T>,
    options?: { force?: boolean; onRevalidated?: (data: T) => void }
  ): Promise<T> {
    const force = Boolean(options?.force);
    const cached = this.get<T>(key);

    if (!force && cached?.isFresh) {
      return cached.data;
    }

    const startFetch = (): Promise<T> => {
      const existing = this.inflight.get(key);
      if (existing) return existing as Promise<T>;

      const p = fetcher()
        .then((fresh) => {
          this.set(key, fresh, ttlMs);
          options?.onRevalidated?.(fresh);
          return fresh;
        })
        .finally(() => {
          this.inflight.delete(key);
        });

      this.inflight.set(key, p);
      return p;
    };

    // Stale hit: return stale immediately and refresh in background
    if (!force && cached) {
      startFetch().catch(() => {});
      return cached.data;
    }

    return startFetch();
  }

  clear(): void {
    this.store.clear();
    this.inflight.clear();
  }
}

export const smartNavCache = new SmartNavCache();

/* ============================================================================
   UNIFIED COMMENT PREVIEW CACHE (7 content types, 90s TTL, survives refresh)
   ============================================================================ */

const COMMENT_PREVIEW_TTL_MS = 90 * 1000; // 90 seconds

interface CommentCacheEntry {
  comments: any[];
  savedAt: number;
}

class UnifiedCommentsCache {
  private cache = new Map<string, CommentCacheEntry>();
  private inflight = new Map<string, Promise<any[]>>();

  private makeKey(itemType: CommentItemType, id: number | string): string {
    return `${itemType}:${id}`;
  }

  getFresh(itemType: CommentItemType, id: number | string): any[] | null {
    const entry = this.cache.get(this.makeKey(itemType, id));
    if (!entry) return null;
    if (Date.now() - entry.savedAt >= COMMENT_PREVIEW_TTL_MS) return null;
    return entry.comments;
  }

  set(itemType: CommentItemType, id: number | string, comments: any[]): void {
    if (!Array.isArray(comments)) return;
    this.cache.set(this.makeKey(itemType, id), {
      comments,
      savedAt: Date.now(),
    });
  }

  prependComment(itemType: CommentItemType, id: number | string, comment: any): void {
    const key = this.makeKey(itemType, id);
    const existing = this.cache.get(key)?.comments || [];
    const filtered = existing.filter((c) => Number(c?.id) !== Number(comment?.id));
    this.cache.set(key, {
      comments: [comment, ...filtered],
      savedAt: Date.now(),
    });
  }

  invalidate(itemType: CommentItemType, id: number | string): void {
    this.cache.delete(this.makeKey(itemType, id));
  }

  /**
   * Fetch comments with strict zero-waste rules:
   * 1. NEVER fetches when knownCommentsCount === 0 (returns [] immediately).
   * 2. NEVER fetches when embeddedComments already has >= 1 item (seeds cache & returns).
   * 3. Returns cached comments if within 90s TTL (survives pull-to-refresh).
   * 4. Deduplicates concurrent requests for the same itemType:id.
   */
  async getOrFetch(params: {
    itemType: CommentItemType;
    id: number | string;
    knownCommentsCount?: number;
    embeddedComments?: any[];
    force?: boolean;
    fetcher: () => Promise<any[]>;
  }): Promise<any[]> {
    const { itemType, id, knownCommentsCount, embeddedComments, force = false, fetcher } = params;
    const key = this.makeKey(itemType, id);

    // Rule 1: Never fetch when count is explicitly 0 (unless forced)
    if (!force && typeof knownCommentsCount === 'number' && knownCommentsCount <= 0) {
      return [];
    }

    // Rule 2: Use embedded comments if already present in feed payload (unless forced)
    if (!force && Array.isArray(embeddedComments) && embeddedComments.length > 0) {
      if (!this.getFresh(itemType, id)) {
        this.set(itemType, id, embeddedComments);
      }
      return embeddedComments;
    }

    // Rule 3: Return fresh 90s cached preview
    if (!force) {
      const cached = this.getFresh(itemType, id);
      if (cached) return cached;
    }

    // Rule 4: Deduplicate in-flight requests
    const existingFlight = this.inflight.get(key);
    if (existingFlight) return existingFlight;

    const p = fetcher()
      .then((list) => {
        const safeList = Array.isArray(list) ? list : [];
        this.set(itemType, id, safeList);
        return safeList;
      })
      .catch(() => this.cache.get(key)?.comments || [])
      .finally(() => {
        this.inflight.delete(key);
      });

    this.inflight.set(key, p);
    return p;
  }

  clear(): void {
    this.cache.clear();
    this.inflight.clear();
  }
}

export const commentsCache = new UnifiedCommentsCache();

/* ============================================================================
   SESSION-DEDUPLICATED VIEW TRACKING (Skip self-views, cleared on logout)
   ============================================================================ */

class PostViewTracker {
  private viewedKeys = new Set<string>();

  hasTracked(itemType: string, id: number | string): boolean {
    return this.viewedKeys.has(`${itemType}:${id}`);
  }

  /**
   * Fires a view ping at most once per session per item, skipping self-views.
   */
  trackView(params: {
    itemType: 'post' | 'reel' | 'video' | 'group_post';
    id: number | string;
    authorId?: number | string | null;
    viewerId?: number | string | null;
    onFire: () => void | Promise<any>;
  }): boolean {
    const { itemType, id, authorId, viewerId, onFire } = params;
    const numericId = Number(id);
    if (!Number.isFinite(numericId) || numericId <= 0) return false;

    // Skip self-views
    if (
      authorId != null &&
      viewerId != null &&
      Number(authorId) > 0 &&
      Number(viewerId) > 0 &&
      Number(authorId) === Number(viewerId)
    ) {
      return false;
    }

    const key = `${itemType}:${numericId}`;
    if (this.viewedKeys.has(key)) return false;

    this.viewedKeys.add(key);
    try {
      const res = onFire();
      if (res && typeof (res as Promise<any>).catch === 'function') {
        (res as Promise<any>).catch(() => {
          // Allow retry only if network completely failed? Keep in Set to avoid spam.
        });
      }
    } catch {}
    return true;
  }

  clear(): void {
    this.viewedKeys.clear();
  }
}

export const postViewTracker = new PostViewTracker();

/* ============================================================================
   PER-TAB / VIEW SCROLL POSITION RESTORATION
   ============================================================================ */

const scrollPositionMap = new Map<string, number>();

export function saveScrollPosition(viewKey: string, y?: number): void {
  if (typeof window === 'undefined') return;
  const pos = typeof y === 'number' ? y : window.scrollY;
  scrollPositionMap.set(viewKey, Math.max(0, pos));
}

export function getSavedScrollPosition(viewKey: string): number {
  return scrollPositionMap.get(viewKey) ?? 0;
}

export function restoreScrollPosition(viewKey: string): void {
  if (typeof window === 'undefined') return;
  const y = scrollPositionMap.get(viewKey) ?? 0;
  requestAnimationFrame(() => {
    window.scrollTo({ top: y, behavior: 'auto' });
  });
}

export function clearScrollPositions(): void {
  scrollPositionMap.clear();
}

/**
 * Convenience helper to wipe all user-scoped in-memory caches on logout.
 */
export function clearAllSmartCaches(): void {
  smartNavCache.clear();
  commentsCache.clear();
  postViewTracker.clear();
  clearScrollPositions();
}
