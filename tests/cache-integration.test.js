// Encrypted cache inside the real page (hydrate, logout wipe, account switch). Harness shared with profile-editor-ui.test.js.
// (original header) The in-place profile editor, end to end: the REAL index.html and every
// public/js file run in jsdom against a live server. "Edit Profile" turns the
// profile card itself into the editor; changes preview immediately; Cancel
// discards; Save goes through the existing API. jsdom = DOM simulation (no
// layout/CSS), so visual hover styling is checked as CSS rules, not pixels.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const initSqlJs = require('sql.js');
const { JSDOM, requestInterceptor, VirtualConsole } = require('jsdom');
const { startServer, registerUser, client } = require('./helpers');
const nacl = require('tweetnacl');

async function giveKeys(user) {
  const kp = nacl.box.keyPair();
  const b64 = u8 => Buffer.from(u8).toString('base64');
  user.keys = { priv: b64(kp.secretKey), pub: b64(kp.publicKey) };
  const r = await user.patch('/users/me', { public_key: user.keys.pub, encrypted_private_key: b64(nacl.randomBytes(48)), key_salt: b64(nacl.randomBytes(16)), key_nonce: b64(nacl.randomBytes(24)) });
  assert.ok(r.status < 300, 'could not store test keys: ' + JSON.stringify(r.body));
}

const NM = path.join(__dirname, '..', 'node_modules');
let s, owner, other;
const { IDBFactory } = require('fake-indexeddb');

async function until(fn, ms = 6000) {
  const t0 = Date.now();
  for (;;) {
    let v; try { v = await fn(); } catch (_) { v = false; }
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out waiting: ' + fn.toString().slice(0, 140));
    await new Promise(r => setTimeout(r, 40));
  }
}

// The page loads tweetnacl / qrcode / jsqr from a CDN; serve local copies (or
// empty stubs for the QR libraries, which the flows under test never use).
const js = body => new Response(body, { headers: { 'Content-Type': 'application/javascript' } });
const loader = {
  interceptors: [requestInterceptor(request => {
    const url = request.url;
    if (/tweetnacl-util@/.test(url)) return js(fs.readFileSync(path.join(NM, 'tweetnacl-util', 'nacl-util.min.js')));
    if (/tweetnacl@/.test(url)) return js(fs.readFileSync(path.join(NM, 'tweetnacl', 'nacl-fast.min.js')));
    if (/cdn\.jsdelivr\.net|cdnjs|fonts\.g/.test(url)) return js('');
    return undefined; // everything else (the app's own files) loads from the live server
  })]
};

async function openApp(user, idb) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(String(e.detail && e.detail.message || e.message)));
  vc.on('error', (...a) => errors.push(a.join(' ')));
  const dom = await JSDOM.fromURL(s.base + '/app', {
    runScripts: 'dangerously', resources: loader, pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.localStorage.setItem('nyxie_token', user.token);
      w.localStorage.setItem('nyxie_private_key_' + user.id, user.keys.priv);
      w.localStorage.setItem('nyxie_public_key_' + user.id, user.keys.pub);
      w.localStorage.setItem('nyxie_user', JSON.stringify({ id: user.id, username: user.username, display_name: user.username }));
      w.fetch = (u, o) => fetch(new URL(u, s.base), o);   // jsdom has no fetch; browsers do
      if (idb) { w.indexedDB = idb; Object.defineProperty(w, 'crypto', { value: globalThis.crypto, configurable: true }); w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder; }
      w.FormData = FormData;                              // upload bodies are built by the page; use the runtime's multipart encoder
      w.URL.createObjectURL = () => 'blob:test-' + Math.random().toString(36).slice(2);
      w.URL.revokeObjectURL = () => {};
      w.matchMedia = w.matchMedia || (q => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
      for (const k of ['IntersectionObserver', 'ResizeObserver', 'MutationObserver']) if (!w[k]) w[k] = class { observe() {} unobserve() {} disconnect() {} };
      w.Element.prototype.scrollIntoView = function () {};
      w.HTMLElement.prototype.scrollTo = function () {};
      w.scrollTo = () => {};
      w.HTMLMediaElement.prototype.play = () => Promise.resolve();
      w.HTMLMediaElement.prototype.pause = () => {};
      w.HTMLCanvasElement.prototype.getContext = () => null;
      w.Notification = w.Notification || class { static get permission() { return 'denied'; } static requestPermission() { return Promise.resolve('denied'); } };
      w.addEventListener('error', e => errors.push(e.message));
      w.addEventListener('unhandledrejection', e => errors.push('unhandledrejection: ' + (e.reason && e.reason.message || e.reason)));
    }
  });
  const w = dom.window, doc = w.document;
  return {
    w, doc, errors, dom,
    $: sel => doc.querySelector(sel), $$: sel => [...doc.querySelectorAll(sel)],
    click: el => (typeof el === 'string' ? doc.querySelector(el) : el).dispatchEvent(new w.MouseEvent('click', { bubbles: true })),
    // jsdom only wires inline on* attributes for elements whose attribute was set after creation, not for
    // static markup cloned out of a <template> (real browsers do wire those). For such buttons, run the
    // button's own onclick code — the exact function the browser would call.
    clickInline(sel) {
      const el = doc.querySelector(sel);
      if (typeof el.onclick === 'function') return el.click();
      new w.Function('event', el.getAttribute('onclick')).call(el, new w.MouseEvent('click'));
    },
    close: () => w.close()
  };
}


