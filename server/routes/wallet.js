// server/routes/wallet.js — the actual Express router for the NX wallet
// backend. (Note: an earlier pass accidentally saved the *frontend*
// wallet.js script into this path, which is why the app never started
// with a working `/api/wallet` API — that file has been moved to
// public/js/wallet.js where it belongs, and this is the real router.)
//
// All money logic lives in services/walletService.js; this file is just
// HTTP plumbing: auth, request parsing/validation, and mapping
// WalletError -> HTTP status codes. See walletService.js's header
// comment for the concurrency model these handlers rely on.

const express = require('express');
const bcrypt = require('bcrypt');
const router = express.Router();
const { getUserDb, get } = require('../database/userDb');
const { requireAuth } = require('../middleware/auth');
const totp = require('../services/totp');
const { toMinorUnits } = require('../services/currency');
const {
  WalletError,
  getOrCreateWallet,
  walletSummary,
  resolveRecipientWallet,
  setPin,
  verifyPin,
  pinRecord,
  pinLockRemainingMs,
  transfer,
  setWalletStatus,
  listTransactionsForUser,
  getTransactionForUser,
} = require('../services/walletService');

// Any route under /api/wallet is per-user money handling — require auth
// on everything in this router.
router.use(requireAuth);

function sendWalletError(res, err) {
  if (err instanceof WalletError) {
    const body = { error: err.message, code: err.code };
    if (err.attemptsLeft !== undefined) body.attemptsLeft = err.attemptsLeft;
    if (err.retryAfterMs) {
      body.retryAfterSeconds = Math.ceil(err.retryAfterMs / 1000);
      res.setHeader('Retry-After', String(body.retryAfterSeconds));
    }
    return res.status(err.status || 400).json(body);
  }
  console.error('Wallet route error:', err);
  return res.status(500).json({ error: 'Internal server error' });
}

// ── Re-authentication for sensitive wallet actions ─────────────────
// Setting the first PIN, resetting a forgotten PIN and (when no PIN exists)
// unfreezing all prove it is the real account owner, not just someone holding
// a stolen login token, by asking for the ACCOUNT PASSWORD (plus a 2FA code if
// 2FA is on). Wrong attempts are throttled per user.
const reauthFails = new Map(); // userId -> [timestamps]
function reauthLocked(userId) {
  const now = Date.now();
  const list = (reauthFails.get(userId) || []).filter(t => now - t < 15 * 60 * 1000);
  reauthFails.set(userId, list);
  return list.length >= 5;
}
function reauthFailed(userId) {
  const list = reauthFails.get(userId) || [];
  list.push(Date.now());
  reauthFails.set(userId, list);
}

async function reauthenticate(db, userId, { password, code }) {
  if (reauthLocked(userId)) {
    throw new WalletError('REAUTH_LOCKED', 'Too many wrong passwords. Try again in a few minutes.', 429);
  }
  if (typeof password !== 'string' || !password || password.length > 128) {
    throw new WalletError('PASSWORD_REQUIRED', 'Enter your account password to continue', 401);
  }
  const row = get(db, 'SELECT password_hash, totp_enabled, totp_secret FROM users WHERE id = ?', [userId]);
  const ok = row && await bcrypt.compare(password, row.password_hash);
  if (!ok) {
    reauthFailed(userId);
    throw new WalletError('PASSWORD_INCORRECT', 'Incorrect account password', 401);
  }
  if (row.totp_enabled) {
    let good = false;
    try { good = typeof code === 'string' && totp.verifyTotp(totp.decryptSecret(row.totp_secret), code, userId); } catch (e) { good = false; }
    if (!good) {
      reauthFailed(userId);
      throw new WalletError('TWO_FACTOR_REQUIRED', 'Enter the current code from your authenticator app', 401);
    }
  }
}

// Cheap per-user cap on recipient lookups so the send-flow preview can't be
// used to enumerate usernames / wallet IDs in bulk.
const lookupHits = new Map(); // userId -> [timestamps]
function lookupThrottled(userId) {
  const now = Date.now();
  const list = (lookupHits.get(userId) || []).filter(t => now - t < 60 * 1000);
  list.push(now);
  lookupHits.set(userId, list);
  return list.length > 30;
}

