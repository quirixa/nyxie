// The in-place profile editor, end to end: the REAL index.html and every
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
let s, owner, other, admin;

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
const PW = 'correct-horse-battery';
async function login(username) {
  const res = await fetch(s.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: PW }) });
  const b = await res.json(); assert.ok(b.token, 'login ' + username);
  const c = client(s.base, b.token); c.id = b.user.id; c.username = username; return c;
}
async function editDb(dir, fn) {
  const SQL = await initSqlJs();
  const file = path.join(dir, 'nyxie_users.db');
  const db = new SQL.Database(fs.readFileSync(file));
  fn(db);
  fs.writeFileSync(file, Buffer.from(db.export()));
  db.close();
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const profile = async (viewer, id) => (await viewer.get('/users/' + id)).body.user;

test.before(async () => {
  s = await startServer();
  const names = ['peuiowner', 'peuiother', 'peuiadmin'];
  const first = {};
  for (const n of names) first[n] = await registerUser(s.base, n);
  const dir = s.dir;
  await s.stop();
  await editDb(dir, db => {
    db.run("UPDATE users SET role = 'ADMIN' WHERE id = ?", [first.peuiadmin.id]);
    db.run("INSERT INTO user_cosmetics (user_id, item_id, acquired_at) VALUES (?, 'halo', 1), (?, 'aurora', 1), (?, 'sparkle-ring', 1)", [first.peuiowner.id, first.peuiowner.id, first.peuiowner.id]);
  });
  s = await startServer({ dataDir: dir });
  owner = await login(first.peuiowner.username); other = await login(first.peuiother.username); admin = await login(first.peuiadmin.username);
  for (const u of [owner, other, admin]) await giveKeys(u);
  assert.equal((await admin.post(`/admin/badges/users/${owner.id}/badges`, { badge_id: 'developer' })).status, 201);
});
test.after(async () => { if (s) await s.stop(); });

async function openEditor(ui) {
  // the page starts from a stub user in localStorage and swaps in the server's copy once boot reaches /auth/me
  await until(() => ui.$('#user-panel') && ui.w.NyxProfileHooks && ui.$('#server-rail-list') && ui.w.eval('currentUser && currentUser.created_at'));
  ui.w.toggleProfilePopout();
  const pp = ui.$('#profile-popout');
  assert.equal(pp.style.display, 'block');
  await until(() => ui.w.eval('currentUser')._connections !== undefined);   // profile endpoint answered
  await ui.w.ProfileEditor.start();
  assert.ok(ui.w.ProfileEditor.isEditing(), 'edit mode entered');
  return pp;
}
const typeInto = (ui, input, value) => { input.value = value; input.dispatchEvent(new ui.w.Event('input', { bubbles: true })); };
const key = (ui, el, k, opts = {}) => el.dispatchEvent(new ui.w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts }));
async function inlineEdit(ui, sel, value) {
  ui.click(sel);
  const input = ui.$(sel + ' .pe-inline');
  assert.ok(input, sel + ' opened an in-place editor');
  typeInto(ui, input, value);
  key(ui, input, 'Enter', { ctrlKey: true });   // Enter commits one-line fields; Ctrl+Enter also commits the multi-line bio
  assert.ok(!ui.$(sel + ' .pe-inline'), 'editor closed after Enter');
}
const swatch = (ui, c) => ui.$$('.pe-pop .pe-swatch').find(b => b.dataset.color === c);

