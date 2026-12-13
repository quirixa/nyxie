// server/database/userDb.js — users, servers, rooms, memberships,
// friends. Ported from src/userDb.js with two fixes:
//   1. Paths updated for this file's new location (server/database/
//      instead of src/) so data/ still resolves to <project root>/data.
//   2. The `messages` table definition + its ALTER TABLE migration were
//      removed. It was dead code: messages actually live in the
//      separate nyxie_messages.db (see messageDb.js), and nothing in
//      the app ever reads/writes a `messages` row through *this*
//      database handle — it was just unused schema left over from
//      before messages were split into their own DB file.
const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('../config/paths');

const USER_DB_PATH = path.join(DATA_DIR, 'nyxie_users.db');

let db = null;
let SqlJs = null;

// Persisting used to be a single fs.writeFileSync straight onto the live
// .db path. That's not atomic: sql.js's Database.export() -> writeFileSync
// takes a moment for a database of any size, and this file is a SQLite
// file format, not an append-only log — a write that gets interrupted
// partway (process killed, container restarted, host OOM, deploy) leaves
// a *partial* file on disk, which SQLite then refuses to open at all
// ("database disk image is malformed"). Every user/server/room query
// then fails, which is exactly what surfaced as broken member lists and
// profile lookups — the queries themselves were fine, the file backing
// them wasn't.
//
// Fixed by writing to a temp file in the same directory and only then
// renaming it over the real path. rename(2) on the same filesystem is
// atomic on POSIX — the live file is either the old complete version or
// the new complete version, never a half-written one. We also keep a
// one-generation backup of the last known-good file (best effort) so a
// corruption from any other cause (disk fault, etc.) has something to
// restore from instead of losing everything.
function persist() {
  const data = db.export();
  const buffer = Buffer.from(data);
  const tmpPath = USER_DB_PATH + '.tmp';
  fs.writeFileSync(tmpPath, buffer);
  try {
    if (fs.existsSync(USER_DB_PATH)) fs.copyFileSync(USER_DB_PATH, USER_DB_PATH + '.bak');
  } catch (e) { /* best-effort backup; never block a persist on it */ }
  fs.renameSync(tmpPath, USER_DB_PATH);
}

