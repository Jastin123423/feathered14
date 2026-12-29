// utils/feedDiskCache.ts
// Persistent Cache-First Feed Store (IndexedDB + Synchronous RAM Mirror)
// + HTTP 304 Not Modified Conditional Revalidation + Surgical Dirty Invalidation
// + Persisted Tombstones (200 cap) + 15-Minute Optimistic Overrides

export const FEED_TTL = {
  HOME: 4 * 60 * 1000,       // 4 minutes (240s) - /api/feeds & guest /api/posts
  STORIES: 4 * 60 * 1000,    // 4 minutes (240s) - /api/stories
  EVENTS: 4 * 60 * 1000,     // 4 minutes (240s) - /api/events
  PRODUCTS: 4 * 60 * 1000,   // 4 minutes (240s) - /api/products
  PROFILE: 5 * 60 * 1000,    // 5 minutes (300s) - /api/posts/by-user
} as const;

export interface FeedCacheEntry<T = any> {
  key: string;
  payload: T;
  savedAt: number;
  etag: string | null;
  lastModified: string | null;
  dirty: boolean;
}

export interface LocalPostOverride {
  postId: number;
  updatedAt: number;
  content?: string;
  caption?: string;
  reactions_count?: number;
  likes_count?: number;
  my_reaction?: string | null;
  user_reaction?: string | null;
  liked_by_me?: boolean;
  comments_count?: number;
  shares_count?: number;
  reactions?: any[];
}

export interface LocalEventOverride {
  eventId: number;
  updatedAt: number;
  attendees?: number[];
  interested_ids?: number[];
}

export interface CachedFeedResult<T> {
  data: T | null;
  fromCache: boolean;
  notModified: boolean;
  skippedNetwork: boolean;
  etag: string | null;
  error?: string;
}

const DB_NAME = 'feathered_feed_cache_v1';
const DB_VERSION = 1;
const STORE_NAME = 'streams';

const TOMBSTONES_STORAGE_KEY = 'feathered_deleted_post_ids_v1';
const POST_OVERRIDES_STORAGE_KEY = 'feathered_local_post_overrides_v1';
const EVENT_OVERRIDES_STORAGE_KEY = 'feathered_local_event_overrides_v1';
const SNAPSHOT_PREFIX = 'feathered_snap_v1:';
const MAX_TOMBSTONES = 200;
const OVERRIDE_TTL_MS = 15 * 60 * 1000; // 15 minutes

