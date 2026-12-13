// public/sw.js executed for real inside a mocked ServiceWorkerGlobalScope
// (Cache Storage + fetch + events). This checks the worker's logic — what it
// precaches, what it serves from cache, what it never touches, and how old
// builds are removed. It is NOT a browser: registration, update timing and
// real offline behaviour still need a manual check in Chrome/Firefox.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { buildManifest, renderServiceWorker } = require('../server/services/assetManifest');

const PUBLIC = path.join(__dirname, '..', 'public');

function makeEnv(origin = 'https://nyxie.test', network = {}) {
  const store = new Map();                       // cacheName -> Map(url -> Response)
  const normalize = (r) => (typeof r === 'string' ? new URL(r, origin).href : r.url);
  const mkCache = (name) => {
    if (!store.has(name)) store.set(name, new Map());
    const m = store.get(name);
    return {
      put: async (req, res) => { m.set(normalize(req), res); },
      match: async (req, opts) => {
        const key = normalize(req);
        if (m.has(key)) return m.get(key);
        if (opts && opts.ignoreSearch) { const k = key.split('?')[0]; for (const [u, r] of m) if (u.split('?')[0] === k) return r; }
        return undefined;
      },
      keys: async () => [...m.keys()].map(u => ({ url: u })),
      delete: async (req) => m.delete(normalize(req)),
    };
  };
  const caches = {
    open: async (n) => mkCache(n),
    keys: async () => [...store.keys()],
    delete: async (n) => store.delete(n),
  };
  const log = [];
  const fetchStub = async (req, init) => {
    const url = normalize(req);
    log.push(url);
    if (network.fail) throw new TypeError('offline');
    const body = network.bodies && network.bodies[new URL(url).pathname] || 'net:' + new URL(url).pathname;
    return { ok: true, status: 200, type: 'basic', url, body, clone() { return this; } };
  };
  const listeners = {};
  const self = {
    location: new URL(origin), addEventListener: (t, f) => { listeners[t] = f; },
    skipWaiting: async () => { self.skipped = true; }, clients: { claim: async () => { self.claimed = true; } },
  };
  class Request { constructor(u, o) { this.url = new URL(u, origin).href; this.method = 'GET'; Object.assign(this, o); } }
  class Response { constructor(b, o) { this.body = b; Object.assign(this, o, { ok: !o || !o.status || o.status < 400 }); } static error() { return { error: true }; } clone() { return this; } }
  return { store, caches, log, listeners, self, fetchStub, Request, Response, origin };
}
function boot(env, build, urls) {
  const src = renderServiceWorker(PUBLIC, { build, urls });
  const ctx = { self: env.self, caches: env.caches, fetch: env.fetchStub, Request: env.Request, Response: env.Response, URL, Promise, console, Error, TypeError, Object, JSON };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx;
}
const run = (env, type, ev) => { let p; env.listeners[type]({ ...ev, waitUntil: (x) => { p = x; }, respondWith: (x) => { ev.__resp = x; } }); return Promise.resolve(p); };
async function dispatchFetch(env, url, extra = {}) {
  const ev = { request: { url: new URL(url, env.origin).href, method: 'GET', mode: 'cors', ...extra } };
  let responded = false, resp, wait;
  env.listeners.fetch({ ...ev, respondWith: (p) => { responded = true; resp = p; }, waitUntil: (p) => { wait = p; } });
  return { responded, response: responded ? await resp : null, wait };
}

test('install precaches the whole build atomically under a build-specific cache name, bypassing the HTTP cache', async () => {
  const m = buildManifest(PUBLIC);
  const env = makeEnv();
  boot(env, m.build, m.urls);
  await run(env, 'install', {});
  const cache = env.store.get('nyxie-static-' + m.build);
  assert.ok(cache, 'cache named after the build');
  for (const u of ['/index.html', '/js/profileEditor.js', '/js/cache.js', '/css/profileEditor.css']) assert.ok(cache.has(env.origin + u), u);
  assert.equal(cache.size, m.urls.length);
  assert.ok(env.self.skipped, 'new build takes over without waiting for every tab to close');
});

test('a failed download aborts the install, so a half-cached (mixed) build can never go live', async () => {
  const env = makeEnv();
  const orig = env.fetchStub;
  env.fetchStub = async (req) => (String(req.url).endsWith('/js/cache.js') ? { ok: false, status: 500 } : orig(req));
  boot(env, 'bbbb', ['/index.html', '/js/cache.js']);
  await assert.rejects(run(env, 'install', {}));
  assert.ok(!env.self.skipped);
});