async function getUserDb() {
  if (db) return db;

  SqlJs = await initSqlJs();

  const dataDir = path.dirname(USER_DB_PATH);
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

  if (fs.existsSync(USER_DB_PATH)) {
    const fileBuffer = fs.readFileSync(USER_DB_PATH);
    db = new SqlJs.Database(fileBuffer);
  } else {
    db = new SqlJs.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      avatar TEXT,
      banner TEXT,
      banner_color TEXT,
      bio TEXT,
      pronouns TEXT,
      avatar_decoration TEXT DEFAULT 'none',
      public_key TEXT,          -- E2EE: base64 encoded public key
      encrypted_private_key TEXT, -- E2EE: private key, encrypted client-side with a
                                   -- password-derived key (server never sees the
                                   -- plaintext private key or the password)
      key_salt TEXT,             -- base64 PBKDF2 salt used to derive the wrapping key
      key_nonce TEXT,            -- base64 nacl.secretbox nonce for encrypted_private_key
      status TEXT DEFAULT 'online',
      status_updated_at INTEGER,
      created_at INTEGER NOT NULL,
      last_seen INTEGER,         -- DEPRECATED since 0.8.0: no longer written or read (always NULL); kept so existing databases and tools keep working
      disabled INTEGER DEFAULT 0
    )
  `);

  // Add missing columns if they don't exist (older DB files predate them)
  try { db.run("ALTER TABLE users ADD COLUMN public_key TEXT"); } catch (e) {}
  try { db.run("ALTER TABLE users ADD COLUMN encrypted_private_key TEXT"); } catch (e) {}
  try { db.run("ALTER TABLE users ADD COLUMN key_salt TEXT"); } catch (e) {}
  try { db.run("ALTER TABLE users ADD COLUMN key_nonce TEXT"); } catch (e) {}
  // banner/banner_color were added to the CREATE TABLE above after some
  // DBs already existed on disk — CREATE TABLE IF NOT EXISTS is a no-op
  // against an existing table, so those DBs never actually got the new
  // columns without a migration here (same reason the four above exist).
  try { db.run("ALTER TABLE users ADD COLUMN banner TEXT"); } catch (e) {}
  try { db.run("ALTER TABLE users ADD COLUMN banner_color TEXT"); } catch (e) {}
  try { db.run("ALTER TABLE users ADD COLUMN bio TEXT"); } catch (e) {}
  // pronouns is free-text (like Discord's), optional, shown in the profile
  // popout under the username — added defensively the same way as the
  // columns above so existing DB files pick it up without a full migration.
  try { db.run("ALTER TABLE users ADD COLUMN pronouns TEXT"); } catch (e) {}
  try { db.run("ALTER TABLE users ADD COLUMN avatar_decoration TEXT DEFAULT 'none'"); } catch (e) {}
  // card_decoration: cosmetic frame/effect for the profile card (popout).
  // Like avatar_decoration it's only ever set to an id the user OWNS (see
  // user_cosmetics below + services/cosmetics.js).
  try { db.run("ALTER TABLE users ADD COLUMN card_decoration TEXT DEFAULT 'none'"); } catch (e) {}
  // profile_effect: the animated ring + sparks around the avatar. Off by
  // default (0/1 flag). Users switch it on by buying the "Sparkle Ring" item in
  // the shop and equipping it (PATCH /users/me checks ownership; see
  // services/cosmetics.js).
  try { db.run("ALTER TABLE users ADD COLUMN profile_effect INTEGER NOT NULL DEFAULT 0"); } catch (e) {}
  try { db.run("ALTER TABLE users ADD COLUMN status_updated_at INTEGER"); } catch (e) {}
  try { db.run("ALTER TABLE users ADD COLUMN disabled INTEGER DEFAULT 0"); } catch (e) {}
  // `role` also gets added defensively by walletDb.js's ensureWalletTables(),
  // but that only runs lazily on first use of a wallet route — too late for
  // middleware/auth.js, which selects `role` on every authenticated request
  // starting from server startup. Adding it here too guarantees it exists
  // before any request can hit that query.
  try { db.run("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'USER'"); } catch (e) {}

  // ── Cosmetics ownership ───────────────────────────────────────────
  // Avatar/card decorations are only obtainable by buying them with NX
  // (services/cosmetics.js -> POST /api/shop/items/:id/purchase). This
  // table is the record of what each user owns. It lives here (not in a
  // lazy ensure*Tables like the wallet) because /api/users/* reads the
  // equipped decoration on every request from boot, and the sanitiser
  // below has to run before any of that.
  db.run(`
    CREATE TABLE IF NOT EXISTS user_cosmetics (
      user_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      transaction_id TEXT,          -- wallet_transactions.id of the purchase
      acquired_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, item_id)
    )
  `);
  // Invariant: nobody has a decoration equipped that they don't own.
  // This also clears decorations that were equipped back when they were
  // free (before the shop existed). Idempotent; a no-op once clean.
  db.run(`UPDATE users SET avatar_decoration = 'none'
          WHERE avatar_decoration IS NOT NULL AND avatar_decoration != 'none'
            AND NOT EXISTS (SELECT 1 FROM user_cosmetics c WHERE c.user_id = users.id AND c.item_id = users.avatar_decoration)`);
  db.run(`UPDATE users SET card_decoration = 'none'
          WHERE card_decoration IS NOT NULL AND card_decoration != 'none'
            AND NOT EXISTS (SELECT 1 FROM user_cosmetics c WHERE c.user_id = users.id AND c.item_id = users.card_decoration)`);

  db.run(`
    CREATE TABLE IF NOT EXISTS servers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      icon TEXT,
      owner_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `);
  // description was added after some servers.db files already existed —
  // same reasoning as the users-table migrations above.
  try { db.run("ALTER TABLE servers ADD COLUMN description TEXT"); } catch (e) {}
  // is_discoverable: whether the server shows up in GET /api/servers/discover
  // search results. Servers are private (invite-only) by default — an
  // owner has to opt in via "Make discoverable" at creation or later in
  // server settings. See routes/servers.js.
  try { db.run("ALTER TABLE servers ADD COLUMN is_discoverable INTEGER NOT NULL DEFAULT 0"); } catch (e) {}
  db.run('CREATE INDEX IF NOT EXISTS idx_servers_discoverable ON servers (is_discoverable)');
  // category: one of the fixed Discovery categories in
  // services/discoveryCategories.js (Gaming, Music, Entertainment,
  // Science & Tech, Education, Student Hubs), or NULL/uncategorized.
  // Added after existing servers.db files already existed — same
  // migration pattern as description/is_discoverable above.
  try { db.run("ALTER TABLE servers ADD COLUMN category TEXT"); } catch (e) {}
  db.run('CREATE INDEX IF NOT EXISTS idx_servers_category ON servers (category)');
  // Composite index for the Discovery listing's actual query shape:
  // WHERE is_discoverable = 1 [AND category = ?], joined against
  // server_members and ordered by member count. This index lets that
  // WHERE clause resolve without a full table scan as the servers table
  // grows; the JOIN/GROUP BY still does the member-count aggregation
  // (member counts are never cached/stale — see GET /servers/discover).
  db.run('CREATE INDEX IF NOT EXISTS idx_servers_discoverable_category ON servers (is_discoverable, category)');

  db.run(`
    CREATE TABLE IF NOT EXISTS server_members (
      server_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (server_id, user_id)
    )
  `);
  // role_id: FK (informal — sql.js doesn't enforce it) into server_roles.
  // nickname: per-server display name override; does NOT touch the
  // user's global username/display_name (see server_members section of
  // the servers/groups feature spec).
  // muted: server-wide mute (blocks SEND_MESSAGES regardless of role).
  try { db.run("ALTER TABLE server_members ADD COLUMN role_id TEXT"); } catch (e) {}
  try { db.run("ALTER TABLE server_members ADD COLUMN nickname TEXT"); } catch (e) {}
  try { db.run("ALTER TABLE server_members ADD COLUMN muted INTEGER DEFAULT 0"); } catch (e) {}

  // Members can hold multiple server roles. role_id is retained as a
  // backwards-compatible cache of the highest-position role; the join table
  // below is the source of truth for assignments.
  db.run(`
    CREATE TABLE IF NOT EXISTS server_member_roles (
      server_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role_id TEXT NOT NULL,
      assigned_at INTEGER NOT NULL,
      PRIMARY KEY (server_id, user_id, role_id)
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_server_member_roles_member ON server_member_roles (server_id, user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_server_member_roles_role ON server_member_roles (server_id, role_id)');

  // Roles a server can assign to members. Every server gets three
  // default roles (Admin/Moderator/Member) created in
  // services/permissions.js at server-creation time; MANAGE_SERVER
  // holders can also create further custom roles via the API, which is
  // why `permissions` is a plain bitmask column rather than a fixed enum.
  db.run(`
    CREATE TABLE IF NOT EXISTS server_roles (
      id TEXT PRIMARY KEY,
      server_id TEXT NOT NULL,
      name TEXT NOT NULL,
      permissions INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL DEFAULT 0,
      is_default INTEGER DEFAULT 0,
      display_separately INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_server_roles_server ON server_roles (server_id)');
  // Discord-style member-list grouping: roles can opt into being shown as
  // their own section in the server member list. Existing databases get the
  // new column through this lightweight migration.
  try { db.run("ALTER TABLE server_roles ADD COLUMN display_separately INTEGER DEFAULT 0"); } catch (e) {}
  // Give the built-in Admin/Moderator roles the Discord-style hoisted
  // behavior when upgrading an existing database. Custom roles remain
  // opt-in and the normal Member role stays in the main Members section.
  db.run(`UPDATE server_roles SET display_separately = 1
          WHERE LOWER(name) IN ('admin', 'administrator', 'moderator')
            AND (display_separately IS NULL OR display_separately = 0)`);

  // Server-level bans. Kept separate from `blocks` (which is a per-user,
  // cross-server relationship) — a server ban only prevents rejoining
  // *this* server via invite, it has nothing to do with DMs.
  db.run(`
    CREATE TABLE IF NOT EXISTS server_bans (
      server_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      banned_by TEXT,
      reason TEXT,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (server_id, user_id)
    )
  `);

  // Server invites. `code` doubles as the shareable /invite/<code> path
  // segment, so it's the primary key rather than a separate uuid id.
  db.run(`
    CREATE TABLE IF NOT EXISTS server_invites (
      code TEXT PRIMARY KEY,
      server_id TEXT NOT NULL,
      creator_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER,
      max_uses INTEGER,
      uses INTEGER DEFAULT 0,
      revoked INTEGER DEFAULT 0
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_server_invites_server ON server_invites (server_id)');

  db.run(`
    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      server_id TEXT,
      name TEXT NOT NULL,
      description TEXT,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      is_dm INTEGER DEFAULT 0
    )
  `);
  // is_group: distinguishes a multi-member private group chat (is_dm=1,
  // is_group=1) from a plain 1-to-1 DM (is_dm=1, is_group=0). Channels
  // inside a server are is_dm=0 with server_id set, same as before.
  // icon: group chat icon (servers already had one via `servers.icon`;
  // channels don't have their own icon, only groups do).
  // position: display order of channels within a server's sidebar.
  try { db.run("ALTER TABLE rooms ADD COLUMN is_group INTEGER DEFAULT 0"); } catch (e) {}
  try { db.run("ALTER TABLE rooms ADD COLUMN icon TEXT"); } catch (e) {}
  try { db.run("ALTER TABLE rooms ADD COLUMN position INTEGER DEFAULT 0"); } catch (e) {}
  db.run('CREATE INDEX IF NOT EXISTS idx_rooms_server ON rooms (server_id)');
  db.run(`
    CREATE TABLE IF NOT EXISTS room_members (
      room_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (room_id, user_id)
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_room_members_user ON room_members (user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_server_members_user ON server_members (user_id)');
  db.run(`
    CREATE TABLE IF NOT EXISTS friend_requests (
      id TEXT PRIMARY KEY,
      from_id TEXT NOT NULL,
      to_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS friends (
      id TEXT PRIMARY KEY,
      user_a TEXT NOT NULL,
      user_b TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'accepted',
      created_at INTEGER NOT NULL,
      UNIQUE(user_a, user_b)
    )
  `);

  // ── 0.12.0: personal note on friend requests (max 120 chars, enforced in the route)
  try { db.run('ALTER TABLE friend_requests ADD COLUMN message TEXT'); } catch (e) {}
  // One open friend request per direction. Created with IF NOT EXISTS and
  // only over pending rows, so existing databases (which may contain old
  // duplicate non-pending rows) are never rejected by it.
  try {
    db.run(`CREATE UNIQUE INDEX IF NOT EXISTS uq_friend_requests_pending
            ON friend_requests (from_id, to_id) WHERE status = 'pending'`);
  } catch (e) { console.warn('friend_requests pending index not created (legacy duplicates):', e.message); }

  // ── 0.12.0: Message Requests ──────────────────────────────────────────
  // A message from a non-friend is NOT a direct message. It is stored here,
  // end-to-end encrypted by the sender's device for the recipient (and for
  // the sender, so the sender can still read their own request). The server
  // only ever holds ciphertext + wrapped keys; it never has a room, so the
  // sender cannot reach the recipient's DM inbox until the recipient accepts.
  //   status: pending | ignored | denied | accepted | cancelled
  // Ciphertext columns are erased (set NULL) the moment a request ends
  // without being accepted (denied / cancelled), so nothing lingers.
  db.run(`
    CREATE TABLE IF NOT EXISTS message_requests (
      id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL,
      recipient_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      ciphertext TEXT,
      nonce TEXT,
      key_envelopes TEXT,           -- JSON {userId: {ciphertext, nonce}} for sender + recipient only
      sender_public_key TEXT,       -- keys the message was encrypted with, so a later key
      recipient_public_key TEXT,    -- change can never silently re-point an old request
      room_id TEXT,                 -- set only when accepted
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      accepted_at INTEGER,
      ignored_at INTEGER,
      denied_at INTEGER
    )
  `);
  // Duplicate prevention at the database level: a sender can have only ONE
  // open (pending or ignored) request to a given recipient. "Ignored" counts
  // as open on purpose so ignoring can never be used to make the sender
  // re-send, and the sender can never tell it was ignored.
  db.run(`CREATE UNIQUE INDEX IF NOT EXISTS uq_message_requests_open
          ON message_requests (sender_id, recipient_id) WHERE status IN ('pending', 'ignored')`);
  db.run('CREATE INDEX IF NOT EXISTS idx_message_requests_recipient ON message_requests (recipient_id, status)');
  db.run('CREATE INDEX IF NOT EXISTS idx_message_requests_sender ON message_requests (sender_id, status)');

  // ── 0.12.0: public key history (key rotation / substitution detection) ─
  // Only PUBLIC keys. Lets clients verify that a contact's key changed via a
  // deliberate rotation and decrypt older messages sent under a retired key.
  db.run(`
    CREATE TABLE IF NOT EXISTS key_history (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      public_key TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      retired_at INTEGER,
      reason TEXT,
      UNIQUE(user_id, public_key)
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_key_history_user ON key_history (user_id, created_at)');
  try { db.run('ALTER TABLE users ADD COLUMN encrypted_key_history TEXT'); } catch (e) {}
  try { db.run('ALTER TABLE users ADD COLUMN key_history_nonce TEXT'); } catch (e) {}

  // Badge OWNERSHIP (which user has which badge). Badge DEFINITIONS (name,
  // icon, colour, order…) are not in the database — they live in
  // server/config/badge_definitions.json; see services/badges.js. The
  // composite primary key is what prevents duplicate badges.
  db.run(`
    CREATE TABLE IF NOT EXISTS user_badges (
      user_id TEXT NOT NULL,
      badge_id TEXT NOT NULL,
      assigned_by TEXT,
      assigned_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, badge_id)
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_user_badges_badge ON user_badges (badge_id)');

  // ── Profile editor extras ─────────────────────────────────────────
  // custom_status: a short free-text line shown on the profile card.
  // user_connections: accounts a user links on their profile. They are
  //   entered by the user and NOT verified with the other service (there is
  //   no OAuth integration) — the API always reports verified:false.
  // user_badge_prefs: badges the OWNER chose to hide from their public
  //   profile. Ownership itself (user_badges) stays admin-controlled; this
  //   only controls visibility.
  try { db.run('ALTER TABLE users ADD COLUMN custom_status TEXT'); } catch (e) {}
  db.run(`
    CREATE TABLE IF NOT EXISTS user_connections (
      user_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      handle TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, platform)
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS user_badge_prefs (
      user_id TEXT NOT NULL,
      badge_id TEXT NOT NULL,
      PRIMARY KEY (user_id, badge_id)
    )
  `);

  // ── Account extras: sessions, 2FA, settings sync, feedback, bots ──
  // `sid` inside a JWT points at a user_sessions row; revoking the row
  // kills that device's token (see middleware/auth.js). Tokens issued
  // before sessions existed carry no sid and are invalidated in bulk by
  // users.tokens_invalid_before (see routes/account.js).
  try { db.run("ALTER TABLE users ADD COLUMN totp_secret TEXT"); } catch (e) {}
  try { db.run("ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0"); } catch (e) {}
  try { db.run("ALTER TABLE users ADD COLUMN tokens_invalid_before INTEGER"); } catch (e) {}

  db.run(`
    CREATE TABLE IF NOT EXISTS user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      user_agent TEXT,
      ip TEXT,
      created_at INTEGER NOT NULL,
      last_active INTEGER NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions (user_id)');

  db.run(`
    CREATE TABLE IF NOT EXISTS user_backup_codes (
      user_id TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      used_at INTEGER,
      PRIMARY KEY (user_id, code_hash)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS user_settings_sync (
      user_id TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS user_feedback (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      category TEXT NOT NULL,
      message TEXT NOT NULL,
      diagnostics TEXT,
      status TEXT NOT NULL DEFAULT 'new',
      created_at INTEGER NOT NULL
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_user_feedback_user ON user_feedback (user_id, created_at)');

  // ── Feedback & Issues (0.9.0) ────────────────────────────────────────
  // `reports` supersedes `user_feedback` (that table is kept, read-only, as
  // the source for migration 0.9.0-feedback-to-reports). Nothing here stores
  // message contents, keys or tokens: only what the reporter typed in the
  // report form (and, only if they ticked the box, a short diagnostics line).
  db.run(`
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      number INTEGER NOT NULL UNIQUE,         -- shown as NYX-<number>
      reporter_id TEXT NOT NULL,
      reporter_ref TEXT NOT NULL,             -- opaque, stable per reporter (HMAC), shown instead of identity
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL,                 -- BUG | FEATURE | GENERAL | SECURITY
      status TEXT NOT NULL DEFAULT 'OPEN',    -- OPEN | UNDER_REVIEW | PLANNED | IN_PROGRESS | RESOLVED | CLOSED | DECLINED
      priority TEXT NOT NULL DEFAULT 'NORMAL',-- LOW | NORMAL | HIGH | URGENT
      assignee_id TEXT,
      app_version TEXT,
      platform TEXT,
      diagnostics TEXT,                       -- only when the reporter opted in
      linked_url TEXT,                        -- https link to an issue / pull request
      linked_kind TEXT,                       -- ISSUE | PULL_REQUEST | LINK
      version INTEGER NOT NULL DEFAULT 1,     -- bumped on every staff change (optimistic concurrency)
      legacy_feedback_id TEXT UNIQUE,         -- set for rows migrated from user_feedback
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      resolved_at INTEGER
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_reports_status ON reports (status)');
  db.run('CREATE INDEX IF NOT EXISTS idx_reports_category ON reports (category, status)');
  db.run('CREATE INDEX IF NOT EXISTS idx_reports_assignee ON reports (assignee_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_reports_created ON reports (created_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_reports_updated ON reports (updated_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_reports_reporter ON reports (reporter_id, created_at)');

  // History + internal notes in one append-only table. type NOTE rows are
  // internal discussion; they are only ever read by the staff endpoints.
  db.run(`
    CREATE TABLE IF NOT EXISTS report_events (
      id TEXT PRIMARY KEY,
      report_id TEXT NOT NULL,
      actor_id TEXT,                          -- NULL = system / the reporter's own submission
      type TEXT NOT NULL,                     -- CREATED | STATUS | PRIORITY | ASSIGNEE | NOTE | DUPLICATE | RELATED | LINK | ATTACHMENT
      from_value TEXT,
      to_value TEXT,
      body TEXT,                              -- NOTE text
      created_at INTEGER NOT NULL
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_report_events_report ON report_events (report_id, created_at)');

  db.run(`
    CREATE TABLE IF NOT EXISTS report_attachments (
      id TEXT PRIMARY KEY,
      report_id TEXT NOT NULL,
      uploader_id TEXT NOT NULL,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL UNIQUE,       -- random name inside <data>/report-attachments (never under /uploads)
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_report_attachments_report ON report_attachments (report_id)');

  db.run(`
    CREATE TABLE IF NOT EXISTS report_relations (
      report_id TEXT NOT NULL,
      related_id TEXT NOT NULL,
      kind TEXT NOT NULL,                     -- DUPLICATE (report_id is a duplicate of related_id) | RELATED
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (report_id, related_id)
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_report_relations_related ON report_relations (related_id)');

  // Explicit, admin-granted staff permissions on top of the role
  // (SECURITY_REPORTS, REPORTER_IDENTITY). Never client-controlled.
  db.run(`
    CREATE TABLE IF NOT EXISTS staff_permissions (
      user_id TEXT NOT NULL,
      permission TEXT NOT NULL,
      granted_by TEXT NOT NULL,
      granted_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, permission)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS user_bots (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      token_hash TEXT NOT NULL,
      token_hint TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_user_bots_owner ON user_bots (owner_id)');

  // NOTE: this used to unconditionally seed a hardcoded 'nyxie-default'
  // server (owner_id 'system', a user that doesn't exist) and silently
  // enroll every newly-registered user into it (see the removed block in
  // routes/auth.js's /register handler). That produced an unexplained
  // server nobody actually created and nobody could actually own/manage
  // (no real user ever matches owner_id 'system', so the owner crown,
  // MANAGE_SERVER, and delete never worked for it either). Servers are
  // now only ever created by a real, authenticated user via
  // POST /api/servers, so there is no default/seeded server for fresh
  // installs.
  //
  // Migration for installs that already have the old seeded server: keep
  // the data (don't destroy existing channels/messages/members) but make
  // it a normal, intentional, publicly-discoverable server instead of a
  // mystery one, so it still shows up (opt-in, via Discover) rather than
  // being force-injected into every account.
  try { db.run("UPDATE servers SET is_discoverable = 1 WHERE id = 'nyxie-default'"); } catch (e) {}

  // ── 0.2.0: server settings (categories, overrides, timeouts, audit) ──
  // role colour (#RRGGBB or NULL for the default colour)
  try { db.run("ALTER TABLE server_roles ADD COLUMN color TEXT"); } catch (e) {}
  // timeout_until: epoch ms. While it is in the future the member cannot
  // send messages (enforced in services/permissions.js canSendToRoom and
  // the WebSocket typing signal). Expiry is implicit — no job needed.
  try { db.run("ALTER TABLE server_members ADD COLUMN timeout_until INTEGER"); } catch (e) {}
  // category_id: which server_categories row a channel is filed under.
  try { db.run("ALTER TABLE rooms ADD COLUMN category_id TEXT"); } catch (e) {}

  db.run(`
    CREATE TABLE IF NOT EXISTS server_categories (
      id TEXT PRIMARY KEY,
      server_id TEXT NOT NULL,
      name TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_server_categories_server ON server_categories (server_id)');

  // Per-channel, per-role permission overrides. `allow` / `deny` are
  // bitmasks over the channel-overridable permissions only.
  db.run(`
    CREATE TABLE IF NOT EXISTS channel_permission_overrides (
      channel_id TEXT NOT NULL,
      role_id TEXT NOT NULL,
      allow INTEGER NOT NULL DEFAULT 0,
      deny INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (channel_id, role_id)
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_channel_overrides_role ON channel_permission_overrides (role_id)');

  // Append-only administrative history. Rows are only ever INSERTed by
  // services/audit.js; no route updates or deletes them (except when the
  // whole server is deleted).
  db.run(`
    CREATE TABLE IF NOT EXISTS server_audit_log (
      id TEXT PRIMARY KEY,
      server_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT,
      target_id TEXT,
      target_name TEXT,
      reason TEXT,
      details TEXT,
      created_at INTEGER NOT NULL
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_audit_server_time ON server_audit_log (server_id, created_at DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_audit_server_action ON server_audit_log (server_id, action)');

  db.run(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    )
  `);
  require('./migrations').runMigrations(db, { all, get, run, transaction }, USER_DB_PATH);

  persist();
  setInterval(persist, 5000);
  return db;
}

function all(db, sql, params = []) {
  try {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    return rows;
  } catch (e) {
    console.error('userDb query failed:', sql, e.message);
    return [];
  }
}

function get(db, sql, params = []) {
  const rows = all(db, sql, params);
  return rows[0] || null;
}

// Tracks whether we're inside a BEGIN/COMMIT block so `run()` below can
// skip persisting mid-transaction. This matters because sql.js's
// `Database.export()` — which persist() calls — quietly invalidates any
// in-progress transaction (calling it between BEGIN and COMMIT makes the
// subsequent COMMIT fail with "cannot commit - no transaction is
// active"). walletService.js's writeTransaction() relies on
// BEGIN/COMMIT for atomicity (see its header comment), so persisting on
// every single statement — as this function used to do unconditionally
// — silently broke every multi-statement transaction, including the
// double-spend protection in transfer(). Persisting once, after COMMIT/
// ROLLBACK, preserves that guarantee while still writing to disk after
// every statement outside of a transaction, same as before.
let inTransaction = false;

function run(db, sql, params = []) {
  const kind = sql.trim().slice(0, 12).toUpperCase();
  db.run(sql, params);
  if (kind.startsWith('BEGIN')) {
    inTransaction = true;
    return;
  }
  if (kind.startsWith('COMMIT') || kind.startsWith('ROLLBACK')) {
    inTransaction = false;
    persist();
    return;
  }
  if (!inTransaction) persist();
}

function flush() {
  if (db) persist();
}

// Runs `fn` between BEGIN and COMMIT; any throw rolls everything back and
// is re-thrown. `fn` MUST be synchronous: sql.js is a single in-process
// connection, so a synchronous block cannot interleave with another
// request, which is what makes check-then-mutate sequences race-free.
// Nested calls join the outer transaction.
function transaction(db, fn) {
  if (inTransaction) return fn();
  run(db, 'BEGIN');
  try {
    const result = fn();
    run(db, 'COMMIT');
    return result;
  } catch (err) {
    try { run(db, 'ROLLBACK'); } catch (_) { inTransaction = false; }
    throw err;
  }
}

module.exports = { getUserDb, all, get, run, flush, transaction };
