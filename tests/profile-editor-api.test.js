// In-place profile editor, server side: custom status, linked accounts,
// owner badge visibility, existing profile rules still intact, and the
// service worker endpoint that powers asset caching. Real server, throwaway
// data dir (see helpers.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const initSqlJs = require('sql.js');
const { startServer, registerUser, client } = require('./helpers');
const { buildManifest, renderServiceWorker } = require('../server/services/assetManifest');

const PW = 'correct-horse-battery';
let S; const U = {};

async function login(base, username) {
  const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: PW }) });
  const b = await res.json(); assert.ok(b.token);
  const c = client(base, b.token); c.id = b.user.id; c.username = username; return c;
}
async function editDb(dir, fn) {
  const SQL = await initSqlJs();
  const file = path.join(dir, 'nyxie_users.db');
  const db = new SQL.Database(fs.readFileSync(file));
  fn(db);
  fs.writeFileSync(file, Buffer.from(db.export()));
  db.close();
}
async function reboot(fn) {
  const dir = S.dir; await S.stop();
  if (fn) await editDb(dir, fn);
  S = await startServer({ dataDir: dir });
  for (const k of Object.keys(U)) U[k] = await login(S.base, U[k].username);
}

test.before(async () => {
  S = await startServer();
  for (const n of ['pe_admin', 'pe_user', 'pe_view']) U[n] = await registerUser(S.base, n);
  await reboot((db) => {
    db.run("UPDATE users SET role = 'ADMIN' WHERE id = ?", [U.pe_admin.id]);
    db.run("INSERT INTO user_cosmetics (user_id, item_id, acquired_at) VALUES (?, 'halo', 1), (?, 'aurora', 1), (?, 'sparkle-ring', 1)", [U.pe_user.id, U.pe_user.id, U.pe_user.id]);
  });
  const g = await U.pe_admin.post(`/admin/badges/users/${U.pe_user.id}/badges`, { badge_id: 'developer' });
  assert.equal(g.status, 201);
});
test.after(async () => { if (S) await S.stop(); });

const profileOf = async (viewer, id) => (await viewer.get(`/users/${id}`)).body.user;

test('custom status: saved, cleaned to one line, visible to others, clearable, length-checked', async () => {
  let r = await U.pe_user.patch('/users/me', { custom_status: '  Working\non  Nyxie\t ' });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.custom_status, 'Working on Nyxie');
  assert.equal((await profileOf(U.pe_view, U.pe_user.id)).custom_status, 'Working on Nyxie');
  assert.equal((await U.pe_user.patch('/users/me', { custom_status: 'x'.repeat(129) })).status, 400);
  assert.equal((await U.pe_user.patch('/users/me', { custom_status: 42 })).status, 400);
  r = await U.pe_user.patch('/users/me', { custom_status: '   ' });
  assert.equal(r.body.user.custom_status, null);
  assert.equal((await profileOf(U.pe_view, U.pe_user.id)).custom_status, null);
});