test('activate deletes older builds, keeps the current one and the media/ext caches, and claims open tabs', async () => {
  const env = makeEnv();
  boot(env, 'new1', ['/index.html']);
  for (const n of ['nyxie-static-old1', 'nyxie-static-new1', 'nyxie-media-v1', 'nyxie-ext-v1', 'somebody-elses']) await env.caches.open(n);
  await run(env, 'activate', {});
  assert.deepEqual([...env.store.keys()].sort(), ['nyxie-ext-v1', 'nyxie-media-v1', 'nyxie-static-new1', 'somebody-elses']);
  assert.ok(env.self.claimed);
});

test('the shell and static files are served from cache with no network; the shell refreshes in the background', async () => {
  const env = makeEnv();
  boot(env, 'b1', ['/index.html', '/js/dashboard.js']);
  await run(env, 'install', {});
  env.log.length = 0;
  const js = await dispatchFetch(env, '/js/dashboard.js');
  assert.ok(js.responded); assert.equal(js.response.body, 'net:/js/dashboard.js'); assert.equal(env.log.length, 0, 'no network for a cached script');
  const nav = await dispatchFetch(env, '/channels/123', { mode: 'navigate' });   // any SPA route
  assert.equal(nav.response.body, 'net:/index.html', 'every route gets the cached app shell');
  assert.deepEqual(env.log, ['https://nyxie.test/index.html'], 'only a background refresh of the shell hit the network');
  await nav.wait;
});

test('offline: the app shell still loads', async () => {
  const env = makeEnv('https://nyxie.test', {});
  boot(env, 'b2', ['/index.html']);
  await run(env, 'install', {});
  env.fetchStub = async () => { throw new TypeError('offline'); };
  const nav = await dispatchFetch(env, '/', { mode: 'navigate' });
  assert.ok(nav.response && nav.response.body, 'shell served from cache while offline');
});

test('private and live traffic is never intercepted: API, uploads, health, the worker itself, non-GET', async () => {
  const env = makeEnv();
  boot(env, 'b3', ['/index.html']);
  await run(env, 'install', {});
  for (const u of ['/api/friends', '/api/auth/me', '/uploads/secret.png', '/health', '/sw.js', '/api/users/avatar?x=1']) {
    assert.equal((await dispatchFetch(env, u)).responded, false, u + ' passes straight through');
  }
  const post = { request: { url: env.origin + '/js/dashboard.js', method: 'POST' } };
  let responded = false; env.listeners.fetch({ ...post, respondWith: () => { responded = true; } });
  assert.equal(responded, false);
  assert.equal((await dispatchFetch(env, 'https://evil.example/x.js')).responded, false, 'unknown third-party hosts are ignored');
  for (const [, c] of env.store) for (const u of c.keys()) assert.ok(!/\/api\/|\/uploads\//.test(u), 'nothing private in any cache: ' + u);
});

test('avatars and banners are cached once, then served from cache even when the ?v= token changes', async () => {
  const env = makeEnv();
  boot(env, 'b4', ['/index.html']);
  await run(env, 'install', {});
  env.log.length = 0;
  await dispatchFetch(env, '/avatars/u1-1700000000.png?v=111');
  assert.equal(env.log.length, 1);
  const again = await dispatchFetch(env, '/avatars/u1-1700000000.png?v=222');
  assert.equal(env.log.length, 1, 'second load never touches the network');
  assert.ok(again.response);
});

test('CLEAR_USER_CACHES (sent on logout) empties the media cache', async () => {
  const env = makeEnv();
  boot(env, 'b5', ['/index.html']);
  await run(env, 'install', {});
  await dispatchFetch(env, '/avatars/u1.png');
  assert.ok(env.store.has('nyxie-media-v1'));
  await run(env, 'message', { data: { type: 'CLEAR_USER_CACHES' } });
  assert.ok(!env.store.has('nyxie-media-v1'));
});

test('a new build gets a new cache name and the old one is dropped (no stuck old JS/CSS)', async () => {
  const env = makeEnv();
  boot(env, 'v1', ['/index.html']); await run(env, 'install', {}); await run(env, 'activate', {});
  assert.ok(env.store.has('nyxie-static-v1'));
  for (const k of Object.keys(env.listeners)) delete env.listeners[k];
  boot(env, 'v2', ['/index.html']); await run(env, 'install', {}); await run(env, 'activate', {});
  assert.deepEqual([...env.store.keys()].filter(k => k.startsWith('nyxie-static-')), ['nyxie-static-v2']);
});
