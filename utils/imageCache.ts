// utils/imageCache.ts
// Feathered 3-Tier Distance-Based Media Engine ("Strict 0 KB Unseen Rule")
// - NONE: 0 KB downloaded (lightweight placeholder)
// - THUMB_ONLY: tiny thumbnail after 45ms scroll-velocity settle debounce (cancels on fast fling)
// - FEED: crisp feed variant with cached thumbnail underneath for zero-flash swap

const CACHE_NAME = 'unera-images-v1';
const SW_MEDIA_CACHE_NAME = 'media-feathered-sw-v5';
const CACHE_DURATION = 365 * 24 * 60 * 60 * 1000; // 1 year
const SCROLL_SETTLE_DEBOUNCE_MS = 45;

export type MediaLoadTier = 'none' | 'thumb' | 'feed';

const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|3gp|avi|mkv|m3u8)(\?|$)/i;

/**
 * Guards against accidentally putting a video URL into an <img> tag or image preloader.
 */
export function isSafeImageUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined') return false;
  if (VIDEO_EXT_RE.test(trimmed)) return false;
  return true;
}

/**
 * Single-pass deduplication: when thumbUrl === feedUrl (or thumbUrl is absent/invalid),
 * returns thumb: null so the image is downloaded and cached only once under the feed key.
 */
export function dedupeImageVariants(
  thumbUrl?: string | null,
  feedUrl?: string | null
): { thumb: string | null; feed: string | null; isSinglePass: boolean } {
  const cleanFeed = isSafeImageUrl(feedUrl) ? String(feedUrl).trim() : null;
  const cleanThumb = isSafeImageUrl(thumbUrl) ? String(thumbUrl).trim() : null;

  if (!cleanFeed && cleanThumb) {
    return { thumb: null, feed: cleanThumb, isSinglePass: true };
  }
  if (!cleanThumb || cleanThumb === cleanFeed) {
    return { thumb: null, feed: cleanFeed, isSinglePass: true };
  }
  return { thumb: cleanThumb, feed: cleanFeed, isSinglePass: false };
}

// High-speed in-memory set of already downloaded/cached URLs
const memoryCachedUrls = new Set<string>();

// Asynchronously warm up the memory cache with keys already stored in CacheStorage
if (typeof window !== 'undefined' && 'caches' in window) {
  try {
    [CACHE_NAME, SW_MEDIA_CACHE_NAME].forEach((name) => {
      caches
        .open(name)
        .then(async (cache) => {
          const keys = await cache.keys();
          for (const req of keys) {
            memoryCachedUrls.add(req.url);
          }
        })
        .catch(() => {});
    });
  } catch {
    // Ignore cache warmup errors in restricted sandbox
  }
}

export const imageCache = {
  isCached(url?: string | null): boolean {
    if (!url) return false;
    if (url.startsWith('data:') || url.startsWith('blob:')) return true;
    return memoryCachedUrls.has(url);
  },

  markCached(url?: string | null) {
    if (!url || !isSafeImageUrl(url)) return;
    memoryCachedUrls.add(url);
  },

  async save(url: string, response: Response) {
    if (!isSafeImageUrl(url) || url.startsWith('data:') || url.startsWith('blob:')) return;
    if (!response || response.status !== 200) return;
    this.markCached(url);
    try {
      if (typeof window !== 'undefined' && 'caches' in window) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(url, response);
      }
    } catch {
      // Ignore quota/opaque failures
    }
  },

  async get(url: string): Promise<Response | undefined> {
    if (!isSafeImageUrl(url)) return undefined;
    try {
      if (typeof window !== 'undefined' && 'caches' in window) {
        const cache = await caches.open(CACHE_NAME);
        const response = await cache.match(url);
        if (response) {
          this.markCached(url);
          return response;
        }
        const swCache = await caches.open(SW_MEDIA_CACHE_NAME);
        const swResponse = await swCache.match(url);
        if (swResponse) {
          this.markCached(url);
          return swResponse;
        }
      }
      return undefined;
    } catch {
      return undefined;
    }
  },

  async preload(url: string, priority: 'low' | 'high' = 'high'): Promise<void> {
    if (!isSafeImageUrl(url) || this.isCached(url)) return;

    try {
      const cached = await this.get(url);
      if (cached) return;

      const fetchOptions: RequestInit = {
        mode: 'cors',
        cache: 'force-cache',
      };

      if ('priority' in Request.prototype) {
        (fetchOptions as any).priority = priority;
      }

      const response = await fetch(url, fetchOptions);
      if (response && response.ok && response.status === 200) {
        await this.save(url, response.clone());
      }
    } catch {
      // Ignore background preload failures gracefully
    }
  },

  async clearOld() {
    try {
      if (typeof window === 'undefined' || !('caches' in window)) return;
      const cache = await caches.open(CACHE_NAME);
      const keys = await cache.keys();
      for (const request of keys) {
        const response = await cache.match(request);
        const dateHeader = response?.headers.get('date');
        if (dateHeader) {
          const cacheDate = new Date(dateHeader).getTime();
          if (Date.now() - cacheDate > CACHE_DURATION) {
            await cache.delete(request);
            memoryCachedUrls.delete(request.url);
          }
        }
      }
    } catch {
      // Ignore errors
    }
  },
};

