// server/services/walletService.js — all money-moving logic lives here.
//
// CONCURRENCY MODEL (read this before touching this file):
// sql.js is synchronous and this app keeps one shared in-process
// connection (see userDb.js). Node is single-threaded, so as long as a
// unit of work never `await`s between its first read and its last
// write, no other request's handler can run in the middle of it — that
// *is* our isolation guarantee, in place of real DB-level row locking.
// Consequences:
//   - Every function below that touches balances is written as a single
//     synchronous block (`doTransactionally`). Async steps that must
//     happen first (bcrypt PIN compare, etc.) are done *before* that
//     block starts, never inside it.
//   - Never insert an `await` inside `doTransactionally`'s callback.
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { getUserDb, all, get, run } = require('../database/userDb');
const { ensureWalletTables } = require('../database/walletDb');
const { toMinorUnits, fromMinorUnits, formatCurrency } = require('./currency');

const PIN_SALT_ROUNDS = 12;
const MAX_PIN_ATTEMPTS = 5;
// Escalating lockout: each time the attempt limit is hit again without a
// successful entry in between, the wait grows (15 min, 1 h, 6 h, then 24 h).
// A 4-digit PIN has only 10,000 combinations; at 5 guesses per 15 minutes a
// patient attacker would still get through it in ~21 days, so the longer
// waits are what actually make guessing impractical.
const PIN_LOCKOUT_STEPS_MS = [15 * 60 * 1000, 60 * 60 * 1000, 6 * 60 * 60 * 1000, 24 * 60 * 60 * 1000];
function lockoutDurationMs(lockCount) {
  return PIN_LOCKOUT_STEPS_MS[Math.min(lockCount, PIN_LOCKOUT_STEPS_MS.length - 1)];
}

// Obvious PINs an attacker tries first: repeats, straight runs and a few very
// common ones.
const COMMON_PINS = new Set(['1234', '4321', '1212', '2580', '1004', '2000', '6969', '1122', '1313',
  '123456', '654321', '123123', '112233', '121212', '159753', '000000', '111111', '696969', '102030', '123321']);
function isWeakPin(pin) {
  const p = String(pin);
  if (COMMON_PINS.has(p)) return true;
  if (/^(\d)\1+$/.test(p)) return true; // 0000, 777777
  const d = [...p].map(Number);
  const step = d[1] - d[0];
  if ((step === 1 || step === -1) && d.every((n, i) => i === 0 || n - d[i - 1] === step)) return true; // 2345, 9876
  return false;
}

// Configurable fraud/abuse limits (section 32) — env-overridable.
const LIMITS = {
  MAX_TRANSFER_SUBUNITS: toMinorUnits(process.env.WALLET_MAX_TRANSFER_NX || '1000000'),
  MAX_DAILY_TRANSFER_SUBUNITS: toMinorUnits(process.env.WALLET_MAX_DAILY_TRANSFER_NX || '5000000'),
  MAX_TRANSFERS_PER_MINUTE: Number(process.env.WALLET_MAX_TRANSFERS_PER_MIN || 10),
};

class WalletError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// ── ID / reference generation ──────────────────────────────────────
// Non-sequential, safe to expose publicly, not derived from the
// internal DB row id. Excludes visually ambiguous characters (0/O, 1/I/L).
const ID_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
function randomSegment(len) {
  let out = '';
  const bytes = crypto.randomBytes(len);
  for (let i = 0; i < len; i++) out += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  return out;
}
function generateWalletId() {
  return `NX-${randomSegment(4)}-${randomSegment(4)}-${randomSegment(4)}`;
}
function generateTransactionRef() {
  return `NX-TX-${randomSegment(8)}`;
}