// ── GET /api/wallet — wallet home summary ──────────────────────────
router.get('/', async (req, res) => {
  try {
    const db = await getUserDb();
    const wallet = getOrCreateWallet(db, req.user.id);
    const record = pinRecord(db, wallet.id);
    res.json({ wallet: Object.assign(walletSummary(db, wallet), { hasPin: !!record, pinLockedMs: pinLockRemainingMs(record) }) });
  } catch (err) {
    sendWalletError(res, err);
  }
});

// ── GET /api/wallet/balance ─────────────────────────────────────────
router.get('/balance', async (req, res) => {
  try {
    const db = await getUserDb();
    const wallet = getOrCreateWallet(db, req.user.id);
    const summary = walletSummary(db, wallet);
    res.json({ balance: summary.balance, balanceDisplay: summary.balanceDisplay, currency: summary.currency });
  } catch (err) {
    sendWalletError(res, err);
  }
});

// ── GET /api/wallet/transactions ────────────────────────────────────
router.get('/transactions', async (req, res) => {
  try {
    const db = await getUserDb();
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const filter = ['all', 'sent', 'received', 'marketplace', 'deposits', 'withdrawals'].includes(req.query.filter)
      ? req.query.filter : 'all';
    const transactions = listTransactionsForUser(db, req.user.id, { filter, limit, offset });
    res.json({ transactions });
  } catch (err) {
    sendWalletError(res, err);
  }
});

// ── GET /api/wallet/transactions/:id ────────────────────────────────
router.get('/transactions/:id', async (req, res) => {
  try {
    const db = await getUserDb();
    const transaction = getTransactionForUser(db, req.user.id, req.params.id);
    if (!transaction) return res.status(404).json({ error: 'Transaction not found' });
    res.json({ transaction });
  } catch (err) {
    sendWalletError(res, err);
  }
});

// ── GET /api/wallet/receive — my payable identity + QR payload ────
router.get('/receive', async (req, res) => {
  try {
    const db = await getUserDb();
    const wallet = getOrCreateWallet(db, req.user.id);
    res.json({
      username: req.user.username,
      walletId: wallet.wallet_id,
      // Wallet ID only — never a password, PIN, or token (spec section 11).
      qrPayload: `nyx://pay/${wallet.wallet_id}`,
    });
  } catch (err) {
    sendWalletError(res, err);
  }
});

// ── POST /api/wallet/send ───────────────────────────────────────────
router.post('/send', async (req, res) => {
  try {
    const idempotencyKey = req.get('Idempotency-Key');
    if (!idempotencyKey || idempotencyKey.length > 100) {
      return res.status(400).json({ error: 'A valid Idempotency-Key header (max 100 characters) is required' });
    }
    const { recipient, amount, pin, note } = req.body || {};
    if (!recipient || typeof recipient !== 'string') {
      return res.status(400).json({ error: 'recipient is required' });
    }
    const amountSubunits = toMinorUnits(amount);
    if (amountSubunits === null || amountSubunits <= 0) {
      return res.status(400).json({ error: 'Invalid amount' });
    }
    if (note && (typeof note !== 'string' || note.length > 200)) {
      return res.status(400).json({ error: 'Note must be 200 characters or fewer' });
    }

    const db = await getUserDb();
    const transaction = await transfer(db, {
      senderUserId: req.user.id,
      recipientIdentifier: recipient,
      amountSubunits,
      note: note || null,
      pin,
      idempotencyKey,
    });
    res.json({ transaction });
  } catch (err) {
    sendWalletError(res, err);
  }
});

// ── POST /api/wallet/freeze / unfreeze — self-service security lock ─
// Lets a user lock their own wallet (e.g. if they suspect it's
// compromised) without needing an admin. Re-activating only requires
// being authenticated as the owner, same as freezing.
router.post('/freeze', async (req, res) => {
  try {
    const db = await getUserDb();
    const wallet = getOrCreateWallet(db, req.user.id);
    const updated = setWalletStatus(db, wallet.wallet_id, 'FROZEN', req.user.id);
    res.json({ wallet: walletSummary(db, updated) });
  } catch (err) {
    sendWalletError(res, err);
  }
});