test('linked accounts: links are built server-side, unverified, validated, replace-all, atomic', async () => {
  let r = await U.pe_user.patch('/users/me', { connections: [{ platform: 'github', handle: '@octocat' }, { platform: 'website', handle: 'https://example.com/me' }] });
  assert.equal(r.status, 200);
  const list = (await profileOf(U.pe_view, U.pe_user.id)).connections;
  assert.deepEqual(list.map(c => [c.platform, c.handle, c.url, c.verified]), [
    ['github', 'octocat', 'https://github.com/octocat', false],
    ['website', 'https://example.com/me', 'https://example.com/me', false],
  ]);
  // A client cannot smuggle its own URL for a templated platform.
  r = await U.pe_user.patch('/users/me', { connections: [{ platform: 'github', handle: 'octocat', url: 'https://evil.example' }] });
  assert.equal((await profileOf(U.pe_view, U.pe_user.id)).connections[0].url, 'https://github.com/octocat');
  for (const bad of [
    [{ platform: 'github', handle: 'bad name!' }],
    [{ platform: 'website', handle: 'http://example.com' }],
    [{ platform: 'website', handle: 'javascript:alert(1)' }],
    [{ platform: 'website', handle: 'https://user:pw@example.com' }],
    [{ platform: 'myspace', handle: 'tom' }],
    [{ platform: 'github', handle: 'a' }, { platform: 'github', handle: 'b' }],
    Array.from({ length: 7 }, (_, i) => ({ platform: ['github', 'x', 'youtube', 'twitch', 'steam', 'reddit', 'instagram'][i], handle: 'validname' })),
    'github',
  ]) {
    assert.equal((await U.pe_user.patch('/users/me', { connections: bad })).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  // A rejected request changes nothing, including the other fields it carried.
  const before = (await profileOf(U.pe_view, U.pe_user.id)).display_name;
  r = await U.pe_user.patch('/users/me', { display_name: 'Should Not Stick', connections: [{ platform: 'github', handle: 'bad name!' }] });
  assert.equal(r.status, 400);
  const after = await profileOf(U.pe_view, U.pe_user.id);
  assert.equal(after.display_name, before);
  assert.equal(after.connections.length, 1);
  r = await U.pe_user.patch('/users/me', { connections: [] });
  assert.equal(r.status, 200);
  assert.deepEqual((await profileOf(U.pe_view, U.pe_user.id)).connections, []);
});

test('badge visibility: owner can hide/show what they own; public view honours it; admins still see real ownership', async () => {
  const lookup = async (viewer) => (await viewer.get(`/badges/users?ids=${U.pe_user.id}`)).body.badges[U.pe_user.id] || [];
  let me = (await U.pe_user.get('/badges/me')).body;
  assert.ok(me.owned.includes('developer'));
  assert.deepEqual(me.hidden, []);
  assert.ok((await lookup(U.pe_view)).includes('developer'));

  let r = await U.pe_user.patch('/users/me', { hidden_badges: ['developer'] });
  assert.equal(r.status, 200);
  me = (await U.pe_user.get('/badges/me')).body;
  assert.deepEqual(me.hidden, ['developer']);
  assert.ok(me.owned.includes('developer'), 'owner still has it');
  assert.ok(!(await lookup(U.pe_view)).includes('developer'), 'hidden from other people');
  assert.ok((await lookup(U.pe_admin)).includes('developer'), 'admin view shows real ownership');

  // You cannot hide a badge you do not have; nothing else is accepted either.
  assert.equal((await U.pe_view.patch('/users/me', { hidden_badges: ['developer'] })).status, 400);
  assert.equal((await U.pe_user.patch('/users/me', { hidden_badges: 'developer' })).status, 400);
  assert.equal((await U.pe_user.patch('/users/me', { hidden_badges: ['nope'] })).status, 400);
  // Hiding never takes ownership away from the developer role.
  assert.equal((await U.pe_user.get('/auth/me')).body.user.role, 'DEVELOPER');

  r = await U.pe_user.patch('/users/me', { hidden_badges: [] });
  assert.equal(r.status, 200);
  assert.ok((await lookup(U.pe_view)).includes('developer'));
});

test('existing profile rules are unchanged: text fields, cosmetic ownership, ring/decoration exclusivity', async () => {
  let r = await U.pe_user.patch('/users/me', { display_name: 'Pe Display', pronouns: 'they/them', bio: 'Hello there' });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.display_name, 'Pe Display');
  assert.equal(r.body.user.pronouns, 'they/them');
  assert.equal((await U.pe_user.patch('/users/me', { bio: 'x'.repeat(501) })).status, 400);
  // Unowned cosmetic: refused by the server, whatever the client shows.
  assert.ok((await U.pe_user.patch('/users/me', { avatar_decoration: 'crown' })).status >= 400);
  // Owned: allowed.
  r = await U.pe_user.patch('/users/me', { avatar_decoration: 'halo', card_decoration: 'aurora' });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.avatar_decoration, 'halo');
  assert.equal(r.body.user.card_decoration, 'aurora');
  // Choosing the ring while wearing a decoration swaps them.
  r = await U.pe_user.patch('/users/me', { profile_effect: 'sparkle-ring', avatar_decoration: 'none' });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.profile_effect, 1);
  assert.equal(r.body.user.avatar_decoration, 'none');
  r = await U.pe_user.patch('/users/me', { banner_color: '#3b82f6' });
  assert.equal(r.body.user.banner_color, '#3b82f6');
  assert.equal((await U.pe_user.patch('/users/me', {})).status, 400, 'empty PATCH still rejected');
});

test('service worker endpoint: fresh, never cacheable, embeds a content-hash build id and a static-only precache list', async () => {
  const res = await fetch(S.base + '/sw.js');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /javascript/);
  assert.match(res.headers.get('cache-control'), /no-store|no-cache/);
  assert.equal(res.headers.get('service-worker-allowed'), '/');
  const body = await res.text();
  assert.ok(!body.includes('__BUILD__') && !body.includes('__PRECACHE__'), 'placeholders are filled');
  const build = /const BUILD = '([0-9a-f]{16})'/.exec(body);
  assert.ok(build, 'build id embedded');
  const list = JSON.parse(/const PRECACHE = (\[.*\]);/.exec(body)[1]);
  for (const f of ['/index.html', '/js/profileEditor.js', '/js/cache.js', '/css/profileEditor.css', '/css/dashboard.css', '/favicon.svg']) assert.ok(list.includes(f), f + ' precached');
  assert.ok(!list.includes('/sw.js'), 'the worker does not precache itself');
  assert.ok(!list.some(u => u.startsWith('/api')), 'no API responses are precached');
  // Same files → same build id (stable), so users are not re-downloading for nothing.
  const again = await (await fetch(S.base + '/sw.js')).text();
  assert.equal(/BUILD = '([0-9a-f]+)'/.exec(again)[1], build[1]);
});

test('cache invalidation: the build id changes exactly when an asset changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-pub-'));
  fs.mkdirSync(path.join(dir, 'js'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<html></html>');
  fs.writeFileSync(path.join(dir, 'js', 'a.js'), 'let a = 1;');
  fs.writeFileSync(path.join(dir, 'sw.js'), "const BUILD = '__BUILD__'; const PRECACHE = __PRECACHE__;");
  const m1 = buildManifest(dir);
  assert.equal(buildManifest(dir).build, m1.build, 'stable when nothing changed');
  fs.writeFileSync(path.join(dir, 'js', 'a.js'), 'let a = 2;');
  const m2 = buildManifest(dir);
  assert.notEqual(m2.build, m1.build, 'content change → new build');
  fs.writeFileSync(path.join(dir, 'js', 'b.js'), '1');
  assert.notEqual(buildManifest(dir).build, m2.build, 'new file → new build');
  assert.match(renderServiceWorker(dir, m2), new RegExp(`'${m2.build}'`));
  fs.writeFileSync(path.join(dir, 'sw.js'), 'changed worker source');
  assert.equal(buildManifest(dir).build, buildManifest(dir).build);
});