// ── Audit log ────────────────────────────────────────────────────
function audit(db, actorId, action, target, metadata) {
  run(db, `
    INSERT INTO audit_logs (id, actor_id, action, target, metadata, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, [crypto.randomUUID(), actorId || null, action, target || null, metadata ? JSON.stringify(metadata) : null, Date.now()]);
}

// ── Wallet lifecycle ────────────────────────────────────────────────
function getOrCreateWallet(db, userId) {
  ensureWalletTables(db);
  let wallet = get(db, 'SELECT * FROM wallets WHERE user_id = ?', [userId]);
  if (wallet) return wallet;

  // Retry on the astronomically unlikely event of a wallet_id collision.
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = crypto.randomUUID();
    const walletId = generateWalletId();
    const now = Date.now();
    try {
      run(db, `
        INSERT INTO wallets (id, user_id, wallet_id, balance, currency, status, created_at, updated_at)
        VALUES (?, ?, ?, 0, 'NX', 'ACTIVE', ?, ?)
      `, [id, userId, walletId, now, now]);
      audit(db, userId, 'WALLET_CREATED', walletId, null);
      return get(db, 'SELECT * FROM wallets WHERE id = ?', [id]);
    } catch (e) {
      // Unique constraint collision on wallet_id — retry with a new one.
      continue;
    }
  }
  throw new WalletError('WALLET_CREATE_FAILED', 'Could not create wallet, try again', 500);
}

function getWalletByUserId(db, userId) {
  return get(db, 'SELECT * FROM wallets WHERE user_id = ?', [userId]);
}
function getWalletByWalletId(db, walletId) {
  return get(db, 'SELECT * FROM wallets WHERE wallet_id = ?', [walletId]);
}

// Recomputes balance straight from the ledger (source of truth). Used
// by admin/debug tooling and tests to verify the cached `balance`
// column never drifts.
function computeLedgerBalance(db, walletDbId) {
  const row = get(db, `
    SELECT
      COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount ELSE 0 END), 0) -
      COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN amount ELSE 0 END), 0) AS balance
    FROM ledger_entries WHERE wallet_id = ?
  `, [walletDbId]);
  return row ? row.balance : 0;
}

// Public wallet summary safe to hand back to the owning user.
function walletSummary(db, wallet) {
  return {
    walletId: wallet.wallet_id,
    balance: wallet.balance,
    balanceDisplay: formatCurrency(wallet.balance),
    currency: wallet.currency,
    status: wallet.status,
  };
}

// ── Recipient resolution ────────────────────────────────────────────
// Accepts a username (with or without leading @), a wallet id
// (NX-XXXX-XXXX-XXXX), or (in future) a phone number.
// `create: false` is for read-only lookups (the send-flow preview): merely
// looking someone up must not write wallet rows into the database.
function resolveRecipientWallet(db, identifier, { create = true } = {}) {
  if (!identifier || typeof identifier !== 'string' || identifier.length > 64) return null;
  const trimmed = identifier.trim();
  if (/^NX-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(trimmed)) {
    return getWalletByWalletId(db, trimmed.toUpperCase());
  }
  const username = trimmed.replace(/^@/, '');
  const user = get(db, 'SELECT id FROM users WHERE username = ?', [username])
    || get(db, 'SELECT id FROM users WHERE LOWER(username) = LOWER(?)', [username]);
  if (!user) return null;
  return create ? getOrCreateWallet(db, user.id) : getWalletByUserId(db, user.id);
}

// ── PIN management ──────────────────────────────────────────────────
function pinRecord(db, walletDbId) {
  return get(db, 'SELECT * FROM wallet_pins WHERE wallet_id = ?', [walletDbId]);
}

async function setPin(db, walletDbId, pin, { userId } = {}) {
  if ((typeof pin !== 'string' && typeof pin !== 'number') || !/^\d{4,6}$/.test(String(pin))) {
    throw new WalletError('INVALID_PIN', 'PIN must be 4-6 digits');
  }
  if (isWeakPin(pin)) {
    throw new WalletError('WEAK_PIN', 'That PIN is too easy to guess (repeats, straight runs and very common PINs are not allowed). Pick another.');
  }
  const hash = await bcrypt.hash(String(pin), PIN_SALT_ROUNDS);
  const now = Date.now();
  const existing = pinRecord(db, walletDbId);
  if (existing) {
    run(db, `UPDATE wallet_pins SET pin_hash = ?, fail_count = 0, locked_until = NULL, lock_count = 0, updated_at = ? WHERE wallet_id = ?`,
      [hash, now, walletDbId]);
  } else {
    run(db, `INSERT INTO wallet_pins (wallet_id, pin_hash, fail_count, locked_until, lock_count, created_at, updated_at)
              VALUES (?, ?, 0, NULL, 0, ?, ?)`, [walletDbId, hash, now, now]);
  }
  audit(db, userId || null, existing ? 'WALLET_PIN_CHANGED' : 'WALLET_PIN_SET', String(walletDbId), null);
}

// Milliseconds left on a PIN lockout (0 if not locked). Used by the status call.
function pinLockRemainingMs(record) {
  if (!record || !record.locked_until) return 0;
  return Math.max(0, record.locked_until - Date.now());
}

// Verifies a PIN with brute-force protection. Throws WalletError on any
// failure (wrong PIN, locked out, no PIN set).
//
// RACE-SAFE: the attempt is counted and saved first, in the same synchronous
// step that checks the lock, and only THEN do we await the slow bcrypt
// compare. The old version read the counter, awaited bcrypt, then wrote the
// new count — so firing many requests in parallel let every one of them read
// the same low counter and the limit was never reached. Reserving the attempt
// up front means N parallel guesses still consume N attempts.
async function verifyPin(db, walletDbId, pin, { userId, purpose } = {}) {
  const record = pinRecord(db, walletDbId);
  if (!record) {
    throw new WalletError('PIN_NOT_SET', purpose || 'Set a wallet PIN before sending money');
  }

  const now = Date.now();
  if (record.locked_until && record.locked_until > now) {
    const mins = Math.ceil((record.locked_until - now) / 60000);
    const when = mins >= 120 ? `${Math.ceil(mins / 60)} hour(s)` : `${mins} minute(s)`;
    const err = new WalletError('PIN_LOCKED', `Too many incorrect PIN attempts. Try again in ${when}, or reset your PIN with your account password.`, 429);
    err.retryAfterMs = record.locked_until - now;
    throw err;
  }

  // Reserve this attempt (synchronous: no await between the read and the write).
  const used = record.fail_count + 1;
  const hitLimit = used >= MAX_PIN_ATTEMPTS;
  const lockCount = record.lock_count || 0;
  const lockedUntil = hitLimit ? now + lockoutDurationMs(lockCount) : null;
  run(db, 'UPDATE wallet_pins SET fail_count = ?, locked_until = ?, lock_count = ?, updated_at = ? WHERE wallet_id = ?',
    [hitLimit ? 0 : used, lockedUntil, hitLimit ? lockCount + 1 : lockCount, now, walletDbId]);

  const typed = (typeof pin === 'string' || typeof pin === 'number') ? String(pin) : '';
  const ok = /^\d{4,6}$/.test(typed) && await bcrypt.compare(typed, record.pin_hash);

  if (!ok) {
    if (hitLimit) audit(db, userId || null, 'WALLET_PIN_LOCKED', String(walletDbId), { lockMs: lockoutDurationMs(lockCount) });
    const left = Math.max(0, MAX_PIN_ATTEMPTS - used);
    const err = new WalletError('INCORRECT_PIN',
      hitLimit ? 'Incorrect PIN. Too many attempts, so your wallet PIN is now locked.' : `Incorrect PIN. ${left} attempt${left === 1 ? '' : 's'} left.`,
      hitLimit ? 429 : 400);
    err.attemptsLeft = left;
    throw err;
  }

  // Correct: clear the counters.
  run(db, 'UPDATE wallet_pins SET fail_count = 0, locked_until = NULL, lock_count = 0, updated_at = ? WHERE wallet_id = ?', [Date.now(), walletDbId]);
}

// ── Idempotency ──────────────────────────────────────────────────────
// A retried request (double-click, flaky network) must not move money twice.
// Keys are SCOPED to the sending wallet: the stored key is "<walletId>:<key>",
// so one user can never read, collide with, or replay another user's
// transaction by sending the same key. A replay must also carry the same
// recipient and amount, otherwise it is rejected instead of silently
// returning a different payment.
function scopedKey(senderWalletDbId, idempotencyKey) {
  return idempotencyKey ? `${senderWalletDbId}:${String(idempotencyKey).slice(0, 100)}` : null;
}
function findByIdempotencyKey(db, senderWalletDbId, idempotencyKey) {
  const k = scopedKey(senderWalletDbId, idempotencyKey);
  if (!k) return null;
  return get(db, 'SELECT * FROM wallet_transactions WHERE idempotency_key = ?', [k]);
}

// ── Rate limiting / fraud checks (section 32) ───────────────────────
function checkRateLimits(db, senderWalletDbId, amountSubunits) {
  if (amountSubunits > LIMITS.MAX_TRANSFER_SUBUNITS) {
    throw new WalletError('AMOUNT_TOO_LARGE', `Amount exceeds the maximum transfer limit of ${formatCurrency(LIMITS.MAX_TRANSFER_SUBUNITS)} NX`);
  }
  const oneMinuteAgo = Date.now() - 60 * 1000;
  const recentCount = get(db, `
    SELECT COUNT(*) AS c FROM wallet_transactions
    WHERE sender_wallet_id = ? AND created_at > ? AND status != 'FAILED'
  `, [senderWalletDbId, oneMinuteAgo]);
  if (recentCount && recentCount.c >= LIMITS.MAX_TRANSFERS_PER_MINUTE) {
    throw new WalletError('RATE_LIMITED', 'Too many transfers, slow down and try again shortly', 429);
  }
  const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const dailyTotal = get(db, `
    SELECT COALESCE(SUM(amount), 0) AS total FROM wallet_transactions
    WHERE sender_wallet_id = ? AND created_at > ? AND status IN ('COMPLETED', 'ESCROW')
  `, [senderWalletDbId, oneDayAgo]);
  if (dailyTotal && (dailyTotal.total + amountSubunits) > LIMITS.MAX_DAILY_TRANSFER_SUBUNITS) {
    throw new WalletError('DAILY_LIMIT_EXCEEDED', 'This transfer would exceed your daily transfer limit');
  }
}

// ── Core ledger primitive ───────────────────────────────────────────
// Writes a transaction row + matching double-entry ledger rows, and
// updates cached wallet balances. `legs` is an array of { walletDbId,
// amount, direction } that MUST sum to zero net movement for money that
// isn't entering/leaving the system (system credit/debit, deposits/
// withdrawals, and escrow hold/release/refund legs are the deliberate
// single-leg exceptions — see marketplaceService.js for the escrow case).
//
// This is the "inline" version: it does NOT open its own BEGIN/COMMIT,
// so callers that need several ledger writes to succeed-or-fail together
// (e.g. marketplace escrow release, which both credits the seller AND
// flips the original hold's status in the same breath) can wrap several
// calls to this in one outer transaction. `writeTransaction` below is
// the everyday single-write wrapper most callers want.
function writeTransactionInline(db, { type, status, senderWalletDbId, receiverWalletDbId, amount, description, metadata, idempotencyKey, legs }) {
  const now = Date.now();
  const txId = crypto.randomUUID();
  const reference = generateTransactionRef();

  run(db, `
    INSERT INTO wallet_transactions
      (id, reference, type, status, sender_wallet_id, receiver_wallet_id, amount, currency, description, metadata, idempotency_key, created_at, completed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'NX', ?, ?, ?, ?, ?)
  `, [txId, reference, type, status, senderWalletDbId || null, receiverWalletDbId || null, amount,
      description || null, metadata ? JSON.stringify(metadata) : null, idempotencyKey || null, now,
      status === 'COMPLETED' ? now : null]);

  for (const leg of legs) {
    run(db, `
      INSERT INTO ledger_entries (id, transaction_id, wallet_id, amount, direction, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `, [crypto.randomUUID(), txId, leg.walletDbId, leg.amount, leg.direction, now]);

    const delta = leg.direction === 'CREDIT' ? leg.amount : -leg.amount;
    run(db, 'UPDATE wallets SET balance = balance + ?, updated_at = ? WHERE id = ?', [delta, now, leg.walletDbId]);
  }

  return get(db, 'SELECT * FROM wallet_transactions WHERE id = ?', [txId]);
}

// Marks an existing transaction row COMPLETED (used when an ESCROW hold
// is released or refunded — the hold itself transitions out of ESCROW
// status rather than getting a new row). Inline — same rules as above.
function markTransactionStatusInline(db, transactionId, status) {
  const now = Date.now();
  run(db, `UPDATE wallet_transactions SET status = ?, completed_at = ? WHERE id = ?`,
    [status, status === 'COMPLETED' ? now : null, transactionId]);
}

// Everyday wrapper: one ledger write, its own BEGIN/COMMIT/ROLLBACK.
function writeTransaction(db, params) {
  run(db, 'BEGIN TRANSACTION');
  try {
    const tx = writeTransactionInline(db, params);
    run(db, 'COMMIT');
    return tx;
  } catch (e) {
    try { run(db, 'ROLLBACK'); } catch (e2) { /* best-effort */ }
    throw e;
  }
}

// ── Transfer (send money) — section 5 ───────────────────────────────
// amount is already validated/converted to integer subunits by the caller.
function cleanNote(note) {
  if (note == null) return null;
  // Strip control / zero-width / bidi-override characters (log-injection and
  // lookalike-text tricks); keep ordinary text and emoji.
  const t = String(note).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 200);
  return t || null;
}

async function transfer(db, { senderUserId, recipientIdentifier, amountSubunits, note, pin, idempotencyKey }) {
  ensureWalletTables(db);

  if (!Number.isInteger(amountSubunits) || amountSubunits <= 0) {
    throw new WalletError('INVALID_AMOUNT', 'Invalid amount');
  }

  const senderWallet = getOrCreateWallet(db, senderUserId);
  const recipientWallet = resolveRecipientWallet(db, recipientIdentifier);

  // Idempotent replay: return the original result, but only for the SAME
  // payment. A reused key with a different recipient/amount is a client bug
  // (or an attack) and must not return or hide a different transaction.
  const replay = (tx) => {
    const sameRecipient = recipientWallet && tx.receiver_wallet_id === recipientWallet.id;
    if (!sameRecipient || tx.amount !== amountSubunits) {
      throw new WalletError('IDEMPOTENCY_MISMATCH', 'This Idempotency-Key was already used for a different payment. Start a new payment.', 409);
    }
    return tx;
  };
  const existing = findByIdempotencyKey(db, senderWallet.id, idempotencyKey);
  if (existing) return replay(existing);

  if (senderWallet.status !== 'ACTIVE') {
    throw new WalletError('WALLET_FROZEN', 'Your wallet is frozen and cannot send money');
  }

  if (!recipientWallet) throw new WalletError('RECIPIENT_NOT_FOUND', 'Recipient not found');
  if (recipientWallet.user_id === senderUserId) {
    throw new WalletError('SELF_TRANSFER', 'You cannot send money to yourself');
  }
  // Don't send to closed accounts, and respect blocks (a block also stops the
  // blocked person from pushing payments + notes at someone).
  const recipientUser = get(db, 'SELECT id, disabled FROM users WHERE id = ?', [recipientWallet.user_id]);
  if (!recipientUser || recipientUser.disabled) throw new WalletError('RECIPIENT_NOT_FOUND', 'Recipient not found');
  if (recipientWallet.status === 'SUSPENDED') throw new WalletError('RECIPIENT_UNAVAILABLE', 'This wallet cannot receive money right now');
  let blocked = false;
  try { blocked = !!require('./blocks').isBlocked(db, senderUserId, recipientWallet.user_id); } catch (e) { /* blocks table unavailable: don't fail payments over it */ }
  if (blocked) throw new WalletError('RECIPIENT_NOT_FOUND', 'Recipient not found');

  // Async step (bcrypt) happens before any balance check/mutation.
  await verifyPin(db, senderWallet.id, pin, { userId: senderUserId });

  // ── From here on: synchronous only, no awaits, until committed ──────
  // Re-check for a duplicate that finished while we were waiting on bcrypt
  // (two identical requests in flight): hand back the first result instead of
  // failing on the unique index.
  const raced = findByIdempotencyKey(db, senderWallet.id, idempotencyKey);
  if (raced) return replay(raced);

  // The wallet could have been frozen/suspended while we awaited.
  const freshSender = get(db, 'SELECT * FROM wallets WHERE id = ?', [senderWallet.id]);
  if (freshSender.status !== 'ACTIVE') {
    throw new WalletError('WALLET_FROZEN', 'Your wallet is frozen and cannot send money');
  }

  checkRateLimits(db, senderWallet.id, amountSubunits);

  if (freshSender.balance < amountSubunits) {
    throw new WalletError('INSUFFICIENT_BALANCE', 'Insufficient balance');
  }

  const tx = writeTransaction(db, {
    type: 'TRANSFER',
    status: 'COMPLETED',
    senderWalletDbId: senderWallet.id,
    receiverWalletDbId: recipientWallet.id,
    amount: amountSubunits,
    description: cleanNote(note),
    metadata: { senderWalletId: senderWallet.wallet_id, receiverWalletId: recipientWallet.wallet_id },
    idempotencyKey: scopedKey(senderWallet.id, idempotencyKey),
    legs: [
      { walletDbId: senderWallet.id, amount: amountSubunits, direction: 'DEBIT' },
      { walletDbId: recipientWallet.id, amount: amountSubunits, direction: 'CREDIT' },
    ],
  });

  audit(db, senderUserId, 'TRANSFER_COMPLETED', tx.reference, { amount: amountSubunits });
  return tx;
}

// ── Deposit (dev faucet only) — section 33 ──────────────────────────
function devFaucet(db, { userId, amountSubunits, actorId }) {
  if (process.env.NODE_ENV === 'production') {
    throw new WalletError('FORBIDDEN', 'Not available in production', 403);
  }
  ensureWalletTables(db);
  if (!Number.isInteger(amountSubunits) || amountSubunits <= 0) {
    throw new WalletError('INVALID_AMOUNT', 'Invalid amount');
  }
  const wallet = getOrCreateWallet(db, userId);
  const tx = writeTransaction(db, {
    type: 'SYSTEM_CREDIT',
    status: 'COMPLETED',
    receiverWalletDbId: wallet.id,
    amount: amountSubunits,
    description: 'Development test funds',
    legs: [{ walletDbId: wallet.id, amount: amountSubunits, direction: 'CREDIT' }],
  });
  audit(db, actorId || userId, 'DEV_FAUCET_CREDIT', tx.reference, { amount: amountSubunits, userId });
  return tx;
}

// ── Admin: grant funds ───────────────────────────────────────────────
// Unlike devFaucet (dev-only, self-serve), this is meant for the real
// ADMIN role to credit *any* user's wallet in any environment. Same
// ledger-safe writeTransaction path, but tagged distinctly (ADMIN_GRANT)
// and audited with the admin's own id as actor plus the target user id,
// so grants are traceable to who authorized them.
function adminGrantFunds(db, { adminUserId, targetUserId, amountSubunits, note }) {
  ensureWalletTables(db);
  if (!Number.isInteger(amountSubunits) || amountSubunits <= 0) {
    throw new WalletError('INVALID_AMOUNT', 'Invalid amount');
  }
  const wallet = getOrCreateWallet(db, targetUserId);
  const tx = writeTransaction(db, {
    type: 'ADMIN_GRANT',
    status: 'COMPLETED',
    receiverWalletDbId: wallet.id,
    amount: amountSubunits,
    description: note || 'Funds granted by admin',
    metadata: { adminUserId, targetUserId },
    legs: [{ walletDbId: wallet.id, amount: amountSubunits, direction: 'CREDIT' }],
  });
  audit(db, adminUserId, 'ADMIN_GRANT_FUNDS', tx.reference, { amount: amountSubunits, targetUserId });
  return tx;
}

// Recent ADMIN_GRANT_FUNDS entries, with actor/target usernames resolved
// for display (audit_logs only stores ids). Mirrors badges.listBadgeLog.
function listAdminGrantLog(db, limit = 30) {
  ensureWalletTables(db);
  const rows = all(db, `
    SELECT id, actor_id, action, target, metadata, created_at
    FROM audit_logs
    WHERE action = 'ADMIN_GRANT_FUNDS'
    ORDER BY created_at DESC
    LIMIT ?
  `, [Math.min(Math.max(limit, 1), 100)]);
  return rows.map(r => {
    let meta = {};
    try { meta = r.metadata ? JSON.parse(r.metadata) : {}; } catch (_) { /* keep empty */ }
    const actor = r.actor_id ? get(db, 'SELECT username FROM users WHERE id = ?', [r.actor_id]) : null;
    const targetUser = meta.targetUserId ? get(db, 'SELECT username FROM users WHERE id = ?', [meta.targetUserId]) : null;
    return {
      id: r.id,
      actorId: r.actor_id,
      actorUsername: actor ? actor.username : null,
      targetUserId: meta.targetUserId || null,
      targetUsername: targetUser ? targetUser.username : null,
      amount: meta.amount || 0,
      amountDisplay: formatCurrency(meta.amount || 0),
      reference: r.target,
      createdAt: r.created_at,
    };
  });
}

// ── Withdrawal request — section 18 ─────────────────────────────────
// No real money moves. We record WITHDRAWAL_REQUESTED and let an admin
// (or, later, a real PaymentProvider) resolve it. Funds are held by
// debiting the wallet immediately into a PENDING transaction so the
// user can't spend the same balance twice while the request is open;
// a cancelled/failed withdrawal issues a REFUND back.
function requestWithdrawal(db, { userId, amountSubunits, destination }) {
  ensureWalletTables(db);
  if (!Number.isInteger(amountSubunits) || amountSubunits <= 0) {
    throw new WalletError('INVALID_AMOUNT', 'Invalid amount');
  }
  const wallet = getOrCreateWallet(db, userId);
  if (wallet.status !== 'ACTIVE') throw new WalletError('WALLET_FROZEN', 'Your wallet is frozen');
  if (wallet.balance < amountSubunits) throw new WalletError('INSUFFICIENT_BALANCE', 'Insufficient balance');

  const now = Date.now();
  const tx = writeTransaction(db, {
    type: 'WITHDRAW',
    status: 'PENDING',
    senderWalletDbId: wallet.id,
    amount: amountSubunits,
    description: `Withdrawal to ${destination || 'unspecified destination'}`,
    legs: [{ walletDbId: wallet.id, amount: amountSubunits, direction: 'DEBIT' }],
  });

  const reqId = crypto.randomUUID();
  run(db, `
    INSERT INTO payment_requests (id, wallet_id, type, amount, currency, provider, destination, status, transaction_id, created_at, updated_at)
    VALUES (?, ?, 'WITHDRAW', ?, 'NX', 'demo', ?, 'REQUESTED', ?, ?, ?)
  `, [reqId, wallet.id, amountSubunits, destination || null, tx.id, now, now]);

  audit(db, userId, 'WITHDRAWAL_REQUESTED', tx.reference, { amount: amountSubunits, destination });
  return { transaction: tx, requestId: reqId };
}

// ── Admin: freeze / unfreeze ─────────────────────────────────────────
function setWalletStatus(db, walletId, status, actorId) {
  ensureWalletTables(db);
  if (!['ACTIVE', 'FROZEN', 'SUSPENDED'].includes(status)) {
    throw new WalletError('INVALID_STATUS', 'Invalid wallet status');
  }
  const wallet = getWalletByWalletId(db, walletId);
  if (!wallet) throw new WalletError('WALLET_NOT_FOUND', 'Wallet not found', 404);
  run(db, 'UPDATE wallets SET status = ?, updated_at = ? WHERE id = ?', [status, Date.now(), wallet.id]);
  audit(db, actorId, status === 'FROZEN' ? 'ADMIN_FREEZED_WALLET' : status === 'ACTIVE' ? 'ADMIN_UNFROZED_WALLET' : 'ADMIN_SET_WALLET_STATUS', walletId, { status });
  return get(db, 'SELECT * FROM wallets WHERE id = ?', [wallet.id]);
}

// ── Transaction history (section 16) ────────────────────────────────
function listTransactionsForUser(db, userId, { filter = 'all', limit = 50, offset = 0 } = {}) {
  const wallet = getOrCreateWallet(db, userId);
  let where = '(sender_wallet_id = ? OR receiver_wallet_id = ?)';
  const params = [wallet.id, wallet.id];

  if (filter === 'sent') { where = 'sender_wallet_id = ?'; params.length = 0; params.push(wallet.id); }
  else if (filter === 'received') { where = 'receiver_wallet_id = ?'; params.length = 0; params.push(wallet.id); }
  else if (filter === 'marketplace') { where += " AND type IN ('MARKETPLACE_PURCHASE','MARKETPLACE_SALE')"; }
  else if (filter === 'deposits') { where += " AND type IN ('DEPOSIT','SYSTEM_CREDIT','ADMIN_GRANT')"; }
  else if (filter === 'withdrawals') { where += " AND type = 'WITHDRAW'"; }

  const rows = all(db, `
    SELECT * FROM wallet_transactions WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?
  `, [...params, limit, offset]);

  return rows.map(tx => decorateTransactionForUser(db, tx, wallet));
}

function decorateTransactionForUser(db, tx, wallet) {
  const direction = tx.sender_wallet_id === wallet.id ? 'OUT' : 'IN';
  let counterpartyUsername = null;
  const counterpartyWalletDbId = direction === 'OUT' ? tx.receiver_wallet_id : tx.sender_wallet_id;
  if (counterpartyWalletDbId) {
    const cp = get(db, `
      SELECT u.username FROM wallets w JOIN users u ON u.id = w.user_id WHERE w.id = ?
    `, [counterpartyWalletDbId]);
    counterpartyUsername = cp ? cp.username : null;
  }
  return {
    id: tx.id,
    reference: tx.reference,
    type: tx.type,
    status: tx.status,
    amount: tx.amount,
    amountDisplay: formatCurrency(tx.amount),
    direction,
    counterpartyUsername,
    description: tx.description,
    createdAt: tx.created_at,
    completedAt: tx.completed_at,
  };
}

function getTransactionForUser(db, userId, transactionId) {
  const wallet = getOrCreateWallet(db, userId);
  const tx = get(db, 'SELECT * FROM wallet_transactions WHERE id = ?', [transactionId]);
  if (!tx) return null;
  if (tx.sender_wallet_id !== wallet.id && tx.receiver_wallet_id !== wallet.id) return null;
  return decorateTransactionForUser(db, tx, wallet);
}

module.exports = {
  WalletError,
  generateWalletId,
  generateTransactionRef,
  getOrCreateWallet,
  getWalletByUserId,
  getWalletByWalletId,
  computeLedgerBalance,
  walletSummary,
  resolveRecipientWallet,
  setPin,
  verifyPin,
  isWeakPin,
  pinLockRemainingMs,
  pinRecord,
  findByIdempotencyKey,
  writeTransaction,
  writeTransactionInline,
  markTransactionStatusInline,
  checkRateLimits,
  transfer,
  devFaucet,
  adminGrantFunds,
  listAdminGrantLog,
  requestWithdrawal,
  setWalletStatus,
  listTransactionsForUser,
  getTransactionForUser,
  decorateTransactionForUser,
  audit,
  LIMITS,
};