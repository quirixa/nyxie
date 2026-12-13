// public/js/cache.js — the encrypted, per-account IndexedDB cache. The real
// script runs against the real Web Crypto implementation (AES-GCM) and an
// in-memory IndexedDB (fake-indexeddb, dev-only).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { IDBFactory } = require('fake-indexeddb');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'public/js/cache.js'), 'utf8');

function load({ idb = new IDBFactory(), withIdb = true } = {}) {
  const sandbox = { window: {}, navigator: {}, document: { addEventListener() {} }, crypto: globalThis.crypto, TextEncoder, TextDecoder, Uint8Array, Date, JSON, Promise, console, setInterval() {}, indexedDB: withIdb ? idb : undefined };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox);
  return { cache: sandbox.NyxCache, idb };
}
const raw = (idb, store, op) => new Promise((resolve, reject) => {
  const open = idb.open('nyxie-cache', 1);
  open.onsuccess = () => {
    const db = open.result; const t = db.transaction(store, op.mode || 'readonly'); const s = t.objectStore(store);
    const r = op.run(s); t.oncomplete = () => { db.close(); resolve(r && r.result); }; t.onerror = () => reject(t.error);
  };
  open.onerror = () => reject(open.error);
});
const FRIENDS = [{ id: 'u2', username: 'zebra-friend', display_name: 'Zebra Friend', avatar: null }];

test('round trip works for the allowed names only; everything else is refused', async () => {
  const { cache } = load();
  assert.ok(await cache.useUser('A'));
  assert.equal(await cache.put('friends', FRIENDS), true);
  assert.deepEqual(await cache.get('friends'), FRIENDS);
  for (const name of ['me', 'messages', 'token', 'rooms', '../x']) {
    assert.equal(await cache.put(name, { a: 1 }), false, name + ' is not cacheable');
    assert.equal(await cache.get(name), null);
  }
});

test('what is stored is AES-GCM ciphertext (no plaintext), with a fresh IV every write', async () => {
  const { cache, idb } = load();
  await cache.useUser('A');
  await cache.put('friends', FRIENDS);
  const row1 = await raw(idb, 'data', { run: s => s.get('A:friends') });
  const asText = Buffer.from(row1.ct).toString('latin1') + JSON.stringify(row1, (k, v) => (k === 'ct' || k === 'iv' ? undefined : v));
  assert.ok(!asText.includes('zebra-friend') && !asText.includes('Zebra'), 'no plaintext in the stored record');
  assert.equal(row1.iv.length, 12);
  await cache.put('friends', FRIENDS);
  const row2 = await raw(idb, 'data', { run: s => s.get('A:friends') });
  assert.notDeepEqual(Buffer.from(row1.iv), Buffer.from(row2.iv), 'new IV per encryption');
  assert.notDeepEqual(Buffer.from(row1.ct), Buffer.from(row2.ct));
});

test('the key is a non-extractable CryptoKey; nothing can export it', async () => {
  const { cache, idb } = load();
  await cache.useUser('A');
  const row = await raw(idb, 'keys', { run: s => s.get('A') });
  assert.equal(row.key.extractable, false);
  assert.equal(row.key.algorithm.name, 'AES-GCM');
  assert.equal(row.key.algorithm.length, 256);
  await assert.rejects(crypto.subtle.exportKey('raw', row.key));
  assert.ok(!Object.keys(row).some(k => /raw|bytes|secret/i.test(k)), 'only the CryptoKey handle is persisted');
});

test('secrets are stripped even if a caller passes them', async () => {
  const { cache } = load();
  await cache.useUser('A');
  await cache.put('friends', [{ id: 'u', username: 'n', token: 'JWT', jwt: 'x', password: 'p', private_key: 'k', encrypted_private_key: 'e', seed_phrase: 's', key_salt: 'z', key_nonce: 'n', public_key: 'PUB', nested: { api_token: 't', ok: 1 } }]);
  const [f] = await cache.get('friends');
  assert.deepEqual(Object.keys(f).sort(), ['id', 'nested', 'public_key', 'username']);
  assert.deepEqual(f.nested, { ok: 1 });
});