router.post('/unfreeze', async (req, res) => {
  try {
    const db = await getUserDb();
    const wallet = getOrCreateWallet(db, req.user.id);
    if (wallet.status === 'SUSPENDED') {
      return res.status(403).json({ error: 'This wallet is suspended and cannot be reactivated here. Contact support.' });
    }
    // Freezing is a panic button anyone logged in may press, but UNFREEZING
    // re-arms the wallet, so it needs the PIN (or, if no PIN was ever set, the
    // account password). Otherwise whoever stole the login could just undo the
    // owner's freeze.
    const { pin, password, code } = req.body || {};
    if (pinRecord(db, wallet.id)) {
      await verifyPin(db, wallet.id, pin, { userId: req.user.id });
    } else {
      await reauthenticate(db, req.user.id, { password, code });
    }
    const updated = setWalletStatus(db, wallet.wallet_id, 'ACTIVE', req.user.id);
    res.json({ wallet: walletSummary(db, updated) });
  } catch (err) {
    sendWalletError(res, err);
  }
});

// ── POST /api/wallet/pin — first-time PIN creation ──────────────────
// Needs the account password (and 2FA code if enabled): with no PIN yet, a
// stolen login token alone could otherwise set the PIN and drain the wallet.
router.post('/pin', async (req, res) => {
  try {
    const { pin, password, code } = req.body || {};
    const db = await getUserDb();
    const wallet = getOrCreateWallet(db, req.user.id);
    if (pinRecord(db, wallet.id)) {
      return res.status(409).json({ error: 'A wallet PIN is already set. Use PUT to change it.' });
    }
    await reauthenticate(db, req.user.id, { password, code });
    await setPin(db, wallet.id, pin, { userId: req.user.id });
    res.status(201).json({ ok: true });
  } catch (err) {
    sendWalletError(res, err);
  }
});

// ── PUT /api/wallet/pin — change an existing PIN ────────────────────
router.put('/pin', async (req, res) => {
  try {
    const { currentPin, newPin } = req.body || {};
    if (!currentPin) return res.status(400).json({ error: 'currentPin is required' });
    const db = await getUserDb();
    const wallet = getOrCreateWallet(db, req.user.id);
    await verifyPin(db, wallet.id, currentPin, { userId: req.user.id });
    await setPin(db, wallet.id, newPin, { userId: req.user.id });
    res.json({ ok: true });
  } catch (err) {
    sendWalletError(res, err);
  }
});

// ── POST /api/wallet/pin/reset — forgot the PIN, or it is locked ─────
// Proves ownership with the account password (+2FA code), then sets a new PIN
// and clears any lockout. Without this a locked-out owner could only wait.
router.post('/pin/reset', async (req, res) => {
  try {
    const { newPin, password, code } = req.body || {};
    const db = await getUserDb();
    const wallet = getOrCreateWallet(db, req.user.id);
    await reauthenticate(db, req.user.id, { password, code });
    await setPin(db, wallet.id, newPin, { userId: req.user.id });
    res.json({ ok: true });
  } catch (err) {
    sendWalletError(res, err);
  }
});

// ── GET /api/wallet/:identifier — recipient preview for the send flow ─
// Accepts a username (with/without leading @) or a wallet id
// (NX-XXXX-XXXX-XXXX). Intentionally returns only the public identity,
// never a balance — this is a "does this recipient exist" lookup, not
// an account viewer. Kept LAST so it can't shadow the named routes above.
router.get('/:identifier', async (req, res) => {
  try {
    if (lookupThrottled(req.user.id)) {
      return res.status(429).json({ error: 'Too many lookups, slow down.' });
    }
    const db = await getUserDb();
    // read-only lookup: must not create wallet rows for whoever is typed in
    const wallet = resolveRecipientWallet(db, req.params.identifier, { create: false });
    if (!wallet) return res.status(404).json({ error: 'Recipient not found' });
    const owner = get(db, 'SELECT username FROM users WHERE id = ?', [wallet.user_id]);
    if (!owner) return res.status(404).json({ error: 'Recipient not found' });
    res.json({ username: owner.username, walletId: wallet.wallet_id });
  } catch (err) {
    sendWalletError(res, err);
  }
});

module.exports = router;
