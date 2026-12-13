// Sending to someone who has no encryption key yet (reported as "Encryption failed: Encryption key unavailable for <name>").
// Harness shared with the other UI tests. (original header) Encrypted cache inside the real page (hydrate, logout wipe, account switch). Harness shared with profile-editor-ui.test.js.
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
let s, owner, other, keyless;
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



const notDefinedErrors = ui => ui.errors.filter(e => /is not defined|is not a function/.test(e));
test.before(async () => {
  s = await startServer();
  owner = await registerUser(s.base, 'dmsender');
  other = await registerUser(s.base, 'dmkeyed');
  keyless = await registerUser(s.base, 'dmkeyless');     // registered, but never logged in on a client that uploads keys
  await giveKeys(owner); await giveKeys(other);
  const { befriend } = require('./helpers');
  await befriend(owner, other); await befriend(owner, keyless);
});
test.after(async () => { if (s) await s.stop(); });

async function trySend(ui, roomId, text) {
  await until(() => ui.$(`[data-room-id="${roomId}"]`));
  ui.w.openRoom(roomId);
  await until(() => ui.$('#msg-input') && ui.w.eval('currentRoom && currentRoom.id') === roomId);
  await new Promise(r => setTimeout(r, 400));          // let the room's member/key lookup settle
  const input = ui.$('#msg-input');
  input.value = text; input.dispatchEvent(new ui.w.Event('input', { bubbles: true }));
  ui.$('#send-btn').click();
}
const toastText = (ui) => (ui.$('#toast') || ui.$('#toastMsg') || { textContent: '' }).textContent;

test('sending to someone WITH a key works', async () => {
  const room = (await owner.post('/rooms/dm', { target_user_id: other.id })).body.room_id;
  const ui = await openApp(owner);
  try {
    await trySend(ui, room, 'hello keyed friend');
    await until(async () => ((await owner.get(`/rooms/${room}/messages`)).body.messages || []).length === 1, 10000);
    assert.equal(ui.$('#msg-input').value, '', 'composer cleared after sending');
    assert.doesNotMatch(toastText(ui), /Encryption failed/);
  } finally { ui.close(); }
});

test('sending to someone with NO key: nothing is sent, the draft is kept, and the message says what is actually wrong and what to do', async () => {
  const room = (await owner.post('/rooms/dm', { target_user_id: keyless.id })).body.room_id;
  const ui = await openApp(owner);
  try {
    await trySend(ui, room, 'does it work now?');
    await until(() => /encrypt/i.test(toastText(ui)), 8000);
    const msg = toastText(ui);
    assert.match(msg, new RegExp(keyless.username.replace(/[^a-z0-9]/gi, '.')), 'names who the problem is about');
    assert.match(msg, /hasn.t set up encryption yet|log in/i, 'says the recipient has not set up encryption: ' + msg);
    assert.doesNotMatch(msg, /unavailable for/i, 'not the misleading "key unavailable" wording: ' + msg);
    assert.equal(((await owner.get(`/rooms/${room}/messages`)).body.messages || []).length, 0, 'nothing was sent');
    assert.equal(ui.$('#msg-input').value, 'does it work now?', 'the typed text is not lost');
    assert.deepEqual(notDefinedErrors(ui), []);
  } finally { ui.close(); }
});

test('when the key lookup itself fails (network/server error) the message says so instead of blaming the recipient', async () => {
  const room = (await owner.post('/rooms/dm', { target_user_id: keyless.id })).body.room_id;
  const origFetch = global.fetch;
  const ui = await openApp(owner);
  try {
    await until(() => ui.$(`[data-room-id="${room}"]`));
    const realFetch = ui.w.fetch;
    ui.w.fetch = (u, o) => (String(u).includes('/api/users/' + keyless.id) ? Promise.resolve(new Response(JSON.stringify({ error: 'Internal server error' }), { status: 500, headers: { 'Content-Type': 'application/json' } })) : realFetch(u, o));
    await trySend(ui, room, 'lookup fails');
    await until(() => /encrypt|key/i.test(toastText(ui)), 8000);
    const msg = toastText(ui);
    assert.match(msg, /couldn.t check|try again/i, msg);
    assert.doesNotMatch(msg, /hasn.t set up/i, 'must not claim the recipient has no key when we simply could not ask: ' + msg);
  } finally { global.fetch = origFetch; ui.close(); }
});
