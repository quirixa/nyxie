// Wallet + PIN design: brute-force protection, idempotency, re-authentication.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
process.env.ENABLE_DEV_ROUTES = 'true';      // dev faucet funds the test wallets
process.env.AUTH_RATE_LIMIT_MAX = '1000';
const { startServer, client, registerUser } = require('./helpers');

const PASSWORD = 'correct-horse-battery';
let s, alice, bob, carol;

async function send(user, body, key, pinOverride) {
  const r = await fetch(s.base + '/api/wallet/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + user.token, 'Idempotency-Key': key },
    body: JSON.stringify({ pin: pinOverride === undefined ? '4821' : pinOverride, ...body })
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const balance = async (u) => (await u.get('/wallet/balance')).body.balance;

before(async () => {
  s = await startServer();
  alice = await registerUser(s.base, 'alice');
  bob = await registerUser(s.base, 'bob');
  carol = await registerUser(s.base, 'carol');
  for (const u of [alice, bob]) {
    assert.equal((await u.post('/dev/faucet', { amount: '1000' })).status, 200);
    assert.equal((await u.post('/wallet/pin', { pin: '4821', password: PASSWORD })).status, 201);
  }
});
after(async () => { await s.stop(); });

test('first PIN needs the account password, and weak PINs are refused', async () => {
  const dave = await registerUser(s.base, 'dave');
  const noPw = await dave.post('/wallet/pin', { pin: '4821' });
  assert.equal(noPw.status, 401);
  assert.equal(noPw.body.code, 'PASSWORD_REQUIRED');
  const wrongPw = await dave.post('/wallet/pin', { pin: '4821', password: 'not-my-password' });
  assert.equal(wrongPw.status, 401);
  for (const weak of ['1234', '0000', '7777', '123456', '9876', '654321']) {
    const r = await dave.post('/wallet/pin', { pin: weak, password: PASSWORD });
    assert.equal(r.status, 400, weak + ' should be refused');
    assert.equal(r.body.code, 'WEAK_PIN');
  }
  assert.equal((await dave.post('/wallet/pin', { pin: '4821', password: PASSWORD })).status, 201);
  assert.equal((await dave.post('/wallet/pin', { pin: '5930', password: PASSWORD })).status, 409, 'cannot overwrite an existing PIN this way');
});

test('a normal transfer works and the wrong PIN counts down attempts', async () => {
  const before = await balance(alice);
  const ok = await send(alice, { recipient: bob.username, amount: '10' }, 'k-normal-1');
  assert.equal(ok.status, 200);
  assert.equal(await balance(alice), before - 1000, 'debited (minor units)');
  const bad = await send(alice, { recipient: bob.username, amount: '10' }, 'k-normal-2', '9999');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'INCORRECT_PIN');
  assert.equal(bad.body.attemptsLeft, 4);
  // a correct PIN clears the counter
  assert.equal((await send(alice, { recipient: bob.username, amount: '1' }, 'k-normal-3')).status, 200);
  const bad2 = await send(alice, { recipient: bob.username, amount: '1' }, 'k-normal-4', '9999');
  assert.equal(bad2.body.attemptsLeft, 4);
});

test('PARALLEL wrong guesses still hit the lockout (no race around the attempt counter)', async () => {
  const mallory = await registerUser(s.base, 'mallory');
  await mallory.post('/dev/faucet', { amount: '100' });
  await mallory.post('/wallet/pin', { pin: '2468', password: PASSWORD });
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) =>
    send(mallory, { recipient: bob.username, amount: '1' }, 'race-' + i, String(1000 + i))));
  const wrong = results.filter(r => r.body && r.body.code === 'INCORRECT_PIN').length;
  const locked = results.filter(r => r.body && r.body.code === 'PIN_LOCKED').length;
  assert.ok(wrong <= 5, `at most 5 guesses may be evaluated, got ${wrong}`);
  assert.ok(locked >= 25, `the rest must be refused as locked, got ${locked}`);
  // even the CORRECT pin is refused while locked
  const stillLocked = await send(mallory, { recipient: bob.username, amount: '1' }, 'race-correct', '2468');
  assert.equal(stillLocked.status, 429);
  assert.ok(stillLocked.body.retryAfterSeconds > 0);
});

