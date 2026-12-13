# In-place profile editor + persistent encrypted caching

## Files changed
Modified: public/index.html, public/js/dashboard.js, public/js/cropper.js, public/js/state.js,
server/server.js, server/database/userDb.js, server/routes/users.js, server/routes/auth.js,
server/routes/badges.js, server/services/badges.js
New: public/js/profileEditor.js, public/css/profileEditor.css, public/js/cache.js, public/sw.js,
server/services/profileExtras.js, server/services/assetManifest.js
New tests: tests/profile-editor-api.test.js, profile-editor-ui.test.js, cache-encryption.test.js,
cache-integration.test.js, service-worker.test.js
(tests need the dev dependency `fake-indexeddb`: npm i -D fake-indexeddb)

## Profile editor
Edit Profile turns #profile-popout itself into the editor (the old modal is untouched but no longer opened).
Name, username, pronouns, custom status and bio edit in place; avatar, banner, decoration, effect, frame,
badges and connections open a small picker beside the card. Every change repaints the card immediately.
Nothing is sent until Save Changes; Cancel discards the draft. Save uses the existing PATCH /api/users/me and
the existing avatar/banner upload endpoints (the cropper hands its result back instead of uploading, so Cancel
really discards it). Decoration ownership is still enforced by the server; unowned items can be bought in the
picker through the existing shop purchase endpoint.
New backend (did not exist before): custom_status, linked accounts (user_connections; typed in by the user,
NOT verified, links built server-side from fixed templates), and owner badge visibility (user_badge_prefs;
ownership stays admin-controlled, GET /api/badges/me).

## Caching
Static assets: sw.js (served by GET /sw.js with a content-hash build id and precache list embedded). New build
-> new worker bytes -> new cache name, old one deleted; install is atomic. Shell served from cache and refreshed
in the background; API, uploads and non-GET are never touched. Avatars/banners and public CDN/font files get
runtime caches. The page reloads onto a new build when the tab is hidden.
Private data: cache.js, IndexedDB, AES-GCM. Only the friends list and the server rail (no permissions, no
presence) are cached; allow-listed names only; secret-looking fields stripped. One non-extractable CryptoKey
per account, stored as a CryptoKey object; records bound to account+name via AAD. Logout deletes the account's
records and key; switching accounts purges the other account. No passwords, JWTs, keys, seed phrases or
messages are ever cached.

## Limitations
- Encryption protects data at rest and isolates accounts; it cannot protect against script running in the
  same origin (e.g. an XSS bug), which could ask the browser to decrypt.
- Service worker logic is tested against a mock worker environment, not a real browser. Registration, update
  timing and true offline behaviour need a manual check in Chrome/Firefox over HTTPS or localhost.
- Linked accounts are unverified (no OAuth). Avatar removal is not offered (no endpoint exists).
- Messages, DM list and shop data are deliberately not cached. The old edit-profile modal still exists in the DOM.
- 4 tests fail exactly as before my changes (long-messages timeout, release-metadata needs package.json,
  two DM/sidebar tests); they are unrelated to this work.

## Follow-up fixes (applied on top of your edited version)
Your edits (expanded editor with category navigation; E2EE recipient-key hydration in dashboard.js) were kept as-is.
- Save/Cancel could be pushed off-screen on short windows: a fixed min-height overrode the viewport-fit height.
- Avatar/banner picker stayed open on top of the cropper dialog; it now closes before the cropper opens.
- Pickers were positioned beside the whole card (which, in the centred wide layout, put them over the card or
  the navigation); they now open beside the clicked item and always stay fully on screen.
- Navigation buttons showed the card's hover pencil and dashed outline; removed.
- Tests: 4 new (navigation, cropper/picker, placement, CSS guards); the logout-cache test no longer races page boot.
Note: the expanded layout has a category sidebar, which your original brief said you did not want. It was kept
because it looks deliberate; reverting to the compact in-place card means deleting the added CSS blocks and the
nav block in buildChrome().

## Encryption error when messaging someone without a key
"Encryption failed: Encryption key unavailable for <name>" appears when the recipient has no public key on the
server (they have never logged in on a client that uploads one). Reproduced against a real server: sending to a
user with a key works; to a user without one it fails. This is inherent to end-to-end encryption (nothing can be
encrypted for a key that does not exist) and is not caused by the caching or profile-editor changes.
Changed: the message now says "<name> hasn't set up encryption yet. They need to log in once on an up-to-date
Nyxie before you can message them", and a failed key lookup (network/server error) is reported separately as
"Couldn't check <name>'s encryption key. Check your connection and try again". Nothing is sent and the typed
text is kept. New tests: tests/dm-no-key.test.js (3).
