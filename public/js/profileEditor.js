// profileEditor.js — in-place (WYSIWYG) editing of your own profile popout.
//
// "Edit Profile" does not open a form: it turns the profile card you are
// looking at (#profile-popout) into the editor. Each part of the card —
// banner, avatar, name, username, pronouns, custom status, badges, bio,
// linked accounts, decoration / effect / frame — becomes clickable. Text
// fields edit in place; the rest open a small picker next to the card. Every
// change repaints the card immediately; nothing is sent to the server until
// "Save Changes", and "Cancel" throws the draft away.
//
// This file owns the draft and the interaction only. It does not duplicate
// any rendering or saving logic that already exists:
//   • text/cosmetic fields are saved with the same PATCH /api/users/me the
//     settings page uses (ownership of decorations is enforced there);
//   • avatar/banner images go through the existing POST /api/users/avatar and
//     /banner (and DELETE /banner) endpoints, via the existing cropper, which
//     hands the cropped image back here instead of uploading it right away so
//     that Cancel really discards it;
//   • the card is painted by the dashboard's own functions (window.NyxProfileHooks).
//
// Only #profile-popout (your own card) is ever editable.

(function () {
  'use strict';

  // Limits mirror what routes/users.js enforces (the server stays the authority).
  const LIMITS = { display_name: 64, pronouns: 40, custom_status: 128, bio: 500 };
  const USERNAME_RE = /^[a-zA-Z0-9_-]{3,30}$/;
  const MAX_CONNECTIONS = 6;
  const BANNER_SWATCHES = ['#fd6671', '#e85a64', '#f59e0b', '#3ba55c', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899', '#2b2b2b', '#000000'];

  // Display + input checking only; routes/users.js (services/profileExtras.js)
  // validates again and builds every link itself.
  const PLATFORMS = {
    github:    { label: 'GitHub',    re: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, ph: 'username' },
    x:         { label: 'X',         re: /^[A-Za-z0-9_]{1,15}$/,                ph: 'username' },
    youtube:   { label: 'YouTube',   re: /^[A-Za-z0-9._-]{3,30}$/,              ph: 'channel handle' },
    twitch:    { label: 'Twitch',    re: /^[A-Za-z0-9_]{4,25}$/,                ph: 'username' },
    steam:     { label: 'Steam',     re: /^[A-Za-z0-9_-]{2,32}$/,               ph: 'custom URL id' },
    reddit:    { label: 'Reddit',    re: /^[A-Za-z0-9_-]{3,20}$/,               ph: 'username' },
    instagram: { label: 'Instagram', re: /^[A-Za-z0-9._]{1,30}$/,               ph: 'username' },
    website:   { label: 'Website',   re: null,                                  ph: 'https://example.com' },
  };

  // Text fields edited in place, keyed by data-pe value.
  const INLINE = {
    name:     { id: 'pp-name',          field: 'display_name',  label: 'Display name',  ph: 'Display name',         multiline: false },
    username: { id: 'pp-tag',           field: 'username',      label: 'Username',      ph: 'username',             multiline: false },
    pronouns: { id: 'pp-pronouns',      field: 'pronouns',      label: 'Pronouns',      ph: 'e.g. she/her',         multiline: false },
    status:   { id: 'pp-custom-status', field: 'custom_status', label: 'Custom status', ph: 'What is on your mind?', multiline: false },
    bio:      { id: 'pp-bio',           field: 'bio',           label: 'Bio',           ph: 'Tell something about yourself…', multiline: true },
  };
  // Parts of the card that get a data-pe hook (value → element id / selector).
  const TARGETS = {
    banner: '#pp-banner', avatar: '.pp-avatar-wrap', name: '#pp-name', username: '#pp-tag',
    pronouns: '#pp-pronouns', status: '#pp-custom-status', badges: '#pp-badges',
    bio: '#pp-bio', connections: '#pp-connections',
  };
  const PLACEHOLDERS = {
    name: 'Display name', username: 'username', pronouns: 'Add pronouns', status: 'Set a custom status',
    bio: 'Add a bio', connections: 'Add connected accounts',
  };
  const LABELS = {
    banner: 'Edit banner', avatar: 'Edit avatar', name: 'Edit display name', username: 'Edit username',
    pronouns: 'Edit pronouns', status: 'Edit custom status', badges: 'Manage badges', bio: 'Edit bio',
    connections: 'Manage connected accounts',
  };

  let active = false;
  let saving = false;
  let base = null;            // what is saved
  let draft = null;           // what the card currently shows
  let pending = { avatar: null, banner: null }; // staged images {blob, url, name}
  let pop = null;             // open picker { el, key, target }
  let inline = null;          // open inline editor { key, el, input, start }
  let shop = null;            // GET /api/shop
  let badgeState = null;      // GET /api/badges/me → { owned, hidden }
  let buying = null;          // shop item awaiting purchase confirmation
  let buyBusy = false;
  let buyError = '';
  let connError = '';
  let connDraft = { platform: '', handle: '' };
  let docHandlersBound = false;

  const $ = (id) => document.getElementById(id);
  const popout = () => $('profile-popout');
  const hooks = () => window.NyxProfileHooks || {};
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const esc = (s) => (typeof escapeHtml === 'function' ? escapeHtml(String(s == null ? '' : s)) : String(s));
  const notify = (m) => { if (typeof toast === 'function') toast(m); };

  // ── Snapshot / draft ────────────────────────────────────────────────
  function effectItemId() {
    const it = shop && Array.isArray(shop.items) && shop.items.find(i => i.type === 'profile_effect');
    return it ? it.id : 'sparkle-ring';
  }
  function snapshot() {
    const u = currentUser;
    return {
      username: u.username || '',
      display_name: u.display_name || '',
      pronouns: u.pronouns || '',
      custom_status: u.custom_status || '',
      bio: u.bio || '',
      banner_color: u.banner_color || '',
      avatar_decoration: u.avatar_decoration || 'none',
      card_decoration: u.card_decoration || 'none',
      effect: u.profile_effect ? effectItemId() : 'none',
      connections: (u._connections || []).map(c => ({ platform: c.platform, handle: c.handle })),
      hidden_badges: [],
      banner: { mode: 'keep', color: u.banner_color || '' }, // mode: keep | color | upload | remove
    };
  }
  function sortedJson(a) { return JSON.stringify([...a].sort()); }
  function isDirty() {
    if (!active || !base || !draft) return false;
    for (const f of ['username', 'display_name', 'pronouns', 'custom_status', 'bio', 'avatar_decoration', 'card_decoration', 'effect']) {
      if ((draft[f] || '') !== (base[f] || '')) return true;
    }
    if (JSON.stringify(draft.connections) !== JSON.stringify(base.connections)) return true;
    if (sortedJson(draft.hidden_badges) !== sortedJson(base.hidden_badges)) return true;
    if (pending.avatar) return true;
    if (draft.banner.mode !== 'keep') return true;
    return false;
  }

  // ── Start / stop ────────────────────────────────────────────────────
  async function start() {
    if (active || typeof currentUser === 'undefined' || !currentUser) return;
    const pp = popout();
    if (!pp || pp.style.display !== 'block') return;
    const btn = $('pp-edit-profile-btn');
    if (btn) btn.disabled = true;
    try {
      // Fresh copies of everything the card can show but currentUser does
      // not carry (linked accounts, custom status), plus the shop and badge
      // state the pickers need. Failures are tolerated: the pickers then
      // show what they could not load instead of blocking the editor.
      const [me, shopRes, badgeRes] = await Promise.all([
        api('GET', `/users/${currentUser.id}`),
        api('GET', '/shop'),
        api('GET', '/badges/me'),
        (typeof Badges !== 'undefined' && Badges.loadDefinitions ? Badges.loadDefinitions() : null),
      ]);
      if (me && me.user) {
        currentUser.custom_status = me.user.custom_status || null;
        currentUser._connections = me.user.connections || [];
      }
      shop = shopRes && Array.isArray(shopRes.items) ? shopRes : null;
      badgeState = badgeRes && Array.isArray(badgeRes.owned) ? badgeRes : null;
    } finally {
      if (btn) btn.disabled = false;
    }
    if (pp.style.display !== 'block') return; // closed while loading
    base = snapshot();
    if (badgeState) base.hidden_badges = badgeState.hidden.slice();
    draft = clone(base);
    pending = { avatar: null, banner: null };
    active = true;
    saving = false;
    pp.classList.add('pp-editing');
    const sub = $('pp-status-submenu');
    if (sub) sub.style.display = 'none';
    buildChrome(pp);
    bindDocHandlers();
    render();
  }

  // Leaves edit mode and repaints the card from the saved profile.
  function teardown(repaint) {
    const pp = popout();
    closePopover();
    inline = null;
    active = false;
    saving = false;
    for (const key of ['avatar', 'banner']) { if (pending[key]) URL.revokeObjectURL(pending[key].url); }
    pending = { avatar: null, banner: null };
    base = null; draft = null; buying = null;
    if (pp) {
      pp.classList.remove('pp-editing');
      const bar = $('pe-bar'); if (bar) bar.remove();
      const pills = $('pe-pills'); if (pills) pills.remove();
      const nav = $('pe-editor-nav'); if (nav) nav.remove();
      for (const sel of Object.values(TARGETS)) {
        const el = pp.querySelector(sel);
        if (!el) continue;
        ['data-pe', 'data-placeholder', 'tabindex', 'role', 'aria-label', 'title'].forEach(a => el.removeAttribute(a));
        el.classList.remove('pe-empty', 'pe-inline-open', 'pe-hover');
      }
      if (repaint && hooks().fillProfilePopout && pp.style.display === 'block') hooks().fillProfilePopout(pp);
    }
    if (repaint && hooks().refreshBadges) hooks().refreshBadges();
  }
  function stop() { if (active) teardown(false); }
  function cancel() {
    if (saving) return;
    teardown(true);
  }

  // ── Card chrome: editable hooks, pills, Save/Cancel bar ─────────────
  function buildChrome(pp) {
    // A compact editor navigation, similar to Discord's profile editor:
    // users can choose a field from the editor controls or click it directly
    // in the live profile preview. All colours remain inherited from Nyxie's theme.
    if (!$('pe-editor-nav')) {
      const nav = document.createElement('div');
      nav.id = 'pe-editor-nav';
      nav.className = 'pe-editor-nav';
      nav.setAttribute('role', 'toolbar');
      nav.setAttribute('aria-label', 'Profile editor sections');
      nav.innerHTML = [
        ['name', 'Display'], ['avatar', 'Avatar'], ['banner', 'Banner'],
        ['pronouns', 'Pronouns'], ['status', 'Status'], ['bio', 'About me'],
        ['connections', 'Connections'], ['badges', 'Badges']
      ].map(([key, label]) => `<button type="button" class="pe-nav-item" data-pe="${key}">${label}</button>`).join('');
      const first = pp.querySelector('#pp-banner') || pp.firstElementChild;
      pp.insertBefore(nav, first);
    }
    for (const [key, sel] of Object.entries(TARGETS)) {
      const el = pp.querySelector(sel);
      if (!el) continue;
      el.setAttribute('data-pe', key);
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
      el.setAttribute('aria-label', LABELS[key]);
      el.setAttribute('title', LABELS[key]);
      if (PLACEHOLDERS[key]) el.setAttribute('data-placeholder', PLACEHOLDERS[key]);
    }
    const banner = $('pp-banner');
    if (banner && !$('pe-pills')) {
      const pills = document.createElement('div');
      pills.id = 'pe-pills';
      pills.className = 'pe-pills';
      pills.innerHTML =
        '<button type="button" class="pe-pill" data-pe="decoration" aria-label="Manage avatar decorations">Decoration</button>' +
        '<button type="button" class="pe-pill" data-pe="effect" aria-label="Manage profile effects">Effect</button>' +
        '<button type="button" class="pe-pill" data-pe="frame" aria-label="Manage card decorations">Frame</button>';
      banner.appendChild(pills);
    }
    if (!$('pe-bar')) {
      const bar = document.createElement('div');
      bar.id = 'pe-bar';
      bar.className = 'pe-bar';
      bar.innerHTML =
        '<span class="pe-bar-msg" id="pe-bar-msg" role="status" aria-live="polite"></span>' +
        '<button type="button" class="pe-btn pe-btn-cancel" id="pe-cancel">Cancel</button>' +
        '<button type="button" class="pe-btn pe-btn-save" id="pe-save" disabled>Save Changes</button>';
      pp.appendChild(bar);
      // stopPropagation: the bar is removed while this click is still bubbling,
      // and the dashboard's outside-click handler must not mistake it for a
      // click outside the card (which would close the card on Cancel).
      $('pe-cancel').addEventListener('click', (e) => { e.stopPropagation(); cancel(); });
      $('pe-save').addEventListener('click', save);
    }
  }

  function bindDocHandlers() {
    if (docHandlersBound) return;
    docHandlersBound = true;
    document.addEventListener('click', onDocClick, true);
    document.addEventListener('keydown', onDocKey, true);
    window.addEventListener('resize', () => { if (pop) positionPopover(); });
  }

  function onDocClick(e) {
    if (!active) return;
    const pp = popout();
    // Clicks inside a picker are the picker's own business.
    if (pop && pop.el.contains(e.target)) return;
    if (inline && inline.el.contains(e.target)) return;
    const hit = pp && pp.contains(e.target) ? e.target.closest('[data-pe]') : null;
    if (hit && pp.contains(hit)) {
      e.preventDefault();
      e.stopPropagation();
      openEditor(hit.getAttribute('data-pe'), hit);
      return;
    }
    // Anything else closes an open picker (the card itself stays open).
    if (pop && !(pp && pp.contains(e.target))) closePopover();
    else if (pop && pp && pp.contains(e.target)) closePopover();
  }
  function onDocKey(e) {
    if (!active) return;
    const t = e.target;
    if ((e.key === 'Enter' || e.key === ' ') && t && t.getAttribute && t.getAttribute('data-pe') && popout().contains(t) && !t.classList.contains('pe-inline')) {
      e.preventDefault();
      e.stopPropagation();
      openEditor(t.getAttribute('data-pe'), t);
    }
  }

  function openEditor(key, target) {
    if (saving) return;
    commitInline();
    if (INLINE[key]) { closePopover(); return startInline(key); }
    if (pop && pop.key === key) { closePopover(); return; }
    openPopover(key, target);
  }

  // ── Inline text editing ─────────────────────────────────────────────
  function startInline(key) {
    const spec = INLINE[key];
    const el = $(spec.id);
    if (!el || inline) return;
    const input = document.createElement(spec.multiline ? 'textarea' : 'input');
    if (!spec.multiline) input.type = 'text';
    else input.rows = 4;
    input.className = 'pe-inline';
    input.maxLength = LIMITS[spec.field] || 64;
    if (spec.field === 'username') input.maxLength = 30;
    input.placeholder = spec.ph;
    input.value = draft[spec.field] || '';
    input.setAttribute('aria-label', spec.label);
    input.spellcheck = false;
    const start = draft[spec.field] || '';
    el.classList.add('pe-inline-open');
    el.classList.remove('pe-empty');
    el.style.display = '';
    el.textContent = '';
    el.appendChild(input);
    const limit = input.maxLength;
    let counter = null;
    if (spec.field === 'bio' || spec.field === 'custom_status') {
      counter = document.createElement('span');
      counter.className = 'pe-count';
      el.appendChild(counter);
      const upd = () => { counter.textContent = `${input.value.length}/${limit}`; };
      input.addEventListener('input', upd); upd();
    }
    inline = { key, el, input, start };
    input.addEventListener('input', () => { draft[spec.field] = input.value; updateBar(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); draft[spec.field] = start; closeInline(); render(); return; }
      if (e.key === 'Enter' && (!spec.multiline || e.ctrlKey || e.metaKey)) { e.preventDefault(); commitInline(); }
    });
    input.addEventListener('blur', () => { setTimeout(commitInline, 0); });
    input.focus();
    if (!spec.multiline) input.select();
    updateBar();
  }
  function closeInline() {
    if (!inline) return;
    const { el } = inline;
    el.classList.remove('pe-inline-open');
    inline = null;
    el.textContent = '';
  }
  function commitInline() {
    if (!inline) return;
    const { key, input } = inline;
    const spec = INLINE[key];
    let value = input.value;
    if (spec.field === 'username') {
      value = value.trim().replace(/^@/, '');
      if (!USERNAME_RE.test(value)) {
        notify('Username must be 3-30 characters (letters, numbers, _ or -)');
        value = inline.start;
      }
    } else if (spec.multiline) {
      value = value.replace(/\s+$/, '');
    } else {
      value = value.replace(/\s+/g, ' ').trim();
    }
    draft[spec.field] = value;
    closeInline();
    render();
  }

  // ── Rendering the draft onto the card ───────────────────────────────
  function bannerCss(mode, color) {
    const u = currentUser;
    const hk = hooks();
    const fallback = `linear-gradient(135deg, ${hk.hashColor ? hk.hashColor(draft ? draft.username : u.username) : 'var(--accent)'}, #fd6671)`;
    if (mode === 'upload' && pending.banner) return `url("${pending.banner.url}") center/cover no-repeat`;
    if (mode === 'color' && color) return color;
    if (mode === 'remove') return fallback;
    if (u.banner) return `url("${versionedMediaUrl(u.banner)}") center/cover no-repeat`;
    if (u.banner_color) return u.banner_color;
    return fallback;
  }

  function setField(sel, key, text, hideWhenEmpty) {
    const el = $(sel);
    if (!el) return;
    if (inline && inline.el === el) return; // being typed into right now
    el.textContent = text;
    // In edit mode empty fields stay visible as a placeholder so they can be clicked.
    el.style.display = '';
    el.classList.toggle('pe-empty', !text);
    if (!text && !PLACEHOLDERS[key]) el.style.display = hideWhenEmpty ? 'none' : '';
  }

  function render() {
    const pp = popout();
    if (!active || !pp) return;
    const hk = hooks();
    const name = draft.display_name.trim() || draft.username;
    setField('pp-name', 'name', name);
    const tag = $('pp-tag');
    if (tag && !(inline && inline.el === tag)) { tag.textContent = draft.username ? '@' + draft.username : ''; tag.classList.toggle('pe-empty', !draft.username); }
    setField('pp-pronouns', 'pronouns', draft.pronouns);
    setField('pp-custom-status', 'status', draft.custom_status);
    setField('pp-bio', 'bio', draft.bio);

    const banner = $('pp-banner');
    if (banner) {
      banner.style.background = bannerCss(draft.banner.mode, draft.banner.color);
      banner.classList.toggle('has-custom-banner', draft.banner.mode !== 'remove' && !!(draft.banner.mode !== 'keep' || currentUser.banner || currentUser.banner_color));
    }
    if (pending.avatar) {
      const av = $('pp-avatar-letter');
      if (av) { av.innerHTML = `<img src="${pending.avatar.url}" style="width:100%;height:100%;object-fit:cover;" alt="" />`; av.style.background = 'none'; }
    }
    if (hk.applyAvatarDecoration) hk.applyAvatarDecoration($('pp-avatar-decoration'), draft.avatar_decoration);
    if (hk.applyProfileEffect) hk.applyProfileEffect(pp, draft.effect !== 'none');
    if (hk.applyCardDecoration) hk.applyCardDecoration(pp, draft.card_decoration);
    renderBadgesPreview();
    renderConnectionsPreview();
    updateBar();
    if (pop) refreshPopover();
  }

  function renderBadgesPreview() {
    const el = $('pp-badges');
    if (!el) return;
    // Detach from the live badge slot so a background refresh cannot repaint
    // over the preview; fillProfilePopout re-attaches it when editing ends.
    el.removeAttribute('data-badge-user');
    el.classList.remove('nyx-badges');
    const owned = badgeState ? badgeState.owned : [];
    if (!owned.length) { el.style.display = 'none'; el.innerHTML = ''; return; }
    const defs = new Map(((typeof Badges !== 'undefined' && Badges.definitions && Badges.definitions()) || []).map(d => [d.id, d]));
    el.innerHTML = owned.map(id => {
      const html = defs.has(id) ? Badges.chip(defs.get(id), { size: 'md' }) : '';
      if (!html) return '';
      return draft.hidden_badges.includes(id) ? `<span class="pe-badge-off">${html}</span>` : html;
    }).join('');
    el.style.display = 'flex';
  }

  function renderConnectionsPreview() {
    const el = $('pp-connections');
    if (!el) return;
    el.innerHTML = draft.connections.map(c => {
      const def = PLATFORMS[c.platform];
      if (!def) return '';
      const handle = c.platform === 'website' ? String(c.handle).replace(/^https:\/\//, '').replace(/\/$/, '') : c.handle;
      return `<span class="pp-conn"><span class="pp-conn-label">${esc(def.label)}</span><span class="pp-conn-handle">${esc(handle)}</span></span>`;
    }).join('');
    el.style.display = 'flex';
    el.classList.toggle('pe-empty', draft.connections.length === 0);
  }

  function updateBar() {
    const save = $('pe-save');
    const msg = $('pe-bar-msg');
    if (!save) return;
    const dirty = isDirty();
    save.disabled = !dirty || saving;
    save.textContent = saving ? 'Saving…' : 'Save Changes';
    const cancelBtn = $('pe-cancel'); if (cancelBtn) cancelBtn.disabled = saving;
    if (msg && !msg.dataset.flash) msg.textContent = dirty ? 'Unsaved changes' : '';
    const bar = $('pe-bar'); if (bar) bar.classList.toggle('pe-dirty', dirty);
  }
  function flashBar(text) {
    const msg = $('pe-bar-msg');
    if (!msg) return;
    msg.dataset.flash = '1';
    msg.textContent = text;
    const bar = $('pe-bar');
    if (bar) { bar.classList.remove('pe-shake'); void bar.offsetWidth; bar.classList.add('pe-shake'); }
    setTimeout(() => { delete msg.dataset.flash; updateBar(); }, 2200);
  }

  // ── Pickers (small contextual popovers) ─────────────────────────────
  function openPopover(key, target) {
    closePopover();
    const el = document.createElement('div');
    el.className = 'pe-pop';
    el.setAttribute('role', 'dialog');
    el.setAttribute('data-pe-pop', key);
    document.body.appendChild(el);
    pop = { el, key, target };
    buying = null; buyError = ''; connError = '';
    refreshPopover();
    positionPopover();
    const first = el.querySelector('button, input, select');
    if (first) first.focus({ preventScroll: true });
  }
  function closePopover() {
    if (!pop) return;
    pop.el.remove();
    pop = null;
    buying = null;
  }
  // Places the picker next to the thing that was clicked (not next to the
  // whole card): to its right, else its left, else below, else above — the
  // first spot where it fits on screen without covering the target. In the
  // wide editor the card is centred, so "beside the card" would land on top
  // of the card itself.
  function positionPopover() {
    if (!pop) return;
    const el = pop.el;
    if (window.innerWidth <= 600) { el.style.left = ''; el.style.top = ''; el.classList.add('pe-sheet'); return; }
    el.classList.remove('pe-sheet');
    const t = pop.target.getBoundingClientRect();
    const w = el.offsetWidth || 300;
    const h = el.offsetHeight || 200;
    const vw = window.innerWidth, vh = window.innerHeight, m = 12, gap = 10;
    const clampX = (x) => Math.max(m, Math.min(x, vw - w - m));
    const clampY = (y) => Math.max(m, Math.min(y, vh - h - m));
    const spots = [
      { fits: t.right + gap + w <= vw - m, left: t.right + gap, top: clampY(t.top - 8) },
      { fits: t.left - gap - w >= m,       left: t.left - gap - w, top: clampY(t.top - 8) },
      { fits: t.bottom + gap + h <= vh - m, left: clampX(t.left), top: t.bottom + gap },
      { fits: t.top - gap - h >= m,         left: clampX(t.left), top: t.top - gap - h },
    ];
    const spot = spots.find(s => s.fits) || { left: clampX(t.right + gap), top: clampY(t.top) };
    el.style.left = Math.round(spot.left) + 'px';
    el.style.top = Math.round(spot.top) + 'px';
  }
  function refreshPopover() {
    if (!pop) return;
    const builders = { avatar: popAvatar, banner: popBanner, decoration: popDecoration, effect: popEffect, frame: popFrame, badges: popBadges, connections: popConnections };
    const build = builders[pop.key];
    if (!build) return;
    const keepFocus = document.activeElement && pop.el.contains(document.activeElement) ? document.activeElement.getAttribute('data-keep') : null;
    pop.el.innerHTML = build();
    wirePopover();
    if (keepFocus) { const f = pop.el.querySelector(`[data-keep="${keepFocus}"]`); if (f) f.focus(); }
    positionPopover();
  }

  const popHead = (title, hint) => `<div class="pe-pop-head"><span class="pe-pop-title">${esc(title)}</span><button type="button" class="pe-pop-x" data-act="close" aria-label="Close">×</button></div>${hint ? `<p class="pe-hint">${esc(hint)}</p>` : ''}`;

  function popAvatar() {
    return popHead('Avatar', 'JPG, PNG, GIF or WebP up to 5 MB.') +
      `<div class="pe-row"><button type="button" class="pe-btn pe-btn-primary" data-act="avatar-pick">Upload new avatar</button>` +
      (pending.avatar ? `<button type="button" class="pe-btn" data-act="avatar-undo">Undo</button>` : '') +
      `</div><input type="file" class="pe-file" data-file="avatar" accept="image/png,image/jpeg,image/gif,image/webp" hidden />`;
  }

  function popBanner() {
    const mode = draft.banner.mode;
    const hasBanner = mode === 'upload' || mode === 'color' || (mode === 'keep' && (currentUser.banner || currentUser.banner_color));
    const sw = BANNER_SWATCHES.map(c => `<button type="button" class="pe-swatch${mode === 'color' && draft.banner.color === c ? ' active' : ''}" style="background:${c}" data-act="banner-color" data-color="${c}" aria-label="Banner colour ${c}"></button>`).join('');
    return popHead('Banner', 'Images up to 10 MB. Animated GIF/WebP banners are kept animated.') +
      `<div class="pe-row"><button type="button" class="pe-btn pe-btn-primary" data-act="banner-pick">Upload image</button>` +
      (mode !== 'keep' ? `<button type="button" class="pe-btn" data-act="banner-undo">Undo</button>` : '') + `</div>` +
      `<div class="pe-label">Colour</div><div class="pe-swatches">${sw}<label class="pe-swatch pe-swatch-custom" title="Custom colour"><input type="color" data-act="banner-custom" value="${/^#[0-9a-fA-F]{6}$/.test(draft.banner.color) ? draft.banner.color : '#fd6671'}" aria-label="Custom banner colour" /></label></div>` +
      (hasBanner && mode !== 'remove' ? `<div class="pe-row"><button type="button" class="pe-btn pe-btn-danger" data-act="banner-remove">Remove banner</button></div>` : '') +
      `<input type="file" class="pe-file" data-file="banner" accept="image/png,image/jpeg,image/gif,image/webp" hidden />`;
  }

  // Shop-backed pickers (decoration / effect / frame) ------------------
  function previewHtml(type, id) {
    if (type === 'avatar_decoration') return `<span class="decoration-preview decoration-${esc(id)}"><span></span></span>`;
    if (type === 'profile_effect') return `<span class="effect-preview">${id === 'none' ? '' : '<span class="avatar-fx" aria-hidden="true"><span class="avatar-fx-ring"></span><i class="avatar-fx-spark s1"></i><i class="avatar-fx-spark s2"></i><i class="avatar-fx-spark s3"></i></span>'}</span>`;
    return `<span class="card-deco-preview" data-card-decoration="${esc(id)}"></span>`;
  }
  function currentFor(type) {
    return type === 'avatar_decoration' ? draft.avatar_decoration : type === 'profile_effect' ? draft.effect : draft.card_decoration;
  }
  function shopTiles(type) {
    if (!shop) return '<p class="pe-hint">The shop could not be loaded. Try again in a moment.</p>';
    const items = shop.items.filter(i => i.type === type);
    const cur = currentFor(type);
    const tile = (id, name, owned, item) => {
      const active = cur === id;
      if (owned) return `<button type="button" class="pe-tile${active ? ' active' : ''}" data-act="pick" data-type="${type}" data-id="${esc(id)}" aria-pressed="${active}" title="${esc(item ? item.description : 'None')}"><span class="pe-tile-name">${esc(name)}</span>${previewHtml(type, id)}<span class="pe-tile-state">${active ? 'Selected' : (item ? 'Owned' : '')}</span></button>`;
      const afford = shop.balance >= item.price;
      return `<div class="pe-tile locked" title="${esc(item.description)}"><span class="pe-tile-name">${esc(name)}</span>${previewHtml(type, id)}<button type="button" class="pe-buy${afford ? '' : ' cant'}" data-act="buy" data-id="${esc(id)}">${esc(String(item.priceDisplay).replace(/\.00$/, ''))} NX</button></div>`;
    };
    return `<div class="pe-grid">${tile('none', 'None', true, null)}${items.map(i => tile(i.id, i.name, i.owned, i)).join('')}</div>`;
  }
  function buyPanel() {
    if (!buying) return '';
    const afford = shop && shop.balance >= buying.price;
    return `<div class="pe-buy-panel"><div class="pe-buy-title">Buy “${esc(buying.name)}”?</div><div class="pe-hint">${esc(buying.description || '')}</div>` +
      `<div class="pe-buy-row"><span>Price</span><strong>${esc(buying.priceDisplay)} NX</strong></div><div class="pe-buy-row"><span>Your balance</span><strong>${esc(shop.balanceDisplay)} NX</strong></div>` +
      `<div class="pe-hint">Purchases are final, even if you cancel your other edits.</div>` +
      (buyError || !afford ? `<div class="pe-error">${esc(buyError || "You don't have enough NX for this.")}</div>` : '') +
      `<div class="pe-row"><button type="button" class="pe-btn" data-act="buy-cancel">Back</button><button type="button" class="pe-btn pe-btn-primary" data-act="buy-confirm" ${afford && !buyBusy ? '' : 'disabled'}>${buyBusy ? 'Buying…' : 'Buy'}</button></div></div>`;
  }
  const shopBody = (type) => (buying ? buyPanel() : shopTiles(type));
  const popDecoration = () => popHead('Avatar decoration', 'Only one of an avatar decoration or the Sparkle Ring can be worn at a time.') + shopBody('avatar_decoration');
  const popEffect = () => popHead('Profile effect') + shopBody('profile_effect');
  const popFrame = () => popHead('Card decoration') + shopBody('card_decoration');

  function popBadges() {
    if (!badgeState) return popHead('Badges') + '<p class="pe-hint">Your badges could not be loaded.</p>';
    if (!badgeState.owned.length) return popHead('Badges') + '<p class="pe-hint">You do not have any badges yet.</p>';
    const defs = new Map(((typeof Badges !== 'undefined' && Badges.definitions && Badges.definitions()) || []).map(d => [d.id, d]));
    const rows = badgeState.owned.map(id => {
      const d = defs.get(id);
      const shown = !draft.hidden_badges.includes(id);
      return `<label class="pe-badge-row"><span class="pe-badge-chip">${d ? Badges.chip(d, { size: 'md' }) : ''}</span><span class="pe-badge-name">${esc(d ? d.name : id)}</span><input type="checkbox" class="pe-switch" data-act="badge-toggle" data-id="${esc(id)}" ${shown ? 'checked' : ''} aria-label="Show ${esc(d ? d.name : id)} on your profile" /></label>`;
    }).join('');
    return popHead('Badges', 'Choose which badges appear on your profile. Badges are awarded by Nyxie; you can only show or hide them.') + `<div class="pe-badge-list">${rows}</div>`;
  }

  function popConnections() {
    const used = new Set(draft.connections.map(c => c.platform));
    const free = Object.keys(PLATFORMS).filter(p => !used.has(p));
    const list = draft.connections.map((c, i) => `<div class="pe-conn-row"><span class="pe-conn-name">${esc(PLATFORMS[c.platform] ? PLATFORMS[c.platform].label : c.platform)}</span><span class="pe-conn-handle">${esc(c.handle)}</span><button type="button" class="pe-x" data-act="conn-remove" data-i="${i}" aria-label="Remove ${esc(c.platform)}">×</button></div>`).join('') || '<p class="pe-hint">No accounts linked yet.</p>';
    const plat = connDraft.platform && free.includes(connDraft.platform) ? connDraft.platform : (free[0] || '');
    connDraft.platform = plat;
    const add = draft.connections.length >= MAX_CONNECTIONS
      ? `<p class="pe-hint">You can link up to ${MAX_CONNECTIONS} accounts.</p>`
      : (free.length ? `<div class="pe-conn-add"><select data-keep="conn-platform" data-act="conn-platform" aria-label="Platform">${free.map(p => `<option value="${p}"${p === plat ? ' selected' : ''}>${esc(PLATFORMS[p].label)}</option>`).join('')}</select><input type="text" data-keep="conn-handle" data-act="conn-handle" maxlength="200" placeholder="${esc(PLATFORMS[plat] ? PLATFORMS[plat].ph : '')}" value="${esc(connDraft.handle)}" aria-label="Username or address" autocomplete="off" /><button type="button" class="pe-btn pe-btn-primary" data-act="conn-add">Add</button></div>` : '');
    return popHead('Connected accounts', 'These are links you add yourself. Nyxie does not verify them with the other service.') + `<div class="pe-conn-list">${list}</div>${add}${connError ? `<div class="pe-error">${esc(connError)}</div>` : ''}`;
  }

  function wirePopover() {
    const el = pop.el;
    el.querySelectorAll('[data-act]').forEach(n => {
      const act = n.getAttribute('data-act');
      if (act === 'badge-toggle') n.addEventListener('change', onPopAction);
      else if (act === 'banner-custom') n.addEventListener('input', onPopAction);
      else if (act === 'conn-handle') {
        n.addEventListener('input', () => { connDraft.handle = n.value; });
        n.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); onPopAction.call(el.querySelector('[data-act="conn-add"]')); } });
      } else if (act === 'conn-platform') n.addEventListener('change', () => { connDraft.platform = n.value; connError = ''; refreshPopover(); });
      else n.addEventListener('click', onPopAction);
    });
    el.querySelectorAll('.pe-file').forEach(f => f.addEventListener('change', onFilePicked));
  }

  function onFilePicked(e) {
    const input = e.target;
    const file = input.files && input.files[0];
    const type = input.getAttribute('data-file');
    if (!file) return;
    const maxBytes = type === 'avatar' ? 5 * 1024 * 1024 : 10 * 1024 * 1024;
    if (!/^image\/(png|jpe?g|gif|webp)$/.test(file.type) && !/\.(png|jpe?g|gif|webp)$/i.test(file.name)) { notify('Unsupported file format. Use .jpg, .png, .gif or .webp.'); input.value = ''; return; }
    if (file.size > maxBytes) { notify(type === 'avatar' ? 'Avatar must be under 5MB' : 'Banner must be under 10MB'); input.value = ''; return; }
    input.value = '';
    // The cropper is a modal of its own (z-index below the pickers): close the
    // picker first or it would sit on top of the cropper dialog.
    closePopover();
    if (type === 'avatar') window.openAvatarCropper(file, { onCropped: stageImage });
    else window.openBannerCropper(file, { onCropped: stageImage });
  }

  // The cropper hands the finished image here instead of uploading it.
  function stageImage(blob, type) {
    if (!active) return;
    const key = type === 'avatar' ? 'avatar' : 'banner';
    if (pending[key]) URL.revokeObjectURL(pending[key].url);
    const ext = (blob.type === 'image/jpeg') ? 'jpg' : (blob.type === 'image/gif' ? 'gif' : (blob.type === 'image/webp' ? 'webp' : 'png'));
    const name = blob.name || `cropped_${key}_${Date.now()}.${ext}`;
    pending[key] = { blob, url: URL.createObjectURL(blob), name };
    if (key === 'banner') draft.banner = { mode: 'upload', color: '' };
    render();
  }

  function onPopAction(e) {
    const n = e.currentTarget || e.target;
    const act = n.getAttribute('data-act');
    switch (act) {
      case 'close': closePopover(); return;
      case 'avatar-pick': pop.el.querySelector('[data-file="avatar"]').click(); return;
      case 'avatar-undo':
        if (pending.avatar) { URL.revokeObjectURL(pending.avatar.url); pending.avatar = null; }
        { const pp = popout(); const hk = hooks(); if (hk.updateAvatarUI) hk.updateAvatarUI(currentUser.avatar); const av = $('pp-avatar-letter'); if (av && !currentUser.avatar) av.style.background = hk.hashColor ? hk.hashColor(currentUser.display_name || currentUser.username) : ''; if (pp) void pp.offsetWidth; }
        render(); return;
      case 'banner-pick': pop.el.querySelector('[data-file="banner"]').click(); return;
      case 'banner-color':
      case 'banner-custom': {
        const color = n.getAttribute('data-color') || n.value;
        if (pending.banner) { URL.revokeObjectURL(pending.banner.url); pending.banner = null; }
        draft.banner = { mode: 'color', color };
        render(); return;
      }
      case 'banner-remove':
        if (pending.banner) { URL.revokeObjectURL(pending.banner.url); pending.banner = null; }
        draft.banner = { mode: 'remove', color: '' };
        render(); return;
      case 'banner-undo':
        if (pending.banner) { URL.revokeObjectURL(pending.banner.url); pending.banner = null; }
        draft.banner = { mode: 'keep', color: base.banner_color };
        render(); return;
      case 'pick': {
        const type = n.getAttribute('data-type');
        const id = n.getAttribute('data-id');
        if (type === 'avatar_decoration') { draft.avatar_decoration = id; draft.effect = 'none'; }
        else if (type === 'profile_effect') { draft.effect = id; if (id !== 'none') draft.avatar_decoration = 'none'; }
        else draft.card_decoration = id;
        render(); return;
      }
      case 'buy': {
        const item = shop && shop.items.find(i => i.id === n.getAttribute('data-id'));
        if (!item) return;
        buying = item; buyError = ''; buyBusy = false;
        refreshPopover(); return;
      }
      case 'buy-cancel': buying = null; buyError = ''; refreshPopover(); return;
      case 'buy-confirm': confirmBuy(); return;
      case 'badge-toggle': {
        const id = n.getAttribute('data-id');
        const hidden = new Set(draft.hidden_badges);
        if (n.checked) hidden.delete(id); else hidden.add(id);
        draft.hidden_badges = [...hidden];
        render(); return;
      }
      case 'conn-remove': {
        draft.connections.splice(parseInt(n.getAttribute('data-i'), 10), 1);
        connError = '';
        render(); return;
      }
      case 'conn-add': addConnection(); return;
      default:
    }
  }

  // Same endpoint and rules as the settings-page shop: the server re-derives
  // price, balance and ownership; this only sends the item id.
  async function confirmBuy() {
    if (buyBusy || !buying) return;
    const item = buying;
    buyBusy = true; buyError = '';
    refreshPopover();
    const res = await api('POST', `/shop/items/${encodeURIComponent(item.id)}/purchase`);
    buyBusy = false;
    if (!res || res.error || !res.shop) {
      buyError = (res && res.error) || 'Purchase failed. Please try again.';
      refreshPopover();
      return;
    }
    shop = res.shop;
    buying = null;
    // Wear what was just bought so the card shows it right away.
    if (item.type === 'avatar_decoration') { draft.avatar_decoration = item.id; draft.effect = 'none'; }
    else if (item.type === 'profile_effect') { draft.effect = item.id; draft.avatar_decoration = 'none'; }
    else draft.card_decoration = item.id;
    render();
  }

  function addConnection() {
    const platform = connDraft.platform;
    let handle = String(connDraft.handle || '').trim();
    const def = PLATFORMS[platform];
    connError = '';
    if (!def) return;
    if (draft.connections.length >= MAX_CONNECTIONS) { connError = `You can link up to ${MAX_CONNECTIONS} accounts.`; refreshPopover(); return; }
    if (platform === 'website') {
      let u;
      try { u = new URL(handle); } catch (_) { u = null; }
      if (!u || u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.')) { connError = 'Website must be a valid https:// address.'; refreshPopover(); return; }
      handle = u.href;
      if (handle.length > 200) { connError = 'Website address too long (max 200 chars).'; refreshPopover(); return; }
    } else {
      handle = handle.replace(/^@/, '');
      if (!def.re.test(handle)) { connError = `That is not a valid ${def.label} username.`; refreshPopover(); return; }
    }
    draft.connections.push({ platform, handle });
    connDraft = { platform: '', handle: '' };
    render();
  }

  // ── Save ────────────────────────────────────────────────────────────
  function validate() {
    if (!USERNAME_RE.test(draft.username)) return 'Username must be 3-30 characters (letters, numbers, _ or -)';
    if (draft.display_name.length > LIMITS.display_name) return `Display name too long (max ${LIMITS.display_name})`;
    if (draft.pronouns.length > LIMITS.pronouns) return `Pronouns too long (max ${LIMITS.pronouns})`;
    if (draft.custom_status.length > LIMITS.custom_status) return `Custom status too long (max ${LIMITS.custom_status})`;
    if (draft.bio.length > LIMITS.bio) return `Bio too long (max ${LIMITS.bio})`;
    return '';
  }

  // Only what differs from the saved profile, shaped for PATCH /api/users/me.
  function buildPayload() {
    const p = {};
    if (draft.username !== base.username) p.username = draft.username;
    if (draft.display_name !== base.display_name) p.display_name = draft.display_name;
    if (draft.pronouns !== base.pronouns) p.pronouns = draft.pronouns;
    if (draft.custom_status !== base.custom_status) p.custom_status = draft.custom_status;
    if (draft.bio !== base.bio) p.bio = draft.bio;
    if (draft.avatar_decoration !== base.avatar_decoration) p.avatar_decoration = draft.avatar_decoration;
    if (draft.effect !== base.effect) p.profile_effect = draft.effect;
    if (draft.card_decoration !== base.card_decoration) p.card_decoration = draft.card_decoration;
    if (draft.banner.mode === 'color') p.banner_color = draft.banner.color;
    if (JSON.stringify(draft.connections) !== JSON.stringify(base.connections)) p.connections = draft.connections;
    if (badgeState && sortedJson(draft.hidden_badges) !== sortedJson(base.hidden_badges)) p.hidden_badges = draft.hidden_badges;
    return p;
  }

  // Mirrors the saved values into currentUser (and everything that shows
  // it) the same way the older edit-profile form does.
  function applySavedUser(u) {
    const hk = hooks();
    currentUser.username = u.username;
    currentUser.display_name = u.display_name;
    currentUser.pronouns = u.pronouns;
    currentUser.bio = u.bio;
    currentUser.custom_status = u.custom_status || null;
    currentUser.banner = u.banner;
    currentUser.banner_color = u.banner_color;
    currentUser.avatar_decoration = u.avatar_decoration || 'none';
    currentUser.card_decoration = u.card_decoration || 'none';
    currentUser.profile_effect = u.profile_effect ? 1 : 0;
    currentUser._connections = u.connections || [];
    try { localStorage.setItem('nyxie_user', JSON.stringify(currentUser)); } catch (_) {}
    const upName = $('up-name');
    if (upName) upName.textContent = currentUser.display_name || currentUser.username;
    if (hk.updateUserPanelStatus) hk.updateUserPanelStatus(currentUser._status || currentUser.status || 'online');
    if (hk.refreshOwnDisplayNameEverywhere) hk.refreshOwnDisplayNameEverywhere();
    if (hk.renderDMList) hk.renderDMList();
    if (hk.syncAvatarDecoration) hk.syncAvatarDecoration(currentUser.id, currentUser.avatar_decoration);
    if (hk.applyAvatarDecoration) hk.applyAvatarDecoration($('user-panel-avatar-decoration'), currentUser.avatar_decoration);
    if (window.NyxFx) window.NyxFx.syncAvatarFx(currentUser.id, !!currentUser.profile_effect);
    // The saved values are the new baseline, so a retry only sends the rest.
    base.username = currentUser.username || '';
    base.display_name = currentUser.display_name || '';
    base.pronouns = currentUser.pronouns || '';
    base.bio = currentUser.bio || '';
    base.custom_status = currentUser.custom_status || '';
    base.avatar_decoration = currentUser.avatar_decoration;
    base.card_decoration = currentUser.card_decoration;
    base.effect = currentUser.profile_effect ? effectItemId() : 'none';
    base.connections = (currentUser._connections || []).map(c => ({ platform: c.platform, handle: c.handle }));
    if (badgeState) { badgeState.hidden = draft.hidden_badges.slice(); base.hidden_badges = draft.hidden_badges.slice(); }
    if (draft.banner.mode === 'color') { base.banner_color = currentUser.banner_color || ''; draft.banner = { mode: 'keep', color: base.banner_color }; }
  }

  async function uploadImage(kind) {
    const staged = pending[kind];
    const fd = new FormData();
    fd.append(kind, staged.blob, staged.name);
    const res = await fetch(`/api/users/${kind}`, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd });
    let data = null;
    try { data = await res.json(); } catch (_) {}
    if (!res.ok || !data || !data.ok) throw new Error((data && data.error) || `${kind === 'avatar' ? 'Avatar' : 'Banner'} upload failed`);
    return data;
  }

  async function save() {
    if (saving || !isDirty()) return;
    commitInline();
    const problem = validate();
    if (problem) { notify(problem); flashBar(problem); return; }
    saving = true;
    updateBar();
    const hk = hooks();
    try {
      // 1) Text, cosmetics, linked accounts, badge visibility, banner colour.
      const payload = buildPayload();
      if (Object.keys(payload).length) {
        const res = await api('PATCH', '/users/me', payload);
        if (!res || res.error || !res.user) throw new Error((res && res.error) || 'Could not save your profile');
        applySavedUser(res.user);
        if (hk.refreshBadges && payload.hidden_badges) hk.refreshBadges();
      }
      // 2) Staged avatar.
      if (pending.avatar) {
        const data = await uploadImage('avatar');
        currentUser.avatar = data.avatar;
        versionedMediaUrl(data.avatar, true);
        try { localStorage.setItem('nyxie_user', JSON.stringify(currentUser)); } catch (_) {}
        if (hk.updateAvatarUI) hk.updateAvatarUI(data.avatar);
        URL.revokeObjectURL(pending.avatar.url);
        pending.avatar = null;
      }
      // 3) Banner image / removal.
      if (draft.banner.mode === 'upload' && pending.banner) {
        const data = await uploadImage('banner');
        currentUser.banner = data.banner;
        currentUser.banner_color = null;
        versionedMediaUrl(data.banner, true);
        URL.revokeObjectURL(pending.banner.url);
        pending.banner = null;
        draft.banner = { mode: 'keep', color: '' };
      } else if (draft.banner.mode === 'remove') {
        const r = await fetch('/api/users/banner', { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } });
        if (!r.ok) throw new Error('Could not remove the banner');
        currentUser.banner = null;
        currentUser.banner_color = null;
        draft.banner = { mode: 'keep', color: '' };
      }
      try { localStorage.setItem('nyxie_user', JSON.stringify(currentUser)); } catch (_) {}
      if (window.NyxCache && NyxCache.onProfileSaved) NyxCache.onProfileSaved(currentUser);
      notify('Profile updated');
      teardown(true);
    } catch (err) {
      // Stay in edit mode with the draft intact; whatever did save is
      // already the new baseline, so nothing is sent twice.
      saving = false;
      notify(err && err.message ? err.message : 'Could not save your profile');
      flashBar(err && err.message ? err.message : 'Save failed');
      render();
    }
  }

  // ── Hooks used by dashboard.js ──────────────────────────────────────
  function guardClose() {
    if (!active) return false;
    if (saving) return true;
    if (isDirty()) { flashBar('Save or Cancel your changes first'); return true; }
    return false;
  }
  function onEscape() {
    if (!active) return;
    if (pop) { closePopover(); return; }
    if (inline) { commitInline(); return; }
    if (saving) return;
    if (isDirty()) { flashBar('Save or Cancel your changes first'); return; }
    cancel();
  }
  // Linked accounts / status arrive from the profile endpoint a moment after
  // the card opens; merge them only while the user has not touched them.
  function onExtrasLoaded() {
    if (!active || !base) return;
    const savedConns = (currentUser._connections || []).map(c => ({ platform: c.platform, handle: c.handle }));
    if (JSON.stringify(draft.connections) === JSON.stringify(base.connections)) { draft.connections = clone(savedConns); }
    base.connections = savedConns;
    const cs = currentUser.custom_status || '';
    if (draft.custom_status === base.custom_status) draft.custom_status = cs;
    base.custom_status = cs;
    render();
  }

  // stageImage is the callback the cropper uses to hand back a cropped image.
  window.ProfileEditor = { start, stop, cancel, save, stageImage, isEditing: () => active, isDirty, guardClose, onEscape, onExtrasLoaded };
})();
