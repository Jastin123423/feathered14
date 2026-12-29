const SW_VERSION = 'feathered-sw-v5';

const STATIC_CACHE = `static-${SW_VERSION}`;
const MEDIA_CACHE = `media-${SW_VERSION}`;
const API_CACHE = `api-${SW_VERSION}`;

// True LRU media cap (500 entries) so images & videos replay at 0 bytes
const MAX_MEDIA_ITEMS = 500;
const MAX_API_ITEMS = 50;

/* =========================
   OFFLINE PAGE
========================= */

const OFFLINE_HTML = `
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Feathered Offline</title>
<style>
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  background: #050B18;
  color: #FFFFFF;
  font-family: Inter, Segoe UI, Arial, sans-serif;
}
body {
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  overflow: hidden;
}
.container { width: 100%; max-width: 340px; padding: 32px; }
.logo { width: 90px; height: 90px; border-radius: 24px; margin-bottom: 22px; box-shadow: 0 10px 40px rgba(24,119,242,0.35); }
.title { font-size: 30px; font-weight: 800; margin-bottom: 12px; letter-spacing: -0.5px; }
.text { font-size: 16px; line-height: 1.6; opacity: 0.8; }
.button { margin-top: 28px; width: 100%; height: 54px; border: none; border-radius: 18px; background: #1877F2; color: #FFFFFF; font-size: 17px; font-weight: 700; cursor: pointer; transition: transform 0.15s ease; }
.button:active { transform: scale(0.98); }
.small { margin-top: 18px; font-size: 13px; opacity: 0.5; }
</style>
</head>
<body>
<div class="container">
  <img class="logo" src="https://media.unera.social/unera_icon_192x192.png" />
  <div class="title">You're Offline</div>
  <div class="text">Feathered cannot connect right now. Please check your internet connection and try again.</div>
  <button class="button" onclick="location.reload()">Retry Connection</button>
  <div class="small">Cached content may still be available.</div>
</div>
</body>
</html>
`;

/* =========================
   INSTALL & ACTIVATE
========================= */

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      await cache.addAll(['/']).catch(() => {});
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (key !== STATIC_CACHE && key !== MEDIA_CACHE && key !== API_CACHE) {
            return caches.delete(key);
          }
        })
      );
      await self.clients.claim();
    })()
  );
});

/* =========================
   HELPERS
========================= */

function isMediaRequest(request) {
  if (
    request.destination === 'image' ||
    request.destination === 'video' ||
    request.destination === 'audio'
  ) {
    return true;
  }

  try {
    const url = new URL(request.url);
    const pathname = url.pathname.toLowerCase();
    return (
      pathname.endsWith('.mp4') ||
      pathname.endsWith('.webm') ||
      pathname.endsWith('.mov') ||
      pathname.endsWith('.m4v') ||
      pathname.endsWith('.mkv') ||
      pathname.endsWith('.jpg') ||
      pathname.endsWith('.jpeg') ||
      pathname.endsWith('.png') ||
      pathname.endsWith('.webp') ||
      pathname.endsWith('.gif') ||
      pathname.endsWith('.avif') ||
      pathname.endsWith('.svg') ||
      pathname.endsWith('.mp3') ||
      pathname.endsWith('.wav') ||
      pathname.endsWith('.ogg') ||
      pathname.endsWith('.m4a')
    );
  } catch {
    return false;
  }
}

function isApiRequest(request) {
  try {
    const url = new URL(request.url);
    return url.origin === self.location.origin && url.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

async function trimCacheLRU(cacheName, maxItems) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= maxItems) return;
    const deleteCount = keys.length - maxItems;
    for (let i = 0; i < deleteCount; i++) {
      await cache.delete(keys[i]);
    }
  } catch {}
}

/**
 * Promote a cached entry to the tail of CacheStorage for true LRU eviction order.
 */
async function touchLRU(cache, keyRequest, response) {
  try {
    const cloned = response.clone();
    await cache.delete(keyRequest);
    await cache.put(keyRequest, cloned);
  } catch {}
}

/**
 * Build a synthetic 206 Partial Content response from a cached full 200 media response
 * so video/audio replays with Range headers hit local disk cache at 0 bytes!
 */
