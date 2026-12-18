// server/services/totp.js — RFC 6238 TOTP (SHA-1, 6 digits, 30s) with no
// extra dependencies, plus helpers for encrypting the stored secret and
// hashing one-time backup codes.
const crypto = require('crypto');
const { JWT_SECRET } = require('./jwt');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function generateSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function hotp(secretB32, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', base32Decode(secretB32)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const code = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(code % 1000000).padStart(6, '0');
}

// Accepts the current 30s step and one step either side for clock drift.
// Returns the matched step number (truthy) or false, so callers can refuse to
// accept the same code twice (see consumeStep).
function matchTotpStep(secretB32, code) {
  const submitted = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(submitted)) return false;
  const step = Math.floor(Date.now() / 30000);
  let found = false;
  // Check all three windows (no early exit) to keep timing uniform.
  for (let w = -1; w <= 1; w++) {
    const expected = hotp(secretB32, step + w);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(submitted)) && !found) found = step + w;
  }
  return found;
}

// Replay protection: a code that was already accepted for this user (or an
// older one) is refused, so a shoulder-surfed / intercepted code is useless
// the moment the real user has logged in with it.
const lastStep = new Map();
function verifyTotp(secretB32, code, userId) {
  const step = matchTotpStep(secretB32, code);
  if (!step) return false;
  if (userId != null) {
    if ((lastStep.get(userId) || 0) >= step) return false;
    lastStep.set(userId, step);
  }
  return true;
}

function otpauthUri(secretB32, accountName) {
  const issuer = 'Nyxie';
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}` +
    `?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// ── secret at rest: AES-256-GCM keyed from JWT_SECRET ─────────────
// Prefer a dedicated TOTP_ENC_KEY so rotating JWT_SECRET (which logs everyone
// out) doesn't also destroy every user's 2FA. Falls back to the old
// JWT_SECRET-derived key so existing enrolments keep working; if you set
// TOTP_ENC_KEY later, set TOTP_ENC_KEY_PREVIOUS to the old value or users must
// re-enrol 2FA.
function deriveKey(material) { return crypto.createHash('sha256').update('nyxie-totp:' + material).digest(); }
const KEY = deriveKey(process.env.TOTP_ENC_KEY && process.env.TOTP_ENC_KEY.length >= 32 ? process.env.TOTP_ENC_KEY : JWT_SECRET);
const LEGACY_KEY = deriveKey(JWT_SECRET);

function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map(b => b.toString('base64')).join('.');
}

function decryptSecret(stored) {
  const [iv, tag, enc] = String(stored).split('.').map(p => Buffer.from(p, 'base64'));
  const attempt = (key) => {
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  };
  try { return attempt(KEY); } catch (e) {
    if (KEY.equals(LEGACY_KEY)) throw e;
    return attempt(LEGACY_KEY); // secret encrypted before TOTP_ENC_KEY was set
  }
}

// ── backup codes: 10 chars from a 32-symbol alphabet (~50 bits) ───
function generateBackupCode() {
  const bytes = crypto.randomBytes(10);
  let out = '';
  for (const b of bytes) out += B32[b & 31];
  return out.slice(0, 5) + '-' + out.slice(5);
}

function normalizeBackupCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
}

function hashBackupCode(code) {
  return crypto.createHmac('sha256', JWT_SECRET).update(normalizeBackupCode(code)).digest('hex');
}

// Lightweight in-memory throttle: 5 wrong codes per 10 minutes per user.
const attempts = new Map();
function tooManyAttempts(userId) {
  const now = Date.now();
  const list = (attempts.get(userId) || []).filter(t => now - t < 10 * 60 * 1000);
  attempts.set(userId, list);
  return list.length >= 5;
}
function recordFailure(userId) {
  const list = attempts.get(userId) || [];
  list.push(Date.now());
  attempts.set(userId, list);
}
function clearFailures(userId) { attempts.delete(userId); }

module.exports = {
  generateSecret, verifyTotp, matchTotpStep, otpauthUri, encryptSecret, decryptSecret,
  generateBackupCode, hashBackupCode, normalizeBackupCode,
  tooManyAttempts, recordFailure, clearFailures,
};
