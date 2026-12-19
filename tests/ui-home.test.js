// Home dashboard + self profile popout, in the REAL dashboard (reuses the navigation test harness).
// (original header: view isolation in the REAL dashboard (public/index.html + public/js/*.js
// inside jsdom, against a live server). Exactly one main-area view may be visible at
// a time; leaving Developer must hide and tear down the whole workspace; returning
// must rebuild it exactly once; browser back/forward and repeated switching must not
// leak views, listeners or timers. jsdom = DOM simulation: no layout or CSS.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const { JSDOM, requestInterceptor, VirtualConsole } = require('jsdom');
const { startServer, registerUser, client } = require('./helpers');
const nacl = require('tweetnacl');

// Accounts created through the REST API have no encryption keys yet, so the
// app would stop at its "back up your encryption key" password prompt (correct
// behaviour for a keyless account). Give each test user the key material a
// normally-registered user has: a local key pair plus the public key and a
// wrapped private key on the server.
async function giveKeys(user) {
  const kp = nacl.box.keyPair();
  const b64 = u8 => Buffer.from(u8).toString('base64');
  user.keys = { priv: b64(kp.secretKey), pub: b64(kp.publicKey) };
  const r = await user.patch('/users/me', { public_key: user.keys.pub, encrypted_private_key: b64(nacl.randomBytes(48)), key_salt: b64(nacl.randomBytes(16)), key_nonce: b64(nacl.randomBytes(24)) });
  assert.ok(r.status < 300, 'could not store test keys: ' + JSON.stringify(r.body));
}

const NM = path.join(__dirname, '..', 'node_modules');
let s;
const U = {};
const DM = {}, SRV = {};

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

async function openApp(user) {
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



process.env.AUTH_RATE_LIMIT_MAX = '1000';
process.env.ENABLE_DEV_ROUTES = 'true';

test.before(async () => { s = await startServer(); });
test.after(async () => { await s.stop(); });

test('home shows a dashboard (not the old welcome card) and the profile popout shows stats + wallet', async () => {
  const me = await registerUser(s.base, 'homey');
  const pal = await registerUser(s.base, 'palx');
  await giveKeys(me);
  await giveKeys(pal);
  await me.post('/dev/faucet', { amount: '25' });
  const ui = await openApp(me);
  try {
    // greeting is personalised, quick actions are present, the old card is gone
    await until(() => /homey/.test(ui.$('#hd-greeting').textContent));
    assert.equal(ui.$$('.hd-action').length, 4);
    assert.equal(ui.$('.welcome-card'), null);
    assert.ok(ui.$('#hd-recent-list'));
    // the wallet card fills in from the wallet API
    await until(() => /NX$/.test(ui.$('#hd-wallet-amount').textContent));

    // profile popout: Member Since line + wallet row exist and get populated
    ui.w.toggleProfilePopout();
    await until(() => ui.$('#pp-stat-since').textContent !== '—');
    assert.equal(ui.$$('#pp-stats .pp-stat-val').length, 1, 'only the join date is shown');
    assert.equal(ui.$('#pp-stats .pp-stat-label').textContent, 'Member Since');
    assert.equal(ui.$('#pp-stat-friends'), null);
    assert.equal(ui.$('#pp-stat-servers'), null);
    await until(() => /NX$/.test(ui.$('#pp-wallet-amount').textContent));
    assert.equal(notDefinedErrors(ui).length, 0, notDefinedErrors(ui).join('\n'));
  } finally { ui.close(); }
});

test('conversations header: one labelled "New" button opens a menu that explains both choices', async () => {
  const me = await registerUser(s.base, 'menuy');
  await giveKeys(me);
  const ui = await openApp(me);
  try {
    await until(() => ui.$('#conv-new-btn'));
    // the old unlabelled icon buttons are gone
    assert.equal(ui.$$('.conv-add').length, 0);
    assert.match(ui.$('#conv-new-btn').textContent, /New/);
    const open = () => ui.$('#conv-new-menu').classList.contains('open');
    assert.equal(open(), false);
    assert.equal(ui.$('#conv-new-btn').getAttribute('aria-expanded'), 'false');

    ui.clickInline('#conv-new-btn');
    assert.equal(open(), true);
    assert.equal(ui.$('#conv-new-btn').getAttribute('aria-expanded'), 'true');
    const items = ui.$$('#conv-new-menu [role="menuitem"]');
    assert.equal(items.length, 2);
    assert.match(items[0].textContent, /New message[\s\S]*one person/);
    assert.match(items[1].textContent, /New group[\s\S]*several people/);

    // Escape closes it
    ui.doc.dispatchEvent(new ui.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(open(), false);

    // clicking elsewhere closes it
    ui.clickInline('#conv-new-btn');
    assert.equal(open(), true);
    ui.click('#hd-greeting');
    assert.equal(open(), false);

    // each choice opens the right dialog and closes the menu
    ui.clickInline('#conv-new-btn');
    ui.clickInline('#conv-new-menu [role="menuitem"]:nth-child(2)');
    assert.equal(open(), false);
    assert.equal(ui.$('#new-group-modal').style.display, 'flex');
    ui.clickInline('#conv-new-btn');
    ui.clickInline('#conv-new-menu [role="menuitem"]:nth-child(1)');
    assert.equal(ui.$('#new-dm-modal').style.display, 'flex');
    assert.equal(notDefinedErrors(ui).length, 0, notDefinedErrors(ui).join('\n'));
  } finally { ui.close(); }
});
