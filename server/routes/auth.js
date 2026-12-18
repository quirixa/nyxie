const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { getUserDb, get, run } = require('../database/userDb');
const { signToken, verifyToken } = require('../services/jwt');
const { isReservedUsername } = require('../services/reservedUsernames');
const { STATUSES } = require('../services/presence');
const { createSession } = require('../services/sessions');
const { tokenIsLive, requireAuth } = require('../middleware/auth');
const { issueWsTicket } = require('../services/wsTickets');
const totp = require('../services/totp');

// New hashes use cost 12 (existing cost-10 hashes keep working and are
// verified by bcrypt.compare regardless of their embedded cost).
const SALT_ROUNDS = 12;
// bcrypt only uses the first 72 bytes and a huge password is a cheap way to
// burn CPU, so cap what we accept.
const MAX_PASSWORD_LEN = 128;
// A real bcrypt hash of a throwaway value. Compared against when the account
// doesn't exist so "unknown user" and "wrong password" take the same time.
const DUMMY_HASH = bcrypt.hashSync('nyxie-timing-equalizer', SALT_ROUNDS);

const isStr = v => typeof v === 'string';

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

router.post('/register', async (req, res) => {
  try {
    const db = await getUserDb();
    const { username, email, password, display_name } = req.body;

    if (!username || !email || !password) {
      return res.status(400).json({ error: 'username, email and password are required' });
    }
    if (!isStr(username) || !isStr(email) || !isStr(password) || (display_name != null && !isStr(display_name))) {
      return res.status(400).json({ error: 'Invalid request' });
    }

    const trimmedUsername = username.trim();
    if (!/^[a-zA-Z0-9_-]{3,30}$/.test(trimmedUsername)) {
      return res.status(400).json({ error: 'Username must be 3-30 characters (letters, numbers, _ or -).' });
    }
    if (isReservedUsername(trimmedUsername)) {
      return res.status(400).json({ error: 'Username not available' });
    }

    const trimmedEmail = email.trim().toLowerCase();
    if (!isValidEmail(trimmedEmail)) {
      return res.status(400).json({ error: 'Invalid email address' });
    }

    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }
    if (password.length > MAX_PASSWORD_LEN) {
      return res.status(400).json({ error: `Password must be ${MAX_PASSWORD_LEN} characters or fewer` });
    }

    const displayName = (display_name?.trim() || trimmedUsername).slice(0, 40);

    // Case-insensitive: "Alice" and "alice" must not be two accounts.
    const existingUser = get(db, 'SELECT id FROM users WHERE LOWER(username) = LOWER(?)', [trimmedUsername]);
    if (existingUser) return res.status(409).json({ error: 'Username already taken' });
    const existingEmail = get(db, 'SELECT id FROM users WHERE email = ?', [trimmedEmail]);
    if (existingEmail) return res.status(409).json({ error: 'Email already registered' });

    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    const userId = crypto.randomUUID();
    const now = Date.now();

    // Whoever registers the username "admin" gets the site-wide ADMIN
    // role automatically (everyone else defaults to 'USER' via the
    // column default). This is a deliberate first-come-first-served
    // shortcut requested for this app; it means "admin" is effectively
    // a race — whoever signs up with that exact username owns the
    // account with full ADMIN privileges (see requireAdmin in
    // middleware/auth.js). It is not reserved/blocked like other names
    // specifically so this registration can happen.
    const role = trimmedUsername.toLowerCase() === 'admin' ? 'ADMIN' : 'USER';

    run(db,
      `INSERT INTO users (id, username, email, password_hash, display_name, avatar, banner, banner_color, bio, status, created_at, role)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 'online', ?, ?)`,
      [userId, trimmedUsername, trimmedEmail, passwordHash, displayName, now, role]
    );

    // New users start in zero servers. Servers are opt-in: create one
    // (POST /api/servers), join with an invite code, or join a public
    // one through Discover (GET /api/servers/discover, POST
    // /api/servers/:id/join) — see routes/servers.js. There is
    // deliberately no automatic enrollment into any server here.

    const token = signToken(userId, createSession(db, userId, req));
    res.status(201).json({
      token,
      user: { id: userId, username: trimmedUsername, email: trimmedEmail, display_name: displayName, avatar: null, banner: null, banner_color: null, bio: null, status: 'online' }
    });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/login', async (req, res) => {
  try {
    const db = await getUserDb();
    const { username, email, password } = req.body;

    if ((!username && !email) || !password) {
      return res.status(400).json({ error: 'username/email and password are required' });
    }
    if ((username != null && !isStr(username)) || (email != null && !isStr(email)) || !isStr(password) || password.length > MAX_PASSWORD_LEN) {
      return res.status(400).json({ error: 'Invalid credentials' });
    }

    let user;
    if (username) {
      // Exact match first (fast, uses the unique index), then case-insensitive.
      user = get(db, 'SELECT * FROM users WHERE username = ?', [username.trim()])
        || get(db, 'SELECT * FROM users WHERE LOWER(username) = LOWER(?)', [username.trim()]);
    } else if (email) {
      user = get(db, 'SELECT * FROM users WHERE email = ?', [email.trim().toLowerCase()]);
    }

    // Always run one bcrypt compare, found or not, so response time doesn't
    // reveal whether the account exists.
    const match = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !match) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // A disabled account is only reactivated AFTER every credential check
    // (password and, if enabled, the second factor) has passed — see below.
    let reactivating = false;
    if (user.disabled) {
      if (!req.body.reactivate) {
        return res.status(403).json({ error: 'Account disabled', disabled: true });
      }
      reactivating = true;
    }

    // Two-factor: password was correct, so ask for the second factor.
    // Accepts an authenticator code or a one-time backup code.
    if (user.totp_enabled) {
      const code = String(req.body.code || '').trim();
      if (!code) {
        return res.status(401).json({ error: 'Enter your two-factor code', mfa_required: true });
      }
      if (totp.tooManyAttempts(user.id)) {
        return res.status(429).json({ error: 'Too many wrong codes. Try again in a few minutes.', mfa_required: true });
      }
      let ok = false;
      try { ok = totp.verifyTotp(totp.decryptSecret(user.totp_secret), code, user.id); } catch (e) { ok = false; }
      if (!ok) {
        const hash = totp.hashBackupCode(code);
        const row = get(db, 'SELECT code_hash FROM user_backup_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL', [user.id, hash]);
        if (row) {
          run(db, 'UPDATE user_backup_codes SET used_at = ? WHERE user_id = ? AND code_hash = ?', [Date.now(), user.id, hash]);
          ok = true;
        }
      }
      if (!ok) {
        totp.recordFailure(user.id);
        return res.status(401).json({ error: 'Invalid two-factor code', mfa_required: true });
      }
      totp.clearFailures(user.id);
    }

    if (reactivating) {
      run(db, 'UPDATE users SET disabled = 0 WHERE id = ?', [user.id]);
      user.disabled = 0;
    }

    const token = signToken(user.id, createSession(db, user.id, req));
    res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        display_name: user.display_name,
        avatar: user.avatar || null,
        banner: user.banner || null,
        banner_color: user.banner_color || null,
        bio: user.bio || null,
        pronouns: user.pronouns || null,
        custom_status: user.custom_status || null,
        status: user.status || 'online',
        public_key: user.public_key || null,
        encrypted_private_key: user.encrypted_private_key || null,
        key_salt: user.key_salt || null,
        key_nonce: user.key_nonce || null,
        encrypted_key_history: user.encrypted_key_history || null,
        key_history_nonce: user.key_history_nonce || null,
        // Included so the frontend can cosmetically show/hide admin-only
        // UI (e.g. the admin nav link/route) without a separate request —
        // this is display-only; every admin endpoint re-checks the real
        // role server-side via requireAdmin (server/middleware/auth.js)
        // and never trusts this client-held copy.
        role: user.role || 'USER',
        totp_enabled: !!user.totp_enabled
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/me', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No token provided' });
    }
    const token = authHeader.slice(7);
    const payload = verifyToken(token);
    const db = await getUserDb();
    // `role` is selected here too (see the comment on it in the /login
    // response above) — dashboard.js refreshes currentUser from this
    // endpoint on every app load, so it's the other place the client's
    // cached role can go stale without this.
    const user = get(db, 'SELECT id, username, email, display_name, avatar, banner, banner_color, bio, pronouns, custom_status, avatar_decoration, card_decoration, profile_effect, status, public_key, encrypted_private_key, key_salt, key_nonce, encrypted_key_history, key_history_nonce, created_at, role, totp_enabled, tokens_invalid_before FROM users WHERE id = ?', [payload.sub]);
    if (!user) return res.status(401).json({ error: 'User not found' });
    if (!tokenIsLive(db, payload, user.tokens_invalid_before)) {
      return res.status(401).json({ error: 'Session expired or revoked' });
    }
    delete user.tokens_invalid_before;
    user.totp_enabled = !!user.totp_enabled;
    res.json({ user });
  } catch (err) {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
});

router.patch('/status', requireAuth, async (req, res) => {
  // Uses requireAuth (not a bare verifyToken) so revoked sessions and
  // disabled accounts can't change presence.
  const { status } = req.body || {};
  if (!status || !STATUSES.includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }
  const db = await getUserDb();
  run(db, 'UPDATE users SET status = ?, status_updated_at = ? WHERE id = ?',
      [status, Date.now(), req.user.id]);
  // Same fallback broadcast as PATCH /api/users/status: without it a
  // change made through this endpoint (e.g. switching to Invisible)
  // would leave other people's clients showing the stale old status.
  if (typeof req.app.locals.broadcastPresenceChange === 'function') {
    req.app.locals.broadcastPresenceChange(req.user.id, status);
  }
  res.json({ ok: true, status });
});

// One-time, 30-second ticket for opening the WebSocket. Keeps the long-lived
// JWT out of the URL (URLs end up in proxy/access logs and browser history).
router.post('/ws-ticket', requireAuth, (req, res) => {
  res.json({ ticket: issueWsTicket({ userId: req.user.id, sid: req.sessionId }) });
});

module.exports = router;