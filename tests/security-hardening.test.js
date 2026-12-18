// Auth / session / WebSocket / upload hardening.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex'); // for the in-process unit test below
process.env.AUTH_RATE_LIMIT_MAX = '1000';
const { startServer, client, registerUser, openWs, sleep } = require('./helpers');

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.stop(); });

const post = (p, body, token) => fetch(s.base + '/api' + p, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
  body: JSON.stringify(body)
}).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));

async function alive() {
  const r = await fetch(s.base + '/health');
  return r.status === 200;
}

test('usernames are unique case-insensitively', async () => {
  const name = 'CaseTest' + crypto.randomBytes(2).toString('hex');
  const a = await post('/auth/register', { username: name, email: name + '@example.test', password: 'correct-horse-battery' });
  assert.equal(a.status, 201);
  const b = await post('/auth/register', { username: name.toLowerCase(), email: 'other' + name + '@example.test', password: 'correct-horse-battery' });
  assert.equal(b.status, 409);
});

test('wrongly-typed fields are rejected with 400/401, never crash the server', async () => {
  const u = await registerUser(s.base, 'types');
  assert.equal((await u.patch('/users/me', { username: 12345 })).status, 400);
  assert.equal((await u.patch('/users/me', { new_password: { a: 1 }, current_password: 'x' })).status, 400);
  assert.equal((await post('/auth/login', { username: { $ne: 1 }, password: 'x' })).status, 400);
  assert.equal((await post('/auth/login', { username: 'x', password: 'p'.repeat(5000) })).status, 400);
  assert.equal((await post('/auth/register', { username: ['a'], email: 'a@b.co', password: 'longenough1' })).status, 400);
  assert.ok(await alive());
});

test('malformed WebSocket frames do not crash the server or drop the socket', async () => {
  const u = await registerUser(s.base, 'wsbad');
  const c = await openWs(s.base, u.token);
  for (const raw of ['null', '[]', '"x"', '7', '{"type":5}', '{"type":"join_room","room_id":{"a":1}}', '{"type":"typing","room_id":[1]}', 'not json']) {
    c.ws.send(raw);
  }
  await sleep(300);
  assert.equal(c.ws.readyState, 1, 'socket still open');
  assert.ok(await alive());
  c.close();
});

test('an oversized WebSocket frame closes that socket only', async () => {
  const u = await registerUser(s.base, 'wsbig');
  const c = await openWs(s.base, u.token);
  const closed = new Promise(r => c.ws.on('close', code => r(code)));
  c.ws.send('x'.repeat(300 * 1024));
  const code = await Promise.race([closed, sleep(3000).then(() => 'timeout')]);
  assert.equal(code, 1009, 'closed with "message too big"');
  assert.ok(await alive());
});

test('WebSocket tickets are single-use and work instead of the raw token', async () => {
  const u = await registerUser(s.base, 'wsticket');
  const t = await post('/auth/ws-ticket', {}, u.token);
  assert.equal(t.status, 200);
  assert.ok(t.body.ticket);
  const WebSocket = require('ws');
  const url = s.base.replace('http', 'ws') + '/ws?ticket=' + t.body.ticket;
  const first = await new Promise((resolve) => {
    const ws = new WebSocket(url);
    ws.on('message', d => { const m = JSON.parse(d); if (m.type === 'connected' || m.type === 'error') { ws.close(); resolve(m.type); } });
    ws.on('close', () => resolve('closed'));
  });
  assert.equal(first, 'connected');
  const second = await new Promise((resolve) => {
    const ws = new WebSocket(url);
    ws.on('message', d => { const m = JSON.parse(d); if (m.type === 'connected') { ws.close(); resolve('connected'); } });
    ws.on('close', code => resolve('closed:' + code));
  });
  assert.equal(second, 'closed:4001', 'a used ticket is refused');
  assert.equal((await post('/auth/ws-ticket', {})).status, 401, 'tickets need a login');
});

test('a cross-site Origin cannot open the WebSocket', async () => {
  const u = await registerUser(s.base, 'wsorigin');
  const WebSocket = require('ws');
  const result = await new Promise((resolve) => {
    const ws = new WebSocket(s.base.replace('http', 'ws') + '/ws?token=' + u.token, { headers: { Origin: 'https://evil.example' } });
    ws.on('open', () => { ws.close(); resolve('open'); });
    ws.on('error', () => resolve('refused'));
    ws.on('unexpected-response', () => resolve('refused'));
  });
  assert.equal(result, 'refused');
});

test('changing your password logs out every other session but not this one', async () => {
  const u = await registerUser(s.base, 'pwchange');
  const other = await post('/auth/login', { username: u.username, password: 'correct-horse-battery' });
  assert.equal(other.status, 200);
  const otherToken = other.body.token;
  assert.equal((await client(s.base, otherToken).get('/auth/me')).status, 200);

  const r = await u.patch('/users/me', { current_password: 'correct-horse-battery', new_password: 'a-brand-new-passphrase' });
  assert.equal(r.status, 200);
  assert.equal((await client(s.base, otherToken).get('/auth/me')).status, 401, 'other session is revoked');
  assert.equal((await u.get('/auth/me')).status, 200, 'this session survives');
  // and a revoked token cannot change presence any more (PATCH /auth/status uses requireAuth)
  const st = await fetch(s.base + '/api/auth/status', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + otherToken }, body: JSON.stringify({ status: 'dnd' }) });
  assert.equal(st.status, 401);
  const relog = await post('/auth/login', { username: u.username, password: 'a-brand-new-passphrase' });
  assert.equal(relog.status, 200);
});

test('avatar uploads must really be images (not just named .png)', async () => {
  const u = await registerUser(s.base, 'avatar');
  const send = (bytes, name) => {
    const f = new FormData();
    f.append('avatar', new Blob([bytes], { type: 'image/png' }), name);
    return fetch(s.base + '/api/users/avatar', { method: 'POST', headers: { Authorization: 'Bearer ' + u.token }, body: f }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
  };
  const fake = await send(Buffer.from('<html><script>alert(1)</script></html>'), 'x.png');
  assert.equal(fake.status, 400);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
  const real = await send(png, 'ok.png');
  assert.equal(real.status, 200);
});

test('TOTP codes cannot be replayed', () => {
  const totp = require('../server/services/totp');
  const secret = totp.generateSecret();
  // compute the current code the same way an authenticator would
  const step = totp.matchTotpStep.length; // (sanity: function exists)
  assert.ok(step >= 0);
  const crypto2 = require('crypto');
  const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bytes = []; let bits = 0, val = 0;
  for (const ch of secret) { val = (val << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { bytes.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  const counter = Math.floor(Date.now() / 30000);
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto2.createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  const code = String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1000000).padStart(6, '0');
  assert.equal(totp.verifyTotp(secret, code, 'user-1'), true);
  assert.equal(totp.verifyTotp(secret, code, 'user-1'), false, 'same code refused the second time');
  assert.equal(totp.verifyTotp(secret, code, 'user-2'), true, 'other users unaffected');
});