/* =========================================================================
   SINGLETON 3-TIER DISTANCE INTERSECTION OBSERVERS
   - Home Feed & Events:
     * FEED: 0..2 posts from viewport (rootMargin: 900px)
     * THUMB_ONLY: 3..4 posts from viewport (rootMargin: 2000px) + 45ms settle debounce
     * Beyond 4 posts: 0 KB downloaded
   - MarketPoint 2-Column Grid:
     * FEED: 0..4 tiles (~2 rows, rootMargin: 750px)
     * THUMB_ONLY: 5..8 tiles (~4 rows, rootMargin: 1650px) + 45ms settle debounce
     * Beyond 8 tiles: 0 KB downloaded
   ========================================================================= */

type ObserverCallback = () => void;

interface DebouncedObserverGroup {
  observer: IntersectionObserver | null;
  callbacks: WeakMap<Element, ObserverCallback>;
  timers: WeakMap<Element, number>;
  rootMargin: string;
  debounceMs: number;
}

function createObserverGroup(rootMargin: string, debounceMs: number): DebouncedObserverGroup {
  return {
    observer: null,
    callbacks: new WeakMap<Element, ObserverCallback>(),
    timers: new WeakMap<Element, number>(),
    rootMargin,
    debounceMs,
  };
}

function getObserver(group: DebouncedObserverGroup): IntersectionObserver | null {
  if (typeof window === 'undefined' || !('IntersectionObserver' in window)) return null;
  if (!group.observer) {
    group.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target;
          const existingTimer = group.timers.get(el);

          if (entry.isIntersecting) {
            const cb = group.callbacks.get(el);
            if (!cb) continue;

            if (group.debounceMs <= 0) {
              group.callbacks.delete(el);
              group.observer?.unobserve(el);
              cb();
            } else if (existingTimer === undefined) {
              // 45ms scroll-velocity settle debounce: cancels automatically if user flings past
              const timerId = window.setTimeout(() => {
                group.timers.delete(el);
                const pendingCb = group.callbacks.get(el);
                if (pendingCb) {
                  group.callbacks.delete(el);
                  group.observer?.unobserve(el);
                  pendingCb();
                }
              }, group.debounceMs);
              group.timers.set(el, timerId);
            }
          } else if (existingTimer !== undefined) {
            // Fast fling left the horizon before 45ms settle -> cancel prefetch (0 KB wasted!)
            window.clearTimeout(existingTimer);
            group.timers.delete(el);
          }
        }
      },
      {
        root: null,
        rootMargin: group.rootMargin,
        threshold: 0,
      }
    );
  }
  return group.observer;
}

function observeWithGroup(
  group: DebouncedObserverGroup,
  el: Element,
  cb: ObserverCallback
): () => void {
  const obs = getObserver(group);
  if (!obs) {
    cb();
    return () => {};
  }
  group.callbacks.set(el, cb);
  obs.observe(el);
  return () => {
    const t = group.timers.get(el);
    if (t !== undefined) {
      window.clearTimeout(t);
      group.timers.delete(el);
    }
    group.callbacks.delete(el);
    obs.unobserve(el);
  };
}

// Home Feed & Events observers
const feedStageObserver = createObserverGroup('900px 0px 900px 0px', 0);
const thumbStageObserver = createObserverGroup('2000px 0px 2000px 0px', SCROLL_SETTLE_DEBOUNCE_MS);

// MarketPoint 2-column grid observers
const gridFeedStageObserver = createObserverGroup('750px 0px 750px 0px', 0);
const gridThumbStageObserver = createObserverGroup('1650px 0px 1650px 0px', SCROLL_SETTLE_DEBOUNCE_MS);

export function observeForThumbnail(el: Element, cb: ObserverCallback): () => void {
  return observeWithGroup(thumbStageObserver, el, cb);
}

export function observeForFeed(el: Element, cb: ObserverCallback): () => void {
  return observeWithGroup(feedStageObserver, el, cb);
}

export function observeForGridThumbnail(el: Element, cb: ObserverCallback): () => void {
  return observeWithGroup(gridThumbStageObserver, el, cb);
}

export function observeForGridFeed(el: Element, cb: ObserverCallback): () => void {
  return observeWithGroup(gridFeedStageObserver, el, cb);
}