// Synchronous RAM mirror for zero-latency reads
const ramMirror = new Map<string, FeedCacheEntry<any>>();
const inFlightRequests = new Map<string, Promise<CachedFeedResult<any>>>();

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openFeedDB(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

async function idbGet<T>(key: string): Promise<FeedCacheEntry<T> | null> {
  const db = await openFeedDB();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as FeedCacheEntry<T>) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut<T>(entry: FeedCacheEntry<T>): Promise<void> {
  const db = await openFeedDB();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbDelete(key: string): Promise<void> {
  const db = await openFeedDB();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbClearAll(): Promise<void> {
  const db = await openFeedDB();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// Fast synchronous snapshot fallback for frame-1 cold-start hydration (capped to avoid quota bloat)
function readFastSnapshot<T>(key: string): FeedCacheEntry<T> | null {
  try {
    const raw = localStorage.getItem(SNAPSHOT_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !('payload' in parsed)) return null;
    return parsed as FeedCacheEntry<T>;
  } catch {
    return null;
  }
}

function writeFastSnapshot<T>(key: string, entry: FeedCacheEntry<T>): void {
  try {
    // Only persist compact cold-start snapshots (first 25 items if array) so localStorage stays tiny & fast
    let compactPayload: any = entry.payload;
    if (Array.isArray(entry.payload) && entry.payload.length > 25) {
      compactPayload = entry.payload.slice(0, 25);
    }
    const serialized = JSON.stringify({ ...entry, payload: compactPayload });
    if (serialized.length <= 350_000) {
      localStorage.setItem(SNAPSHOT_PREFIX + key, serialized);
    }
  } catch {
    // Ignore quota errors; IndexedDB holds full payload
  }
}

/**
 * Synchronous read from RAM mirror or lightweight cold-start snapshot.
 * Used for frame-1 instant rendering before any network/IDB work completes.
 */
export function getCachedFeedSync<T>(key: string): FeedCacheEntry<T> | null {
  const mem = ramMirror.get(key);
  if (mem) return mem as FeedCacheEntry<T>;
  const snap = readFastSnapshot<T>(key);
  if (snap) {
    ramMirror.set(key, snap);
    return snap;
  }
  return null;
}

/**
 * Asynchronous read from RAM mirror -> IndexedDB -> snapshot fallback.
 */
export async function getCachedFeed<T>(key: string): Promise<FeedCacheEntry<T> | null> {
  const mem = ramMirror.get(key);
  if (mem) return mem as FeedCacheEntry<T>;
  const disk = await idbGet<T>(key);
  if (disk) {
    ramMirror.set(key, disk);
    return disk;
  }
  const snap = readFastSnapshot<T>(key);
  if (snap) {
    ramMirror.set(key, snap);
    return snap;
  }
  return null;
}

/**
 * Save a feed payload + conditional headers to RAM mirror, IndexedDB, and cold-start snapshot.
 */
export async function setCachedFeed<T>(
  key: string,
  payload: T,
  meta?: { etag?: string | null; lastModified?: string | null; dirty?: boolean; snapshot?: boolean }
): Promise<FeedCacheEntry<T>> {
  const existing = ramMirror.get(key);
  const entry: FeedCacheEntry<T> = {
    key,
    payload,
    savedAt: Date.now(),
    etag: meta?.etag !== undefined ? meta.etag : (existing?.etag ?? null),
    lastModified: meta?.lastModified !== undefined ? meta.lastModified : (existing?.lastModified ?? null),
    dirty: meta?.dirty ?? false,
  };
  ramMirror.set(key, entry);
  if (meta?.snapshot !== false) {
    writeFastSnapshot(key, entry);
  }
  await idbPut(entry);
  return entry;
}

/**
 * Check if a stream is currently fresh (within TTL and not marked dirty).
 */
export function isFeedFreshSync(key: string, ttlMs: number): boolean {
  const entry = getCachedFeedSync(key);
  if (!entry || entry.dirty) return false;
  return Date.now() - entry.savedAt < ttlMs;
}

/**
 * Surgically mark a single feed stream as dirty so its next read bypasses TTL
 * without invalidating other warm streams.
 */
export async function markFeedDirty(key: string): Promise<void> {
  const existing = await getCachedFeed(key);
  if (!existing) return;
  const updated: FeedCacheEntry<any> = { ...existing, dirty: true };
  ramMirror.set(key, updated);
  writeFastSnapshot(key, updated);
  await idbPut(updated);
}

/**
 * Mark all cached streams matching a prefix (e.g. "home_feed:" or "profile_posts:") as dirty.
 */
export async function markFeedsDirtyByPrefix(prefix: string): Promise<void> {
  const keysToMark: string[] = [];
  ramMirror.forEach((_val, k) => {
    if (k.startsWith(prefix)) keysToMark.push(k);
  });
  for (const k of keysToMark) {
    await markFeedDirty(k);
  }
}

export interface FetchCachedFeedOptions<T> {
  streamKey: string;
  url: string;
  ttlMs: number;
  forceRefresh?: boolean;
  headers?: Record<string, string>;
  extractData?: (json: any) => T;
  saveSnapshot?: boolean;
}

/**
 * Cache-First + Conditional HTTP 304 Not Modified fetcher with in-flight deduplication.
 * - Fresh & clean cache: returns immediately (0 KB network, 0 DB queries).
 * - Stale or dirty (when !forceRefresh): sends If-None-Match / If-Modified-Since.
 * - HTTP 304: refreshes savedAt timestamp in RAM + IDB without transferring or re-parsing JSON.
 */
export async function fetchCachedFeed<T>(
  options: FetchCachedFeedOptions<T>
): Promise<CachedFeedResult<T>> {
  const {
    streamKey,
    url,
    ttlMs,
    forceRefresh = false,
    headers = {},
    extractData,
    saveSnapshot = true,
  } = options;

  const existing = await getCachedFeed<T>(streamKey);
  const now = Date.now();

  // 1. Fresh cache short-circuit (0 KB network, 0 DB hits)
  if (!forceRefresh && existing && !existing.dirty && now - existing.savedAt < ttlMs) {
    return {
      data: existing.payload,
      fromCache: true,
      notModified: false,
      skippedNetwork: true,
      etag: existing.etag,
    };
  }

  // 2. Deduplicate concurrent in-flight fetches for the same stream
  const flightKey = `${streamKey}::${forceRefresh ? 'force' : 'cond'}`;
  const inflight = inFlightRequests.get(flightKey);
  if (inflight) {
    return inflight as Promise<CachedFeedResult<T>>;
  }

  const promise = (async (): Promise<CachedFeedResult<T>> => {
    try {
      const reqHeaders: Record<string, string> = {
        Accept: 'application/json',
        ...headers,
      };

      // Attach conditional headers unless caller forced a full refresh or stream is dirty
      if (!forceRefresh && existing && !existing.dirty) {
        if (existing.etag) reqHeaders['If-None-Match'] = existing.etag;
        if (existing.lastModified) reqHeaders['If-Modified-Since'] = existing.lastModified;
      }

      const res = await fetch(url, {
        method: 'GET',
        headers: reqHeaders,
        cache: 'no-store',
      });

      // 3. HTTP 304 Not Modified -> 0 bytes JSON transferred, touch savedAt timestamp
      if (res.status === 304 && existing) {
        const refreshed: FeedCacheEntry<T> = {
          ...existing,
          savedAt: Date.now(),
          etag: res.headers.get('ETag') || existing.etag,
          lastModified: res.headers.get('Last-Modified') || existing.lastModified,
          dirty: false,
        };
        ramMirror.set(streamKey, refreshed);
        if (saveSnapshot) writeFastSnapshot(streamKey, refreshed);
        await idbPut(refreshed);
        return {
          data: refreshed.payload,
          fromCache: true,
          notModified: true,
          skippedNetwork: false,
          etag: refreshed.etag,
        };
      }

      if (!res.ok) {
        if (existing) {
          return {
            data: existing.payload,
            fromCache: true,
            notModified: false,
            skippedNetwork: false,
            etag: existing.etag,
            error: `HTTP ${res.status}`,
          };
        }
        return {
          data: null,
          fromCache: false,
          notModified: false,
          skippedNetwork: false,
          etag: null,
          error: `HTTP ${res.status}`,
        };
      }

      const rawJson = await res.json();
      const parsedData = extractData ? extractData(rawJson) : (rawJson as T);
      const newEtag = res.headers.get('ETag');
      const newLastMod = res.headers.get('Last-Modified');

      await setCachedFeed(streamKey, parsedData, {
        etag: newEtag,
        lastModified: newLastMod,
        dirty: false,
        snapshot: saveSnapshot,
      });

      return {
        data: parsedData,
        fromCache: false,
        notModified: false,
        skippedNetwork: false,
        etag: newEtag,
      };
    } catch (err: any) {
      if (existing) {
        return {
          data: existing.payload,
          fromCache: true,
          notModified: false,
          skippedNetwork: false,
          etag: existing.etag,
          error: err?.message || 'Network error',
        };
      }
      return {
        data: null,
        fromCache: false,
        notModified: false,
        skippedNetwork: false,
        etag: null,
        error: err?.message || 'Network error',
      };
    } finally {
      inFlightRequests.delete(flightKey);
    }
  })();

  inFlightRequests.set(flightKey, promise);
  return promise;
}

/* ============================================================================
   PERSISTED TOMBSTONES (Up to 200 deleted IDs so deleted posts never flash back)
   ============================================================================ */

let deletedIdsCache: number[] | null = null;

function loadDeletedPostIds(): number[] {
  if (deletedIdsCache) return deletedIdsCache;
  try {
    const raw = localStorage.getItem(TOMBSTONES_STORAGE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    deletedIdsCache = Array.isArray(arr)
      ? arr.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0)
      : [];
  } catch {
    deletedIdsCache = [];
  }
  return deletedIdsCache;
}

export function addDeletedPostTombstone(postId: number): void {
  const id = Number(postId);
  if (!Number.isFinite(id) || id <= 0) return;
  const list = loadDeletedPostIds().filter((x) => x !== id);
  list.unshift(id);
  const trimmed = list.slice(0, MAX_TOMBSTONES);
  deletedIdsCache = trimmed;
  try {
    localStorage.setItem(TOMBSTONES_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {}
}

export function getDeletedPostTombstones(): Set<number> {
  return new Set(loadDeletedPostIds());
}

/* ============================================================================
   LOCAL OPTIMISTIC OVERRIDES (15-Minute Window for Likes, Edits, Comments, RSVPs)
   ============================================================================ */

let postOverridesMap: Record<number, LocalPostOverride> | null = null;
let eventOverridesMap: Record<number, LocalEventOverride> | null = null;

function loadPostOverrides(): Record<number, LocalPostOverride> {
  if (postOverridesMap) return postOverridesMap;
  try {
    const raw = localStorage.getItem(POST_OVERRIDES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const now = Date.now();
    const cleaned: Record<number, LocalPostOverride> = {};
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        const entry = v as LocalPostOverride;
        if (entry && now - Number(entry.updatedAt || 0) < OVERRIDE_TTL_MS) {
          cleaned[Number(k)] = entry;
        }
      }
    }
    postOverridesMap = cleaned;
  } catch {
    postOverridesMap = {};
  }
  return postOverridesMap;
}

function savePostOverrides(map: Record<number, LocalPostOverride>): void {
  postOverridesMap = map;
  try {
    localStorage.setItem(POST_OVERRIDES_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

export function setLocalPostOverride(
  postId: number,
  patch: Omit<LocalPostOverride, 'postId' | 'updatedAt'>
): void {
  const id = Number(postId);
  if (!Number.isFinite(id) || id <= 0) return;
  const map = { ...loadPostOverrides() };
  map[id] = {
    ...(map[id] || { postId: id, updatedAt: Date.now() }),
    ...patch,
    postId: id,
    updatedAt: Date.now(),
  };
  savePostOverrides(map);
}

/**
 * Filter out tombstoned posts and overlay fresh optimistic overrides (15-min window)
 * so cached or newly revalidated feeds never flash reverted likes/edits/deletions.
 */
export function applyPostOverrides<T extends { id?: any; post_id?: any }>(items: T[]): T[] {
  if (!Array.isArray(items) || items.length === 0) return items;
  const tombstones = getDeletedPostTombstones();
  const overrides = loadPostOverrides();
  const now = Date.now();
  const hasOverrides = Object.keys(overrides).length > 0;

  if (tombstones.size === 0 && !hasOverrides) return items;

  const out: T[] = [];
  for (const item of items) {
    if (!item) continue;
    const id = Number(item.id ?? item.post_id ?? 0);
    if (id > 0 && tombstones.has(id)) continue;

    const ov = id > 0 ? overrides[id] : undefined;
    if (ov && now - ov.updatedAt < OVERRIDE_TTL_MS) {
      const merged: any = { ...item };
      if (ov.content !== undefined) merged.content = ov.content;
      if (ov.caption !== undefined) merged.caption = ov.caption;
      if (ov.reactions_count !== undefined) merged.reactions_count = ov.reactions_count;
      if (ov.likes_count !== undefined) merged.likes_count = ov.likes_count;
      if (ov.my_reaction !== undefined) merged.my_reaction = ov.my_reaction;
      if (ov.user_reaction !== undefined) merged.user_reaction = ov.user_reaction;
      if (ov.liked_by_me !== undefined) merged.liked_by_me = ov.liked_by_me;
      if (ov.comments_count !== undefined) merged.comments_count = ov.comments_count;
      if (ov.shares_count !== undefined) merged.shares_count = ov.shares_count;
      if (ov.reactions !== undefined) merged.reactions = ov.reactions;
      out.push(merged as T);
    } else {
      out.push(item);
    }
  }
  return out;
}

function loadEventOverrides(): Record<number, LocalEventOverride> {
  if (eventOverridesMap) return eventOverridesMap;
  try {
    const raw = localStorage.getItem(EVENT_OVERRIDES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const now = Date.now();
    const cleaned: Record<number, LocalEventOverride> = {};
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        const entry = v as LocalEventOverride;
        if (entry && now - Number(entry.updatedAt || 0) < OVERRIDE_TTL_MS) {
          cleaned[Number(k)] = entry;
        }
      }
    }
    eventOverridesMap = cleaned;
  } catch {
    eventOverridesMap = {};
  }
  return eventOverridesMap;
}

export function setLocalEventOverride(
  eventId: number,
  patch: Omit<LocalEventOverride, 'eventId' | 'updatedAt'>
): void {
  const id = Number(eventId);
  if (!Number.isFinite(id) || id <= 0) return;
  const map = { ...loadEventOverrides() };
  map[id] = {
    ...(map[id] || { eventId: id, updatedAt: Date.now() }),
    ...patch,
    eventId: id,
    updatedAt: Date.now(),
  };
  eventOverridesMap = map;
  try {
    localStorage.setItem(EVENT_OVERRIDES_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

export function applyEventOverrides<T extends { id?: any }>(events: T[]): T[] {
  if (!Array.isArray(events) || events.length === 0) return events;
  const overrides = loadEventOverrides();
  const now = Date.now();
  if (Object.keys(overrides).length === 0) return events;

  return events.map((ev) => {
    const id = Number(ev?.id || 0);
    const ov = id > 0 ? overrides[id] : undefined;
    if (!ov || now - ov.updatedAt >= OVERRIDE_TTL_MS) return ev;
    return {
      ...ev,
      ...(ov.attendees !== undefined ? { attendees: ov.attendees } : {}),
      ...(ov.interested_ids !== undefined ? { interested_ids: ov.interested_ids } : {}),
    };
  });
}

/**
 * Clear all user-scoped caches, overrides, and snapshots on logout.
 */
export async function clearUserScopedFeedCaches(): Promise<void> {
  ramMirror.clear();
  inFlightRequests.clear();
  deletedIdsCache = [];
  postOverridesMap = {};
  eventOverridesMap = {};

  try {
    localStorage.removeItem(TOMBSTONES_STORAGE_KEY);
    localStorage.removeItem(POST_OVERRIDES_STORAGE_KEY);
    localStorage.removeItem(EVENT_OVERRIDES_STORAGE_KEY);
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(SNAPSHOT_PREFIX)) toRemove.push(k);
    }
    toRemove.forEach((k) => localStorage.removeItem(k));
  } catch {}

  await idbClearAll();
}

export async function deleteCachedFeed(key: string): Promise<void> {
  ramMirror.delete(key);
  try {
    localStorage.removeItem(SNAPSHOT_PREFIX + key);
  } catch {}
  await idbDelete(key);
}