test('forgotten/locked PIN: reset needs the account password and clears the lock', async () => {
  const erin = await registerUser(s.base, 'erin');
  await erin.post('/dev/faucet', { amount: '50' });
  await erin.post('/wallet/pin', { pin: '2468', password: PASSWORD });
  for (let i = 0; i < 5; i++) await send(erin, { recipient: bob.username, amount: '1' }, 'e-' + i, '1111');
  assert.equal((await send(erin, { recipient: bob.username, amount: '1' }, 'e-locked', '2468')).status, 429);

  assert.equal((await erin.post('/wallet/pin/reset', { newPin: '8035', password: 'wrong-password-xx' })).status, 401);
  const r = await erin.post('/wallet/pin/reset', { newPin: '8035', password: PASSWORD });
  assert.equal(r.status, 200);
  assert.equal((await send(erin, { recipient: bob.username, amount: '1' }, 'e-after', '8035')).status, 200);
  assert.equal((await send(erin, { recipient: bob.username, amount: '1' }, 'e-old', '2468')).body.code, 'INCORRECT_PIN', 'old PIN is gone');
});

test('idempotency keys are private to the sender and bound to the payment', async () => {
  // same key from two different users never collides or leaks the other payment
  const a = await send(alice, { recipient: carol.username, amount: '2' }, 'shared-key');
  const b = await send(bob, { recipient: carol.username, amount: '3' }, 'shared-key');
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.notEqual(a.body.transaction.id, b.body.transaction.id);
  assert.equal(Number(b.body.transaction.amount), 300);

  // a replay returns the ORIGINAL transaction and moves no money
  const bal = await balance(alice);
  const replay = await send(alice, { recipient: carol.username, amount: '2' }, 'shared-key');
  assert.equal(replay.status, 200);
  assert.equal(replay.body.transaction.id, a.body.transaction.id);
  assert.equal(await balance(alice), bal);

  // same key, different amount or recipient: refused, not silently "succeeded"
  assert.equal((await send(alice, { recipient: carol.username, amount: '9' }, 'shared-key')).body.code, 'IDEMPOTENCY_MISMATCH');
  assert.equal((await send(alice, { recipient: bob.username, amount: '2' }, 'shared-key')).body.code, 'IDEMPOTENCY_MISMATCH');
});

test('two identical requests in flight pay exactly once', async () => {
  const bal = await balance(alice);
  const [x, y] = await Promise.all([
    send(alice, { recipient: carol.username, amount: '5' }, 'double-click'),
    send(alice, { recipient: carol.username, amount: '5' }, 'double-click'),
  ]);
  assert.equal(x.status, 200);
  assert.equal(y.status, 200, 'the duplicate gets the first result instead of a 500');
  assert.equal(x.body.transaction.id, y.body.transaction.id);
  assert.equal(await balance(alice), bal - 500);
});

test('freeze is one tap, but unfreezing needs the PIN', async () => {
  assert.equal((await bob.post('/wallet/freeze')).status, 200);
  assert.equal((await send(bob, { recipient: carol.username, amount: '1' }, 'frozen-1')).body.code, 'WALLET_FROZEN');
  assert.equal((await bob.post('/wallet/unfreeze', {})).status, 400, 'no PIN, no unfreeze');
  assert.equal((await bob.post('/wallet/unfreeze', { pin: '0001' })).body.code, 'INCORRECT_PIN');
  assert.equal((await bob.post('/wallet/unfreeze', { pin: '4821' })).status, 200);
  assert.equal((await send(bob, { recipient: carol.username, amount: '1' }, 'frozen-2')).status, 200);
});

test('recipient lookups do not create wallets, and cannot be scraped', async () => {
  const ghost = await registerUser(s.base, 'ghost');
  const res = await alice.get('/wallet/' + ghost.username);
  assert.equal(res.status, 404, 'no wallet exists until the user (or a payment) creates one');
  const found = await alice.get('/wallet/' + bob.username);
  assert.equal(found.status, 200);
  let limited = false;
  for (let i = 0; i < 40 && !limited; i++) limited = (await alice.get('/wallet/' + bob.username)).status === 429;
  assert.ok(limited, 'lookups are rate limited per user');
});

test('marketplace purchases need the wallet PIN too', async () => {
  const noPinUser = await registerUser(s.base, 'nopin');
  const r1 = await noPinUser.post('/marketplace/listings/does-not-exist/purchase', { quantity: 1 });
  assert.equal(r1.body.code, 'PIN_NOT_SET');
  const r2 = await bob.post('/marketplace/listings/does-not-exist/purchase', { quantity: 1 });
  assert.equal(r2.body.code, 'INCORRECT_PIN', 'missing PIN is treated as a wrong PIN');
  // with the right PIN it gets past the gate (and then fails on the fake listing)
  const r3 = await bob.post('/marketplace/listings/does-not-exist/purchase', { quantity: 1, pin: '4821' });
  assert.notEqual(r3.body && r3.body.code, 'INCORRECT_PIN');
  assert.notEqual(r3.body && r3.body.code, 'PIN_NOT_SET');
});