test('accounts are isolated: switching user purges the other account (data and key); old ciphertext is unreadable', async () => {
  const { cache, idb } = load();
  await cache.useUser('A');
  await cache.put('friends', FRIENDS);
  const aRow = await raw(idb, 'data', { run: s => s.get('A:friends') });
  await cache.useUser('B');
  assert.equal(await cache.get('friends'), null, 'B sees nothing of A');
  assert.equal(await raw(idb, 'data', { run: s => s.get('A:friends') }), undefined, "A's data was purged");
  assert.equal(await raw(idb, 'keys', { run: s => s.get('A') }), undefined, "A's key was purged");
  await cache.put('friends', [{ id: 'b-only' }]);
  await cache.useUser('A');
  assert.equal(await cache.get('friends'), null, 'back to A: nothing left');
  // Even if the old ciphertext is put back, A now has a different key.
  await raw(idb, 'data', { mode: 'readwrite', run: s => s.put(aRow) });
  assert.equal(await cache.get('friends'), null, 'old ciphertext cannot be decrypted with a new key');
});

test('records are bound to their owner and name: a copied record fails to decrypt', async () => {
  const { cache, idb } = load();
  await cache.useUser('A');
  await cache.put('friends', FRIENDS);
  const row = await raw(idb, 'data', { run: s => s.get('A:friends') });
  await raw(idb, 'data', { mode: 'readwrite', run: s => s.put({ ...row, id: 'A:servers', name: 'servers' }) });
  assert.equal(await cache.get('servers'), null, 'friends ciphertext cannot be passed off as servers');
  await raw(idb, 'data', { mode: 'readwrite', run: s => s.put({ ...row, id: 'A:friends', userId: 'B' }) });
  assert.equal(await cache.get('friends'), null, 'a record claiming another owner is rejected');
});

test('tampered ciphertext is detected, treated as a miss, and deleted', async () => {
  const { cache, idb } = load();
  await cache.useUser('A');
  await cache.put('servers', [{ id: 's1', name: 'S', icon: null }]);
  const row = await raw(idb, 'data', { run: s => s.get('A:servers') });
  const ct = new Uint8Array(row.ct); ct[0] ^= 0xff;
  await raw(idb, 'data', { mode: 'readwrite', run: s => s.put({ ...row, ct: ct.buffer }) });
  assert.equal(await cache.get('servers'), null);
  assert.equal(await raw(idb, 'data', { run: s => s.get('A:servers') }), undefined, 'bad record removed');
});

test('logout (clearAll) removes every record and key; a later login starts clean with a NEW key', async () => {
  const { cache, idb } = load();
  await cache.useUser('A');
  await cache.put('friends', FRIENDS);
  const oldKey = (await raw(idb, 'keys', { run: s => s.get('A') })).key;
  const oldRow = await raw(idb, 'data', { run: s => s.get('A:friends') });
  await cache.onLogout();
  assert.equal(await raw(idb, 'keys', { run: s => s.count() }), 0);
  assert.equal(await raw(idb, 'data', { run: s => s.count() }), 0);
  assert.equal(await cache.get('friends'), null, 'nothing readable without logging in again');
  assert.equal(await cache.put('friends', FRIENDS), false, 'no writes without a bound account');
  await cache.useUser('A');
  const newKey = (await raw(idb, 'keys', { run: s => s.get('A') })).key;
  assert.notEqual(newKey, oldKey);
  await raw(idb, 'data', { mode: 'readwrite', run: s => s.put(oldRow) });
  assert.equal(await cache.get('friends'), null, 'ciphertext from before logout is permanently unreadable');
});

test('stale entries expire', async () => {
  const { cache } = load();
  await cache.useUser('A');
  await cache.put('friends', FRIENDS);
  assert.deepEqual(await cache.get('friends', 60000), FRIENDS);
  await new Promise(r => setTimeout(r, 5));
  assert.equal(await cache.get('friends', 1), null);
});

test('swr paints cached data first, then stores the fresh network answer', async () => {
  const { cache } = load();
  await cache.useUser('A');
  await cache.put('servers', [{ id: 'old' }]);
  const seen = [];
  const fresh = await cache.swr('servers', async () => [{ id: 'new' }], v => seen.push(v));
  assert.deepEqual(seen, [[{ id: 'old' }]]);
  assert.deepEqual(fresh, [{ id: 'new' }]);
  assert.deepEqual(await cache.get('servers'), [{ id: 'new' }]);
});

test('without IndexedDB/Web Crypto everything is a harmless no-op — never a plaintext fallback', async () => {
  const { cache } = load({ withIdb: false });
  assert.equal(cache.supported, false);
  assert.equal(await cache.useUser('A'), false);
  assert.equal(await cache.put('friends', FRIENDS), false);
  assert.equal(await cache.get('friends'), null);
  await cache.onLogout();
});