test('Edit Profile makes the profile card itself the editor: every element is click-to-edit, nothing opens a form or modal', async () => {
  const ui = await openApp(owner);
  try {
    const pp = await openEditor(ui);
    assert.ok(pp.classList.contains('pp-editing'));
    assert.equal(ui.$('#edit-profile-modal')?.classList.contains('active') || false, false, 'the old settings-style modal is not used');
    assert.ok(!ui.$('.modal-overlay.active, .modal.active'), 'no modal is open');
    for (const [k, sel] of Object.entries({ banner: '#pp-banner', avatar: '.pp-avatar-wrap', name: '#pp-name', username: '#pp-tag', pronouns: '#pp-pronouns', status: '#pp-custom-status', badges: '#pp-badges', bio: '#pp-bio', connections: '#pp-connections' })) {
      const el = ui.$(sel);
      assert.equal(el.getAttribute('data-pe'), k, k + ' is editable');
      assert.equal(el.getAttribute('tabindex'), '0', k + ' is keyboard reachable');
      assert.ok(el.getAttribute('aria-label'), k + ' has a label');
    }
    assert.deepEqual(ui.$$('#pe-pills [data-pe]').map(b => b.dataset.pe), ['decoration', 'effect', 'frame']);
    assert.ok(ui.$('#pe-bar #pe-cancel') && ui.$('#pe-bar #pe-save'), 'Save Changes and Cancel exist');
    assert.equal(ui.$('#pe-save').disabled, true, 'nothing to save yet');
    // Only YOUR card is editable.
    assert.equal(ui.$$('#user-profile-popout [data-pe]').length, 0);
    // The hover indicator + dashed outline are real CSS rules on editable elements, scoped to edit mode.
    const css = fs.readFileSync(path.join(__dirname, '..', 'public/css/profileEditor.css'), 'utf8');
    assert.match(css, /#profile-popout\.pp-editing \[data-pe\]:hover/);
    assert.match(css, /pp-editing \[data-pe\]:not\(\.pe-inline-open\):hover::after/);
    assert.equal(notDefinedErrors(ui).length, 0, notDefinedErrors(ui).join('\n'));
  } finally { ui.close(); }
});

test('text fields edit in place and the card updates immediately; Cancel discards them (nothing reaches the server)', async () => {
  const ui = await openApp(owner);
  try {
    const pp = await openEditor(ui);
    const before = await profile(other, owner.id);
    await inlineEdit(ui, '#pp-name', 'Draft Name');
    assert.equal(ui.$('#pp-name').textContent, 'Draft Name', 'preview is immediate');
    await inlineEdit(ui, '#pp-pronouns', 'she/her');
    await inlineEdit(ui, '#pp-custom-status', 'Drafting a status');
    await inlineEdit(ui, '#pp-bio', 'A draft bio');
    assert.equal(ui.$('#pp-pronouns').textContent, 'she/her');
    assert.equal(ui.$('#pp-custom-status').textContent, 'Drafting a status');
    assert.equal(ui.$('#pp-bio').textContent, 'A draft bio');
    assert.equal(ui.$('#pe-save').disabled, false, 'unsaved changes enable Save');
    assert.match(ui.$('#pe-bar-msg').textContent, /Unsaved/);
    // Escape inside an editor reverts just that field.
    ui.click('#pp-bio');
    const bio = ui.$('#pp-bio .pe-inline'); typeInto(ui, bio, 'typed then escaped'); key(ui, bio, 'Escape');
    assert.equal(ui.$('#pp-bio').textContent, 'A draft bio');

    ui.click('#pe-cancel');
    assert.equal(ui.w.ProfileEditor.isEditing(), false);
    assert.ok(!pp.classList.contains('pp-editing'));
    assert.equal(ui.$('#pp-name').textContent, owner.username, 'card is back to the saved profile');
    assert.equal(ui.$('#pp-bio').style.display, 'none');
    assert.equal(ui.$('#pp-custom-status').style.display, 'none');
    assert.equal(ui.$$('#profile-popout [data-pe], #pe-bar, #pe-pills').length, 0, 'edit chrome removed');
    const after = await profile(other, owner.id);
    assert.deepEqual([after.display_name, after.pronouns, after.bio, after.custom_status], [before.display_name, before.pronouns, before.bio, before.custom_status], 'the server never saw the discarded edits');
    assert.equal(notDefinedErrors(ui).length, 0);
  } finally { ui.close(); }
});

test('Save Changes sends the edits through PATCH /users/me and the card shows the saved profile', async () => {
  const ui = await openApp(owner);
  try {
    const pp = await openEditor(ui);
    await inlineEdit(ui, '#pp-name', 'Saved Name');
    await inlineEdit(ui, '#pp-pronouns', 'they/them');
    await inlineEdit(ui, '#pp-custom-status', 'Building things');
    await inlineEdit(ui, '#pp-bio', 'Saved bio');
    ui.click('#pe-save');
    await until(() => !ui.w.ProfileEditor.isEditing());
    const saved = await profile(other, owner.id);
    assert.deepEqual([saved.display_name, saved.pronouns, saved.custom_status, saved.bio], ['Saved Name', 'they/them', 'Building things', 'Saved bio']);
    assert.equal(ui.w.eval('currentUser').display_name, 'Saved Name');
    assert.equal(ui.$('#up-name').textContent, 'Saved Name', 'user panel follows');
    assert.equal(pp.style.display, 'block', 'the card stays open');
    assert.equal(ui.$('#pp-name').textContent, 'Saved Name');
    assert.equal(ui.$('#pp-custom-status').textContent, 'Building things');
    assert.equal(ui.$('#pp-custom-status').style.display, 'block');
    assert.equal(ui.$('#pp-bio').textContent, 'Saved bio');
    assert.equal(notDefinedErrors(ui).length, 0, notDefinedErrors(ui).join('\n'));
  } finally { ui.close(); }
});

test('a rejected save keeps you in the editor with your draft intact (taken username); fixing it then saves', async () => {
  const ui = await openApp(owner);
  try {
    await openEditor(ui);
    await inlineEdit(ui, '#pp-tag', other.username);
    await inlineEdit(ui, '#pp-pronouns', 'xe/xem');
    ui.click('#pe-save');
    await until(() => ui.$('#pe-save').textContent === 'Save Changes' && !ui.$('#pe-save').disabled);
    assert.ok(ui.w.ProfileEditor.isEditing(), 'still editing after the error');
    assert.equal(ui.$('#pp-pronouns').textContent, 'xe/xem', 'draft kept');
    assert.notEqual((await profile(other, owner.id)).pronouns, 'xe/xem', 'server rejected the whole request');
    await inlineEdit(ui, '#pp-tag', owner.username);
    ui.click('#pe-save');
    await until(() => !ui.w.ProfileEditor.isEditing());
    assert.equal((await profile(other, owner.id)).pronouns, 'xe/xem');
  } finally { ui.close(); }
});

test('banner: colour picker previews instantly, Cancel reverts, Save stores it', async () => {
  const ui = await openApp(owner);
  try {
    await openEditor(ui);
    ui.click('#pp-banner');
    assert.ok(ui.$('.pe-pop[data-pe-pop="banner"]'), 'banner picker opens next to the card');
    ui.click(swatch(ui, '#3b82f6'));
    assert.match(ui.$('#pp-banner').style.background, /#3b82f6|rgb\(59, 130, 246\)/);
    ui.click('#pe-cancel');
    assert.ok(!ui.$('.pe-pop'), 'cancel closes the picker too');
    assert.ok(!/3b82f6|59, 130, 246/.test(ui.$('#pp-banner').style.background || ''), 'banner reverted');
    assert.notEqual((await profile(other, owner.id)).banner_color, '#3b82f6');
    await ui.w.ProfileEditor.start();
    ui.click('#pp-banner');
    ui.click(swatch(ui, '#8b5cf6'));
    ui.click('#pe-save');
    await until(() => !ui.w.ProfileEditor.isEditing());
    assert.equal((await profile(other, owner.id)).banner_color, '#8b5cf6');
    assert.equal(ui.w.eval('currentUser').banner_color, '#8b5cf6');
  } finally { ui.close(); }
});

test('avatar + banner uploads are staged: Cancel uploads nothing; Save uses the existing upload endpoints', async () => {
  const ui = await openApp(owner);
  try {
    await openEditor(ui);
    const avatarBlob = new Blob([PNG], { type: 'image/png' });
    const bannerBlob = new Blob([PNG], { type: 'image/png' });
    ui.click('.pp-avatar-wrap');
    assert.ok(ui.$('.pe-pop[data-pe-pop="avatar"]'), 'avatar picker opens');
    ui.w.ProfileEditor.stageImage(avatarBlob, 'avatar');
    ui.w.ProfileEditor.stageImage(bannerBlob, 'banner');
    assert.ok(ui.$('#pp-avatar-letter img'), 'avatar preview shows immediately');
    assert.match(ui.$('#pp-banner').style.background, /blob:test-/, 'banner preview shows immediately');
    assert.equal(ui.$('#pe-save').disabled, false);
    ui.click('#pe-cancel');
    assert.equal((await profile(other, owner.id)).avatar || null, null, 'cancelled avatar never uploaded');
    assert.equal((await profile(other, owner.id)).banner || null, null, 'cancelled banner never uploaded');

    await ui.w.ProfileEditor.start();
    ui.w.ProfileEditor.stageImage(new Blob([PNG], { type: 'image/png' }), 'avatar');
    ui.w.ProfileEditor.stageImage(new Blob([PNG], { type: 'image/png' }), 'banner');
    ui.click('#pe-save');
    await until(() => !ui.w.ProfileEditor.isEditing(), 8000);
    const saved = await profile(other, owner.id);
    assert.match(saved.avatar, /^\/avatars\//, 'avatar stored by POST /api/users/avatar');
    assert.match(saved.banner, /^\/banners\//, 'banner stored by POST /api/users/banner');
    assert.ok((ui.$('#pp-avatar-letter img') || {}).src, 'card shows the uploaded avatar');
    assert.equal(ui.w.eval('currentUser').avatar, saved.avatar);

    // Removing a banner is staged too and goes through DELETE /api/users/banner.
    await ui.w.ProfileEditor.start();
    ui.click('#pp-banner');
    ui.click(ui.$('.pe-pop [data-act="banner-remove"]'));
    ui.click('#pe-save');
    await until(() => !ui.w.ProfileEditor.isEditing(), 8000);
    assert.equal((await profile(other, owner.id)).banner || null, null);
  } finally { ui.close(); }
});

test('decoration, effect and frame pickers: owned items preview and save; unowned items are for sale, not selectable; ring and decoration are exclusive', async () => {
  const ui = await openApp(owner);
  try {
    await openEditor(ui);
    ui.click('#pe-pills [data-pe="decoration"]');
    let pop = ui.$('.pe-pop[data-pe-pop="decoration"]');
    assert.ok(pop);
    assert.ok(pop.querySelector('[data-act="buy"][data-id="crown"]'), 'unowned crown shows a Buy button');
    assert.ok(!pop.querySelector('[data-act="pick"][data-id="crown"]'), 'unowned crown cannot be picked');
    ui.click(pop.querySelector('[data-act="pick"][data-id="halo"]'));
    assert.match(ui.$('#pp-avatar-decoration').outerHTML, /halo/);

    ui.click('#pe-pills [data-pe="frame"]');
    ui.click(ui.$('.pe-pop[data-pe-pop="frame"] [data-act="pick"][data-id="aurora"]'));
    assert.equal(ui.$('#profile-popout').getAttribute('data-card-decoration'), 'aurora');

    // Picking the ring swaps out the decoration.
    ui.click('#pe-pills [data-pe="effect"]');
    ui.click(ui.$('.pe-pop[data-pe-pop="effect"] [data-act="pick"][data-id="sparkle-ring"]'));
    assert.ok(ui.$('#profile-popout .profile-effect-host').classList.contains('has-profile-effect'), 'ring shown');
    assert.doesNotMatch(ui.$('#pp-avatar-decoration').outerHTML, /halo/, 'decoration removed when the ring is chosen');
    ui.click('#pe-cancel');
    let p = await profile(other, owner.id);
    assert.equal(p.avatar_decoration, 'none', 'cancel saved nothing');
    assert.equal(p.card_decoration, 'none');

    await ui.w.ProfileEditor.start();
    ui.click('#pe-pills [data-pe="decoration"]');
    ui.click(ui.$('.pe-pop [data-act="pick"][data-id="halo"]'));
    ui.click('#pe-pills [data-pe="frame"]');
    ui.click(ui.$('.pe-pop [data-act="pick"][data-id="aurora"]'));
    ui.click('#pe-save');
    await until(() => !ui.w.ProfileEditor.isEditing());
    p = await profile(other, owner.id);
    assert.equal(p.avatar_decoration, 'halo');
    assert.equal(p.card_decoration, 'aurora');
    assert.equal(ui.w.eval('currentUser').avatar_decoration, 'halo');

    await ui.w.ProfileEditor.start();
    ui.click('#pe-pills [data-pe="effect"]');
    ui.click(ui.$('.pe-pop [data-act="pick"][data-id="sparkle-ring"]'));
    ui.click('#pe-save');
    await until(() => !ui.w.ProfileEditor.isEditing());
    p = await profile(other, owner.id);
    assert.equal(p.profile_effect, 1);
    assert.equal(p.avatar_decoration, 'none');
    assert.equal(notDefinedErrors(ui).length, 0, notDefinedErrors(ui).join('\n'));
  } finally { ui.close(); }
});

test('badges: choose which owned badges are visible; the preview dims hidden ones; Save hides them from other people', async () => {
  const ui = await openApp(owner);
  try {
    await openEditor(ui);
    assert.ok(ui.$$('#pp-badges .nyx-badge').length >= 1, 'owned badge shown on the card');
    ui.click('#pp-badges');
    const pop = ui.$('.pe-pop[data-pe-pop="badges"]');
    assert.ok(pop, 'badge manager opens');
    const toggle = pop.querySelector('[data-act="badge-toggle"][data-id="developer"]');
    assert.ok(toggle && toggle.checked);
    toggle.checked = false; toggle.dispatchEvent(new ui.w.Event('change', { bubbles: true }));
    assert.ok(ui.$('#pp-badges .pe-badge-off'), 'hidden badge is dimmed in the preview');
    ui.click('#pe-save');
    await until(() => !ui.w.ProfileEditor.isEditing());
    const seen = (await other.get(`/badges/users?ids=${owner.id}`)).body.badges[owner.id] || [];
    assert.ok(!seen.includes('developer'), 'others no longer see it');
    assert.deepEqual((await owner.get('/badges/me')).body.hidden, ['developer']);
    // and back
    await ui.w.ProfileEditor.start();
    ui.click('#pp-badges');
    const t2 = ui.$('.pe-pop [data-act="badge-toggle"][data-id="developer"]');
    assert.equal(t2.checked, false, 'the manager remembers it is hidden');
    t2.checked = true; t2.dispatchEvent(new ui.w.Event('change', { bubbles: true }));
    ui.click('#pe-save');
    await until(() => !ui.w.ProfileEditor.isEditing());
    assert.ok(((await other.get(`/badges/users?ids=${owner.id}`)).body.badges[owner.id] || []).includes('developer'));
  } finally { ui.close(); }
});

test('connected accounts: add and remove in the picker, previewed on the card; saved links are real <a> links others can open', async () => {
  const ui = await openApp(owner);
  try {
    await openEditor(ui);
    ui.click('#pp-connections');
    const sel = ui.$('.pe-pop [data-act="conn-platform"]');
    sel.value = 'github'; sel.dispatchEvent(new ui.w.Event('change', { bubbles: true }));
    let input = ui.$('.pe-pop [data-act="conn-handle"]');
    typeInto(ui, input, 'bad name!');
    ui.click(ui.$('.pe-pop [data-act="conn-add"]'));
    assert.match(ui.$('.pe-pop .pe-error').textContent, /valid GitHub/, 'invalid usernames are explained, not sent');
    input = ui.$('.pe-pop [data-act="conn-handle"]');
    typeInto(ui, input, 'octocat');
    ui.click(ui.$('.pe-pop [data-act="conn-add"]'));
    assert.match(ui.$('#pp-connections').textContent, /GitHub.*octocat/, 'preview shows the new link');
    ui.click('#pe-save');
    await until(() => !ui.w.ProfileEditor.isEditing());
    const a = ui.$('#pp-connections a.pp-conn');
    assert.ok(a, 'saved link renders as a link');
    assert.equal(a.getAttribute('href'), 'https://github.com/octocat');
    assert.match(a.getAttribute('rel'), /noopener/);
    assert.equal(a.getAttribute('target'), '_blank');
    assert.deepEqual((await profile(other, owner.id)).connections.map(c => c.handle), ['octocat']);
    // remove it again
    await ui.w.ProfileEditor.start();
    ui.click('#pp-connections');
    ui.click(ui.$('.pe-pop [data-act="conn-remove"]'));
    ui.click('#pe-save');
    await until(() => !ui.w.ProfileEditor.isEditing());
    assert.deepEqual((await profile(other, owner.id)).connections, []);
  } finally { ui.close(); }
});

test('unsaved edits are protected: the card cannot be closed or Escaped away until Save or Cancel', async () => {
  const ui = await openApp(owner);
  try {
    const pp = await openEditor(ui);
    await inlineEdit(ui, '#pp-pronouns', 'guard/test');
    ui.w.toggleProfilePopout();
    assert.equal(pp.style.display, 'block', 'closing is blocked while there are unsaved changes');
    ui.doc.body.click();
    assert.equal(pp.style.display, 'block', 'clicking elsewhere does not discard them');
    ui.doc.dispatchEvent(new ui.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.ok(ui.w.ProfileEditor.isEditing(), 'Escape does not discard them either');
    assert.match(ui.$('#pe-bar-msg').textContent, /Save or Cancel/);
    ui.click('#pe-cancel');
    ui.w.toggleProfilePopout();
    assert.equal(pp.style.display, 'none', 'after Cancel the card closes normally');
    // With nothing changed, closing simply leaves edit mode.
    ui.w.toggleProfilePopout(); await until(() => ui.w.eval('currentUser')._connections !== undefined);
    await ui.w.ProfileEditor.start();
    ui.w.toggleProfilePopout();
    assert.equal(pp.style.display, 'none');
    assert.equal(ui.w.ProfileEditor.isEditing(), false);
  } finally { ui.close(); }
});

test('the page boots with the cache layer and no console errors (service worker is skipped where unsupported)', async () => {
  const ui = await openApp(owner);
  try {
    await until(() => ui.w.eval('currentUser') && ui.$('#server-rail-list'));
    assert.equal(typeof ui.w.NyxCache.registerServiceWorker, 'function');
    assert.equal(ui.errors.filter(e => !/Could not load|not implemented|getContext/.test(e)).length, 0, ui.errors.join('\n'));
  } finally { ui.close(); }
});

test('expanded editor: the category navigation opens the same editors as clicking the card, and is removed on Cancel/Save', async () => {
  const ui = await openApp(owner);
  try {
    const pp = await openEditor(ui);
    const nav = ui.$('#pe-editor-nav');
    assert.ok(nav && pp.contains(nav), 'navigation is part of the card');
    assert.equal(ui.$$('#user-profile-popout .pe-editor-nav').length, 0, "other people's cards never get it");
    const items = ui.$$('#pe-editor-nav .pe-nav-item');
    assert.deepEqual(items.map(b => b.dataset.pe), ['name', 'avatar', 'banner', 'pronouns', 'status', 'bio', 'connections', 'badges']);
    // text fields: edit in place
    ui.click(items[0]);
    assert.ok(ui.$('#pp-name .pe-inline'), 'Display → in-place name editor');
    key(ui, ui.$('#pp-name .pe-inline'), 'Escape');
    // pickers
    for (const [i, pe] of [[1, 'avatar'], [2, 'banner'], [6, 'connections'], [7, 'badges']]) {
      ui.click(items[i]);
      assert.ok(ui.$(`.pe-pop[data-pe-pop="${pe}"]`), pe + ' picker opens from the navigation');
    }
    ui.click(items[7]);
    assert.ok(!ui.$('.pe-pop'), 'clicking the same item again closes its picker');
    ui.click('#pe-cancel');
    assert.ok(!ui.$('#pe-editor-nav'), 'navigation removed with the rest of the edit chrome');
    assert.equal(ui.$('#profile-popout').style.display, 'block', 'Cancel leaves the card open');
  } finally { ui.close(); }
});

test('avatar picker closes before the cropper opens (it would otherwise sit on top of the cropper dialog)', async () => {
  const ui = await openApp(owner);
  try {
    await openEditor(ui);
    ui.click('.pp-avatar-wrap');
    const input = ui.$('.pe-pop [data-file="avatar"]');
    let seen = null;
    ui.w.openAvatarCropper = (file, opts) => { seen = { popOpen: !!ui.$('.pe-pop'), file, hasCb: typeof opts.onCropped === 'function' }; };
    const file = new ui.w.File([PNG], 'a.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new ui.w.Event('change', { bubbles: true }));
    assert.ok(seen, 'cropper was opened');
    assert.equal(seen.popOpen, false, 'picker was already closed');
    assert.ok(seen.hasCb, 'cropper result is handed back to the editor, not uploaded');
  } finally { ui.close(); }
});

test('pickers open beside the clicked item and always stay fully on screen', async () => {
  const ui = await openApp(owner);
  try {
    await openEditor(ui);
    const w = ui.w;
    Object.defineProperty(w, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(w, 'innerHeight', { value: 800, configurable: true });
    const rect = (l, t, r, b) => ({ left: l, top: t, right: r, bottom: b, width: r - l, height: b - t });
    const where = (targetRect) => {
      const t = ui.$('#pe-pills [data-pe="decoration"]');
      t.getBoundingClientRect = () => rect(...targetRect);
      ui.click('#pe-pills [data-pe="decoration"]');
      const el = ui.$('.pe-pop');
      Object.defineProperty(el, 'offsetWidth', { value: 360, configurable: true });
      Object.defineProperty(el, 'offsetHeight', { value: 300, configurable: true });
      t.getBoundingClientRect = () => rect(...targetRect);
      ui.click('#pe-pills [data-pe="decoration"]');   // close
      ui.click('#pe-pills [data-pe="decoration"]');   // reopen → measured with the real size
      const pop = ui.$('.pe-pop');
      Object.defineProperty(pop, 'offsetWidth', { value: 360, configurable: true });
      Object.defineProperty(pop, 'offsetHeight', { value: 300, configurable: true });
      ui.w.dispatchEvent(new ui.w.Event('resize'));
      return { left: parseInt(pop.style.left, 10), top: parseInt(pop.style.top, 10) };
    };
    // Room on the right → right of the target.
    let p = where([300, 100, 380, 130]);
    assert.equal(p.left, 390);
    // Target at the far right → to its left, not over it.
    ui.click('#pe-cancel'); await ui.w.ProfileEditor.start();
    p = where([1300, 100, 1420, 130]);
    assert.ok(p.left + 360 <= 1300 - 10 + 1, 'left of the target');
    assert.ok(p.left >= 12 && p.top >= 12 && p.top + 300 <= 800 - 12, 'inside the viewport');
    // Target at the bottom edge → still inside the viewport.
    ui.click('#pe-cancel'); await ui.w.ProfileEditor.start();
    p = where([300, 780, 380, 800]);
    assert.ok(p.top >= 12 && p.top + 300 <= 800 - 12, 'clamped vertically');
  } finally { ui.close(); }
});

test('expanded editor CSS: never taller than the window (Save stays reachable); nav buttons get no pencil/outline', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/css/profileEditor.css'), 'utf8');
  const last = (re) => { let m, v; const g = new RegExp(re.source, 'g'); while ((m = g.exec(css))) v = m; return v; };
  assert.match(last(/#view-app #profile-popout\.pp-editing \{\s*min-height: ([^;]+);/)[0], /min-height: 0;/, 'a fixed min-height may not override the viewport-fit height');
  assert.match(css, /height: min\(780px, calc\(100vh - 48px\)\)/);
  assert.match(css, /\.pe-nav-item\[data-pe\]::after[^{]*\{ content: none !important/);
});
