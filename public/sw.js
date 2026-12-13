/* sw.js — Nyxie service worker (static assets only).
 *
 * The server serves this file through GET /sw.js and fills in BUILD and
 * PRECACHE from a hash of the files in public/, so the worker's bytes change
 * whenever any asset changes: the browser then installs the new worker, which
 * precaches the new set into a NEW cache and deletes the old one. Shell and
 * scripts therefore always come from the same build; nobody is left running a
 * mix of old and new JS/CSS.
 *
 * Never cached here: /api/*, WebSocket traffic, /uploads/*, anything that is
 * not a GET. Private data is cached by the page itself, encrypted (cache.js).
 */
const BUILD = '__BUILD__';
const PRECACHE = __PRECACHE__;
const STATIC_CACHE = 'nyxie-static-' + BUILD;
const EXT_CACHE = 'nyxie-ext-v1';       // public CDN scripts / fonts
const MEDIA_CACHE = 'nyxie-media-v1';   // avatars + banners
const MEDIA_MAX = 200;
const EXT_MAX = 60;
const SHELL = '/index.html';
const EXT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(STATIC_CACHE);
    // reload: bypass the HTTP cache so a build is never assembled from stale files.
    await Promise.all(PRECACHE.map(async (url) => {
      const res = await fetch(new Request(url, { cache: 'reload', credentials: 'same-origin' }));
      if (!res.ok) throw new Error('precache failed: ' + url + ' ' + res.status);
      await cache.put(url, res);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('nyxie-static-') && name !== STATIC_CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const d = event.data || {};
  if (d.type === 'CLEAR_USER_CACHES') event.waitUntil(caches.delete(MEDIA_CACHE));
  if (d.type === 'SKIP_WAITING') self.skipWaiting();
});

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Third-party public assets (fonts, CDN scripts): stale-while-revalidate.
  if (url.origin !== self.location.origin) {
    if (!EXT_HOSTS.includes(url.hostname)) return;
    event.respondWith((async () => {
      const cache = await caches.open(EXT_CACHE);
      const hit = await cache.match(req);
      const refresh = fetch(req).then(async (res) => {
        if (res && (res.ok || res.type === 'opaque')) { await cache.put(req, res.clone()); trim(EXT_CACHE, EXT_MAX); }
        return res;
      }).catch(() => null);
      return hit || (await refresh) || Response.error();
    })());
    return;
  }

  const p = url.pathname;
  if (p.startsWith('/api/') || p.startsWith('/uploads/') || p === '/health' || p === '/sw.js') return;

  // Avatars / banners: file names change on every update, so cache-first is safe.
  if (p.startsWith('/avatars/') || p.startsWith('/banners/')) {
    event.respondWith((async () => {
      const cache = await caches.open(MEDIA_CACHE);
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) { await cache.put(req.url.split('?')[0], res.clone()); trim(MEDIA_CACHE, MEDIA_MAX); }
      return res;
    })());
    return;
  }

  // App shell: answer instantly from cache, refresh it in the background.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(STATIC_CACHE);
      const hit = await cache.match(SHELL);
      const refresh = fetch(SHELL, { cache: 'no-cache' }).then(async (res) => { if (res.ok) await cache.put(SHELL, res.clone()); return res; }).catch(() => null);
      if (hit) { event.waitUntil(refresh); return hit; }
      return (await refresh) || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    })());
    return;
  }

  // Versioned static files: cache-first (they are replaced wholesale per build).
  event.respondWith((async () => {
    const cache = await caches.open(STATIC_CACHE);
    const hit = await cache.match(p);
    if (hit) return hit;
    return fetch(req);
  })());
});