const PW = 'correct-horse-battery';
async function login(username) {
  const res = await fetch(s.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: PW }) });
  const b = await res.json(); const c = client(s.base, b.token); c.id = b.user.id; c.username = username; return c;
}
const raw = (idb, store) => new Promise((resolve, reject) => {
  const o = idb.open('nyxie-cache', 1);
  o.onsuccess = () => { const db = o.result; const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => { db.close(); resolve(r.result); }; r.onerror = () => reject(r.error); };
  o.onerror = () => reject(o.error);
});
// Never open the database before the page has created it (that would create an empty v1 and skip the page's schema upgrade).
const rows = async (idb, store) => {
  const dbs = await idb.databases();
  if (!dbs.some(d => d.name === 'nyxie-cache')) return [];
  try { return await raw(idb, store); } catch (_) { return []; }
};
let sidOwner;

test.before(async () => {
  s = await startServer();
  const a = await registerUser(s.base, 'cacheowner'); const b = await registerUser(s.base, 'cacheother');
  owner = a; other = b;
  for (const u of [owner, other]) await giveKeys(u);
  sidOwner = (await owner.post('/servers', { name: 'Zebra Secret Server' })).body.server.id;
  await befriendPair();
});
async function befriendPair() {
  await owner.post('/friends/request', { username: other.username });
  const reqs = (await other.get('/friends/requests')).body.incoming;
  if (reqs && reqs[0]) await other.post(`/friends/requests/${reqs[0].id}/accept`, {});
}
test.after(async () => { if (s) await s.stop(); });

test('the page caches the server rail and friends encrypted, per account; nothing private is readable in storage', async () => {
  const idb = new IDBFactory();
  const ui = await openApp(owner, idb);
  try {
    await until(() => ui.$$('#server-rail-list .server-pill').length >= 1);
    await until(async () => (await rows(idb, 'data')).some(r => r.name === 'servers'), 20000);
    const data = await rows(idb, 'data');
    assert.ok(data.every(r => r.userId === owner.id), 'only this account has records');
    assert.ok(!data.some(r => !['servers', 'friends'].includes(r.name)), 'only allow-listed names are ever stored');
    const blob = JSON.stringify(data.map(r => Buffer.from(r.ct).toString('latin1')));
    assert.ok(!blob.includes('Zebra Secret Server') && !blob.includes(owner.username), 'ciphertext only');
    const keys = await rows(idb, 'keys');
    assert.equal(keys.length, 1); assert.equal(keys[0].key.extractable, false);
    // nothing sensitive from the session is in IndexedDB at all
    const dump = JSON.stringify([data, keys.map(k => k.userId)]);
    assert.ok(!dump.includes(owner.token));
  } finally { ui.close(); }
});

test('reopening paints the server rail from the encrypted cache before the network answers', async () => {
  const idb = new IDBFactory();
  const first = await openApp(owner, idb);
  await until(async () => (await rows(idb, 'data')).some(r => r.name === 'servers'), 20000);
  first.close();
  // Second visit: GET /api/servers never answers, so the only possible source for the rail is the cache.
  const hung = await openAppWithHungServers(owner, idb);
  try {
    await until(() => hung.$$('#server-rail-list .server-pill').length >= 1, 8000);
    assert.match(hung.$('#server-rail-list').innerHTML, /Zebra Secret Server/, 'rail shown from cache while /api/servers never answers');
  } finally { hung.close(); }
});
async function openAppWithHungServers(user, idb) {
  // same harness, but the page's fetch never resolves for the server list
  const origFetch = global.fetch;
  global.fetch = (u, o) => (/\/api\/servers(\?|$)/.test(String(u)) ? new Promise(() => {}) : origFetch(u, o));
  try { const ui = await openApp(user, idb); const c = ui.close; ui.close = () => { global.fetch = origFetch; c(); }; return ui; }
  catch (e) { global.fetch = origFetch; throw e; }
}

test('logout wipes this account\'s cached data AND its key', async () => {
  const idb = new IDBFactory();
  const ui = await openApp(owner, idb);
  try {
    await until(async () => (await rows(idb, 'data')).length >= 1 && (await rows(idb, 'keys')).length === 1, 20000);
    // let the dashboard finish booting first: logging out mid-boot makes the page's own startup code race with the teardown
    await until(() => ui.$$('#server-rail-list .server-pill').length >= 1 && ui.w.eval('currentUser && currentUser.created_at'), 20000);
    await new Promise(r => setTimeout(r, 400));
    ui.w.logout();
    await until(async () => (await rows(idb, 'data')).length === 0 && (await rows(idb, 'keys')).length === 0, 20000);
    assert.equal(ui.w.localStorage.getItem('nyxie_token'), null, 'session cleared too');
  } finally { ui.close(); }
});

test('switching accounts in the same browser never exposes or keeps the previous account\'s cache', async () => {
  const idb = new IDBFactory();
  const a = await openApp(owner, idb);
  await until(async () => (await rows(idb, 'data')).some(r => r.userId === owner.id), 20000);
  const oldRows = await rows(idb, 'data');
  a.close();   // closed without logging out, like closing the tab
  const b = await openApp(other, idb);
  try {
    await until(async () => (await rows(idb, 'keys')).some(k => k.userId === other.id));
    const data = await rows(idb, 'data'); const keys = await rows(idb, 'keys');
    assert.ok(!data.some(r => r.userId === owner.id), 'previous account records purged');
    assert.ok(!keys.some(k => k.userId === owner.id), 'previous account key purged');
    assert.ok(oldRows.length > 0);
    assert.ok(!/Zebra Secret Server/.test(b.$('#server-rail-list').innerHTML), 'the other account does not see the first account\'s servers');
  } finally { b.close(); }
});
