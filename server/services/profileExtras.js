// server/services/profileExtras.js — validation + persistence for the
// profile fields the in-place profile editor adds on top of the original
// profile: the custom status line and linked accounts ("connections").
//
// Connections are typed in by the user and are NOT verified with the other
// service (Nyxie has no OAuth integration with any of them). Every record is
// therefore reported with verified:false, and the link target is always
// built server-side from a fixed per-platform template, so a client can never
// store an arbitrary URL except for the "website" platform, which must be a
// plain https URL.

const { all, run } = require('../database/userDb');

const CUSTOM_STATUS_MAX = 128;
const MAX_CONNECTIONS = 6;

class ProfileExtrasError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// ── Custom status ───────────────────────────────────────────────────
// Returns the cleaned string, or null for "cleared". Throws on bad input.
function cleanCustomStatus(value) {
  if (value === null) return null;
  if (typeof value !== 'string') throw new ProfileExtrasError('Invalid custom status');
  // One line only: control characters (incl. newlines) become spaces.
  const cleaned = value.replace(/[\u0000-\u001F\u007F\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  let n = 0;
  for (const _ of cleaned) n++;
  if (n > CUSTOM_STATUS_MAX) throw new ProfileExtrasError(`Custom status too long (max ${CUSTOM_STATUS_MAX} chars)`);
  return cleaned;
}

// ── Connections ─────────────────────────────────────────────────────
const PLATFORMS = {
  github:    { label: 'GitHub',    handle: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/,   url: h => `https://github.com/${h}` },
  x:         { label: 'X',         handle: /^[A-Za-z0-9_]{1,15}$/,                  url: h => `https://x.com/${h}` },
  youtube:   { label: 'YouTube',   handle: /^[A-Za-z0-9._-]{3,30}$/,                url: h => `https://www.youtube.com/@${h}` },
  twitch:    { label: 'Twitch',    handle: /^[A-Za-z0-9_]{4,25}$/,                  url: h => `https://www.twitch.tv/${h}` },
  steam:     { label: 'Steam',     handle: /^[A-Za-z0-9_-]{2,32}$/,                 url: h => `https://steamcommunity.com/id/${h}` },
  reddit:    { label: 'Reddit',    handle: /^[A-Za-z0-9_-]{3,20}$/,                 url: h => `https://www.reddit.com/user/${h}` },
  instagram: { label: 'Instagram', handle: /^[A-Za-z0-9._]{1,30}$/,                 url: h => `https://www.instagram.com/${h}` },
  website:   { label: 'Website',   handle: null,                                     url: h => h },
};
const PLATFORM_IDS = Object.keys(PLATFORMS);

function cleanWebsite(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { throw new ProfileExtrasError('Website must be a valid https:// address'); }
  if (u.protocol !== 'https:') throw new ProfileExtrasError('Website must start with https://');
  if (u.username || u.password) throw new ProfileExtrasError('Website cannot contain credentials');
  if (!u.hostname.includes('.')) throw new ProfileExtrasError('Website must be a valid https:// address');
  const href = u.href;
  if (href.length > 200) throw new ProfileExtrasError('Website address too long (max 200 chars)');
  return href;
}

// Accepts [{platform, handle}] and returns the normalised list, in order.
function cleanConnections(list) {
  if (!Array.isArray(list)) throw new ProfileExtrasError('connections must be a list');
  if (list.length > MAX_CONNECTIONS) throw new ProfileExtrasError(`You can link at most ${MAX_CONNECTIONS} accounts`);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') throw new ProfileExtrasError('Invalid connection');
    const platform = String(item.platform || '');
    const def = PLATFORMS[platform];
    if (!def) throw new ProfileExtrasError('Unknown connection platform');
    if (seen.has(platform)) throw new ProfileExtrasError(`Only one ${def.label} account can be linked`);
    seen.add(platform);
    let handle = String(item.handle == null ? '' : item.handle).trim();
    if (platform === 'website') {
      handle = cleanWebsite(handle);
    } else {
      handle = handle.replace(/^@/, '');
      if (!def.handle.test(handle)) throw new ProfileExtrasError(`Invalid ${def.label} username`);
    }
    out.push({ platform, handle });
  }
  return out;
}

function toPublic(row) {
  const def = PLATFORMS[row.platform];
  if (!def) return null;
  return { platform: row.platform, label: def.label, handle: row.handle, url: def.url(row.handle), verified: false };
}

function getConnections(db, userId) {
  return all(db, 'SELECT platform, handle FROM user_connections WHERE user_id = ? ORDER BY position, created_at', [userId])
    .map(toPublic).filter(Boolean);
}

// Replace-all. Callers run it inside the PATCH handler after validation.
function setConnections(db, userId, cleaned) {
  run(db, 'DELETE FROM user_connections WHERE user_id = ?', [userId]);
  const now = Date.now();
  cleaned.forEach((c, i) => run(db, 'INSERT INTO user_connections (user_id, platform, handle, position, created_at) VALUES (?, ?, ?, ?, ?)', [userId, c.platform, c.handle, i, now]));
}

module.exports = {
  CUSTOM_STATUS_MAX, MAX_CONNECTIONS, PLATFORM_IDS, PLATFORMS, ProfileExtrasError,
  cleanCustomStatus, cleanConnections, getConnections, setConnections,
};