async function buildRangeResponse(fullResponse, rangeHeader) {
  const buf = await fullResponse.arrayBuffer();
  const total = buf.byteLength;
  const match = /bytes=(\d*)-(\d*)/i.exec(rangeHeader || '');
  if (!match) return fullResponse;

  const start = match[1] ? parseInt(match[1], 10) : 0;
  const end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;

  if (isNaN(start) || isNaN(end) || start >= total || start > end) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}` },
    });
  }

  const sliced = buf.slice(start, end + 1);
  const headers = new Headers(fullResponse.headers);
  headers.set('Content-Range', `bytes ${start}-${end}/${total}`);
  headers.set('Content-Length', String(sliced.byteLength));
  headers.set('Accept-Ranges', 'bytes');

  return new Response(sliced, {
    status: 206,
    statusText: 'Partial Content',
    headers,
  });
}

/* =========================
   PERMANENT LRU MEDIA CACHE (Ignores short CDN Cache-Control headers)
========================= */

async function cacheFirstMedia(request, event) {
  const cache = await caches.open(MEDIA_CACHE);
  const rangeHeader = request.headers.get('range');
  // Normalize cache key by URL (ignoring Range headers so full assets match cleanly)
  const cacheKey = new Request(request.url, { method: 'GET' });

  const cached = await cache.match(cacheKey);
  if (cached) {
    // True LRU promotion in background
    if (event && typeof event.waitUntil === 'function') {
      event.waitUntil(touchLRU(cache, cacheKey, cached.clone()));
    }
    if (rangeHeader && cached.status === 200 && cached.type !== 'opaque') {
      try {
        return await buildRangeResponse(cached.clone(), rangeHeader);
      } catch {
        return cached;
      }
    }
    return cached;
  }

  try {
    const response = await fetch(request);

    // Only cache complete 200 or opaque responses (CacheStorage forbids status 206 partial responses)
    if (response && (response.status === 200 || response.type === 'opaque')) {
      const responseToCache = response.clone();
      const saveTask = (async () => {
        try {
          await cache.put(cacheKey, responseToCache);
          await trimCacheLRU(MEDIA_CACHE, MAX_MEDIA_ITEMS);
        } catch {}
      })();
      if (event && typeof event.waitUntil === 'function') {
        event.waitUntil(saveTask);
      }
    }

    return response;
  } catch (e) {
    if (cached) return cached;
    throw e;
  }
}

/* =========================
   API (Pass-through conditional If-None-Match / 304 cleanly)
========================= */

async function networkFirstApi(request) {
  // Conditional ETag / If-Modified-Since requests are managed by feedDiskCache (IndexedDB)
  // Pass directly through so HTTP 304 Not Modified reaches the client cleanly.
  if (request.headers.has('if-none-match') || request.headers.has('if-modified-since')) {
    return fetch(request);
  }

  const cache = await caches.open(API_CACHE);

  try {
    const response = await fetch(request);

    if (response && response.status === 200 && request.method === 'GET') {
      cache.put(request, response.clone()).catch(() => {});
      trimCacheLRU(API_CACHE, MAX_API_ITEMS);
    }

    return response;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) return cached;

    return new Response(
      JSON.stringify({
        offline: true,
        message: 'No internet connection',
      }),
      {
        headers: { 'Content-Type': 'application/json' },
        status: 503,
      }
    );
  }
}

/* =========================
   APP SHELL
========================= */

async function networkFirstPage(request) {
  const cache = await caches.open(STATIC_CACHE);

  try {
    const response = await fetch(request);
    if (response && response.status === 200) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    const root = await cache.match('/');
    if (root) return root;
    return new Response(OFFLINE_HTML, {
      headers: { 'Content-Type': 'text/html' },
    });
  }
}

/* =========================
   FETCH ROUTER
========================= */

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstPage(request));
    return;
  }

  if (isMediaRequest(request)) {
    event.respondWith(cacheFirstMedia(request, event));
    return;
  }

  if (isApiRequest(request)) {
    event.respondWith(networkFirstApi(request));
    return;
  }
});

/* =========================
   PUSH NOTIFICATIONS
========================= */

self.addEventListener('push', (event) => {
  if (!event.data) return;

  let data = {};
  try {
    data = event.data.json();
  } catch {
    data = {
      title: 'Feathered',
      body: event.data.text(),
    };
  }

  const title = data.title || 'Feathered';
  const options = {
    body: data.body || 'You have a new notification',
    icon: 'https://media.unera.social/unera_icon_192x192.png',
    badge: 'https://media.unera.social/unera_icon_192x192.png',
    image: data.image || undefined,
    vibrate: [200, 100, 200],
    tag: data.tag || 'unera-notification',
    renotify: true,
    requireInteraction: false,
    data: {
      url: data.url || '/',
      ...data,
    },
    actions: [
      { action: 'open', title: 'Open' },
      { action: 'close', title: 'Dismiss' },
    ],
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

/* =========================
   NOTIFICATION CLICK
========================= */

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || '/';

  event.waitUntil(
    clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if ('focus' in client) {
            client.navigate(targetUrl);
            return client.focus();
          }
        }
        if (clients.openWindow) {
          return clients.openWindow(targetUrl);
        }
      })
  );
});

/* =========================
   MESSAGE CHANNEL
========================= */

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
