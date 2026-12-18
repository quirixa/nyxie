// dashboard.js — the main chat UI (DMs, messages, friends, profile, E2EE
// key management, presence/typing over WebSocket, file attachments).
// This is the complete, self-contained file.

function initDashboardView() {
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  EMOJI ENGINE — loads from emojis.json, with minimal fallback
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  const EmojiDB = (() => {
    let emojis = [];
    let byName = new Map();
    let loaded = false;
    let loadPromise = null;
    const FALLBACK = [
      { name: 'smile', emoji: '😊' },
      { name: 'heart', emoji: '❤️' },
      { name: 'thumbs up', emoji: '👍' },
      { name: 'fire', emoji: '🔥' },
      { name: 'skull', emoji: '💀' },
      { name: 'sparkles', emoji: '✨' },
      { name: 'wave', emoji: '👋' },
      { name: 'cry', emoji: '😢' }
    ];
    const RECENT_KEY = 'nyxie_recent_emojis';
    const MAX_RECENT = 12;

    function getRecent() {
      try { const raw = localStorage.getItem(RECENT_KEY); return raw ? JSON.parse(raw) : []; } catch { return []; }
    }
    function saveRecent(list) {
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT))); } catch {}
    }
    function touchRecent(emojiChar) {
      let recent = getRecent().filter(e => e !== emojiChar);
      recent.unshift(emojiChar);
      saveRecent(recent);
      const picker = document.getElementById('emoji-picker');
      if (picker && picker.classList.contains('open')) {
        renderEmojiPicker(document.getElementById('ep-search').value);
      }
    }
    function load() {
      if (loaded) return Promise.resolve(emojis);
      if (loadPromise) return loadPromise;
      loadPromise = new Promise((resolve) => {
        fetch('/assets/emojis.json')
          .then(r => { if (!r.ok) throw new Error(); return r.json(); })
          .then(data => {
            if (Array.isArray(data) && data.length) {
              emojis = data;
            } else { throw new Error(); }
            buildIndex();
            loaded = true;
            resolve(emojis);
          })
          .catch(() => {
            emojis = FALLBACK;
            buildIndex();
            loaded = true;
            resolve(emojis);
          });
      });
      return loadPromise;
    }
    function buildIndex() {
      byName.clear();
      for (const item of emojis) {
        if (item.name && item.emoji) byName.set(item.name.toLowerCase(), item.emoji);
      }
    }
    function search(query, limit = 10) {
      const q = query.toLowerCase().trim();
      if (!q) return [];
      const recent = getRecent();
      const exact = [], starts = [], contains = [];
      for (const item of emojis) {
        const name = item.name.toLowerCase();
        if (name === q) exact.push(item);
        else if (name.startsWith(q)) starts.push(item);
        else if (name.includes(q)) contains.push(item);
      }
      const sortAlpha = (a, b) => a.name.localeCompare(b.name);
      exact.sort(sortAlpha); starts.sort(sortAlpha); contains.sort(sortAlpha);
      const resultMap = new Map();
      for (const r of recent) {
        const found = emojis.find(e => e.emoji === r);
        if (found && !resultMap.has(found.emoji)) resultMap.set(found.emoji, found);
      }
      for (const item of exact) if (!resultMap.has(item.emoji)) resultMap.set(item.emoji, item);
      for (const item of starts) if (!resultMap.has(item.emoji)) resultMap.set(item.emoji, item);
      for (const item of contains) if (!resultMap.has(item.emoji)) resultMap.set(item.emoji, item);
      return [...resultMap.values()].slice(0, limit);
    }
    function getByName(name) {
      return byName.get(name.toLowerCase()) || null;
    }
    return { load, search, getByName, touchRecent, getRecent, isLoaded: () => loaded, getEmojis: () => emojis };
  })();

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  EMOJI PICKER UI
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  let emojiPickerOpen = false;
  let epSearchTimeout = null;

  function toggleEmojiPicker() {
    const picker = document.getElementById('emoji-picker');
    if (picker.classList.contains('open')) {
      picker.classList.remove('open');
      emojiPickerOpen = false;
      return;
    }
    picker.classList.add('open');
    emojiPickerOpen = true;
    document.getElementById('ep-search').value = '';
    document.getElementById('ep-search').focus();
    renderEmojiPicker('');
  }

  function renderEmojiPicker(query) {
    const container = document.getElementById('ep-results');
    if (!container) return;
    const q = (query || '').trim();
    let results = [];
    if (q) {
      results = EmojiDB.search(q, 10);
      if (!results.length) {
        container.innerHTML = `<div class="ep-empty">No emojis found</div>`;
        return;
      }
      let html = `<div class="ep-grid">`;
      for (const item of results) html += renderEmojiItem(item);
      html += `</div>`;
      container.innerHTML = html;
      return;
    }
    const allEmojis = EmojiDB.getEmojis();
    const recent = EmojiDB.getRecent();
    const recentEmojis = recent.map(r => allEmojis.find(e => e.emoji === r)).filter(Boolean);
    let html = '';
    if (recentEmojis.length) {
      html += `<div class="ep-section-label">Recent</div><div class="ep-grid">`;
      for (const item of recentEmojis) html += renderEmojiItem(item);
      html += `</div>`;
    }
    const shown = new Set(recentEmojis.map(e => e.emoji));
    const remaining = allEmojis.filter(e => !shown.has(e.emoji));
    if (remaining.length) {
      html += `<div class="ep-section-label">All Emojis</div><div class="ep-grid">`;
      for (const item of remaining) html += renderEmojiItem(item);
      html += `</div>`;
    }
    container.innerHTML = html || `<div class="ep-empty">No emojis loaded</div>`;
  }

  function renderEmojiItem(item) {
    const name = item.name || '';
    const displayName = name.length > 24 ? name.slice(0, 22) + '…' : name;
    return `<button class="ep-item" onclick="selectEmoji('${item.emoji.replace(/'/g, "\\'")}')" title="${name.replace(/'/g, '\\\'')}">
      ${item.emoji}
      <span class="ep-tooltip">${displayName}</span>
    </button>`;
  }

  function selectEmoji(emoji) {
    const input = document.getElementById('msg-input');
    const start = input.selectionStart || 0;
    const end = input.selectionEnd || 0;
    const val = input.value;
    input.value = val.slice(0, start) + emoji + val.slice(end);
    input.focus();
    const newPos = start + emoji.length;
    input.selectionStart = input.selectionEnd = newPos;
    input.dispatchEvent(new Event('input'));
    EmojiDB.touchRecent(emoji);
    document.getElementById('emoji-picker').classList.remove('open');
    emojiPickerOpen = false;
    document.getElementById('shortcode-suggest').classList.remove('open');
  }

  function clearEmojiSearch() {
    document.getElementById('ep-search').value = '';
    renderEmojiPicker('');
    document.getElementById('ep-search').focus();
    document.getElementById('ep-clear-btn').classList.remove('visible');
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  SHORTCODE SUGGEST
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  let scActive = false, scQuery = '', scResults = [], scSelectedIndex = -1;

  function handleShortcodeInput(input) {
    const val = input.value, pos = input.selectionStart || 0;
    let colonPos = -1;
    for (let i = pos - 1; i >= 0; i--) {
      if (val[i] === ':') { colonPos = i; break; }
      if (val[i] === ' ' || val[i] === '\n') break;
    }
    if (colonPos === -1) { closeShortcodeSuggest(); return; }
    const query = val.slice(colonPos + 1, pos);
    if (!query || query.includes(' ') || query.length > 30) { closeShortcodeSuggest(); return; }
    if (colonPos > 0 && val[colonPos - 1] !== ' ' && val[colonPos - 1] !== '\n') {
      const before = val[colonPos - 1];
      if (before.match(/[a-zA-Z0-9]/)) { closeShortcodeSuggest(); return; }
    }
    scQuery = query;
    scSelectedIndex = -1;
    const results = EmojiDB.search(query, 10);
    scResults = results;
    if (!results.length) { closeShortcodeSuggest(); return; }
    showShortcodeSuggest(results, query, colonPos, pos);
  }

  function showShortcodeSuggest(results, query, colonPos, cursorPos) {
    const suggest = document.getElementById('shortcode-suggest');
    const qLower = query.toLowerCase();
    let html = '';
    for (let i = 0; i < results.length; i++) {
      const item = results[i];
      const name = item.name || '';
      const idx = name.toLowerCase().indexOf(qLower);
      let displayName = name;
      if (idx !== -1) {
        const before = name.slice(0, idx);
        const match = name.slice(idx, idx + query.length);
        const after = name.slice(idx + query.length);
        displayName = `${before}<span class="highlight">${match}</span>${after}`;
      }
      const active = i === scSelectedIndex ? 'active' : '';
      html += `<div class="sc-item ${active}" data-index="${i}" onclick="selectShortcode(${i})">
        <span class="sc-emoji">${item.emoji}</span>
        <span class="sc-name">${displayName}</span>
        <span class="sc-shortcode">:${name}:</span>
      </div>`;
    }
    suggest.innerHTML = html;
    suggest.classList.add('open');
    suggest.dataset.colonPos = colonPos;
    suggest.dataset.cursorPos = cursorPos;
    scActive = true;
  }

  function closeShortcodeSuggest() {
    document.getElementById('shortcode-suggest').classList.remove('open');
    scActive = false;
    scResults = [];
    scSelectedIndex = -1;
    scQuery = '';
  }

  function selectShortcode(index) {
    const results = scResults;
    if (!results || index < 0 || index >= results.length) return;
    const item = results[index];
    const suggest = document.getElementById('shortcode-suggest');
    const colonPos = parseInt(suggest.dataset.colonPos, 10);
    const cursorPos = parseInt(suggest.dataset.cursorPos, 10);
    const input = document.getElementById('msg-input');
    const val = input.value;
    const before = val.slice(0, colonPos);
    const after = val.slice(cursorPos);
    input.value = before + item.emoji + after;
    const newPos = colonPos + item.emoji.length;
    input.selectionStart = input.selectionEnd = newPos;
    input.focus();
    input.dispatchEvent(new Event('input'));
    EmojiDB.touchRecent(item.emoji);
    closeShortcodeSuggest();
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  MENTION SUGGEST (@username) — mirrors the :shortcode: logic above,
  //  but resolves against currentRoomMembers instead of the emoji DB.
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  let mnActive = false, mnResults = [], mnSelectedIndex = -1;

  function handleMentionInput(input) {
    const val = input.value, pos = input.selectionStart || 0;
    let atPos = -1;
    for (let i = pos - 1; i >= 0; i--) {
      if (val[i] === '@') { atPos = i; break; }
      if (val[i] === ' ' || val[i] === '\n') break;
    }
    if (atPos === -1) { closeMentionSuggest(); return; }
    if (atPos > 0) {
      const before = val[atPos - 1];
      if (before && before !== ' ' && before !== '\n') { closeMentionSuggest(); return; }
    }
    const query = val.slice(atPos + 1, pos);
    if (query.includes(' ') || query.length > 32) { closeMentionSuggest(); return; }
    const qLower = query.toLowerCase();
    const results = currentRoomMembers
      .filter(m => m.id !== currentUser.id)
      .filter(m => m.username.toLowerCase().includes(qLower) || (m.display_name || '').toLowerCase().includes(qLower))
      .slice(0, 8);
    mnResults = results;
    mnSelectedIndex = -1;
    if (!results.length) { closeMentionSuggest(); return; }
    showMentionSuggest(results, query, atPos, pos);
  }

  function showMentionSuggest(results, query, atPos, cursorPos) {
    const suggest = document.getElementById('mention-suggest');
    let html = '';
    for (let i = 0; i < results.length; i++) {
      const m = results[i];
      const name = m.display_name || m.username;
      const letter = (name[0] || '?').toUpperCase();
      const avatarHtml = m.avatar
        ? `<img src="${escapeHtml(versionedMediaUrl(m.avatar))}" alt="" />`
        : identiconImg(m.id || m.username);
      const active = i === mnSelectedIndex ? 'active' : '';
      html += `<div class="sc-item mn-item ${active}" data-index="${i}" onclick="selectMention(${i})">
        <span class="mn-avatar" style="${m.avatar ? '' : 'background:' + hashColor(name) + ';'}">${avatarHtml}</span>
        <span class="mn-name">${escapeHtml(name)}</span>
        <span class="mn-username">@${escapeHtml(m.username)}</span>
      </div>`;
    }
    suggest.innerHTML = html;
    suggest.classList.add('open');
    suggest.dataset.atPos = atPos;
    suggest.dataset.cursorPos = cursorPos;
    mnActive = true;
  }

  function closeMentionSuggest() {
    document.getElementById('mention-suggest').classList.remove('open');
    mnActive = false;
    mnResults = [];
    mnSelectedIndex = -1;
  }

  function selectMention(index) {
    const results = mnResults;
    if (!results || index < 0 || index >= results.length) return;
    const m = results[index];
    const suggest = document.getElementById('mention-suggest');
    const atPos = parseInt(suggest.dataset.atPos, 10);
    const cursorPos = parseInt(suggest.dataset.cursorPos, 10);
    const input = document.getElementById('msg-input');
    const val = input.value;
    const before = val.slice(0, atPos);
    const after = val.slice(cursorPos);
    const inserted = '@' + m.username + ' ';
    input.value = before + inserted + after;
    const newPos = atPos + inserted.length;
    input.selectionStart = input.selectionEnd = newPos;
    input.focus();
    input.dispatchEvent(new Event('input'));
    closeMentionSuggest();
  }

  // Resolves the plaintext compose text against currentRoomMembers to a
  // list of mentioned user IDs. Run at send time on the plaintext (not
  // the ciphertext) — the server never sees message content for E2EE
  // rooms, so it can't detect mentions itself; this is why `mentions` is
  // sent as its own explicit field in the payload alongside content/
  // ciphertext, same pattern as reply_to_id.
  function resolveMentions(plaintext) {
    if (!plaintext || !currentRoomMembers.length) return [];
    const found = new Set();
    for (const m of currentRoomMembers) {
      if (m.id === currentUser.id) continue;
      const re = new RegExp(`(^|[^\\w@])@${escapeRegExp(m.username)}(?!\\w)`);
      if (re.test(plaintext)) found.add(m.id);
    }
    return [...found];
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  DASHBOARD CORE
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  const API = '';
  token = localStorage.getItem('nyxie_token');
  currentUser = JSON.parse(localStorage.getItem('nyxie_user') || 'null');
  ws = null; wsReady = false; currentRoom = null;
  dms = []; unreadCounts = {}; typingTimers = {}; pendingJoins = [];
  try { clearAllDmTyping(); } catch (_) {}
  sentMsgIds.clear();
  let ctxRoomId = null, chatToDelete = null;
  let selectModeActive = false;
  window.selectModeActive = false;
  let selectedRoomIds = new Set();
  let friends = [], friendRequests = { incoming: [], outgoing: [] };
  let currentFriendsTab = 'all';
  let _searchTimer, _friendSearchTimer, toastTimeout = null;
  let _profileUserId = null, _roomHasMessages = false, currentNav = 'home';
  let _dashboardPollTimer = null;
  let pendingFiles = []; // ─── attachments
  // Members of whichever room is currently open, from the 'room_state'
  // websocket event — [{id, username, display_name}]. Powers the
  // @mention autocomplete and, via mnActive, tells the compose box which
  // usernames are real users worth resolving into a mention on send.
  let currentRoomMembers = [];
  // ─── Servers & Group Chats state ───────────────────────────
  let servers = [];              // servers I'm a member of, from GET /servers
  let currentServerId = null;    // server currently shown in the sidebar, or null (DM view)
  let serverChannels = [];       // channels of currentServerId, from GET /servers/:id/channels
  let serverCategories = [];     // categories of currentServerId (0.2.0)
  let currentServerRoles = [];   // roles of currentServerId, cached for the members/role picker
  let joinPreviewInvite = null;  // last invite preview shown in the "Join a Server" tab
  // ─── Server Discovery state ────────────────────────────────
  let discoverCategories = [];       // cached from GET /servers/categories
  let discoverCategoriesLoaded = false;
  let discoverActiveCategory = '';   // '' = Home (all categories)
  let discoverActiveQuery = '';
  let discoverPage = 1;
  let discoverHasMore = false;
  let discoverResults = [];          // accumulated across "Load more" pages
  let inDiscoverView = false;
  let _discoverLoadToken = 0;
  let _discoverDebounceTimer = null;
  // Dedupes the notification sound when the same message reaches us
  // through both the room broadcast ('new_message') and the dedicated
  // ('mention') ping — see both handlers below. Capped and trimmed so it
  // can't grow unbounded over a long session.
  const notifiedMsgIds = new Set();
  function markNotified(id) {
    notifiedMsgIds.add(id);
    if (notifiedMsgIds.size > 200) {
      const first = notifiedMsgIds.values().next().value;
      notifiedMsgIds.delete(first);
    }
  }

  if (!token || !currentUser) { router.navigate('/login'); return; }

  scrollToBottom = function scrollToBottom() {
    const container = document.getElementById('messages-container');
    if (container) container.scrollTop = container.scrollHeight;
  }

  function isNearBottom(container, threshold = 150) {
    return container.scrollHeight - container.scrollTop - container.clientHeight < threshold;
  }

  // Attachment images have no known width/height until they actually
  // load, so the browser can't reserve space for them up front — they
  // pop in late and grow their row. Without this, that either yanks
  // whoever's reading the chat right now around, or (since
  // scrollToBottom() upstream measured scrollHeight *before* the image
  // had loaded) leaves the view sitting above the real bottom of the
  // conversation once it does. If the user was already pinned to the
  // bottom, keep them pinned as each image resolves; if they'd scrolled
  // up to read history, leave their position alone. Assigned without a
  // declaration keyword (matching appendMessage below) so the inline
  // onload/onerror handlers in buildAttachmentsHtml — which run in
  // global scope — can reach it.
  handleMsgImageSettled = function (img) {
    const container = document.getElementById('messages-container');
    if (container && isNearBottom(container)) scrollToBottom();
  };
  handleMsgImageError = function (img) {
    const container = document.getElementById('messages-container');
    const fallback = document.createElement('span');
    fallback.textContent = '🖼️ Image failed to load';
    fallback.style.cssText = 'color:var(--text-muted);font-size:.85rem;';
    img.replaceWith(fallback);
    if (container && isNearBottom(container)) scrollToBottom();
  };

  function toast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(window._toastTimer);
    window._toastTimer = setTimeout(() => { el.style.opacity = '0'; }, 2500);
  }

  function logout() {
    clearSession();
    if (window.ServerSettings) { try { ServerSettings.destroy(); } catch (e) {} }
    if (ws) { try { ws.close(); } catch (e) {} }
    if (_dashboardPollTimer) clearInterval(_dashboardPollTimer);
    router.navigate('/login');
  }

  // router.js calls this (typeof-checked, so it's silently a no-op if
  // missing — which it was: this function didn't exist at all, so
  // navigating away from /app never actually tore anything down). That
  // meant every trip to /app left the previous mount's WebSocket open
  // (a second, third, Nth socket all still receiving events and all
  // still holding the poll interval alive), and left voice.js's
  // MutationObserver running forever instead of being disconnected.
  // Closing/clearing them here is what actually makes leaving and
  // re-entering /app behave like a fresh mount instead of stacking state
  // on top of the previous one.
  function destroyDashboardView() {
    if (ws) { try { ws.close(); } catch (e) {} }
    if (_dashboardPollTimer) clearInterval(_dashboardPollTimer);
    if (typeof destroyVoiceFeatures === 'function') { try { destroyVoiceFeatures(); } catch (e) {} }
    if (typeof destroyDeveloperPanel === 'function') { try { destroyDeveloperPanel(); } catch (e) {} }
  }

  function escapeHtml(s) {
    if (!s) return '';
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function escapeJs(s) {
    if (s === null || s === undefined) return '';
    return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n');
  }

  // Spoilers are revealed on click, Enter, or Space without changing message content.
  if (!window.__nyxieMarkdownSpoilerHandler) {
    window.__nyxieMarkdownSpoilerHandler = true;
    // `event.target` is not always an Element (a key event can be dispatched at
    // `document` itself, and text nodes have no closest()), so check first.
    document.addEventListener('click', event => {
      const spoiler = event.target.closest ? event.target.closest('.md-spoiler') : null;
      if (spoiler) spoiler.classList.toggle('revealed');
    });
    document.addEventListener('keydown', event => {
      const spoiler = event.target.closest ? event.target.closest('.md-spoiler') : null;
      if (spoiler && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault(); spoiler.classList.toggle('revealed');
      }
    });
  }

  // Safe Discord-style Markdown renderer. All user text is escaped before it
  // becomes HTML; only markup generated here is inserted into the message DOM.
  function renderMessageMarkdown(input) {
    const source = String(input == null ? '' : input).replace(/\r\n?/g, '\n');
    const codeBlocks = [];
    const withCodeTokens = source.replace(/```([^\n`]*)\n?([\s\S]*?)```/g, (_, language, code) => {
      const lang = String(language || '').trim().replace(/[^a-zA-Z0-9_+-]/g, '').slice(0, 32);
      const token = `\u0000CODEBLOCK${codeBlocks.length}\u0000`;
      codeBlocks.push(`<pre class="md-codeblock"><code${lang ? ` class="language-${escapeHtml(lang)}"` : ''}>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
      return token;
    });

    function inline(text) {
      const codeSpans = [];
      let safe = String(text).replace(/`([^`\n]+)`/g, (_, code) => {
        const token = `\u0001INLINECODE${codeSpans.length}\u0001`;
        codeSpans.push(`<code class="md-inline-code">${escapeHtml(code)}</code>`);
        return token;
      });
      safe = escapeHtml(safe);
      // Discord-style masked links; reject executable and non-web protocols.
      safe = safe.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi, (_, label, url) => {
        const href = url.replace(/&amp;/g, '&').replace(/&quot;/g, '%22').replace(/&#39;/g, '%27');
        return `<a class="md-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      });
      safe = safe
        .replace(/\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/g, '<strong><em>$1</em></strong>')
        .replace(/___(?=\S)([\s\S]*?\S)___/g, '<u><strong><em>$1</em></strong></u>')
        .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
        .replace(/__(?=\S)([\s\S]*?\S)__/g, '<u>$1</u>')
        .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
        .replace(/\|\|(?=\S)([\s\S]*?\S)\|\|/g, '<span class="md-spoiler" role="button" tabindex="0" aria-label="Spoiler (click to reveal)">$1</span>')
        .replace(/(^|[\s(<])\*([^*\n]+)\*(?=$|[\s).,!?:;>])/g, '$1<em>$2</em>')
        .replace(/(^|[\s(<])_([^_\n]+)_(?=$|[\s).,!?:;>])/g, '$1<em>$2</em>');
      safe = safe.replace(/\u0001INLINECODE(\d+)\u0001/g, (_, i) => codeSpans[Number(i)] || '');
      return safe;
    }

    const lines = withCodeTokens.split('\n');
    const out = [];
    let paragraph = [];
    let listType = null;
    let quote = [];
    const flushParagraph = () => {
      // Keep real newline characters in the DOM text, not only <br> elements.
      // This preserves copy/paste and textContent for messages that contain
      // multiple lines, while the inherited pre-wrap style keeps indentation.
      if (paragraph.length) { out.push(`<p>${paragraph.map(inline).join('\n')}</p>`); paragraph = []; }
    };
    const flushList = () => { if (listType) { out.push(`</${listType}>`); listType = null; } };
    const flushQuote = () => { if (quote.length) { out.push(`<blockquote>${quote.map(inline).join('<br>')}</blockquote>`); quote = []; } };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const codeMatch = line.match(/^\u0000CODEBLOCK(\d+)\u0000$/);
      if (codeMatch) { flushParagraph(); flushList(); flushQuote(); out.push(codeBlocks[Number(codeMatch[1])] || ''); continue; }
      if (!line.trim()) {
        const endedParagraph = paragraph.length > 0;
        flushParagraph(); flushList(); flushQuote();
        // Keep the source line separators as text nodes. The first blank line
        // after a paragraph needs two newlines (end-of-line + empty line);
        // further blank lines each contribute one more.
        out.push(endedParagraph ? '\n\n' : '\n');
        continue;
      }
      const quoteMatch = line.match(/^\s*(?:>>>\s?|>\s?)(.*)$/);
      if (quoteMatch) { flushParagraph(); flushList(); quote.push(quoteMatch[1]); continue; }
      flushQuote();
      if (/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line)) { flushParagraph(); flushList(); out.push('<hr class="md-divider">'); continue; }
      const heading = line.match(/^(#{1,3})\s+(.+)$/);
      if (heading) { flushParagraph(); flushList(); const level = heading[1].length; out.push(`<h${level} class="md-heading">${inline(heading[2])}</h${level}>`); continue; }
      if (/^-#\s+/.test(line)) { flushParagraph(); flushList(); out.push(`<div class="md-subtext">${inline(line.replace(/^-#\s+/, ''))}</div>`); continue; }
      const bullet = line.match(/^\s*[-*+]\s+(.+)$/);
      const numbered = line.match(/^\s*\d+[.)]\s+(.+)$/);
      if (bullet || numbered) {
        flushParagraph();
        const type = bullet ? 'ul' : 'ol';
        if (listType !== type) { flushList(); listType = type; out.push(`<${type}>`); }
        out.push(`<li>${inline((bullet || numbered)[1])}</li>`);
        continue;
      }
      flushList();
      paragraph.push(line);
    }
    flushParagraph(); flushList(); flushQuote();
    return out.join('');
  }
  function hashColor(name) {
    const colors = ['#fd6671', '#eb459e', '#ed4245', '#3ba55c', '#faa61a', '#1abc9c', '#e67e22', '#9b59b6'];
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) & 0xffffffff;
    return colors[Math.abs(h) % colors.length];
  }
  const STATUSES = ['online', 'idle', 'dnd', 'invisible'];
  const PRESENCE_PIP_CLASS = { online: 'pip-online', idle: 'pip-idle', dnd: 'pip-dnd', invisible: 'pip-offline', offline: 'pip-offline' };
  function pipClass(status) { return PRESENCE_PIP_CLASS[status] || 'pip-offline'; }
  const PRESENCE_LABEL = { online: 'Online', idle: 'Idle', dnd: 'Do Not Disturb', invisible: 'Invisible', offline: 'Offline' };
  function presenceLabel(status) { return PRESENCE_LABEL[status] || 'Offline'; }
  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts), now = new Date();
    if (d.toDateString() === now.toDateString())
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const y = new Date(now);
    y.setDate(y.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  function isMobileLayout() { return window.matchMedia('(max-width: 768px)').matches; }
  function showMobileList() { document.getElementById('app').classList.remove('mobile-view-detail'); }
  function showMobileDetail() { if (isMobileLayout()) document.getElementById('app').classList.add('mobile-view-detail'); }
  function toggleSidebar() {
    if (isMobileLayout()) { showMobileList(); return; }
    document.getElementById('sidebar').classList.toggle('collapsed');
  }

  // ── Main-area view manager ───────────────────────────────────────
  // The dashboard's main area holds several sibling panels, of which exactly
  // one may be visible. Every function that switches views (navigateTo,
  // openRoom, selectServer, openChannel, showDiscoverView, showDMView) goes
  // through showMainView() so the set of panels lives in ONE place. Before
  // this existed each caller kept its own hand-written hide list, and the
  // lists drifted apart — e.g. openRoom() never hid the Developer panel, so
  // opening a DM from Developer left both on screen.
  const MAIN_VIEW_PANELS = {
    home: 'welcome-view',
    friends: 'friends-panel',
    wallet: 'wallet-panel',
    marketplace: 'marketplace-panel',
    admin: 'admin-panel',
    developer: 'developer-panel',
    discover: 'discover-panel',
    notifications: 'notifications-panel',
    requests: 'requests-panel',
    chat: 'chat-view'
  };
  let activeMainView = null;

  // Show `name` (a key of MAIN_VIEW_PANELS) and hide every other panel.
  // showMainView(null) hides all of them. Sections with a teardown hook
  // (Developer) are deactivated when they stop being the visible view.
  function showMainView(name) {
    const previous = activeMainView;
    if (previous === 'developer' && name !== 'developer' && typeof destroyDeveloperPanel === 'function') {
      try { destroyDeveloperPanel(); } catch (e) { console.error('Developer teardown error:', e); }
    }
    for (const [key, id] of Object.entries(MAIN_VIEW_PANELS)) {
      const el = document.getElementById(id);
      if (el) el.style.display = key === name ? 'flex' : 'none';
    }
    activeMainView = name in MAIN_VIEW_PANELS ? name : null;
    if (name === 'home') { try { renderHomeDashboard(); } catch (e) { console.error('Home render error:', e); } }
  }

  // ── Home dashboard (replaces the old static welcome card) ──────────
  let _homeFriendsRequested = false;
  function renderHomeDashboard() {
    const root = document.getElementById('home-dash');
    if (!root || typeof currentUser === 'undefined' || !currentUser) return;
    const name = currentUser.display_name || currentUser.username;
    const hr = new Date().getHours();
    const part = hr < 5 ? 'Still up' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
    document.getElementById('hd-greeting').textContent = hr < 5 ? `Still up, ${name}?` : `${part}, ${name}`;
    document.getElementById('hd-date').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

    // Recent conversations: newest first, unread badge, click to open
    const recentEl = document.getElementById('hd-recent-list');
    const recent = (dms || []).slice().sort((a, b) => (b.last_message_at || 0) - (a.last_message_at || 0)).slice(0, 6);
    recentEl.innerHTML = recent.length ? recent.map(dm => {
      const n = dm.display_name || dm.name || 'Unknown';
      const unread = unreadCounts[dm.id] || 0;
      let av = dm._otherId ? identiconImg(dm._otherId) : escapeHtml(n[0].toUpperCase());
      if (dm._avatar) av = `<img src="${versionedMediaUrl(dm._avatar)}" style="width:100%;height:100%;object-fit:cover;" />`;
      return `<button type="button" class="hd-row" onclick="openRoom('${escapeHtml(String(dm.id))}')">
        <span class="hd-av" style="background:${hashColor(n)}">${av}</span>
        <span class="hd-row-main"><span class="hd-row-name">${escapeHtml(n)}</span><span class="hd-row-sub">${dm.last_message_at ? escapeHtml(fmtTime(dm.last_message_at)) : 'No messages yet'}</span></span>
        ${unread ? `<span class="dm-badge">${unread}</span>` : ''}
      </button>`;
    }).join('') : `<div class="hd-empty">No conversations yet.<br><button type="button" class="hd-link" onclick="showNewDmModal()">Start one</button></div>`;

    // Friends online (friends are normally loaded on the Friends page; fetch once)
    const fEl = document.getElementById('hd-friends-list');
    const online = (friends || []).filter(f => (f.status || 'offline') !== 'offline');
    document.getElementById('hd-friends-count').textContent = online.length ? `— ${online.length}` : '';
    fEl.innerHTML = online.length ? online.slice(0, 6).map(f => {
      const n = f.display_name || f.username;
      const av = f.avatar ? `<img src="${versionedMediaUrl(f.avatar)}" style="width:100%;height:100%;object-fit:cover;" />` : identiconImg(f.id);
      return `<button type="button" class="hd-row" onclick="navigateTo('friends')">
        <span class="hd-av" style="background:${hashColor(n)}">${av}<span class="hd-pip ${pipClass(f.status)}"></span></span>
        <span class="hd-row-main"><span class="hd-row-name">${escapeHtml(n)}</span><span class="hd-row-sub">${escapeHtml(presenceLabel(f.status))}</span></span>
      </button>`;
    }).join('') : `<div class="hd-empty">${(friends || []).length ? 'Nobody is online right now.' : 'Add friends to see who is around.'}</div>`;
    if (!_homeFriendsRequested) {
      _homeFriendsRequested = true;
      loadFriendsData().then(() => { if (activeMainView === 'home') renderHomeDashboard(); }).catch(() => {});
    }

    // Wallet balance
    if (typeof walletApi === 'function') {
      walletApi('GET', '/').then(d => {
        const el = document.getElementById('hd-wallet-amount');
        if (el && d && d.wallet) el.textContent = d.wallet.balanceDisplay + ' NX';
      }).catch(() => {});
    }
  }

  async function navigateTo(section) {
    currentNav = section;
    inDiscoverView = false;
    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
    // Message Requests live inside the Friends page, so the existing Friends item stays highlighted.
    document.getElementById('nav-' + (section === 'requests' ? 'friends' : section))?.classList.add('active');
    showMainView(null);
    renderServerRail();
    if (section === 'home') {
      showMainView('home');
      showMobileList();
    } else if (section === 'friends') {
      showMainView('friends');
      await loadFriendsData();
      renderFriendsList();
      showMobileDetail();
    } else if (section === 'requests') {
      showMainView('requests');
      await loadMessageRequests();
      renderMessageRequests();
      showMobileDetail();
    } else if (section === 'wallet') {
      showMainView('wallet');
      if (typeof initWalletPanel === 'function') initWalletPanel();
      showMobileDetail();
    } else if (section === 'marketplace') {
      showMainView('marketplace');
      if (typeof initMarketplacePanel === 'function') initMarketplacePanel();
      showMobileDetail();
    } else if (section === 'admin') {
      // Cosmetic gate, mirroring router.js's 'admin' auth guard — this
      // covers the case where something calls navigateTo('admin')
      // directly (e.g. stale UI state) rather than through a route
      // change. The real enforcement is server-side (requireAdmin in
      // server/middleware/auth.js); every /api/admin/marketplace call
      // this panel makes is re-checked there regardless of this check.
      if (!currentUser || currentUser.role !== 'ADMIN') {
        toast('Admin access required', true);
        return navigateTo('home');
      }
      showMainView('admin');
      if (typeof initAdminPanel === 'function') initAdminPanel();
      showMobileDetail();
    } else if (section === 'developer') {
      // Cosmetic gate (router.js has the same check). Administrators may
      // open it too; the role comes from the server, never from the badge
      // shown in the UI. Every /api/developer call is re-checked server-side.
      if (!currentUser || (currentUser.role !== 'DEVELOPER' && currentUser.role !== 'ADMIN')) {
        toast('Developer access required', true);
        return navigateTo('home');
      }
      showMainView('developer');
      if (typeof initDeveloperPanel === 'function') initDeveloperPanel();
      showMobileDetail();
    }
    // Keep the address bar in sync with the wallet section specifically
    // (it's the one section with its own real route — see '/wallets' in
    // router.js) so refreshing while it's open lands back on it instead
    // of resetting to home. This is a plain history update, not a
    // router.navigate() call — it must NOT re-run the SPA router (that
    // would tear down and rebuild the whole dashboard just to switch
    // panels). Same idea for leaving an open conversation (its own
    // '/app/rooms/:id' route — see openRoom()) for a different section:
    // drop back to a plain URL without pushing a new history entry.
    // Marketplace gets the same '/marketplace' treatment as '/wallets',
    // and admin gets the same treatment via '/admin/disputes'.
    const path = window.location.pathname;
    const onWalletUrl = path === '/wallets';
    const onMarketplaceUrl = path === '/marketplace';
    const onAdminUrl = path === '/admin/disputes';
    const onDeveloperUrl = path === '/developer';
    const onRoomUrl = path.startsWith('/app/rooms/');
    const onServerUrl = path.startsWith('/servers/');
    const onDiscoverUrl = path.startsWith('/discover');
    if (section === 'wallet' && !onWalletUrl) {
      window.history.replaceState({}, '', '/wallets');
    } else if (section === 'marketplace' && !onMarketplaceUrl) {
      window.history.replaceState({}, '', '/marketplace');
    } else if (section === 'admin' && !onAdminUrl) {
      window.history.replaceState({}, '', '/admin/disputes');
    } else if (section === 'developer' && !onDeveloperUrl) {
      window.history.replaceState({}, '', '/developer');
    } else if (section !== 'wallet' && section !== 'marketplace' && section !== 'admin' && section !== 'developer' && (onWalletUrl || onMarketplaceUrl || onAdminUrl || onDeveloperUrl || onRoomUrl || onServerUrl || onDiscoverUrl)) {
      window.history.replaceState({}, '', '/app');
    }
  }

  // Bumped on every openRoom() call; each in-flight load captures its own
  // value and checks it before touching the DOM. Without this, opening a
  // room while a previous room's message fetch was still resolving (easy
  // to trigger with a rapid double-tap on mobile, or fast-switching
  // between two conversations) let both loads' `container.innerHTML = ''`
  // + `await appendMessage(m)` loops interleave — since each append
  // awaits E2EE decryption, control yields mid-loop, so a stale loop
  // could resume *after* a newer one had already cleared and repopulated
  // the container, re-appending its own messages on top. That's what
  // produced the doubled/overlapping message text.
  let _roomLoadToken = 0;

  // `fromRoute: true` means we're here because router.js already matched
  // '/app/rooms/:roomId' and mounted the dashboard for it (page load,
  // refresh, or browser back/forward) — the address bar is already
  // correct, so skip pushing a new history entry. Every other caller
  // (clicking a DM, opening from search, etc.) is a real navigation and
  // should push, so the room gets its own back/forward-able, shareable
  // URL — the whole point of giving each chat its own route.
  function openRoom(roomId, { fromRoute = false } = {}) {
    const room = dms.find(d => d.id === roomId);
    if (!room) return toast('Conversation not found');
    const loadToken = ++_roomLoadToken;
    currentRoom = room;
    clearTypingAll();
    const targetPath = `/app/rooms/${room.id}`;
    if (!fromRoute && window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    _roomHasMessages = false;
    currentRoomMembers = []; // stale until the fresh 'room_state' event for this room arrives
    closeMentionSuggest();
    clearUnread(room.id);
    document.querySelectorAll('.dm-item').forEach(el => el.classList.remove('active'));
    const el = document.querySelector(`[data-room-id="${room.id}"]`);
    if (el) el.classList.add('active');

    showMainView('chat');
    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
    showMobileDetail();

    // DMs and group chats have no server-wide member list to show.
    document.getElementById('member-list-toggle-btn').style.display = 'none';
    document.getElementById('member-list-toggle-btn').classList.remove('active');
    document.getElementById('member-list-panel').style.display = 'none';
    document.getElementById('member-list-panel').classList.remove('force-open');

    wsJoin(room.id);

    const name = room.display_name || room.name || 'Unknown';
    const chAvatar = document.getElementById('ch-avatar');
    chAvatar.textContent = name[0].toUpperCase();
    chAvatar.style.background = hashColor(name);
    chAvatar.innerHTML = '';
    chAvatar.textContent = name[0].toUpperCase();
    chAvatar.style.background = hashColor(name);
    if (room._otherId) chAvatar.innerHTML = identiconImg(room._otherId);
    document.getElementById('chat-room-name-text').textContent = room.is_group ? name : ('@' + name);
    document.getElementById('msg-input').placeholder = 'Message ' + (room.is_group ? name : ('@' + name));

    if (room._otherId) {
      api('GET', `/users/${room._otherId}`).then(udata => {
        if (loadToken !== _roomLoadToken) return; // a newer room open superseded this one
        if (udata?.user) {
          const status = udata.user.status || 'offline';
          const dot = document.getElementById('ch-status-dot');
          if (dot) dot.className = `ch-status-dot ${pipClass(status)}`;
          const statusText = presenceLabel(status).toLowerCase();
          const text = document.getElementById('chat-status-text');
          if (text) text.textContent = statusText;
          const chAvatarEl = document.getElementById('ch-avatar');
          if (udata.user.avatar) {
            chAvatarEl.innerHTML = `<img src="${versionedMediaUrl(udata.user.avatar)}" style="width:100%;height:100%;object-fit:cover;" />`;
          } else {
            chAvatarEl.innerHTML = identiconImg(room._otherId);
            chAvatarEl.style.background = hashColor(name);
          }
        }
      });
    }

    const container = document.getElementById('messages-container');
    container.innerHTML = `<div style="color:var(--text-muted);padding:32px;text-align:center">Loading...</div>`;
    api('GET', `/rooms/${room.id}/messages`).then(async data => {
      if (loadToken !== _roomLoadToken) return; // a newer room open superseded this one — don't touch the DOM
      container.innerHTML = '';
      window._lastMsgUserId = null;
      window._lastMsgTime = 0;
      window._lastMsgDate = null;
      if (data?.messages?.length) {
        _roomHasMessages = true;
        for (const m of data.messages) {
          if (loadToken !== _roomLoadToken) return; // bail mid-loop if superseded
          await appendMessage(m);
        }
        scrollToBottom();
      } else {
        const otherName = room.display_name || room.name || 'Unknown';
        container.innerHTML = `
          <div class="conversation-start">
            <div class="start-header">
              <h3>This is the start of your legendary conversation with</h3>
              <h1>@${escapeHtml(otherName)}.</h1>
            </div>
          </div>
        `;
        _roomHasMessages = false;
      }
    });
  }

  api = async function api(method, path, body) {
    try {
      const res = await fetch(API + '/api' + path, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: body ? JSON.stringify(body) : undefined
      });
      if (res.status === 401) { logout(); return null; }
      return res.json();
    } catch {
      return null;
    }
  }

  function wsJoin(roomId) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'join_room', room_id: roomId }));
    } else {
      pendingJoins.push(roomId);
    }
  }

  let _wsOpening = false;
  connectWS = async function () {
    if (_wsOpening) return;
    _wsOpening = true;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    // Prefer a one-time 30s ticket so the long-lived login token never appears
    // in the WebSocket URL (URLs end up in server/proxy logs). Falls back to
    // the token if the ticket request fails.
    let wsQuery = `token=${encodeURIComponent(token)}`;
    try {
      const tr = await fetch('/api/auth/ws-ticket', { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
      if (tr.ok) {
        const tj = await tr.json();
        if (tj && tj.ticket) wsQuery = `ticket=${encodeURIComponent(tj.ticket)}`;
      }
    } catch (_) { /* fall back to token */ }
    _wsOpening = false;
    ws = new WebSocket(`${proto}://${location.host}/ws?${wsQuery}`);

    ws.onopen = () => {
      wsReady = true;
      dms.forEach(r => ws.send(JSON.stringify({ type: 'join_room', room_id: r.id })));
      [...new Set(pendingJoins)].forEach(id => ws.send(JSON.stringify({ type: 'join_room', room_id: id })));
      pendingJoins = [];
    };

    ws.onmessage = async (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }

      if (window.ServerSettings && /^(server_|channel_)/.test(msg.type)) ServerSettings.handleEvent(msg);
      switch (msg.type) {
        case 'new_message': {
          const m = msg.message;
          // WS and POST can race for the sender. Do not discard our own
          // broadcast; appendMessage() is idempotent and will de-duplicate
          // against an already-rendered row.
          if (sentMsgIds.has(m.id)) sentMsgIds.delete(m.id);
          if (m.user_id !== currentUser.id) {
            if (currentRoom?.id === m.room_id) clearTypingUser(m.user_id);
            clearDmTyping(m.room_id, m.user_id);
          }

          // Sound for anything from someone else, unless we're actively
          // looking at that exact room right now (a focused, open
          // conversation doesn't need an audio nudge on top of the message
          // just appearing). Rooms we're already joined to over the socket
          // (every DM, on connect) get this broadcast directly; a mention in
          // one of those would otherwise also trigger the dedicated 'mention'
          // event below for the same message, so notifiedMsgIds dedupes
          // that down to a single sound.
          if (m.user_id !== currentUser.id && !notifiedMsgIds.has(m.id)) {
            const roomOpenAndFocused = currentRoom?.id === m.room_id && document.hasFocus();
            if (!roomOpenAndFocused) { playNotificationSound(); markNotified(m.id); }
          }

          if (currentRoom?.id === m.room_id) {
            if (!_roomHasMessages) {
              document.getElementById('messages-container').innerHTML = '';
              _roomHasMessages = true;
            }
            await appendMessage(m);
            scrollToBottom();
          } else {
            markUnread(m.room_id);
            const dm = dms.find(d => d.id === m.room_id);
            if (dm) {
              (async () => {
                let preview = m.msg_type === 'voice'
                  ? 'Voice message'
                  : await decryptDmPreview(m.content, m.nonce, dm._otherId, null, dm.id, m.key_envelopes, m.user_id);
                if (!preview && m.attachments && m.attachments.length) {
                  preview = 'Attachment';
                }
                dm.last_message = preview || 'Attachment';
                dm.last_message_at = m.created_at;
                dms = [dm, ...dms.filter(d => d.id !== dm.id)];
                renderDMList();
              })();
            } else {
              loadDMs();
            }
          }
          break;
        }

        case 'message_edited': {
          const cached = window._messagesById.get(msg.message_id);
          const apply = async () => {
            let plaintext = msg.content;
            if (msg.nonce) {
              const opened = await decryptRoomText(msg.content, msg.nonce, msg.key_envelopes, msg.room_id, msg.user_id);
              plaintext = opened !== null ? opened : '🔒 Failed to decrypt';
            }
            if (cached) { cached.content = plaintext; cached.nonce = msg.nonce; cached.key_envelopes = msg.key_envelopes; cached.edited_at = msg.edited_at; }
            const el = document.querySelector(`[data-msg-id="${msg.message_id}"] .msg-text`);
            if (el) el.innerHTML = renderMessageMarkdown(plaintext) + '<span class="edited-tag">(edited)</span>';
          };
          apply().catch(() => {});
          break;
        }

        case 'message_deleted': {
          const row = document.querySelector(`[data-msg-id="${msg.message_id}"]`);
          const cached = window._messagesById.get(msg.message_id);
          // Media must never remain visible after deletion, regardless of a
          // stale keep_placeholder flag. Only plain text replies get a tombstone.
          const hasMedia = !!(cached?.attachments?.length) || !!row?.querySelector('.msg-attachments, .voice-msg-bubble');
          const keepPlaceholder = !!msg.keep_placeholder && !hasMedia;
          if (cached) {
            cached.deleted = true;
            cached.content = '[deleted]';
            cached.nonce = null;
            cached.attachments = null;
          }
          if (!row) {
            window._messagesById.delete(msg.message_id);
            break;
          }
          const container = document.getElementById('messages-container');
          const wasNearBottom = container ? isNearBottom(container) : false;
          if (keepPlaceholder) {
            const textEl = row.querySelector('.msg-text');
            if (textEl) { textEl.textContent = 'Message deleted'; textEl.classList.add('deleted'); }
            row.querySelector('.msg-attachments')?.remove();
            row.querySelector('.voice-msg-bubble')?.remove();
            row.querySelector('.msg-actions')?.remove();
            revokeRowObjectUrls(row);
            row.classList.add('deleted');
          } else {
            revokeRowObjectUrls(row);
            row.querySelectorAll('img').forEach(img => { try { img.removeAttribute('src'); } catch (_) {} });
            row.remove();
            window._messagesById.delete(msg.message_id);
            if (container && wasNearBottom) scrollToBottom();
            if (container && !container.querySelector('.msg-row')) {
              const otherName = currentRoom?.display_name || currentRoom?.name || 'Unknown';
              container.innerHTML = `<div class="conversation-start"><div class="start-header"><h3>This is the start of your legendary conversation with</h3><h1>@${escapeHtml(otherName)}.</h1></div></div>`;
              _roomHasMessages = false;
            }
          }
          break;
        }

        case 'typing':
          if (msg.user_id !== currentUser.id) {
            if (msg.room_id === currentRoom?.id) showTyping(msg.display_name || msg.username, msg.user_id);
            setDmTyping(msg.room_id, msg.display_name || msg.username, msg.user_id);   // dots in the DM list
          }
          break;

        case 'presence_update': {
          console.log(`[Presence] Received update for user ${msg.user_id} status ${msg.status}`);
          updatePresence(msg.user_id, msg.status);
          updateFriendStatus(msg.user_id, msg.status);
          if (msg.status === 'offline' || msg.status === 'invisible') {
            clearDmTypingForUser(msg.user_id);
            clearTypingUser(msg.user_id);
          }
          break;
        }

        case 'profile_updated': {
          handleProfileUpdated(msg);
          break;
        }

        case 'badges_updated': {
          // An admin changed someone's badges: re-fetch so every chat
          // header / list / popout showing that user updates in place.
          Badges.invalidate(msg.user_id);
          if (typeof adminOnBadgesUpdated === 'function') adminOnBadgesUpdated(msg.user_id);
          break;
        }

        case 'self_status': {
          // One of this user's OTHER sessions changed status (or the
          // server pushed back the persisted preference after a
          // reconnect) — sync this session's UI without re-broadcasting.
          applySelfStatus(msg.status);
          break;
        }

        case 'room_state': {
          if (msg.room_id === currentRoom?.id) {
            currentRoomMembers = msg.members.map(m => ({ id: m.id, username: m.username, display_name: m.display_name, avatar: m.avatar, public_key: m.public_key || null }));
          if (currentRoom?.id === msg.room_id) { _roomMembersCache.delete(msg.room_id); document.querySelectorAll('#messages-container [data-msg-id]').forEach(row => { const cached = window._messagesById.get(row.dataset.msgId); if (cached?.attachments?.some(a => a.encrypted)) decryptAttachmentForRow(cached, row).catch(() => {}); }); }
            msg.members.forEach(m => {
              if (m.id !== currentUser.id) {
                updatePresence(m.id, m.status);
                updateFriendStatus(m.id, m.status);
              }
            });
          }
          break;
        }

        case 'mention': {
          // Targeted ping from the server for a message that mentions us —
          // fires even if we don't have that room open/joined right now
          // (e.g. a group room we haven't opened this session). No message
          // content is ever included (the server can't see it for E2EE
          // rooms anyway) — just enough to notify. notifiedMsgIds dedupes
          // against the room broadcast above when both reach us for the
          // same message (always true for DMs, which we're joined to on
          // connect).
          if (msg.from?.id !== currentUser.id) {
            if (!notifiedMsgIds.has(msg.message_id)) { playNotificationSound(); markNotified(msg.message_id); }
            toast(`💬 ${msg.from?.display_name || msg.from?.username || 'Someone'} mentioned you`);
            if (currentRoom?.id !== msg.room_id && !mentionInbox.some(x => x.message_id === msg.message_id)) {
              mentionInbox.unshift({ room_id: msg.room_id, message_id: msg.message_id, from: msg.from, at: Date.now() });
              if (mentionInbox.length > 50) mentionInbox.length = 50;
              updateInboxBadge();
            }
          }
          break;
        }

        case 'message_request': handleMessageRequestEvent(msg); break;
        case 'message_request_sent': handleMessageRequestSentEvent(msg); break;
        case 'message_request_updated': handleMessageRequestUpdatedEvent(msg); break;
        case 'key_changed': handleKeyChangedEvent(msg); break;

        case 'dm_created': {
          if (!dms.find(d => d.id === msg.room_id)) {
            const other = msg.with_user;
            const newDm = {
              id: msg.room_id,
              is_dm: 1,
              display_name: other.display_name || other.username,
              _otherId: other.id,
              _status: 'offline',
              _avatar: other.avatar || null,
              _avatarDecoration: cosmeticId(other.avatar_decoration),
              last_message: null,
              last_message_at: null
            };
            dms = [newDm, ...dms];
            renderDMList();
            wsJoin(msg.room_id);
            api('GET', `/users/${other.id}`).then(u => {
              newDm._status = u?.user?.status || 'offline';
              newDm._avatar = u?.user?.avatar || null;
              newDm._username = u?.user?.username || other.username || '';
              newDm._profileEffect = !!u?.user?.profile_effect;
              newDm._avatarDecoration = cosmeticId(u?.user?.avatar_decoration);
              renderDMList();
            });
          }
          break;
        }

        case 'friend_request': {
          const r = msg.request;
          if (!friendRequests.incoming.find(x => x.id === r.id)) {
            friendRequests.incoming = [r, ...friendRequests.incoming];
            updateFriendsBadge();
            if (document.getElementById('friends-panel').style.display === 'flex') renderFriendsList();
            playNotificationSound();
            toast(`👋 ${r.from_name || r.from_username} sent you a friend request`);
          }
          break;
        }

        case 'friend_accepted': {
          const f = msg.friend;
          friendRequests.incoming = friendRequests.incoming.filter(r => r.id !== msg.request_id);
          friendRequests.outgoing = friendRequests.outgoing.filter(r => r.id !== msg.request_id);
          if (f && !friends.find(x => x.id === f.id)) friends = [...friends, f];
          updateFriendsBadge();
          if (document.getElementById('friends-panel').style.display === 'flex') renderFriendsList();
          if (f) { playNotificationSound(); toast(`✅ ${f.display_name || f.username} accepted your friend request`); }
          break;
        }

        case 'friend_request_declined': {
          friendRequests.outgoing = friendRequests.outgoing.filter(r => r.id !== msg.request_id);
          updateFriendsBadge();
          if (document.getElementById('friends-panel').style.display === 'flex') renderFriendsList();
          break;
        }

        case 'friend_request_cancelled': {
          friendRequests.incoming = friendRequests.incoming.filter(r => r.id !== msg.request_id);
          updateFriendsBadge();
          if (document.getElementById('friends-panel').style.display === 'flex') renderFriendsList();
          break;
        }

        case 'friend_removed': {
          friends = friends.filter(f => f.id !== msg.user_id);
          if (document.getElementById('friends-panel').style.display === 'flex') renderFriendsList();
          break;
        }

        case 'connected':
          // The server is the source of truth for the manually-chosen
          // status preference and doesn't reset it on reconnect anymore —
          // sync it in here so a refresh can't drift this session's UI
          // away from what's actually persisted (e.g. showing "Online"
          // locally right after a refresh when DND was what was saved).
          if (msg.user?.status) applySelfStatus(msg.user.status);
          break;

        // ─── Servers ───────────────────────────────────────
        case 'server_joined': {
          loadServers();
          break;
        }
        case 'server_member_joined': {
          if (currentServerId === msg.server_id) renderServerMembersIfOpen();

          // A server member is also added to every server channel. Refresh the
          // active room's member/key state immediately so E2EE envelopes for
          // messages sent after the join include the new member. Without this,
          // currentRoomMembers/_roomMembersCache can still describe the old
          // membership and the next encrypted messages can become unreadable
          // to the newly joined client (or show as "Failed to decrypt").
          if (currentRoom?.server_id === msg.server_id) {
            _roomMembersCache.delete(currentRoom.id);
            wsJoin(currentRoom.id);
          }
          break;
        }
        case 'server_updated': {
          const idx = servers.findIndex(s => s.id === msg.server.id);
          if (idx !== -1) servers[idx] = { ...servers[idx], ...msg.server };
          renderServerRail();
          if (idx !== -1 && window.ServerSettings) ServerSettings.syncServer(servers[idx]);
          if (currentServerId === msg.server.id) {
            document.getElementById('server-panel-name').textContent = msg.server.name;
          }
          break;
        }
        case 'server_deleted':
        case 'server_left': {
          if (window.ServerSettings && ServerSettings.serverId() === msg.server_id) ServerSettings.destroy();
          servers = servers.filter(s => s.id !== msg.server_id);
          renderServerRail();
          if (currentServerId === msg.server_id) { showDMView(); toast('You are no longer in that server'); }
          break;
        }
        case 'server_member_left':
        case 'server_member_kicked':
        case 'server_member_banned': {
          if (msg.user_id === currentUser.id && msg.server_id) {
            if (window.ServerSettings && ServerSettings.serverId() === msg.server_id) ServerSettings.destroy();
            servers = servers.filter(s => s.id !== msg.server_id);
            renderServerRail();
            if (currentServerId === msg.server_id) {
              showDMView();
              toast(msg.type === 'server_member_kicked' ? 'You were kicked from that server' : msg.type === 'server_member_banned' ? 'You were banned from that server' : 'You left that server');
            }
          } else if (currentServerId === msg.server_id) {
            renderServerMembersIfOpen();
          }
          break;
        }
        case 'server_member_updated': {
          if (currentServerId === msg.server_id) renderServerMembersIfOpen();
          // Our own roles may have changed — refresh permissions (settings
          // access, channel visibility) from the server.
          if (msg.user_id === currentUser.id && currentServerId === msg.server_id) { syncServerSettingsServer(); loadServerChannels(currentServerId); }
          break;
        }
        case 'server_role_created':
        case 'server_role_updated':
        case 'server_role_deleted': {
          if (currentServerId === msg.server_id) { loadServerRoles(); syncServerSettingsServer(); loadServerChannels(currentServerId); }
          break;
        }
        // Ownership moved to another member: is_owner / permissions changed for
        // both of them (and the owner crown moves in the member list).
        case 'server_ownership_changed': {
          if (currentServerId === msg.server_id) {
            renderServerMembersIfOpen();
            syncServerSettingsServer();
            loadServerChannels(currentServerId);
          } else {
            loadServers();
          }
          if (msg.owner_id === currentUser.id) toast('You are now the owner of this server');
          break;
        }
        // Categories, ordering and channel permission overrides changed.
        case 'server_channels_refresh': {
          if (currentServerId === msg.server_id) loadServerChannels(currentServerId);
          break;
        }
        // The server stopped letting us see a channel we had open.
        case 'room_access_revoked': {
          if (currentRoom?.id === msg.room_id) {
            currentRoom = null;
            document.getElementById('chat-view').style.display = 'none';
            toast('You no longer have access to that channel');
          }
          break;
        }
        case 'channel_created': {
          if (currentServerId === msg.server_id && !serverChannels.find(c => c.id === msg.channel.id)) {
            serverChannels = [...serverChannels, msg.channel].sort((a, b) => (a.position || 0) - (b.position || 0));
            renderChannelList();
          }
          break;
        }
        case 'channel_updated': {
          if (currentServerId === msg.server_id) {
            const ci = serverChannels.findIndex(c => c.id === msg.channel.id);
            if (ci !== -1) { serverChannels[ci] = { ...serverChannels[ci], ...msg.channel }; renderChannelList(); }
            if (currentRoom?.id === msg.channel.id) {
              document.getElementById('chat-room-name-text').textContent = '# ' + msg.channel.name;
            }
          }
          break;
        }
        case 'channel_deleted': {
          if (currentServerId === msg.server_id) {
            serverChannels = serverChannels.filter(c => c.id !== msg.channel_id);
            renderChannelList();
            if (currentRoom?.id === msg.channel_id) {
              currentRoom = null;
              document.getElementById('chat-view').style.display = 'none';
            }
          }
          break;
        }

        // ─── Group chats ───────────────────────────────────
        case 'group_created': {
          if (!dms.find(d => d.id === msg.group.id)) {
            dms = [{ ...msg.group, id: msg.group.id, is_dm: 1, is_group: 1, display_name: msg.group.name, _avatar: msg.group.icon || null }, ...dms];
            renderDMList();
            wsJoin(msg.group.id);
            toast(`Added to group "${msg.group.name}"`);
          }
          break;
        }
        case 'group_updated': {
          const idx = dms.findIndex(d => d.id === msg.group.id);
          if (idx !== -1) {
            dms[idx] = { ...dms[idx], name: msg.group.name, display_name: msg.group.name, icon: msg.group.icon, _avatar: msg.group.icon || null };
            renderDMList();
          }
          if (currentRoom?.id === msg.group.id) {
            _roomMembersCache.delete(msg.group.id);
            wsJoin(msg.group.id);
            document.getElementById('chat-room-name-text').textContent = msg.group.name;
          }
          break;
        }
        case 'group_member_added':
        case 'group_member_removed':
        case 'group_member_left': {
          _roomMembersCache.delete(msg.group_id);
          if (currentRoom?.id === msg.group_id) wsJoin(msg.group_id);
          if (msg.type !== 'group_member_added' && msg.user_id === currentUser.id) {
            dms = dms.filter(d => d.id !== msg.group_id);
            renderDMList();
            if (currentRoom?.id === msg.group_id) { currentRoom = null; document.getElementById('chat-view').style.display = 'none'; }
            toast('You left the group');
          }
          break;
        }
        case 'group_deleted': {
          dms = dms.filter(d => d.id !== msg.group_id);
          renderDMList();
          if (currentRoom?.id === msg.group_id) { currentRoom = null; document.getElementById('chat-view').style.display = 'none'; toast('This group was deleted'); }
          break;
        }
      }
    };

    ws.onclose = () => {
      wsReady = false;
      clearAllDmTyping();
      clearTypingAll();
      setTimeout(connectWS, 2000);
    };
  };

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  E2EE HELPERS
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  function base64ToUint8Array(b64) {
    try { return nacl.util.decodeBase64(b64); } catch { return null; }
  }
  function uint8ArrayToBase64(arr) {
    try { return nacl.util.encodeBase64(arr); } catch { return ''; }
  }

  function deriveSharedKey(otherPublicKeyB64, myPrivateKeyB64) {
    const otherPub = base64ToUint8Array(otherPublicKeyB64);
    const myPriv = base64ToUint8Array(myPrivateKeyB64);
    if (!otherPub || !myPriv) return null;
    return nacl.box.before(otherPub, myPriv);
  }

  function encryptMessage(plaintext, sharedKey) {
    if (!sharedKey) return { ciphertext: null, nonce: null };
    const nonce = nacl.randomBytes(24);
    const encrypted = nacl.secretbox(
      nacl.util.decodeUTF8(plaintext),
      nonce,
      sharedKey
    );
    return { ciphertext: uint8ArrayToBase64(encrypted), nonce: uint8ArrayToBase64(nonce) };
  }

  function decryptMessage(ciphertextB64, nonceB64, sharedKey) {
    if (!ciphertextB64 || !nonceB64 || !sharedKey) return null;
    const decrypted = nacl.secretbox.open(
      base64ToUint8Array(ciphertextB64),
      base64ToUint8Array(nonceB64),
      sharedKey
    );
    if (!decrypted) return null;
    return nacl.util.encodeUTF8(decrypted);
  }

  getPublicKey = async function getPublicKey(userId) {
    try {
      const res = await api('GET', `/users/${userId}`);
      return res?.user?.public_key || null;
    } catch { return null; }
  }

  const _sharedKeyCache = new Map();
  const _roomMembersCache = new Map();

  async function getRoomEncryptionMembers(roomId) {
    // A room/member snapshot can arrive before the public-key fields are
    // populated (or remain cached from before a contact finished setup).
    // Reuse it, but hydrate missing keys from the authoritative user endpoint
    // before encryption instead of failing immediately on an incomplete list.
    let members = _roomMembersCache.get(roomId) || [];
    const cachedComplete = members.length && members.every(m => m.id === currentUser.id || !!m.public_key);
    if (!cachedComplete) {
      if (!members.length && currentRoom?.id === roomId && currentRoomMembers.length) {
        members = currentRoomMembers.slice();
      }
      if (!members.length) {
        const room = dms.find(d => d.id === roomId);
        if (room?.is_group) {
          const data = await api('GET', `/groups/${encodeURIComponent(roomId)}`);
          members = data?.group?.members || [];
        } else if (room?._otherId) {
          const u = await api('GET', `/users/${encodeURIComponent(room._otherId)}`);
          members = u?.user ? [{ id: u.user.id, username: u.user.username, display_name: u.user.display_name, avatar: u.user.avatar, public_key: u.user.public_key }] : [];
        }
      }
    }

    const myPublic = localStorage.getItem('nyxie_public_key_' + currentUser.id);
    const normalized = members.map(m => ({ ...m, public_key: m.public_key || null }));
    if (!normalized.some(m => String(m.id) === String(currentUser.id))) {
      normalized.push({ id: currentUser.id, username: currentUser.username, display_name: currentUser.display_name, public_key: myPublic });
    } else {
      const mine = normalized.find(m => String(m.id) === String(currentUser.id));
      if (mine && !mine.public_key) mine.public_key = myPublic;
    }

    // Fetch missing recipient keys individually. This also repairs stale
    // WebSocket/group snapshots without trusting client-side cached data.
    // _keyLookupFailed separates "the server says this person has no key"
    // (they never finished encryption setup) from "we could not ask" (network
    // or server error), because the right message to the sender differs.
    await Promise.all(normalized.filter(m => String(m.id) !== String(currentUser.id) && !m.public_key).map(async m => {
      m._keyLookupFailed = false;
      try {
        const data = await api('GET', `/users/${encodeURIComponent(m.id)}`);
        if (!data?.user) { m._keyLookupFailed = true; return; }
        if (data.user.public_key) m.public_key = data.user.public_key;
        m.username = data.user.username || m.username;
        m.display_name = data.user.display_name || m.display_name;
      } catch { m._keyLookupFailed = true; }
    }));

    // Keep incomplete results briefly reusable, but re-check missing keys on
    // the next send so a newly registered key is not hidden by a stale cache.
    _roomMembersCache.set(roomId, normalized);
    return normalized;
  }

  function getEnvelopeForUser(envelopes, userId) {
    const env = envelopes && typeof envelopes === 'object' ? envelopes[userId] : null;
    if (!env?.ciphertext || !env?.nonce) return null;
    return env;
  }

  async function createKeyEnvelopes(roomId, secretKeyBytes) {
    const members = await getRoomEncryptionMembers(roomId);
    const myPrivB64 = localStorage.getItem('nyxie_private_key_' + currentUser.id);
    if (!myPrivB64) throw new Error('Your encryption key is unavailable on this device');
    const myPriv = base64ToUint8Array(myPrivB64);
    if (!myPriv) throw new Error('Your encryption key is invalid');
    const envelopes = {};
    for (const member of members) {
      if (!member.public_key) {
        const who = member.display_name || member.username || 'a group member';
        if (member._keyLookupFailed) throw new Error(`Couldn't check ${who}'s encryption key. Check your connection and try again`);
        throw new Error(`${who} hasn't set up encryption yet. They need to log in once on an up-to-date Nyxie before you can message them`);
      }
      if (member.id !== currentUser.id) enforceKeyPin(member);
      const pub = base64ToUint8Array(member.public_key);
      if (!pub) throw new Error('A recipient has an invalid encryption key');
      const shared = nacl.box.before(pub, myPriv);
      const nonce = nacl.randomBytes(24);
      const wrapped = nacl.secretbox(secretKeyBytes, nonce, shared);
      envelopes[member.id] = { ciphertext: uint8ArrayToBase64(wrapped), nonce: uint8ArrayToBase64(nonce) };
    }
    return envelopes;
  }

  async function _unwrapRoomKeyCurrent(roomId, envelopes, senderId = currentUser.id) {
    const env = getEnvelopeForUser(envelopes, currentUser.id);
    if (!env) return null;
    const myPrivB64 = localStorage.getItem('nyxie_private_key_' + currentUser.id);
    if (!myPrivB64) return null;
    const myPriv = base64ToUint8Array(myPrivB64);
    if (!myPriv) return null;

    // Prefer the room cache, but never make decryption depend on a stale
    // member list. This is especially important for attachments because
    // they can be opened after a reconnect or after the member cache was
    // populated without public_key values.
    let senderPub = null;
    const members = await getRoomEncryptionMembers(roomId);
    const sender = members.find(m => m.id === senderId);
    if (sender?.public_key) senderPub = base64ToUint8Array(sender.public_key);

    if (!senderPub && senderId === currentUser.id) {
      senderPub = base64ToUint8Array(localStorage.getItem('nyxie_public_key_' + currentUser.id) || '');
    }

    if (!senderPub && senderId) {
      try {
        const data = await api('GET', `/users/${encodeURIComponent(senderId)}`);
        senderPub = base64ToUint8Array(data?.user?.public_key || '');
      } catch {}
    }

    if (!senderPub) return null;
    const shared = deriveSharedKey(uint8ArrayToBase64(senderPub), myPrivB64);
    if (!shared) return null;
    const wrapped = base64ToUint8Array(env.ciphertext);
    const wrapNonce = base64ToUint8Array(env.nonce);
    if (!wrapped || !wrapNonce || wrapNonce.length !== 24) return null;
    return nacl.secretbox.open(wrapped, wrapNonce, shared) || null;
  }

  // Tries the current keys first; only if that fails does it try retired keys
  // (own keys kept after a rotation, and the sender's earlier public keys), so
  // messages sent before either side rotated stay readable.
  async function unwrapRoomKey(roomId, envelopes, senderId = currentUser.id) {
    const direct = await _unwrapRoomKeyCurrent(roomId, envelopes, senderId);
    if (direct) return direct;
    try { return await _unwrapWithHistory(envelopes, senderId); } catch { return null; }
  }
  const _senderKeyHistoryCache = new Map();
  async function _unwrapWithHistory(envelopes, senderId) {
    const env = getEnvelopeForUser(envelopes, currentUser.id);
    if (!env) return null;
    const wrapped = base64ToUint8Array(env.ciphertext), wn = base64ToUint8Array(env.nonce);
    if (!wrapped || !wn || wn.length !== 24) return null;
    const mine = [localStorage.getItem('nyxie_private_key_' + currentUser.id), ...myRetiredSecrets()].filter(Boolean);
    let hist = _senderKeyHistoryCache.get(senderId);
    if (!hist || Date.now() - hist.at > 300000) {
      const r = await api('GET', `/keys/${encodeURIComponent(senderId)}`);
      hist = { at: Date.now(), keys: [r?.public_key, ...(r?.history || []).map(h => h.public_key)].filter(Boolean) };
      _senderKeyHistoryCache.set(senderId, hist);
    }
    for (const priv of mine) for (const pub of hist.keys) {
      const shared = deriveSharedKey(pub, priv);
      const k = shared && nacl.secretbox.open(wrapped, wn, shared);
      if (k) return k;
    }
    return null;
  }

  async function encryptRoomText(plaintext, roomId) {
    const key = nacl.randomBytes(32);
    const nonce = nacl.randomBytes(24);
    const encrypted = nacl.secretbox(nacl.util.decodeUTF8(plaintext), nonce, key);
    const key_envelopes = await createKeyEnvelopes(roomId, key);
    return { ciphertext: uint8ArrayToBase64(encrypted), nonce: uint8ArrayToBase64(nonce), key_envelopes };
  }

  async function decryptRoomText(ciphertextB64, nonceB64, keyEnvelopes, roomId, senderId = currentUser.id) {
    if (!ciphertextB64 || !nonceB64) return null;
    if (keyEnvelopes) {
      const key = await unwrapRoomKey(roomId, keyEnvelopes, senderId);
      if (key) {
        const opened = nacl.secretbox.open(base64ToUint8Array(ciphertextB64), base64ToUint8Array(nonceB64), key);
        if (opened) return nacl.util.encodeUTF8(opened);
      }
    }
    // Backward compatibility for older 1-to-1 messages that used the
    // original static Diffie-Hellman room key scheme.
    const sharedKey = await getSharedKeyForRoomLegacy(roomId);
    return sharedKey ? decryptMessage(ciphertextB64, nonceB64, sharedKey) : null;
  }

  async function getSharedKeyForRoomLegacy(roomId) {
    if (_sharedKeyCache.has(roomId)) return _sharedKeyCache.get(roomId);
    const dm = dms.find(d => d.id === roomId);
    const otherId = dm ? dm._otherId : null;
    if (!otherId) return null;
    const otherPub = await getPublicKey(otherId);
    const myPriv = localStorage.getItem('nyxie_private_key_' + currentUser.id);
    if (!otherPub || !myPriv) return null;
    const key = deriveSharedKey(otherPub, myPriv);
    if (key) _sharedKeyCache.set(roomId, key);
    return key;
  }

  async function getSharedKeyForRoom(roomId) {
    return getSharedKeyForRoomLegacy(roomId);
  }
  window.nyxieGetRoomEncryptionMembers = getRoomEncryptionMembers;

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  KEY MANAGEMENT (wrap/unwrap, ensureE2EEKeys, etc.)
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  async function deriveKEK(password, saltB64) {
    const salt = saltB64 ? base64ToUint8Array(saltB64) : nacl.randomBytes(16);
    const baseKey = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']
    );
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations: 210000, hash: 'SHA-256' }, baseKey, 256
    );
    return { kek: new Uint8Array(bits), saltB64: uint8ArrayToBase64(salt) };
  }

  function wrapPrivateKey(secretKeyBytes, kek) {
    const nonce = nacl.randomBytes(24);
    const box = nacl.secretbox(secretKeyBytes, nonce, kek);
    return { encrypted_private_key: uint8ArrayToBase64(box), key_nonce: uint8ArrayToBase64(nonce) };
  }

  function unwrapPrivateKey(encryptedB64, nonceB64, kek) {
    return nacl.secretbox.open(base64ToUint8Array(encryptedB64), base64ToUint8Array(nonceB64), kek);
  }

  function promptForPassword(title, subtitle) {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:99999;display:flex;align-items:center;justify-content:center;font-family:Inter,sans-serif;';
      overlay.innerHTML = `
        <div style="background:#151515;border:1px solid #262626;border-radius:14px;padding:28px;width:360px;max-width:90vw;">
          <h3 style="color:#f5f5f5;font-size:1.1rem;margin-bottom:8px;">${title}</h3>
          <p style="color:#8b8b8b;font-size:.85rem;line-height:1.5;margin-bottom:18px;">${subtitle}</p>
          <input type="password" id="_pwPromptInput" placeholder="Your password" style="width:100%;padding:12px;border:1px solid #2c2c2c;border-radius:8px;background:#101010;color:#f5f5f5;font-size:.9rem;outline:none;margin-bottom:14px;box-sizing:border-box;" />
          <div style="display:flex;gap:10px;justify-content:flex-end;">
            <button id="_pwPromptCancel" style="padding:10px 16px;border:none;border-radius:8px;background:#1a1a1a;color:#ccc;cursor:pointer;font-size:.85rem;">Skip for now</button>
            <button id="_pwPromptOk" style="padding:10px 16px;border:none;border-radius:8px;background:#f5f5f5;color:#111;font-weight:600;cursor:pointer;font-size:.85rem;">Unlock</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);
      const input = overlay.querySelector('#_pwPromptInput');
      const finish = (val) => { overlay.remove(); resolve(val); };
      overlay.querySelector('#_pwPromptOk').onclick = () => finish(input.value || null);
      overlay.querySelector('#_pwPromptCancel').onclick = () => finish(null);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(input.value || null); });
      setTimeout(() => input.focus(), 50);
    });
  }

  async function consumePendingPassword() {
    const pw = sessionStorage.getItem('nyxie_pending_pw');
    sessionStorage.removeItem('nyxie_pending_pw');
    return pw || null;
  }

  async function ensureE2EEKeys() {
    const userId = currentUser?.id;
    if (!userId) return;
    if (typeof nacl === 'undefined' || !nacl.box) {
      console.warn('nacl not available — skipping E2EE key setup');
      return;
    }
    const privKeyKey = `nyxie_private_key_${userId}`;
    const pubKeyKey = `nyxie_public_key_${userId}`;
    const privateKeyB64Local = localStorage.getItem(privKeyKey);

    if (privateKeyB64Local) {
      try {
        const secretKey = base64ToUint8Array(privateKeyB64Local);
        const keyPair = nacl.box.keyPair.fromSecretKey(secretKey);
        const publicKeyB64 = uint8ArrayToBase64(keyPair.publicKey);
        localStorage.setItem(pubKeyKey, publicKeyB64);

        const me = await api('GET', '/auth/me');
        const serverUser = me?.user;
        if (serverUser && !serverUser.public_key) {
          await api('PATCH', '/users/me', { public_key: publicKeyB64 });
        } else if (serverUser && serverUser.public_key !== publicKeyB64) {
          // The account's key was rotated on another device: this device's key is now a retired one.
          await adoptRotatedKey(serverUser, privateKeyB64Local);
        }
        if (serverUser && !serverUser.encrypted_private_key) {
          const password = await consumePendingPassword() ??
            await promptForPassword('Back up your encryption key', 'Enter your password once so this device\'s messages stay readable if you sign in elsewhere.');
          if (password) {
            const { kek, saltB64 } = await deriveKEK(password);
            const wrapped = wrapPrivateKey(secretKey, kek);
            await api('PATCH', '/users/me', { public_key: publicKeyB64, encrypted_private_key: wrapped.encrypted_private_key, key_salt: saltB64, key_nonce: wrapped.key_nonce });
          }
        }
      } catch (e) { console.warn('E2EE self-check failed:', e); }
      return;
    }

    let serverUser = null;
    try {
      const me = await api('GET', '/auth/me');
      serverUser = me?.user || null;
    } catch {}

    if (serverUser?.encrypted_private_key && serverUser?.key_salt && serverUser?.key_nonce) {
      let password = await consumePendingPassword();
      let unlocked = false;
      for (let attempt = 0; attempt < 3 && !unlocked; attempt++) {
        if (!password) {
          password = await promptForPassword(
            'Unlock your messages',
            'This device doesn\'t have your encryption key yet. Enter your account password to restore it. The key backup stored on your account is decrypted on this device.'
          );
          if (!password) return;
        }
        try {
          const { kek } = await deriveKEK(password, serverUser.key_salt);
          const secret = unwrapPrivateKey(serverUser.encrypted_private_key, serverUser.key_nonce, kek);
          if (secret) {
            const keyPair = nacl.box.keyPair.fromSecretKey(secret);
            if (uint8ArrayToBase64(keyPair.publicKey) === serverUser.public_key) {
              localStorage.setItem(privKeyKey, uint8ArrayToBase64(secret));
              localStorage.setItem(pubKeyKey, serverUser.public_key);
              restoreKeyHistory(serverUser, kek);
              unlocked = true;
              toast('🔓 Encryption key restored');
              break;
            }
          }
        } catch (e) { console.warn('Unlock attempt failed:', e); }
        toast('❌ Incorrect password — try again');
        password = null;
      }
      return;
    }

    const keyPair = nacl.box.keyPair();
    const privateKeyB64 = uint8ArrayToBase64(keyPair.secretKey);
    const publicKeyB64 = uint8ArrayToBase64(keyPair.publicKey);
    localStorage.setItem(privKeyKey, privateKeyB64);
    localStorage.setItem(pubKeyKey, publicKeyB64);

    const password = await consumePendingPassword() ??
      await promptForPassword('Set up encryption', 'Enter your password to protect your new encryption key so it can sync safely to other devices.');
    try {
      if (password) {
        const { kek, saltB64 } = await deriveKEK(password);
        const wrapped = wrapPrivateKey(keyPair.secretKey, kek);
        await api('PATCH', '/users/me', { public_key: publicKeyB64, encrypted_private_key: wrapped.encrypted_private_key, key_salt: saltB64, key_nonce: wrapped.key_nonce });
        toast('🔑 New encryption keys generated');
      } else {
        await api('PATCH', '/users/me', { public_key: publicKeyB64 });
        toast('🔑 New encryption keys generated (not backed up)');
      }
    } catch { /* ignore */ }
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  DECRYPT DM PREVIEW, LOAD DMs, RENDER DM LIST
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  async function decryptDmPreview(content, nonce, otherId, otherPublicKey, roomId, keyEnvelopes, senderId) {
    if (!content) return '';
    if (!nonce) return content;
    const roomIdToUse = roomId || currentRoom?.id;
    if (keyEnvelopes && roomIdToUse) {
      const decrypted = await decryptRoomText(content, nonce, keyEnvelopes, roomIdToUse, senderId || otherId || currentUser.id);
      if (decrypted !== null) return decrypted;
    }
    const pub = otherPublicKey || (otherId ? await getPublicKey(otherId) : null);
    const priv = localStorage.getItem('nyxie_private_key_' + currentUser.id);
    if (!pub || !priv) return 'Encrypted message';
    const sharedKey = deriveSharedKey(pub, priv);
    if (!sharedKey) return 'Shared key failed';
    const decrypted = decryptMessage(content, nonce, sharedKey);
    return decrypted !== null ? decrypted : 'Encrypted message';
  }

  async function loadDMs() {
    const data = await api('GET', '/rooms');
    if (!data) return;
    const fresh = (data.rooms || []).filter(r => r.is_dm || r.is_dm === 1);
    await Promise.all(fresh.map(async dm => {
      let otherPublicKey = null;
      if (dm._otherId) {
        const udata = await api('GET', `/users/${dm._otherId}`);
        dm._status = udata?.user?.status || 'offline';
        dm._avatar = udata?.user?.avatar || null;
        dm._username = udata?.user?.username || '';
        dm._profileEffect = !!udata?.user?.profile_effect;
        dm._avatarDecoration = cosmeticId(udata?.user?.avatar_decoration);
        otherPublicKey = udata?.user?.public_key || null;
      } else if (dm.is_group) {
        dm._avatar = dm.icon || null;
      }
      if (dm.last_message_nonce) {
        let preview = await decryptDmPreview(dm.last_message, dm.last_message_nonce, dm._otherId, otherPublicKey, dm.id, dm.last_message_key_envelopes, dm.last_message_user_id);
        if (!preview) preview = 'Attachment';
        dm.last_message = preview;
      } else if (dm.last_message_at) {
        // There was a last message but it has no content (e.g. attachment-only)
        dm.last_message = dm.last_message || 'Attachment';
      }
    }));
    dms = fresh;
    renderDMList();
    dms.forEach(d => wsJoin(d.id));
  }

  // Small stroke-style icon prefixes for the fixed status labels that
  // stand in for dm.last_message (see loadDMs / decryptDmPreview / the
  // WS handler above) when there's no plaintext to show — matched
  // exactly, not by substring, so real message text starting with the
  // same words is never mistaken for one of these.
  const DM_PREVIEW_ICONS = {
    'Voice message': '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style="flex-shrink:0;"><path d="M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3z"/><path d="M19 11a1 1 0 0 0-2 0 5 5 0 0 1-10 0 1 1 0 0 0-2 0 7 7 0 0 0 6 6.92V20H9a1 1 0 0 0 0 2h6a1 1 0 0 0 0-2h-2v-2.08A7 7 0 0 0 19 11z"/></svg>',
    'Attachment': '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M21.44 11.05l-9.19 9.19a5 5 0 0 1-7.07-7.07l9.19-9.19a3 3 0 1 1 4.24 4.24L9.41 17.41a1 1 0 0 1-1.41-1.41l8.49-8.49"/></svg>',
    'Encrypted message': '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    'Shared key failed': '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>'
  };

  // ─── Typing indicator in the DM list ────────────────────
  // Uses the same 'typing' WebSocket event as the open chat: the server delivers
  // it for every DM we've joined, so the sidebar can show it for conversations
  // that aren't open. State is per room and per user (a group can have several
  // typists) and only the affected row's preview line is patched — never the
  // whole list — so avatars, status pips and profile effects aren't rebuilt.
  const TYPING_EXPIRE_MS = 5000;   // senders ping every ~2.5s while typing
  const dmTyping = {};             // roomId -> Map(userId -> display name)
  const dmTypingTimers = {};       // `${roomId}:${userId}` -> timeout id
  function setDmTyping(roomId, name, userId) {
    if (!dms.some(d => d.id === roomId)) return;
    const key = userId || name;
    const users = dmTyping[roomId] || (dmTyping[roomId] = new Map());
    const changed = users.get(key) !== name;
    users.set(key, name);
    const tk = roomId + ':' + key;
    clearTimeout(dmTypingTimers[tk]);
    dmTypingTimers[tk] = setTimeout(() => clearDmTyping(roomId, key), TYPING_EXPIRE_MS);
    if (changed) patchDmPreview(roomId);
  }
  // Clears one typist, or everyone in the room when userId is omitted.
  function clearDmTyping(roomId, userId) {
    const users = dmTyping[roomId];
    if (!users) return;
    let changed = false;
    for (const k of (userId ? [userId] : [...users.keys()])) {
      const tk = roomId + ':' + k;
      clearTimeout(dmTypingTimers[tk]);
      delete dmTypingTimers[tk];
      if (users.delete(k)) changed = true;
    }
    if (!users.size) delete dmTyping[roomId];
    if (changed) patchDmPreview(roomId);
  }
  function clearDmTypingForUser(userId) {
    for (const roomId of Object.keys(dmTyping)) clearDmTyping(roomId, userId);
  }
  function clearAllDmTyping() {
    for (const roomId of Object.keys(dmTyping)) clearDmTyping(roomId);
  }

  const DM_TYPING_EMPTY_PREVIEW = '<i style="color:var(--text-muted)">No messages yet</i>';
  // The preview line of a DM row is always the last-message preview; typing is
  // shown inside the avatar's status pip instead (see dmPipHtml).
  function dmPreviewHtml(dm) {
    const previewIcon = dm.last_message ? DM_PREVIEW_ICONS[dm.last_message] : null;
    return dm.last_message
      ? (previewIcon
        ? `<span style="display:inline-flex;align-items:center;gap:4px;">${previewIcon}${escapeHtml(dm.last_message)}</span>`
        : escapeHtml(dm.last_message.slice(0, 50)))
      : DM_TYPING_EMPTY_PREVIEW;
  }
  // Status pip of a DM row. While someone is typing, the pip turns into a small
  // pill with three animated dots inside it (Discord style) instead of the
  // status icon. Group DMs have no pip, so they only get one while typing.
  const PIP_TYPING_DOTS = '<span class="pip-typing"><i></i><i></i><i></i></span>';
  function renderDMList() { _renderDMListRaw(); applySidebarFilter(); }
  function dmPipHtml(dm, status, typing) {
    if (dm.is_group && !typing) return '';
    return `<div class="status-pip ${pipClass(status)}${typing ? ' is-typing' : ''}" data-uid-pip="${dm._otherId||''}">${typing ? PIP_TYPING_DOTS : ''}</div>`;
  }
  function patchDmPreview(roomId) {
    const dm = dms.find(d => d.id === roomId);
    if (!dm) return;
    const item = document.querySelector(`#dm-list .dm-item[data-room-id="${CSS.escape(roomId)}"]`);
    const wrap = item && item.querySelector('.dm-avatar-wrap');
    if (!wrap) return renderDMList();   // row not drawn yet (e.g. list was empty)
    const typing = !!dmTyping[roomId];
    const pip = wrap.querySelector('.status-pip');
    if (typing) {
      if (pip && pip.classList.contains('is-typing')) return;   // already animating, don't restart it
      const html = dmPipHtml(dm, dm._status || 'offline', true);
      if (pip) pip.outerHTML = html; else wrap.insertAdjacentHTML('beforeend', html);
    } else if (pip) {
      if (dm.is_group) pip.remove();
      else pip.outerHTML = dmPipHtml(dm, dm._status || 'offline', false);
    }
  }

  function _renderDMListRaw() {
    const list = document.getElementById('dm-list');
    if (!dms.length) {
      list.innerHTML = `<div class="dm-empty">No conversations yet</div>`;
      return;
    }
    list.innerHTML = dms.map(dm => {
      const name = dm.display_name || dm.name || 'Unknown';
      const status = dm._status || 'offline';
      const unread = unreadCounts[dm.id] || 0;
      const time = dm.last_message_at ? fmtTime(dm.last_message_at) : '';
      const isActive = currentRoom?.id === dm.id;
      const isTyping = !!dmTyping[dm.id];
      const previewHtml = dmPreviewHtml(dm);
      let avatarHtml = dm._otherId ? identiconImg(dm._otherId) : name[0].toUpperCase();
      if (dm._avatar) {
        avatarHtml = `<img src="${versionedMediaUrl(dm._avatar)}" style="width:100%;height:100%;object-fit:cover;" />`;
      }
      const dmAvatar = `<div class="dm-avatar" style="background:${hashColor(name)}">${avatarHtml}</div>`;
      const chk = `<div class="dm-checkbox" onclick="event.stopPropagation();toggleDMSelect('${dm.id}',this.closest('.dm-item'))"></div>`;
      return `<div class="dm-item${isActive ? ' active' : ''}" data-room-id="${dm.id}"
        onclick="window.selectModeActive?toggleDMSelect('${dm.id}',this):openRoom('${dm.id}')"
        oncontextmenu="showCtxMenu(event,'${dm.id}')">
        ${chk}
        <div class="dm-avatar-wrap"${dm._otherId ? ` data-fx-uid="${dm._otherId}"` : ''}>
          ${dm._profileEffect ? AVATAR_FX_HTML : ''}
          ${dm._otherId ? avatarDecorationHtml(dm._avatarDecoration, dm._otherId) : ''}
          ${dmAvatar}
          ${dmPipHtml(dm, status, isTyping)}
        </div>
        <div class="dm-content">
          <div class="dm-top">
            <div class="dm-name">${escapeHtml(name)}</div>
            <div style="display:flex;align-items:center;gap:4px;flex-shrink:0">
              ${unread ? `<span class="dm-badge">${unread}</span>` : ''}
              <span class="dm-time">${time}</span>
            </div>
          </div>
          <div class="dm-preview">${previewHtml}</div>
        </div>
        <div class="dm-actions">
          <button class="dm-action-btn danger" onclick="event.stopPropagation();hideDM('${dm.id}')" title="Hide">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="18" y1="6" x2="6" y2="18"/>
              <line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>
      </div>`;
    }).join('');
  }

  // ─── HIDE DM (hide from sidebar, keep messages) ──────────
  function hideDM(roomId) {
    const dm = dms.find(d => d.id === roomId);
    if (!dm) return;
    clearDmTyping(roomId);
    dms = dms.filter(d => d.id !== roomId);
    delete unreadCounts[roomId];
    if (currentRoom?.id === roomId) {
      currentRoom = null;
      document.getElementById('chat-view').style.display = 'none';
      navigateTo('home');
    }
    renderDMList();
    toast('Conversation hidden');
  }

  function closeDM(roomId) { hideDM(roomId); }

  // ─── PRESENCE (with null checks) ──────────────────────────
  function updatePresence(userId, status) {
    document.querySelectorAll(`[data-uid-pip="${userId}"]`).forEach(el => {
      if (el) el.className = `status-pip ${pipClass(status)}${el.classList.contains('is-typing') ? ' is-typing' : ''}`;
    });
    const activeDm = dms.find(d => d.id === currentRoom?.id);
    if (activeDm && activeDm._otherId === userId) {
      const dot = document.getElementById('ch-status-dot');
      if (dot) dot.className = `ch-status-dot ${pipClass(status)}`;
      const text = document.getElementById('chat-status-text');
      if (text) text.textContent = status === 'offline' ? 'offline' : presenceLabel(status).toLowerCase();
    }
    const dm = dms.find(d => d._otherId === userId);
    if (dm) dm._status = status;
  }

  function updateFriendStatus(userId, status) {
    const friend = friends.find(f => f.id == userId);
    if (friend) {
      friend.status = status;
      if (document.getElementById('friends-panel').style.display === 'flex') {
        renderFriendsList();
      }
    }
  }

  function markUnread(roomId) {
    if (currentRoom?.id === roomId) return;
    unreadCounts[roomId] = (unreadCounts[roomId] || 0) + 1;
    renderDMList(); updateInboxBadge();
  }
  function clearUnread(roomId) {
    delete unreadCounts[roomId];
    mentionInbox = mentionInbox.filter(m => m.room_id !== roomId);
    renderDMList(); updateInboxBadge();
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  ATTACHMENT PREVIEW & REMOVE
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  // ── Discord-style attachment helpers ───────────────────────────────
  const MAX_ATTACHMENTS = 10;
  // Server caps the uploaded (encrypted) blob at 10 MB; secretbox adds 16 bytes.
  const MAX_FILE_BYTES = 10 * 1024 * 1024 - 64;

  // Only these are ever rendered inline. The blob MIME for a decrypted file is
  // taken from THIS table (never the sender-declared type), so a file claiming
  // to be text/html can't become an openable same-origin document.
  const SAFE_MEDIA = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml',
    mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
    m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac'
  };
  const SAFE_MEDIA_MIMES = new Set(Object.values(SAFE_MEDIA));

  function fileExt(name) {
    const m = String(name || '').match(/\.([a-z0-9]{1,8})$/i);
    return m ? m[1].toLowerCase() : '';
  }

  function resolveAttachmentMedia(a) {
    let mime = SAFE_MEDIA[fileExt(a && a.name)] || '';
    if (!mime) {
      const declared = String((a && a.type) || '').toLowerCase().split(';')[0].trim();
      if (SAFE_MEDIA_MIMES.has(declared)) mime = declared;
    }
    return { kind: mime ? mime.split('/')[0] : 'file', mime };
  }

  function formatFileSize(bytes) {
    bytes = Number(bytes);
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return bytes + ' B';
    const units = ['KB', 'MB', 'GB'];
    let v = bytes / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (v >= 100 ? Math.round(v) : v.toFixed(1)) + ' ' + units[i];
  }

  function fileIconHtml(name) {
    const ext = fileExt(name).slice(0, 4).toUpperCase();
    return `<span class="file-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>${ext ? `<b>${escapeHtml(ext)}</b>` : ''}</span>`;
  }

  // ── Long messages ───────────────────────────────────────────────────
  // Discord-style: up to MAX_MESSAGE_CHARS characters (Unicode code points, so
  // an emoji counts once) is an ordinary message; anything longer is sent,
  // in full, as an encrypted message.txt attachment through the normal
  // attachment pipeline. Keep in step with server/config/limits.js.
  const MAX_MESSAGE_CHARS = 2000;
  const LONG_MESSAGE_FILENAME = 'message.txt';

  function charCount(str) {
    let n = 0;
    for (const _ of String(str)) n++;
    return n;
  }

  // The composer is a <textarea> that grows with its content (CSS caps it).
  function autoGrowComposer() {
    const el = document.getElementById('msg-input');
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }

  // Decrypted text attachments keep their Blob here (keyed by blob: URL) so
  // the viewer/preview can read them: the page's CSP does not allow fetch()
  // on blob: URLs. Released with the row's object URLs.
  const _txtBlobs = new Map();

  function isTextAttachment(a) {
    return fileExt(a && a.name) === 'txt';
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  ATTACHMENT PREVIEW TRAY & REMOVE
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  const _trayThumbs = new Map(); // File -> object URL (revoked once the file leaves the tray)

  function renderAttachmentPreviews() {
    let bar = document.getElementById('attachment-preview-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'attachment-preview-bar';
      const inputArea = document.getElementById('input-area');
      if (inputArea) inputArea.insertBefore(bar, document.getElementById('input-box'));
    }
    for (const [f, url] of _trayThumbs) {
      if (!pendingFiles.includes(f)) { URL.revokeObjectURL(url); _trayThumbs.delete(f); }
    }
    bar.classList.toggle('open', pendingFiles.length > 0);
    bar.innerHTML = pendingFiles.map((f, i) => {
      const { kind } = resolveAttachmentMedia({ name: f.name, type: f.type });
      let thumb;
      if (kind === 'image') {
        let u = _trayThumbs.get(f);
        if (!u) { u = URL.createObjectURL(f); _trayThumbs.set(f, u); }
        thumb = `<img src="${escapeHtml(u)}" alt="" />`;
      } else {
        thumb = fileIconHtml(f.name);
      }
      const name = escapeHtml(f.name);
      return `<div class="attach-card">
        <div class="attach-card-thumb">${thumb}</div>
        <div class="attach-card-name" title="${name}">${name}</div>
        <div class="attach-card-size">${formatFileSize(f.size)}</div>
        <button type="button" class="attach-card-remove" aria-label="Remove ${name}" title="Remove" onclick="window.removeAttachment(${i})"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
      </div>`;
    }).join('');
  }

  window.removeAttachment = function(idx) {
    if (idx >= 0 && idx < pendingFiles.length) {
      pendingFiles.splice(idx, 1);
      renderAttachmentPreviews();
    }
  };

  // Single entry point for the + button, drag-and-drop and paste.
  function handleFileUpload(files) {
    const list = Array.from(files || []); // copy first: clearing the input empties its live FileList
    if (!list.length) return;
    let tooBig = 0, overflow = 0;
    for (const f of list) {
      if (f.size > MAX_FILE_BYTES) { tooBig++; continue; }
      if (pendingFiles.length >= MAX_ATTACHMENTS) { overflow++; continue; }
      pendingFiles.push(f);
    }
    if (tooBig) toast(tooBig === 1 ? 'That file is too large (max 10 MB)' : `${tooBig} files are too large (max 10 MB each)`);
    else if (overflow) toast(`You can attach up to ${MAX_ATTACHMENTS} files per message`);
    renderAttachmentPreviews();
    const fi = document.getElementById('file-input');
    if (fi) fi.value = '';
    document.getElementById('msg-input')?.focus();
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  SEND MESSAGE (with attachments)
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  let replyingTo = null;

  function setReplyTo(msgId) {
    const msg = window._messagesById.get(msgId);
    if (!msg) return;
    replyingTo = msg;
    const bar = document.getElementById('reply-preview-bar');
    document.getElementById('rpb-author').textContent = msg.display_name || msg.username || 'Unknown';
    document.getElementById('rpb-text').textContent = msg.deleted ? 'Message deleted' : msg.content;
    if (bar) bar.classList.add('open');
    closeReactionPicker();
    closeMoreMenu();
    document.getElementById('msg-input').focus();
  }

  function cancelReply() {
    replyingTo = null;
    const bar = document.getElementById('reply-preview-bar');
    if (bar) bar.classList.remove('open');
  }

  function highlightJumpTarget(el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('search-current');
    setTimeout(() => el.classList.remove('search-current'), 1200);
  }

  // Jumping to a reply's original message. The happy path (original is
  // already rendered — it's recent, or arrived live over the websocket
  // since) is synchronous. When it isn't in the DOM — it's older than the
  // page of messages the room loaded with — we page backwards from the
  // original's own timestamp (carried on every reply preview, see
  // resolveReplyTo server-side) until it's loaded, then jump. No reload
  // needed either way.
  let _jumpToken = 0;
  async function jumpToMessage(msgId) {
    const existing = document.querySelector(`[data-msg-id="${msgId}"]`);
    if (existing) { highlightJumpTarget(existing); return; }

    const anchor = window._messagesById.get(msgId);
    if (!currentRoom || !anchor || !anchor.created_at) {
      toast('Original message not loaded');
      return;
    }

    if (_loadingOlder) { toast('Already jumping to a message…'); return; }
    const token = ++_jumpToken;
    toast('Jumping to message…');
    const found = await loadOlderMessagesUntil(msgId, anchor.created_at);
    if (token !== _jumpToken) return; // superseded by a newer jump/room switch

    const el = document.querySelector(`[data-msg-id="${msgId}"]`);
    if (el) highlightJumpTarget(el);
    else toast(found === null ? 'Could not load original message' : 'Original message not loaded');
  }

  // Pages backwards (server's `before` cursor, see GET /rooms/:id/messages)
  // from just after the target's timestamp, prepending each batch above
  // whatever's currently loaded, until the target message shows up or
  // there's nothing older left. Returns true if found, false if the room
  // ran out of history, or null on a request failure.
  let _loadingOlder = false;
  async function loadOlderMessagesUntil(targetId, targetCreatedAt) {
    if (_loadingOlder) return false;
    _loadingOlder = true;
    const roomId = currentRoom.id;
    try {
      let before = targetCreatedAt + 1;
      for (let i = 0; i < 10; i++) { // safety cap: ~500 messages of backscroll
        if (!currentRoom || currentRoom.id !== roomId) return false; // room changed under us
        const data = await api('GET', `/rooms/${roomId}/messages?before=${before}&limit=50`);
        if (!data?.messages) return null;
        const batch = data.messages;
        if (!batch.length) return false;
        await prependMessages(batch);
        if (batch.some(m => m.id === targetId)) return true;
        before = batch[0].created_at;
      }
      return false;
    } finally {
      _loadingOlder = false;
    }
  }

  // Two messages sent close together (e.g. a text message, then an
  // attachment) each go through their own independent async work before
  // hitting the network — text waits on E2EE key derivation/encryption,
  // attachments wait on the upload — so their POST requests can finish
  // (and render) out of send order even though the server processed them
  // in order. Chaining through _sendQueue forces each call to fully
  // finish (network round-trip + DOM append) before the next one's body
  // even starts, so render order always matches click order.
  let _sendQueue = Promise.resolve();
  function sendMessage() {
    _sendQueue = _sendQueue.then(() => sendMessageInner()).catch(err => console.error('[Send] queued send failed:', err));
    return _sendQueue;
  }

  // Encrypts one file in the browser (random per-file key, wrapped for every
  // current room member) and uploads only the ciphertext. Returns the
  // attachment descriptor the message POST expects; throws on any failure.
  async function encryptAndUploadFile(file, roomId) {
    const raw = new Uint8Array(await file.arrayBuffer());
    const fileKey = nacl.randomBytes(32);
    const fileNonce = nacl.randomBytes(24);
    const encryptedBytes = nacl.secretbox(raw, fileNonce, fileKey);
    const key_envelopes = await createKeyEnvelopes(roomId, fileKey);
    const encryptedBlob = new Blob([encryptedBytes], { type: 'application/octet-stream' });
    const formData = new FormData();
    formData.append('file', encryptedBlob, `${file.name}.nx`);
    const res = await fetch('/api/upload', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
      body: formData
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.url) throw new Error(data.error || 'Upload failed');
    return {
      name: file.name,
      url: data.url,
      type: file.type || 'application/octet-stream',
      size: file.size,
      encrypted: true,
      nonce: uint8ArrayToBase64(fileNonce),
      key_envelopes
    };
  }

  async function sendMessageInner() {
    const input = document.getElementById('msg-input');
    const rawText = input.value;
    const plaintext = rawText.trim();

    // Allow send if there's text OR pending files
    if ((!plaintext && !pendingFiles.length) || !currentRoom) return;

    // Over the limit: the whole message goes out as message.txt instead of
    // text. Everything that can make that impossible is checked BEFORE the
    // composer is cleared, so the text is never lost.
    const convertToFile = charCount(plaintext) > MAX_MESSAGE_CHARS;
    let longTextFile = null;
    if (convertToFile) {
      const bytes = new TextEncoder().encode(rawText);
      if (bytes.length > MAX_FILE_BYTES) { toast('That message is too large to send (max 10 MB)'); return; }
      if (pendingFiles.length >= MAX_ATTACHMENTS) {
        toast(`Your message is over ${MAX_MESSAGE_CHARS} characters, so it needs one of the ${MAX_ATTACHMENTS} attachment slots. Remove an attachment first.`);
        return;
      }
      longTextFile = new File([bytes], LONG_MESSAGE_FILENAME, { type: 'text/plain' });
    }
    const messageText = convertToFile ? '' : plaintext;

    input.value = '';
    autoGrowComposer();

    // Encrypt the text first so a missing recipient key cannot leave
    // orphaned encrypted uploads on the server.
    let payload = {};
    if (messageText) {
      try {
        payload = await encryptRoomText(messageText, currentRoom.id);
      } catch (e) {
        toast(`Encryption failed: ${e.message || 'recipient key unavailable'}`);
        input.value = rawText;
        autoGrowComposer();
        return;
      }
    }

    // The long-message file goes up first: if it fails, nothing else has been
    // uploaded and the text goes straight back into the composer.
    let longTextAttachment = null;
    if (longTextFile) {
      try {
        longTextAttachment = await encryptAndUploadFile(longTextFile, currentRoom.id);
      } catch (e) {
        console.error('[Long message] upload failed:', e);
        toast(`Could not send your long message: ${e.message || 'upload failed'}`);
        input.value = rawText;
        autoGrowComposer();
        return;
      }
    }

    // ─── Encrypt and upload pending files ─────────────────────
    // Private DMs/groups and server channels all upload ciphertext. The
    // file key is random per attachment and wrapped separately for every
    // current room member. The upload endpoint therefore never receives
    // the original file bytes.
    const uploadedFiles = [];
    for (const file of pendingFiles) {
      try {
        uploadedFiles.push(await encryptAndUploadFile(file, currentRoom.id));
      } catch (e) {
        console.error('[E2EE upload] Error:', e);
        toast(`Encrypted upload failed for ${file.name}: ${e.message || 'unknown error'}`);
      }
    }
    pendingFiles = [];
    renderAttachmentPreviews();

    // ─── Build message payload ──────────────────────────────────
    if (longTextAttachment) uploadedFiles.push(longTextAttachment);
    if (uploadedFiles.length) payload.attachments = uploadedFiles;

    // Resolved from the plaintext we just encrypted (or the plain content,
    // in an unencrypted room) — sent as its own field since the server
    // can't parse @mentions out of ciphertext itself. See resolveMentions().
    if (messageText) {
      const mentionIds = resolveMentions(messageText);
      if (mentionIds.length) payload.mentions = mentionIds;
    }

    // Only the id goes over the wire — the server resolves the author and
    // content itself (and stores just the id), so a reply never requires
    // shipping a plaintext snippet of an otherwise end-to-end-encrypted
    // message.
    if (replyingTo) {
      payload.reply_to_id = replyingTo.id;
    }

    console.log('[Send] Payload:', payload);
    const res = await api('POST', `/rooms/${currentRoom.id}/messages`, payload);
    if (res?.error) {
      toast(res.error);
      // A long message that could not be delivered goes back into the box.
      if (longTextFile && !input.value) { input.value = rawText; autoGrowComposer(); }
      return;
    }
    if (res.message?.id) sentMsgIds.add(res.message.id);
    // res.message already carries the server-resolved reply_to_id/reply_to
    // (see POST /rooms/:id/messages) — no client-side patching needed.
    if (!_roomHasMessages) {
      document.getElementById('messages-container').innerHTML = '';
      _roomHasMessages = true;
    }
    cancelReply();
    await appendMessage(res.message);
    scrollToBottom();
    const dmObj = dms.find(d => d.id === currentRoom.id);
    if (dmObj) {
      dmObj.last_message = messageText || 'Attachment';
      dmObj.last_message_at = Date.now();
      dms = [dmObj, ...dms.filter(d => d.id !== dmObj.id)];
      renderDMList();
      document.querySelector(`[data-room-id="${currentRoom.id}"]`)?.classList.add('active');
    }
    closeShortcodeSuggest();
    closeMentionSuggest();
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  MESSAGE RENDER (includes attachments)
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  window._messagesById = window._messagesById || new Map();

  function buildReplyQuoteHtml(msg) {
    if (!msg.reply_to_id) return '';
    // Prefer the live cached copy — it reflects anything that's happened
    // to that message since (edits, deletes) — and fall back to the
    // server-resolved snapshot that came down attached to this message
    // (msg.reply_to) for when the original isn't otherwise loaded. Both
    // are already decrypted by this point (see the appendMessage
    // wrapper), so this never touches raw ciphertext.
    const original = window._messagesById.get(msg.reply_to_id) || msg.reply_to;
    const author = original ? (original.display_name || original.username || 'Unknown') : 'Unknown';
    const snippet = original ? (original.deleted ? 'Message deleted' : (original.content || 'Original message')) : 'Original message';
    const trimmed = snippet.length > 80 ? snippet.slice(0, 80) + '…' : snippet;
    return `<div class="msg-reply-quote" onclick="jumpToMessage('${escapeJs(msg.reply_to_id)}')">
      <svg viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>
      <span class="rq-author">${escapeHtml(author)}</span>
      <span class="rq-text">${escapeHtml(trimmed)}</span>
    </div>`;
  }

  function buildReactionsHtml(msg) {
    const reactions = msg.reactions;
    if (!reactions || !Object.keys(reactions).length) return '';
    let html = '<div class="msg-reactions">';
    for (const [emoji, userIds] of Object.entries(reactions)) {
      if (!userIds || !userIds.length) continue;
      const mine = userIds.includes(currentUser.id);
      html += `<button class="reaction-pill${mine ? ' mine' : ''}" onclick="quickReact('${escapeJs(emoji)}','${escapeJs(msg.id)}')" title="${userIds.length} reacted">
        <span>${emoji}</span><span class="r-count">${userIds.length}</span>
      </button>`;
    }
    html += '</div>';
    return html;
  }

  function openImageLightbox(src, alt = 'Image') {
    if (!src) return;
    let modal = document.getElementById('nyxie-image-lightbox');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'nyxie-image-lightbox';
      modal.className = 'nyxie-image-lightbox';
      modal.innerHTML = `
        <button class="nyxie-image-lightbox-close" type="button" aria-label="Close image">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
        <div class="nyxie-image-lightbox-backdrop"></div>
        <img class="nyxie-image-lightbox-img" alt="" />`;
      document.body.appendChild(modal);
      const close = () => {
        modal.classList.remove('open');
        document.body.classList.remove('image-lightbox-open');
      };
      modal.querySelector('.nyxie-image-lightbox-close').addEventListener('click', close);
      modal.querySelector('.nyxie-image-lightbox-backdrop').addEventListener('click', close);
      modal.querySelector('.nyxie-image-lightbox-img').addEventListener('click', e => e.stopPropagation());
      modal._close = close;
    }
    const image = modal.querySelector('.nyxie-image-lightbox-img');
    image.src = src;
    image.alt = alt || 'Image';
    modal.classList.add('open');
    document.body.classList.add('image-lightbox-open');
  }

  function closeImageLightbox() {
    const modal = document.getElementById('nyxie-image-lightbox');
    if (modal?._close) modal._close();
  }

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeImageLightbox();
  });

  // Image attachments must NEVER navigate the browser, even if an ancestor
  // or browser-level <base target> tries to make links open in a new tab.
  // Capture phase intercepts the click before any ancestor/default navigation.
  document.addEventListener('click', e => {
    const button = e.target && e.target.closest ? e.target.closest('.msg-image-button') : null;
    if (!button) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const src = button.dataset.imageSrc || button.querySelector('img')?.currentSrc || button.querySelector('img')?.src;
    const alt = button.dataset.imageAlt || button.querySelector('img')?.alt || 'Image';
    openImageLightbox(src, alt);
  }, true);

  // One renderer for both paths (plain /uploads URL or decrypted blob: URL).
  function attachmentHtml(a, url) {
    const { kind } = resolveAttachmentMedia(a);
    const u = escapeHtml(url);
    const nameRaw = String(a.name || 'file');
    const name = escapeHtml(nameRaw);
    const size = a.size != null ? formatFileSize(a.size) : '';
    if (kind === 'image') {
      return `<button type="button" class="msg-image-button" data-image-src="${u}" data-image-alt="${name}" aria-label="Open image"><img src="${u}" alt="${name}" loading="lazy" decoding="async" style="max-width:320px;max-height:240px;min-height:48px;min-width:48px;border-radius:8px;object-fit:cover;background:var(--bg-tertiary);cursor:pointer;" onload="handleMsgImageSettled(this)" onerror="handleMsgImageError(this)" /></button>`;
    }
    if (kind === 'video') {
      return `<video class="msg-video" src="${u}" controls preload="metadata" playsinline aria-label="${name}" onloadedmetadata="handleMsgImageSettled(this)"></video>`;
    }
    const dl = `<a class="msg-file-dl" href="${u}" download="${name}" title="Download" aria-label="Download ${name}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></a>`;
    const info = `<div class="msg-file-info"><a class="msg-file-name" href="${u}" download="${name}" title="${name}">${name}</a>${size ? `<span class="msg-file-size">${size}</span>` : ''}</div>`;
    if (kind === 'audio') {
      return `<div class="msg-file-card msg-audio-card"><div class="msg-audio-head">${fileIconHtml(nameRaw)}${info}${dl}</div><audio src="${u}" controls preload="metadata"></audio></div>`;
    }
    if (isTextAttachment(a)) {
      // Discord-style text file: icon, name, size, Open + Download, and (once
      // the contents are available) a short preview of the first lines.
      const open = `<button type="button" class="msg-txt-open" data-txt-open data-txt-url="${u}" data-txt-name="${name}" title="Open" aria-label="Open ${name}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg><span>Open</span></button>`;
      const preview = _txtBlobs.has(url) ? '<div class="msg-txt-preview" aria-hidden="true"></div>' : '';
      return `<div class="msg-file-card msg-txt-card" data-txt-card><div class="msg-txt-head">${fileIconHtml(nameRaw)}${info}${open}${dl}</div>${preview}</div>`;
    }
    return `<div class="msg-file-card">${fileIconHtml(nameRaw)}${info}${dl}</div>`;
  }

  // Fills a text card's preview with the first few lines of the file.
  async function hydrateTextPreview(card) {
    const prev = card && card.querySelector('.msg-txt-preview');
    const url = card && card.querySelector('[data-txt-open]')?.dataset.txtUrl;
    const blob = url && _txtBlobs.get(url);
    if (!prev || !blob) return;
    try {
      let head = (await blob.slice(0, 1200).text()).replace(/\uFFFD+$/, '');
      const lines = head.split('\n');
      const truncated = blob.size > 1200 || lines.length > 4;
      head = lines.slice(0, 4).join('\n').slice(0, 320);
      prev.textContent = head + (truncated ? '…' : '');
      if (!head.trim()) prev.remove();
    } catch { prev.remove(); }
  }

  // ── Text file viewer (Open) ─────────────────────────────────────────
  let _textViewerReturnFocus = null;

  function closeTextViewer() {
    const modal = document.getElementById('nyxie-text-viewer');
    if (!modal || !modal.classList.contains('open')) return;
    modal.classList.remove('open');
    document.body.classList.remove('text-viewer-open');
    const body = modal.querySelector('.ntv-body');
    if (body) body.textContent = '';
    if (_textViewerReturnFocus && document.contains(_textViewerReturnFocus)) _textViewerReturnFocus.focus();
    _textViewerReturnFocus = null;
  }

  async function openTextViewer(url, name) {
    if (!url) return;
    let modal = document.getElementById('nyxie-text-viewer');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'nyxie-text-viewer';
      modal.className = 'nyxie-text-viewer';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.setAttribute('aria-labelledby', 'ntv-title');
      modal.innerHTML = `
        <div class="ntv-backdrop"></div>
        <div class="ntv-panel">
          <div class="ntv-header">
            <div class="ntv-title-wrap"><div class="ntv-title" id="ntv-title"></div><div class="ntv-meta"></div></div>
            <button type="button" class="ntv-btn ntv-copy" title="Copy text"><span>Copy</span></button>
            <a class="ntv-btn ntv-download" title="Download"><span>Download</span></a>
            <button type="button" class="ntv-close" aria-label="Close" title="Close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
          </div>
          <pre class="ntv-body" tabindex="0"></pre>
        </div>`;
      document.body.appendChild(modal);
      modal.querySelector('.ntv-backdrop').addEventListener('click', closeTextViewer);
      modal.querySelector('.ntv-close').addEventListener('click', closeTextViewer);
      modal.querySelector('.ntv-copy').addEventListener('click', async () => {
        const text = modal.querySelector('.ntv-body').textContent;
        try { await navigator.clipboard.writeText(text); toast('Copied to clipboard'); }
        catch { toast('Could not copy. Select the text and copy it instead.'); }
      });
    }
    _textViewerReturnFocus = document.activeElement;
    const bodyEl = modal.querySelector('.ntv-body');
    modal.querySelector('.ntv-title').textContent = name || 'file.txt';
    const meta = modal.querySelector('.ntv-meta');
    meta.textContent = '';
    const dlEl = modal.querySelector('.ntv-download');
    dlEl.setAttribute('href', url);
    dlEl.setAttribute('download', name || 'file.txt');
    bodyEl.textContent = 'Loading…';
    modal.classList.add('open');
    document.body.classList.add('text-viewer-open');
    modal.querySelector('.ntv-close').focus();
    try {
      const blob = _txtBlobs.get(url);
      const text = blob ? await blob.text() : await (await fetch(url, { cache: 'no-store' })).text();
      if (!modal.classList.contains('open')) return;
      bodyEl.textContent = text;
      const lineCount = text ? text.split('\n').length : 0;
      const bytes = blob ? blob.size : new Blob([text]).size;
      meta.textContent = `${formatFileSize(bytes)} · ${lineCount.toLocaleString()} line${lineCount === 1 ? '' : 's'}`;
    } catch {
      bodyEl.textContent = 'Could not load this file.';
    }
  }

  document.addEventListener('click', e => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-txt-open]') : null;
    if (!btn) return;
    e.preventDefault();
    openTextViewer(btn.dataset.txtUrl, btn.dataset.txtName);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeTextViewer();
  });

  function buildAttachmentsHtml(msg) {
    if (msg.deleted || !msg.attachments || !msg.attachments.length) return '';
    let html = '<div class="msg-attachments" style="display:flex;flex-direction:column;align-items:flex-start;gap:6px;margin-top:6px;">';
    msg.attachments.forEach((a, i) => {
      if (a.encrypted) {
        html += `<div class="msg-attachment-e2ee msg-attachment-loading" data-attachment-index="${i}">Decrypting ${escapeHtml(String(a.name || 'attachment'))}…</div>`;
        return;
      }
      html += attachmentHtml(a, versionedMediaUrl(a.url));
    });
    html += '</div>';
    return html;
  }

  async function decryptAttachmentForRow(msg, row) {
    if (!msg.attachments?.length || msg.deleted) return;
    const holder = row.querySelector('.msg-attachments');
    if (!holder) return;
    row._objectUrls = row._objectUrls || [];

    // Attachment encryption uses the same per-message envelope format as
    // encrypted text, but older room/member caches could leave the sender's
    // public key missing. Do not make an otherwise valid attachment
    // undecryptable just because that cache is stale: unwrapRoomKey() now
    // falls back to fetching the sender's current public key.
    for (let i = 0; i < msg.attachments.length; i++) {
      const a = msg.attachments[i];
      if (!a.encrypted) continue;
      const slot = holder.querySelector(`[data-attachment-index="${i}"]`);
      if (!slot) continue;
      try {
        let envelopes = a.key_envelopes;
        if (typeof envelopes === 'string') {
          try { envelopes = JSON.parse(envelopes); } catch { envelopes = null; }
        }
        const key = await unwrapRoomKey(msg.room_id, envelopes, msg.user_id || currentUser.id);
        if (!key) throw new Error('key unavailable');
        // Encrypted attachments are only served to signed-in users who can
        // currently read the room (see routes/uploadServe.js).
        const response = await fetch(a.url, { cache: 'no-store', headers: { Authorization: 'Bearer ' + token } });
        if (!response.ok) throw new Error('download failed');
        const ciphertext = new Uint8Array(await response.arrayBuffer());
        const fileNonce = base64ToUint8Array(a.nonce);
        if (!fileNonce || fileNonce.length !== 24) throw new Error('invalid attachment nonce');
        const plaintext = nacl.secretbox.open(ciphertext, fileNonce, key);
        if (!plaintext) throw new Error('decrypt failed');
        // MIME comes from our own allowlist, never the sender's declared type:
        // anything that isn't known-inert media becomes octet-stream, so a
        // blob: URL can never be opened as an HTML/script document.
        const { mime } = resolveAttachmentMedia(a);
        const blob = new Blob([plaintext], { type: mime || 'application/octet-stream' });
        const objectUrl = URL.createObjectURL(blob);
        row._objectUrls.push(objectUrl);
        if (isTextAttachment(a)) _txtBlobs.set(objectUrl, blob);
        slot.insertAdjacentHTML('afterend', attachmentHtml({ ...a, size: plaintext.length }, objectUrl));
        const shown = slot.nextElementSibling;
        slot.remove();
        if (shown && shown.matches('[data-txt-card]')) hydrateTextPreview(shown);
      } catch (e) {
        slot.textContent = 'Unable to decrypt attachment';
        slot.classList.remove('msg-attachment-loading');
        slot.style.color = 'var(--text-muted)';
      }
    }
  }

  function revokeRowObjectUrls(row) {
    if (!row?._objectUrls) return;
    for (const url of row._objectUrls) { URL.revokeObjectURL(url); _txtBlobs.delete(url); }
    row._objectUrls = [];
  }

  function buildMsgActionsHtml(msg, isOwn) {
    if (msg.deleted) return '';
    const ownActions = isOwn ? `
        <button class="msg-act-btn" title="Edit" onclick="editMsg('${escapeJs(msg.id)}',this)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 20h9"/>
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
          </svg>
        </button>
        <button class="msg-act-btn danger" title="Delete" onclick="deleteMsg('${escapeJs(msg.id)}','${escapeJs(msg.room_id)}', event)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"/>
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
            <line x1="10" y1="11" x2="10" y2="17"/>
            <line x1="14" y1="11" x2="14" y2="17"/>
          </svg>
        </button>` : '';
    return `
      <div class="msg-actions">
        <button class="msg-act-btn" title="Add reaction" onclick="toggleReactionPicker(event,'${escapeJs(msg.id)}')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10"/>
            <path d="M8 14s1.5 2 4 2 4-2 4-2"/>
            <line x1="9" y1="9" x2="9.01" y2="9"/>
            <line x1="15" y1="9" x2="15.01" y2="9"/>
          </svg>
        </button>
        <button class="msg-act-btn" title="Reply" onclick="setReplyTo('${escapeJs(msg.id)}')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 17 4 12 9 7"/>
            <path d="M20 18v-2a4 4 0 0 0-4-4H4"/>
          </svg>
        </button>
        ${ownActions}
        <button class="msg-act-btn" title="More" onclick="toggleMoreMenu(event,'${escapeJs(msg.id)}')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="5" r="1.5"/>
            <circle cx="12" cy="12" r="1.5"/>
            <circle cx="12" cy="19" r="1.5"/>
          </svg>
        </button>
      </div>`;
  }

  // Builds the row element for one message (assumes msg.content /
  // msg.reply_to.content are already decrypted). Shared by the bottom-
  // append path (new/initial messages) and the top-prepend path (older
  // messages paged in via jumpToMessage) so both render identically.
  function buildMessageRowEl(msg, compact) {
    const isOwn = msg.user_id === currentUser.id;
    const timeStr = new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const fullTime = new Date(msg.created_at).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const displayName = msg.display_name || msg.username || 'Unknown';
    // Highlight @mentions in the (already decrypted, if applicable) text.
    // msg.mentions is a list of user IDs from the server; resolve those
    // against the room's member list (which we already have from
    // 'room_state') to get displayable usernames — highlightMentions only
    // ever wraps text that matches a real member's username, and
    // re-escapes it, so this can't introduce anything from raw content.
    const mentionedMembers = msg.mentions && msg.mentions.length
      ? currentRoomMembers.filter(m => msg.mentions.includes(m.id))
      : null;
    const textHtml = msg.deleted ? 'Message deleted' : `${renderMessageMarkdown(msg.content)}${msg.edited_at ? '<span class="edited-tag">(edited)</span>' : ''}`;
    const replyHtml = buildReplyQuoteHtml(msg);
    const reactionsHtml = buildReactionsHtml(msg);
    const attachmentsHtml = buildAttachmentsHtml(msg);
    const actionsHtml = buildMsgActionsHtml(msg, isOwn);
    const row = document.createElement('div');
    row.dataset.msgId = msg.id;
    if (compact) {
      row.className = 'msg-row compact' + (isOwn ? ' outgoing' : '');
      row.innerHTML = `
        <div class="msg-content-col">
          <span class="msg-timestamp-inline" title="${fullTime}">${timeStr}</span>
          ${replyHtml}
          <span class="msg-text${msg.deleted ? ' deleted' : ''}">${textHtml}</span>
          ${attachmentsHtml}
          ${reactionsHtml}
        </div>
        ${actionsHtml}`;
    } else {
      row.className = 'msg-row' + (isOwn ? ' outgoing' : '');
      row.style.marginTop = '17px';
      row.innerHTML = `
        <div class="msg-content-col">
          <div class="msg-header">
            <span class="msg-author" onclick="showUserProfile(event, '${msg.user_id}')">${escapeHtml(displayName)}</span>
            <span class="msg-timestamp" title="${fullTime}">${timeStr}</span>
          </div>
          ${replyHtml}
          <span class="msg-text${msg.deleted ? ' deleted' : ''}">${textHtml}</span>
          ${attachmentsHtml}
          ${reactionsHtml}
        </div>
        ${actionsHtml}`;
    }
    return row;
  }

  function buildDateDividerEl(label) {
    const div = document.createElement('div');
    div.className = 'msg-date-divider';
    div.innerHTML = `<span>${label}</span>`;
    return div;
  }

  function dateLabelFor(ts) {
    const d = new Date(ts).toDateString();
    const today = new Date().toDateString();
    const yesterday = new Date(Date.now() - 86400000).toDateString();
    return d === today ? 'Today' : d === yesterday ? 'Yesterday' : new Date(ts).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  }

  appendMessage = function (msg) {
    const container = document.getElementById('messages-container');
    if (msg.id && container.querySelector(`[data-msg-id="${msg.id}"]`)) return;
    window._messagesById.set(msg.id, msg);
    const msgDate = new Date(msg.created_at).toDateString();
    if (msgDate !== window._lastMsgDate) {
      window._lastMsgDate = msgDate;
      container.appendChild(buildDateDividerEl(dateLabelFor(msg.created_at)));
      window._lastMsgUserId = null;
    }
    const now = msg.created_at;
    const compact = msg.user_id === window._lastMsgUserId && (now - window._lastMsgTime) < 5 * 60 * 1000 && !msg.reply_to_id;
    window._lastMsgUserId = msg.user_id;
    window._lastMsgTime = now;
    const row = buildMessageRowEl(msg, compact);
    container.appendChild(row);
    decryptAttachmentForRow(msg, row).catch(() => {});
  }

  // ─── APPEND MESSAGE E2EE WRAPPER ──────────────────────────
  const originalAppendMessage = appendMessage;
  // originalAppendMessage reads/writes window._lastMsgUserId & _lastMsgTime
  // to decide grouping (same-author "compact" row, near-zero top margin,
  // vs. a fresh group with 17px of breathing room) — and it does that
  // *inside* this now-async function, right before the row is inserted.
  // Every message has to clear an E2EE decrypt here first, and decrypt
  // time isn't constant: a message with no text (e.g. an image sent with
  // no caption) has no `nonce` at all and resolves almost immediately,
  // while a text message right after it does have a nonce and can hit the
  // 300ms decrypt-retry path below. Without serializing, two concurrent
  // calls can finish in the *opposite* order they were made in — so the
  // text message's grouping check can run against stale state, get
  // misclassified as "same group" as an unrelated image, and render with
  // no gap above it. Chaining every call through one shared queue forces
  // them to run — and update that shared state — strictly in call order,
  // no matter how long any individual decrypt takes. (This backs up
  // _sendQueue and the room-load loop above, which assumed this was
  // already true.)
  // Decrypts msg.content and msg.reply_to.content in place. Shared by the
  // bottom-append path and prependMessages (used when paging in older
  // messages to jump to a reply target) so both decrypt identically.
  async function decryptMsgForDisplay(msg, retry = false) {
    let displayContent = msg.content;
    if (msg.nonce) {
      const decrypted = await decryptRoomText(msg.content, msg.nonce, msg.key_envelopes, msg.room_id, msg.user_id);
      if (decrypted !== null) displayContent = decrypted;
      else if (!retry) {
        await new Promise(r => setTimeout(r, 300));
        const decrypted2 = await decryptRoomText(msg.content, msg.nonce, msg.key_envelopes, msg.room_id, msg.user_id);
        displayContent = decrypted2 !== null ? decrypted2 : '🔒 Failed to decrypt';
      } else displayContent = '🔒 Failed to decrypt';
    }
    // Leave msg.content set to the decrypted plaintext (don't revert to
    // ciphertext) — the message object is stored by reference in
    // window._messagesById (see originalAppendMessage / prependMessages),
    // and other code that looks it up later — reply quotes, the
    // reply-preview bar, editing — all read msg.content expecting
    // plaintext.
    msg.content = displayContent;

    // msg.reply_to (server-resolved, see POST/GET /rooms/:id/messages)
    // carries the *original* message's own content+nonce — decrypt it
    // the same way, in place, so buildReplyQuoteHtml can just read
    // msg.reply_to.content like any other decrypted message, whether or
    // not the original happens to already be in window._messagesById.
    if (msg.reply_to && msg.reply_to.nonce) {
      const replyDecrypted = await decryptRoomText(msg.reply_to.content, msg.reply_to.nonce, msg.reply_to.key_envelopes, msg.room_id, msg.reply_to.user_id);
      msg.reply_to.content = replyDecrypted !== null ? replyDecrypted : '🔒 Failed to decrypt';
    }
    // Cache a stub for the replied-to message so jumpToMessage has a
    // created_at anchor to page backwards from even when the original
    // itself has never been loaded into this room yet.
    if (msg.reply_to && msg.reply_to.id && !window._messagesById.has(msg.reply_to.id)) {
      window._messagesById.set(msg.reply_to.id, msg.reply_to);
    }
    return msg;
  }

  let _appendMsgQueue = Promise.resolve();
  appendMessage = function(msg, retry = false) {
    const run = async () => {
      await decryptMsgForDisplay(msg, retry);
      originalAppendMessage.call(this, msg);
    };
    // .then(run, run) so one failed append doesn't wedge every append after it.
    _appendMsgQueue = _appendMsgQueue.then(run, run);
    return _appendMsgQueue;
  };

  // Pages older messages in at the TOP of the container (see
  // loadOlderMessagesUntil, used by jumpToMessage). `batch` is oldest→
  // newest, matching what GET /rooms/:id/messages returns. Grouping
  // (date dividers, compact same-author rows) is computed locally within
  // the batch — it doesn't reach back into window._lastMsgDate/_lastMsgUserId,
  // since those track the *bottom* of the timeline and prepending happens
  // at the top; the only seam this can miss is the boundary row right
  // below the inserted batch not being retroactively marked compact,
  // which is a cosmetic no-op, not a correctness issue.
  async function prependMessages(batch) {
    const container = document.getElementById('messages-container');
    const fresh = [];
    for (const raw of batch) {
      if (container.querySelector(`[data-msg-id="${raw.id}"]`)) continue; // already loaded
      await decryptMsgForDisplay(raw);
      fresh.push(raw);
    }
    if (!fresh.length) return;

    const frag = document.createDocumentFragment();
    let lastDate = null, lastUserId = null, lastTime = 0;
    for (const msg of fresh) {
      const msgDate = new Date(msg.created_at).toDateString();
      if (msgDate !== lastDate) {
        lastDate = msgDate;
        frag.appendChild(buildDateDividerEl(dateLabelFor(msg.created_at)));
        lastUserId = null;
      }
      const compact = msg.user_id === lastUserId && (msg.created_at - lastTime) < 5 * 60 * 1000 && !msg.reply_to_id;
      lastUserId = msg.user_id;
      lastTime = msg.created_at;
      const row = buildMessageRowEl(msg, compact);
      frag.appendChild(row);
      decryptAttachmentForRow(msg, row).catch(() => {});
      window._messagesById.set(msg.id, msg);
    }
    // Preserve scroll position: without this, inserting content above the
    // viewport would yank the visible messages downward.
    const prevHeight = container.scrollHeight;
    const prevTop = container.scrollTop;
    container.insertBefore(frag, container.firstChild);
    container.scrollTop = prevTop + (container.scrollHeight - prevHeight);
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  EDIT, DELETE, REACTIONS, MORE MENU (short versions)
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  function editMsg(msgId, btn) {
    const row = document.querySelector(`[data-msg-id="${msgId}"]`);
    const textEl = row?.querySelector('.msg-text');
    if (!row || !textEl) return;
    const msg = window._messagesById.get(msgId);
    const original = (msg ? msg.content : textEl.textContent.replace('(edited)', '')).trim();
    const wrapper = document.createElement('div');
    wrapper.className = 'msg-edit-box';
    wrapper.innerHTML = `
      <textarea class="msg-edit-input" rows="1"></textarea>
      <div class="msg-edit-hint">escape to <a class="me-cancel">cancel</a> • enter to <a class="me-save">save</a></div>
    `;
    const textarea = wrapper.querySelector('.msg-edit-input');
    textarea.value = original;
    textEl.replaceWith(wrapper);
    const autoResize = () => { textarea.style.height = 'auto'; textarea.style.height = textarea.scrollHeight + 'px'; };
    autoResize();
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    textarea.addEventListener('input', autoResize);
    const finish = async (save) => {
      const newContent = textarea.value.trim();
      if (save && charCount(newContent) > MAX_MESSAGE_CHARS) {
        // Edits stay text-only, so keep the editor open (nothing is lost).
        toast(`Edited messages can be at most ${MAX_MESSAGE_CHARS} characters`);
        return;
      }
      if (save && newContent && newContent !== original) {
        let patchPayload = { content: newContent };
        try { patchPayload = await encryptRoomText(newContent, currentRoom.id); } catch (e) { toast(`Encryption failed: ${e.message || 'recipient key unavailable'}`); return; }
        if (msg) { msg.content = newContent; msg.nonce = patchPayload.nonce; msg.key_envelopes = patchPayload.key_envelopes; }
        const span = document.createElement('span');
        span.className = 'msg-text';
        span.innerHTML = `${renderMessageMarkdown(newContent)}<span class="edited-tag">(edited)</span>`;
        wrapper.replaceWith(span);
        await api('PATCH', `/rooms/${currentRoom.id}/messages/${msgId}`, patchPayload);
      } else {
        const span = document.createElement('span');
        span.className = 'msg-text' + (msg?.deleted ? ' deleted' : '');
        span.innerHTML = msg?.deleted ? 'Message deleted' : `${renderMessageMarkdown(original)}${msg?.edited_at ? '<span class="edited-tag">(edited)</span>' : ''}`;
        wrapper.replaceWith(span);
      }
    };
    textarea.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    wrapper.querySelector('.me-save').addEventListener('click', () => finish(true));
    wrapper.querySelector('.me-cancel').addEventListener('click', () => finish(false));
  }

  function deleteMsg(msgId, roomId, event) {
    const popup = document.getElementById('confirm-popup');
    popup.innerHTML = `
      <div class="cp-title">Delete message?</div>
      <div class="cp-desc">This can't be undone.</div>
      <div class="cp-actions">
        <button class="cp-btn cancel" id="cp-cancel-btn">Cancel</button>
        <button class="cp-btn danger" id="cp-delete-btn">Delete</button>
      </div>`;
    popup.classList.add('open');
    let anchorRect;
    if (event && event.currentTarget) {
      anchorRect = event.currentTarget.getBoundingClientRect();
    } else {
      const row = document.querySelector(`[data-msg-id="${msgId}"] .msg-act-btn.danger`);
      anchorRect = row ? row.getBoundingClientRect() : { right: window.innerWidth / 2 + 120, bottom: window.innerHeight / 2 };
    }
    const popupWidth = 240;
    let left = anchorRect.right - popupWidth;
    if (left < 8) left = 8;
    popup.style.left = `${left}px`;
    popup.style.top = `${anchorRect.bottom + 6}px`;
    const close = () => popup.classList.remove('open');
    popup.querySelector('#cp-cancel-btn').onclick = close;
    popup.querySelector('#cp-delete-btn').onclick = async () => {
      close();
      const result = await api('DELETE', `/rooms/${roomId}/messages/${msgId}`);
      if (!result || result.error) {
        toast(result?.error || 'Failed to delete message');
        return;
      }
      const row = document.querySelector(`[data-msg-id="${msgId}"]`);
      const cached = window._messagesById.get(msgId);
      const hasMedia = !!(cached?.attachments?.length) || !!row?.querySelector('.msg-attachments, .voice-msg-bubble');
      const keepPlaceholder = !!result.keep_placeholder && !hasMedia;
      if (cached) { cached.deleted = true; cached.content = '[deleted]'; cached.nonce = null; cached.attachments = null; }
      if (row) {
        const container = document.getElementById('messages-container');
        if (keepPlaceholder) {
          const textEl = row.querySelector('.msg-text');
          if (textEl) { textEl.textContent = 'Message deleted'; textEl.classList.add('deleted'); }
          row.querySelector('.msg-attachments')?.remove();
          row.querySelector('.voice-msg-bubble')?.remove();
          row.querySelector('.msg-actions')?.remove();
          revokeRowObjectUrls(row);
          row.classList.add('deleted');
        } else {
          revokeRowObjectUrls(row);
          row.remove();
          window._messagesById.delete(msgId);
          if (container && !container.querySelector('.msg-row')) { _roomHasMessages = false; }
        }
      }
    };
  }

  // ── Reactions ──
  let activeReactionMsgId = null;
  let lastReactionAnchorRect = null;
  function toggleReactionPicker(event, msgId) {
    event.stopPropagation();
    closeMoreMenu();
    const popup = document.getElementById('reaction-picker-popup');
    if (activeReactionMsgId === msgId && popup.classList.contains('open')) {
      closeReactionPicker();
      return;
    }
    activeReactionMsgId = msgId;
    const btn = event.currentTarget;
    const rect = btn.getBoundingClientRect();
    lastReactionAnchorRect = rect;
    popup.classList.add('open');
    const popupWidth = 250;
    let left = rect.right - popupWidth;
    if (left < 8) left = 8;
    popup.style.left = `${left}px`;
    popup.style.top = `${rect.top - 46}px`;
  }
  function closeReactionPicker() {
    document.getElementById('reaction-picker-popup').classList.remove('open');
    activeReactionMsgId = null;
  }
  function openFullReactionPicker() {
    const msgId = activeReactionMsgId;
    const anchorRect = lastReactionAnchorRect;
    closeReactionPicker();
    if (!msgId) return;
    _reactionPickerTargetMsgId = msgId;
    const picker = document.getElementById('reaction-emoji-picker');
    picker.classList.add('open');
    const pickerWidth = 320;
    let left = (anchorRect ? anchorRect.right : window.innerWidth / 2) - pickerWidth;
    if (left < 8) left = 8;
    if (left + pickerWidth > window.innerWidth - 8) left = window.innerWidth - pickerWidth - 8;
    let top = anchorRect ? anchorRect.top - 400 : 80;
    if (top < 8) top = (anchorRect ? anchorRect.bottom + 8 : 80);
    picker.style.left = `${left}px`;
    picker.style.top = `${top}px`;
    document.getElementById('rep-search').value = '';
    document.getElementById('rep-search').focus();
    renderReactionEmojiPicker('');
  }
  function closeFullReactionPicker() {
    document.getElementById('reaction-emoji-picker').classList.remove('open');
    _reactionPickerTargetMsgId = null;
  }
  let _reactionPickerTargetMsgId = null;
  function renderReactionEmojiPicker(query) {
    const container = document.getElementById('rep-results');
    if (!container) return;
    document.getElementById('rep-clear-btn').classList.toggle('visible', !!query);
    const q = (query || '').trim();
    let results = [];
    if (q) results = EmojiDB.search(q, 24);
    else results = EmojiDB.getEmojis().slice(0, 48);
    if (!results.length) {
      container.innerHTML = `<div class="ep-empty">${q ? 'No emojis found' : 'No emojis loaded'}</div>`;
      return;
    }
    let html = `<div class="ep-grid">`;
    for (const item of results) {
      const name = (item.name || '').replace(/'/g, '\\\'');
      html += `<button class="ep-item" onclick="selectReactionEmoji('${item.emoji.replace(/'/g, "\\'")}')" title="${name}">${item.emoji}<span class="ep-tooltip">${item.name || ''}</span></button>`;
    }
    html += `</div>`;
    container.innerHTML = html;
  }
  function clearReactionEmojiSearch() {
    document.getElementById('rep-search').value = '';
    renderReactionEmojiPicker('');
    document.getElementById('rep-search').focus();
    document.getElementById('rep-clear-btn').classList.remove('visible');
  }
  function selectReactionEmoji(emoji) {
    const msgId = _reactionPickerTargetMsgId;
    closeFullReactionPicker();
    if (!msgId) return;
    EmojiDB.touchRecent(emoji);
    quickReact(emoji, msgId);
  }
  function quickReact(emoji, msgIdOverride) {
    const msgId = msgIdOverride || activeReactionMsgId;
    if (!msgId) return;
    const msg = window._messagesById.get(msgId);
    if (!msg) return;
    msg.reactions = msg.reactions || {};
    const list = msg.reactions[emoji] = msg.reactions[emoji] || [];
    const idx = list.indexOf(currentUser.id);
    let added = true;
    if (idx === -1) list.push(currentUser.id);
    else { list.splice(idx, 1); added = false; if (list.length === 0) delete msg.reactions[emoji]; }
    renderReactionsForMessage(msgId);
    closeReactionPicker();
    api('POST', `/rooms/${msg.room_id}/messages/${msgId}/reactions`, { emoji, action: added ? 'add' : 'remove' }).catch(() => {});
  }
  function renderReactionsForMessage(msgId) {
    const msg = window._messagesById.get(msgId);
    const row = document.querySelector(`[data-msg-id="${msgId}"] .msg-content-col`);
    if (!msg || !row) return;
    let reactionsEl = row.querySelector('.msg-reactions');
    const html = buildReactionsHtml(msg);
    if (reactionsEl) {
      if (html) reactionsEl.outerHTML = html; else reactionsEl.remove();
    } else if (html) {
      row.insertAdjacentHTML('beforeend', html);
    }
  }

  // ── More Menu ──
  function toggleMoreMenu(event, msgId) {
    event.stopPropagation();
    closeReactionPicker();
    const popup = document.getElementById('more-menu-popup');
    const wasOpenForSame = popup.dataset.msgId === msgId && popup.classList.contains('open');
    if (wasOpenForSame) { closeMoreMenu(); return; }
    const msg = window._messagesById.get(msgId);
    const isOwn = msg && msg.user_id === currentUser.id;
    popup.dataset.msgId = msgId;
    popup.innerHTML = `
      <button class="mm-item" onclick="copyMsgText('${escapeJs(msgId)}')">
        <svg viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
        Copy text
      </button>
      <button class="mm-item" onclick="setReplyTo('${escapeJs(msgId)}');closeMoreMenu()">
        <svg viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>
        Reply
      </button>
      <button class="mm-item" onclick="toggleReactionPicker(event,'${escapeJs(msgId)}')">
        <svg viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>
        Add reaction
      </button>
      ${isOwn ? `
      <div class="mm-divider"></div>
      <button class="mm-item" onclick="editMsg('${escapeJs(msgId)}', document.querySelector('[data-msg-id=\\'${msgId}\\'] .msg-act-btn'));closeMoreMenu()">
        <svg viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
        Edit
      </button>
      <button class="mm-item danger" onclick="closeMoreMenu();deleteMsg('${escapeJs(msgId)}','${escapeJs(msg.room_id)}', event)">
        <svg viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
        Delete
      </button>` : ''}
      ${!isOwn && currentRoom?.is_dm ? `
      <div class="mm-divider"></div>
      <button class="mm-item danger" onclick="closeMoreMenu();reportDmMessage('${escapeJs(msgId)}')">
        <svg viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>
        Report message
      </button>` : ''}
    `;
    popup.classList.add('open');
    const btn = event.currentTarget;
    const rect = btn.getBoundingClientRect();
    const menuWidth = 176;
    let left = rect.right - menuWidth;
    if (left < 8) left = 8;
    popup.style.left = `${left}px`;
    popup.style.top = `${rect.bottom + 4}px`;
  }
  function closeMoreMenu() {
    document.getElementById('more-menu-popup').classList.remove('open');
  }
  function copyMsgText(msgId) {
    const msg = window._messagesById.get(msgId);
    if (!msg) return;
    const text = msg.deleted ? '' : msg.content;
    navigator.clipboard?.writeText(text).then(() => toast('Copied to clipboard')).catch(() => toast('Could not copy'));
    closeMoreMenu();
  }
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.reaction-picker-popup') && !e.target.closest('.msg-act-btn')) closeReactionPicker();
    if (!e.target.closest('.more-menu-popup') && !e.target.closest('.msg-act-btn')) closeMoreMenu();
    if (!e.target.closest('.confirm-popup') && !e.target.closest('.msg-act-btn.danger') && !e.target.closest('.mm-item.danger')) {
      document.getElementById('confirm-popup').classList.remove('open');
    }
    if (!e.target.closest('.reaction-full-picker') && !e.target.closest('.rp-more-btn')) closeFullReactionPicker();
  });

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  SEARCH IN CHAT
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  let chatSearchMatches = [];
  let chatSearchIndex = -1;
  function searchInChat() {
    document.getElementById('chat-search-bar').classList.add('open');
    document.getElementById('chat-search-input').value = '';
    document.getElementById('chat-search-input').focus();
    filterChatMessages('');
  }
  function closeChatSearch() {
    document.getElementById('chat-search-bar').classList.remove('open');
    clearChatSearchHighlights();
    chatSearchMatches = [];
    chatSearchIndex = -1;
  }
  function clearChatSearchHighlights() {
    document.querySelectorAll('#messages-container .msg-text mark.search-hit').forEach(mark => {
      const parent = mark.parentNode;
      parent.replaceChild(document.createTextNode(mark.textContent), mark);
      parent.normalize();
    });
    document.querySelectorAll('#messages-container .msg-row.search-current').forEach(row => row.classList.remove('search-current'));
  }
  function filterChatMessages(query) {
    clearChatSearchHighlights();
    chatSearchMatches = [];
    chatSearchIndex = -1;
    const q = query.trim().toLowerCase();
    const countEl = document.getElementById('chat-search-count');
    const prevBtn = document.getElementById('cs-prev-btn');
    const nextBtn = document.getElementById('cs-next-btn');
    if (!q) { countEl.textContent = '0 / 0'; prevBtn.disabled = true; nextBtn.disabled = true; return; }
    const rows = document.querySelectorAll('#messages-container .msg-row');
    rows.forEach(row => {
      const textEl = row.querySelector('.msg-text');
      if (!textEl) return;
      const raw = textEl.textContent;
      const lower = raw.toLowerCase();
      if (lower.includes(q)) {
        chatSearchMatches.push(row);
        const idx = lower.indexOf(q);
        const before = raw.slice(0, idx);
        const match = raw.slice(idx, idx + q.length);
        const after = raw.slice(idx + q.length);
        textEl.innerHTML = `${escapeHtml(before)}<mark class="search-hit">${escapeHtml(match)}</mark>${escapeHtml(after)}`;
      }
    });
    countEl.textContent = chatSearchMatches.length ? `1 / ${chatSearchMatches.length}` : '0 / 0';
    prevBtn.disabled = nextBtn.disabled = chatSearchMatches.length === 0;
    if (chatSearchMatches.length) {
      chatSearchIndex = 0;
      focusChatSearchMatch();
    }
  }
  function chatSearchNav(direction) {
    if (!chatSearchMatches.length) return;
    chatSearchIndex = (chatSearchIndex + direction + chatSearchMatches.length) % chatSearchMatches.length;
    focusChatSearchMatch();
  }
  function focusChatSearchMatch() {
    document.querySelectorAll('#messages-container .msg-row.search-current').forEach(row => row.classList.remove('search-current'));
    const row = chatSearchMatches[chatSearchIndex];
    if (!row) return;
    row.classList.add('search-current');
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    document.getElementById('chat-search-count').textContent = `${chatSearchIndex + 1} / ${chatSearchMatches.length}`;
  }
  document.getElementById('chat-search-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); chatSearchNav(e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') { e.preventDefault(); closeChatSearch(); }
  });

  // ─── INPUT HANDLING ──────────────────────────────────────
  document.getElementById('send-btn').addEventListener('click', sendMessage);
  // The ":"-triggered emoji shortcode popup (handleShortcodeInput,
  // showShortcodeSuggest, selectShortcode) was fully implemented above
  // but never actually hooked up to the input box — nothing called
  // handleShortcodeInput() as the user typed, so the popup could never
  // appear. Wiring it to the 'input' event is what makes typing ":fire"
  // actually open the suggestion list, the way it does in Discord/Telegram.
  document.getElementById('msg-input').addEventListener('input', e => {
    handleShortcodeInput(e.target);
    // Only one popup at a time — an "@" mention query takes priority
    // over a stale ":" shortcode popup left open from earlier in the
    // same line.
    handleMentionInput(e.target);
    if (mnActive) closeShortcodeSuggest();
    autoGrowComposer();
  });
  document.getElementById('msg-input').addEventListener('keydown', e => {
    // While the mention popup is open, arrow keys move the highlighted
    // suggestion and Enter/Tab confirm it instead of sending the message;
    // Escape just closes the popup. Checked before the shortcode popup
    // since input's listener above already closes shortcode whenever
    // mention is active, but keydown can fire on the same tick.
    if (mnActive && mnResults.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        mnSelectedIndex = (mnSelectedIndex + 1) % mnResults.length;
        showMentionSuggest(mnResults, '', parseInt(document.getElementById('mention-suggest').dataset.atPos, 10), parseInt(document.getElementById('mention-suggest').dataset.cursorPos, 10));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        mnSelectedIndex = (mnSelectedIndex - 1 + mnResults.length) % mnResults.length;
        showMentionSuggest(mnResults, '', parseInt(document.getElementById('mention-suggest').dataset.atPos, 10), parseInt(document.getElementById('mention-suggest').dataset.cursorPos, 10));
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        selectMention(mnSelectedIndex >= 0 ? mnSelectedIndex : 0);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMentionSuggest();
        return;
      }
    }
    // While the shortcode popup is open, arrow keys move the highlighted
    // suggestion and Enter/Tab confirm it instead of sending the message;
    // Escape just closes the popup. Only plain Enter (no popup open)
    // falls through to sendMessage(), same as before.
    if (scActive && scResults.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        scSelectedIndex = (scSelectedIndex + 1) % scResults.length;
        showShortcodeSuggest(scResults, scQuery, parseInt(document.getElementById('shortcode-suggest').dataset.colonPos, 10), parseInt(document.getElementById('shortcode-suggest').dataset.cursorPos, 10));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        scSelectedIndex = (scSelectedIndex - 1 + scResults.length) % scResults.length;
        showShortcodeSuggest(scResults, scQuery, parseInt(document.getElementById('shortcode-suggest').dataset.colonPos, 10), parseInt(document.getElementById('shortcode-suggest').dataset.cursorPos, 10));
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        selectShortcode(scSelectedIndex >= 0 ? scSelectedIndex : 0);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeShortcodeSuggest();
        return;
      }
    }
    // Enter sends; Shift+Enter inserts a line break. On touch devices there is
    // no Shift key, so Enter inserts the line break and the send button sends
    // (like Discord mobile). Ignored while an IME composition is confirming.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return;
      e.preventDefault(); _lastTypingSent = 0; sendMessage(); return;
    }
    const nonTyping = e.ctrlKey || e.metaKey || e.altKey || e.key.length > 1 && !['Backspace', 'Delete', 'Space'].includes(e.key);
    const now = Date.now();
    if (!nonTyping && ws && ws.readyState === WebSocket.OPEN && currentRoom && now - _lastTypingSent > 2500) {
      _lastTypingSent = now;
      ws.send(JSON.stringify({ type: 'typing', room_id: currentRoom.id }));
    }
  });
  // Ctrl/Cmd+V with an image on the clipboard (e.g. a screenshot) never
  // had a handler — the browser has nowhere to put image data inside a
  // text <input>, so it silently did nothing. Route any pasted image(s)
  // through the same pendingFiles/handleFileUpload path as the file-input
  // and drag-and-drop attachments use, so they show up as an attachment
  // chip ready to send. Pasted text is left completely alone.
  document.getElementById('msg-input').addEventListener('paste', e => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedFiles = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) pastedFiles.push(file);
      }
    }
    if (pastedFiles.length) {
      e.preventDefault();
      handleFileUpload(pastedFiles);
    }
  });

  // ─── Drag & drop files anywhere on the chat (Discord-style overlay) ───
  (function setupFileDrop() {
    const view = document.getElementById('chat-view');
    if (!view) return;
    let depth = 0, overlay = null;
    const hasFiles = e => Array.from(e.dataTransfer?.types || []).includes('Files');
    const show = () => {
      if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'file-drop-overlay';
        overlay.innerHTML = '<div class="file-drop-card"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg><strong>Upload to this chat</strong><span>Drop files to add them to your message</span></div>';
        view.appendChild(overlay);
      }
      overlay.classList.add('open');
    };
    const hide = () => { depth = 0; if (overlay) overlay.classList.remove('open'); };
    view.addEventListener('dragenter', e => { if (!hasFiles(e) || !currentRoom) return; e.preventDefault(); depth++; show(); });
    view.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
    view.addEventListener('dragleave', e => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) hide(); });
    view.addEventListener('drop', e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      hide();
      if (currentRoom && e.dataTransfer?.files?.length) handleFileUpload(e.dataTransfer.files);
    });
    // A file dropped outside the chat must not make the browser navigate to it.
    window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
    window.addEventListener('drop', e => { if (hasFiles(e)) { e.preventDefault(); hide(); } });
    window.addEventListener('dragend', hide);
  })();

  // userId -> display name. Keyed by id so a message from that user can clear
  // their entry (Discord drops the indicator the moment the message lands).
  let _lastTypingSent = 0;
  const typingUsers = new Map();
  let _typingHtml = null;
  function showTyping(name, userId) {
    const key = userId || name;
    typingUsers.set(key, name);
    renderTyping();
    // Senders ping every ~2.5s while typing; if the pings stop, expire (TYPING_EXPIRE_MS).
    clearTimeout(typingTimers[key]);
    typingTimers[key] = setTimeout(() => clearTypingUser(key), TYPING_EXPIRE_MS);
  }
  function clearTypingUser(key) {
    clearTimeout(typingTimers[key]);
    delete typingTimers[key];
    if (typingUsers.delete(key)) renderTyping();
  }
  function clearTypingAll() {
    for (const k of typingUsers.keys()) { clearTimeout(typingTimers[k]); delete typingTimers[k]; }
    typingUsers.clear();
    renderTyping();
  }
  function renderTyping() {
    const el = document.getElementById('typing-indicator');
    if (!el) return;
    const names = [...typingUsers.values()].map(n => `<strong>${escapeHtml(n)}</strong>`);
    let text = '';
    if (names.length === 1) text = `${names[0]} is typing…`;
    else if (names.length === 2) text = `${names[0]} and ${names[1]} are typing…`;
    else if (names.length === 3) text = `${names[0]}, ${names[1]}, and ${names[2]} are typing…`;
    else if (names.length > 3) text = 'Several people are typing…';
    const html = text ? `<span class="typing-dots"><i></i><i></i><i></i></span><span class="typing-text">${text}</span>` : '';
    // Only touch the DOM when something changed — rewriting it on every remote
    // keystroke restarts the dot animation and makes it stutter.
    if (html === _typingHtml) return;
    _typingHtml = html;
    el.innerHTML = html;
  }

  // ─── AVATAR DECORATIONS ─────────────────────────────────
  // Only server-approved decoration IDs are rendered. The visual layer is
  // CSS-only and sits above the avatar without modifying the avatar asset.
  // Ids are validated by shape only; the server decides which ids exist and
  // who owns them (see services/cosmetics.js), and the CSS only draws ids it
  // knows, so an unknown id simply renders nothing.
  const COSMETIC_ID_RE = /^[a-z0-9_-]{1,32}$/;
  function cosmeticId(value) {
    return typeof value === 'string' && COSMETIC_ID_RE.test(value) ? value : 'none';
  }
  function applyAvatarDecoration(element, decoration) {
    if (!element) return;
    element.dataset.decoration = cosmeticId(decoration);
  }
  // Decoration on a small avatar (DM list, friends, server members). The art is
  // scaled down by CSS (.avatar-decoration-compact); data-deco-uid lets
  // syncAvatarDecoration() restyle it live when that user changes decoration.
  function avatarDecorationHtml(decoration, uid) {
    const id = cosmeticId(decoration);
    const uidAttr = uid ? ` data-deco-uid="${escapeHtml(String(uid))}"` : '';
    return `<span class="avatar-decoration avatar-decoration-compact" data-decoration="${escapeHtml(id)}"${uidAttr} aria-hidden="true"></span>`;
  }
  function syncAvatarDecoration(userId, decoration) {
    if (!userId) return;
    const id = cosmeticId(decoration);
    document.querySelectorAll('.avatar-decoration[data-deco-uid]').forEach(el => {
      if (el.dataset.decoUid === String(userId)) el.dataset.decoration = id;
    });
  }
  // Card decorations style the whole popout via [data-card-decoration] (cosmetics.css).
  function applyCardDecoration(element, decoration) {
    if (!element) return;
    const v = cosmeticId(decoration);
    if (v === 'none') element.removeAttribute('data-card-decoration');
    else element.dataset.cardDecoration = v;
  }

  // The ring + sparks only draw for users an admin has authorised.
  function applyProfileEffect(popout, enabled) {
    const host = popout && popout.querySelector('.profile-effect-host');
    if (host) host.classList.toggle('has-profile-effect', !!enabled);
  }

  // ── Compact profile effect on small avatars ─────────────────────────
  // Only users an admin authorised (profile_effect) get the element at all.
  // Wrappers opt in with data-fx-uid="<user id>" so syncAvatarFx() can
  // add/remove it live when an admin grants or revokes the effect.
  const AVATAR_FX_HTML = '<span class="avatar-fx" aria-hidden="true"><span class="avatar-fx-ring"></span><i class="avatar-fx-spark s1"></i><i class="avatar-fx-spark s2"></i><i class="avatar-fx-spark s3"></i></span>';
  function setAvatarFx(wrap, on, large) {
    if (!wrap) return;
    const existing = wrap.querySelector(':scope > .avatar-fx');
    if (on && !existing) {
      wrap.insertAdjacentHTML('afterbegin', AVATAR_FX_HTML);
      if (large) wrap.firstElementChild.classList.add('avatar-fx-lg');
    } else if (!on && existing) existing.remove();
  }
  function syncAvatarFx(userId, on) {
    if (!userId) return;
    document.querySelectorAll('[data-fx-uid]').forEach(el => {
      if (el.dataset.fxUid === userId) setAvatarFx(el, !!on, el.classList.contains('avatar-fx-host'));
    });
  }
  window.NyxFx = { setAvatarFx, syncAvatarFx };

  // WebSocket 'profile_updated': someone equipped/unequipped a decoration.
  // Keeps our own cached user in sync across sessions, and live-updates any
  // profile card that's currently open for that user.
  function handleProfileUpdated(msg) {
    if (!msg || !msg.user_id) return;
    if (msg.profile_effect !== undefined) {
      syncAvatarFx(msg.user_id, msg.profile_effect);
      // keep the DM list's cached copy current so a re-render doesn't drop it
      dms.forEach(d => { if (d._otherId === msg.user_id) d._profileEffect = !!msg.profile_effect; });
    }
    if (msg.avatar_decoration !== undefined) {
      // keep cached copies current so a re-render doesn't drop the decoration
      dms.forEach(d => { if (d._otherId === msg.user_id) d._avatarDecoration = cosmeticId(msg.avatar_decoration); });
      friends.forEach(f => { if (f.id === msg.user_id) f.avatar_decoration = cosmeticId(msg.avatar_decoration); });
      syncAvatarDecoration(msg.user_id, msg.avatar_decoration);
    }
    if (msg.user_id === currentUser.id) {
      currentUser.avatar_decoration = cosmeticId(msg.avatar_decoration);
      applyAvatarDecoration(document.getElementById('user-panel-avatar-decoration'), currentUser.avatar_decoration);
      currentUser.card_decoration = cosmeticId(msg.card_decoration);
      if (msg.profile_effect !== undefined) currentUser.profile_effect = msg.profile_effect ? 1 : 0;
      if (msg.custom_status !== undefined) currentUser.custom_status = msg.custom_status || null;
      if (msg.connections !== undefined) currentUser._connections = msg.connections || [];
      try { localStorage.setItem('nyxie_user', JSON.stringify(currentUser)); } catch {}
      const pp = document.getElementById('profile-popout');
      // While the in-place editor is open the card shows the draft, not the
      // saved profile; it repaints itself when the edit ends.
      if (pp && pp.style.display === 'block' && !(window.ProfileEditor && ProfileEditor.isEditing())) {
        applyAvatarDecoration(document.getElementById('pp-avatar-decoration'), currentUser.avatar_decoration);
        applyCardDecoration(pp, currentUser.card_decoration);
        applyProfileEffect(pp, currentUser.profile_effect);
        renderProfileExtras('pp', currentUser.custom_status, currentUser._connections);
      }
    }
    const up = document.getElementById('user-profile-popout');
    if (up && up.style.display === 'block' && _profileUserId === msg.user_id) {
      applyAvatarDecoration(document.getElementById('up-avatar-decoration'), msg.avatar_decoration);
      applyCardDecoration(up, msg.card_decoration);
      if (msg.profile_effect !== undefined) {
        applyProfileEffect(up, msg.profile_effect);
        up.dataset.profileEffect = msg.profile_effect ? '1' : '0';
      }
      if (msg.custom_status !== undefined || msg.connections !== undefined) {
        renderProfileExtras('up', msg.custom_status, msg.connections);
      }
    }
  }

  // ─── USER PROFILE POPOUT (others) ──────────────────────
  async function showUserProfile(event, userId) {
    // Member-list clicks should open the profile popout without the
    // document-level outside-click handler immediately closing it.
    if (event) event.stopPropagation();
    if (userId === currentUser.id) { toggleProfilePopout(); return; }
    const popout = document.getElementById('user-profile-popout');
    _profileUserId = userId;
    const anchor = event?.currentTarget || event?.target;
    const rect = anchor.getBoundingClientRect();
    const popoutWidth = 300;
    const popoutHeight = 360; // rough estimate; clamped against viewport below
    let finalLeft = rect.left;
    let finalTop = rect.bottom + 8;
    if (finalLeft + popoutWidth > window.innerWidth - 16) finalLeft = window.innerWidth - popoutWidth - 16;
    if (finalTop + popoutHeight > window.innerHeight - 16) {
      // Not enough room below — try opening upward from the trigger instead.
      const above = rect.top - popoutHeight - 8;
      finalTop = above >= 16 ? above : Math.max(16, window.innerHeight - popoutHeight - 16);
    }
    if (finalLeft < 16) finalLeft = 16;
    popout.style.left = finalLeft + 'px';
    popout.style.top = finalTop + 'px';
    popout.style.display = 'block';
    const otherEffect = popout.querySelector('.profile-effect-host');
    if (otherEffect) { otherEffect.classList.remove('profile-effect-active'); void otherEffect.offsetWidth; otherEffect.classList.add('profile-effect-active'); }
    popout.classList.remove('pp-open'); void popout.offsetWidth; popout.classList.add('pp-open');
    document.getElementById('up-name-display').textContent = 'Loading…';
    document.getElementById('up-username-display').textContent = '';
    document.getElementById('up-bio-display').style.display = 'none';
    document.getElementById('up-pronouns-display').style.display = 'none';
    document.getElementById('up-badges-display').style.display = 'none';
    renderProfileExtras('up', null, []);
    applyAvatarDecoration(document.getElementById('up-avatar-decoration'), 'none');
    applyCardDecoration(popout, 'none');
    applyProfileEffect(popout, false);
    const avatarEl = document.getElementById('up-avatar-large');
    avatarEl.innerHTML = '…';
    avatarEl.style.background = '#fd6671';
    try {
      const data = await api('GET', `/users/${userId}`);
      if (!data?.user) { toast('User not found'); closeUserProfilePopout(); return; }
      const user = data.user;
      // Keep the profile actions in sync with the user's current relationship
      // state. These are UI affordances only; the server remains authoritative.
      await syncProfileRelationshipState(user);
      document.getElementById('up-name-display').textContent = user.display_name || user.username;
      document.getElementById('up-username-display').textContent = '@' + user.username;
      const bioEl = document.getElementById('up-bio-display');
      if (user.bio) { bioEl.textContent = user.bio; bioEl.style.display = 'block'; } else { bioEl.style.display = 'none'; bioEl.textContent = ''; }
      const pronounsEl = document.getElementById('up-pronouns-display');
      if (user.pronouns) { pronounsEl.textContent = user.pronouns; pronounsEl.style.display = 'inline'; } else { pronounsEl.style.display = 'none'; pronounsEl.textContent = ''; }
      renderProfileBadges(document.getElementById('up-badges-display'), user);
      renderProfileExtras('up', user.custom_status, user.connections);
      Badges.refresh(user.id); // always current when a profile is opened
      // Cosmetic only — the /api/admin/badges endpoints enforce admin server-side.
      document.getElementById('up-manage-badges-btn').style.display = currentUser.role === 'ADMIN' ? '' : 'none';
      const bannerEl = document.getElementById('up-banner');
      if (user.banner) bannerEl.style.background = `url("${versionedMediaUrl(user.banner)}") center/cover no-repeat`;
      else if (user.banner_color) bannerEl.style.background = user.banner_color;
      else bannerEl.style.background = 'linear-gradient(135deg, var(--accent), var(--accent-hover))';
      if (user.avatar) {
        avatarEl.innerHTML = `<img src="${versionedMediaUrl(user.avatar)}" style="width:100%;height:100%;object-fit:cover;" />`;
        avatarEl.style.background = 'none';
      } else {
        avatarEl.innerHTML = identiconImg(user.id || user.username);
        avatarEl.style.background = hashColor(user.display_name || user.username);
      }
      applyAvatarDecoration(document.getElementById('up-avatar-decoration'), user.avatar_decoration);
      applyCardDecoration(popout, user.card_decoration);
      applyProfileEffect(popout, user.profile_effect);
      popout.dataset.profileEffect = user.profile_effect ? '1' : '0';
      const status = user.status || 'offline';
      const pip = document.getElementById('up-status-pip-display');
      pip.className = 'up-avatar-status ' + pipClass(status);
      pip.setAttribute('aria-label', presenceLabel(status));
    } catch (err) { toast('Failed to load profile'); closeUserProfilePopout(); }
  }
  function closeUserProfilePopout() {
    const popout = document.getElementById('user-profile-popout');
    popout.style.display = 'none';
    popout.classList.remove('pp-open');
    closeProfileMoreMenu();
    _profileUserId = null;
  }
  async function startDMFromProfile(messageText = '') {
    if (!_profileUserId) return;
    const userId = _profileUserId;
    const text = String(messageText || '').trim();
    const existing = dms.find(d => d._otherId === userId);
    const isFriend = friends.some(f => f.id === userId);
    if (existing || isFriend) {
      // Friends (and anyone you already have a conversation with): unchanged normal DM flow.
      closeUserProfilePopout();
      if (existing) await openRoom(existing.id);
      else {
        const data = await api('GET', `/users/${userId}`);
        if (!data?.user) { toast('User not found'); return; }
        await startDM(userId, data.user.display_name || data.user.username);
      }
      if (text) {
        const input = document.getElementById('msg-input');
        if (input) { input.value = text; sendMessage(); }
      }
      return;
    }
    // Not friends: this is a Message Request, never a DM.
    if (!text) { toast('Write a message to send as a request'); return; }
    await sendMessageRequest(userId, text);
  }
  function sendMessageFromProfile() {
    const input = document.getElementById('up-message-input');
    if (!input || input.disabled) return;
    const text = input.value.trim();
    if (!text) { input.focus(); return; }
    startDMFromProfile(text);
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  KEY PINNING, SAFETY NUMBERS, KEY ROTATION (0.12.0)
  //  The server hands out public keys, so on its own it could hand out a
  //  substituted one. Each device therefore remembers the first key it saw for
  //  a contact ("pin"), refuses to encrypt to a different one until the person
  //  reviews it, and lets two people compare a safety number out-of-band.
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  function _readPins() {
    try { return JSON.parse(localStorage.getItem('nyxie_key_pins_' + currentUser.id) || '{}') || {}; } catch { return {}; }
  }
  function _writePins(p) { try { localStorage.setItem('nyxie_key_pins_' + currentUser.id, JSON.stringify(p)); } catch {} }
  function keyPinStatus(userId, pub) {
    const pin = _readPins()[userId];
    if (!pin) return 'new';
    return pin.pub === pub ? (pin.verified ? 'verified' : 'match') : 'changed';
  }
  function pinKey(userId, pub, verified) {
    const pins = _readPins();
    const prev = pins[userId];
    pins[userId] = { pub, verified: !!verified, first_seen: prev && prev.pub === pub ? prev.first_seen : Date.now() };
    _writePins(pins);
  }
  // Called for every recipient before a key is wrapped for them.
  function enforceKeyPin(member) {
    const st = keyPinStatus(member.id, member.public_key);
    if (st === 'new') { pinKey(member.id, member.public_key, false); return; }
    if (st !== 'changed') return;
    const name = member.display_name || member.username || 'A contact';
    setTimeout(() => openKeyVerification(member.id, { changed: true }), 0);
    const err = new Error(`${name}'s encryption key has changed. Review it before sending.`);
    err.code = 'KEY_CHANGED';
    throw err;
  }
  function _clearKeyCaches() { _roomMembersCache.clear(); _sharedKeyCache.clear(); _senderKeyHistoryCache.clear(); }

  // 60-digit safety number (12 groups of 5) over both public keys, the same for both people.
  function safetyNumber(pubA, pubB) {
    const a = base64ToUint8Array(pubA), b = base64ToUint8Array(pubB);
    if (!a || !b) return '';
    const [x, y] = pubA < pubB ? [a, b] : [b, a];
    const buf = new Uint8Array(x.length + y.length); buf.set(x, 0); buf.set(y, x.length);
    const h = nacl.hash(buf);
    const groups = [];
    for (let i = 0; i < 12; i++) {
      const v = ((h[i * 4] << 24) | (h[i * 4 + 1] << 16) | (h[i * 4 + 2] << 8) | h[i * 4 + 3]) >>> 0;
      groups.push(String(v % 100000).padStart(5, '0'));
    }
    return groups.join(' ');
  }

  async function openKeyVerification(userId, { changed = false } = {}) {
    document.getElementById('key-verify-modal')?.remove();
    const data = await api('GET', `/users/${encodeURIComponent(userId)}`);
    const u = data?.user;
    const myPub = localStorage.getItem('nyxie_public_key_' + currentUser.id);
    if (!u?.public_key || !myPub) return toast('Encryption keys are not available for this conversation');
    const name = u.display_name || u.username;
    const st = keyPinStatus(userId, u.public_key);
    const isChanged = changed || st === 'changed';
    const host = document.getElementById('view-app') || document.body;
    const overlay = document.createElement('div');
    overlay.id = 'key-verify-modal';
    overlay.className = 'kv-overlay';
    overlay.innerHTML = `
      <div class="kv-modal" role="dialog" aria-modal="true" aria-label="Verify encryption">
        <h3>${isChanged ? 'Encryption key changed' : 'Verify encryption'}</h3>
        <p class="kv-text">${isChanged
          ? `${escapeHtml(name)}'s encryption key is different from the one this device first saw. They may have rotated their key, or someone may be interfering. Compare the number below with ${escapeHtml(name)} using another channel (in person, a call) before trusting it.`
          : `To confirm your messages with ${escapeHtml(name)} are private, compare this number with theirs using another channel. If it matches on both devices, nobody in the middle swapped a key.`}</p>
        <div class="kv-number">${escapeHtml(safetyNumber(myPub, u.public_key))}</div>
        <p class="kv-status">${st === 'verified' ? 'You marked this contact as verified.' : (isChanged ? 'Not trusted until you confirm.' : 'Not verified yet.')}</p>
        <div class="kv-actions">
          <button class="kv-btn" onclick="document.getElementById('key-verify-modal').remove()">Close</button>
          <button class="kv-btn primary" id="kv-confirm">${isChanged ? 'Trust new key & mark verified' : 'Mark as verified'}</button>
        </div>
        <div class="kv-foot"><a href="#" id="kv-rotate">Rotate my own encryption key…</a></div>
      </div>`;
    host.appendChild(overlay);
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
    overlay.querySelector('#kv-confirm').onclick = () => {
      pinKey(userId, u.public_key, true); _clearKeyCaches(); overlay.remove(); toast('Marked as verified');
    };
    overlay.querySelector('#kv-rotate').onclick = (e) => { e.preventDefault(); overlay.remove(); rotateMyKey(); };
  }

  function myRetiredSecrets() {
    try { return JSON.parse(localStorage.getItem('nyxie_key_history_' + currentUser.id) || '[]') || []; } catch { return []; }
  }
  function restoreKeyHistory(serverUser, kek) {
    try {
      if (!serverUser.encrypted_key_history || !serverUser.key_history_nonce) return;
      const raw = nacl.secretbox.open(base64ToUint8Array(serverUser.encrypted_key_history), base64ToUint8Array(serverUser.key_history_nonce), kek);
      if (raw) localStorage.setItem('nyxie_key_history_' + currentUser.id, nacl.util.encodeUTF8(raw));
    } catch (e) { console.warn('key history restore failed', e); }
  }
  // This device still holds a key that another device has since rotated away.
  async function adoptRotatedKey(serverUser, oldSecretB64) {
    if (!serverUser.encrypted_private_key || !serverUser.key_salt || !serverUser.key_nonce) return;
    const pw = await promptForPassword('Your encryption key was rotated', 'Enter your account password to load your new encryption key on this device. Older messages stay readable.');
    if (!pw) return;
    const { kek } = await deriveKEK(pw, serverUser.key_salt);
    const secret = unwrapPrivateKey(serverUser.encrypted_private_key, serverUser.key_nonce, kek);
    if (!secret || uint8ArrayToBase64(nacl.box.keyPair.fromSecretKey(secret).publicKey) !== serverUser.public_key) { toast('❌ Incorrect password'); return; }
    const hist = new Set(myRetiredSecrets()); hist.add(oldSecretB64);
    localStorage.setItem('nyxie_key_history_' + currentUser.id, JSON.stringify([...hist]));
    restoreKeyHistory(serverUser, kek);
    localStorage.setItem('nyxie_private_key_' + currentUser.id, uint8ArrayToBase64(secret));
    localStorage.setItem('nyxie_public_key_' + currentUser.id, serverUser.public_key);
    _clearKeyCaches();
    toast('🔑 New encryption key loaded');
  }

  async function rotateMyKey() {
    const pw = await promptForPassword('Rotate your encryption key', 'A new key will protect new messages. Your old key is kept so earlier messages stay readable, and your contacts will be told your key changed. Enter your password to continue.');
    if (!pw) return;
    try {
      const oldSecret = localStorage.getItem('nyxie_private_key_' + currentUser.id);
      const kp = nacl.box.keyPair();
      const { kek, saltB64 } = await deriveKEK(pw);
      const wrapped = wrapPrivateKey(kp.secretKey, kek);
      const hist = new Set(myRetiredSecrets()); if (oldSecret) hist.add(oldSecret);
      const histNonce = nacl.randomBytes(24);
      const histBox = nacl.secretbox(nacl.util.decodeUTF8(JSON.stringify([...hist])), histNonce, kek);
      const res = await api('POST', '/keys/rotate', {
        new_public_key: uint8ArrayToBase64(kp.publicKey),
        encrypted_private_key: wrapped.encrypted_private_key, key_salt: saltB64, key_nonce: wrapped.key_nonce,
        encrypted_key_history: uint8ArrayToBase64(histBox), key_history_nonce: uint8ArrayToBase64(histNonce),
        current_password: pw
      });
      if (!res || res.error) return toast(res?.error || 'Key rotation failed');
      localStorage.setItem('nyxie_key_history_' + currentUser.id, JSON.stringify([...hist]));
      localStorage.setItem('nyxie_private_key_' + currentUser.id, uint8ArrayToBase64(kp.secretKey));
      localStorage.setItem('nyxie_public_key_' + currentUser.id, uint8ArrayToBase64(kp.publicKey));
      _clearKeyCaches();
      toast('🔑 Encryption key rotated');
    } catch (e) { console.error(e); toast('Key rotation failed'); }
  }

  async function handleKeyChangedEvent(msg) {
    _clearKeyCaches();
    if (!msg.user_id || msg.user_id === currentUser.id) return;
    const data = await api('GET', `/users/${encodeURIComponent(msg.user_id)}`);
    const u = data?.user;
    if (u?.public_key && keyPinStatus(msg.user_id, u.public_key) === 'changed') {
      toast(`🔐 ${u.display_name || u.username}'s encryption key changed — verify it before sending`);
    }
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  MESSAGE REQUESTS (0.12.0)
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  let msgRequests = { incoming: [], ignored: [], outgoing: [], pending: 0 };
  let _requestsTab = 'incoming';
  let _requestSending = false;

  function updateRequestsBadge() {
    updateInboxBadge();
    if (typeof updateFriendsBadge === 'function' && typeof friendRequests !== 'undefined') updateFriendsBadge();
  }

  // Decrypts a request's initial message locally. The server only ever holds ciphertext.
  function decryptMessageRequest(r) {
    try {
      const env = r.key_envelopes && r.key_envelopes[currentUser.id];
      const myPriv = localStorage.getItem('nyxie_private_key_' + currentUser.id);
      if (!env || !r.ciphertext || !myPriv) return null;
      const otherPub = r.direction === 'incoming' ? r.sender_public_key : localStorage.getItem('nyxie_public_key_' + currentUser.id);
      const shared = deriveSharedKey(otherPub, myPriv);
      if (!shared) return null;
      const key = nacl.secretbox.open(base64ToUint8Array(env.ciphertext), base64ToUint8Array(env.nonce), shared);
      if (!key) return null;
      const pt = nacl.secretbox.open(base64ToUint8Array(r.ciphertext), base64ToUint8Array(r.nonce), key);
      return pt ? nacl.util.encodeUTF8(pt) : null;
    } catch { return null; }
  }
  function _prepRequest(r) {
    r._text = decryptMessageRequest(r);
    if (r.direction === 'incoming' && r.sender) r._keyStatus = keyPinStatus(r.sender.id, r.sender_public_key);
    return r;
  }

  async function loadMessageRequests() {
    const [inc, out] = await Promise.all([api('GET', '/message-requests?box=incoming'), api('GET', '/message-requests?box=outgoing')]);
    msgRequests.incoming = (inc?.requests || []).map(_prepRequest);
    msgRequests.outgoing = (out?.requests || []).map(_prepRequest);
    msgRequests.pending = inc?.pending_count ?? msgRequests.incoming.length;
    updateRequestsBadge();
    if (document.getElementById('requests-panel')?.style.display === 'flex') renderMessageRequests();
  }
  async function loadIgnoredRequests() {
    const res = await api('GET', '/message-requests?box=ignored');
    msgRequests.ignored = (res?.requests || []).map(_prepRequest);
  }

  async function switchRequestsTab(tab) {
    _requestsTab = tab;
    if (tab === 'ignored') await loadIgnoredRequests();
    renderMessageRequests();
  }

  function renderMessageRequests() {
    const el = document.getElementById('requests-list');
    if (!el) return;
    document.querySelectorAll('#requests-panel .ftab').forEach(b => b.classList.toggle('active', b.id === 'rtab-' + _requestsTab));
    const countEl = document.getElementById('rtab-incoming-count');
    if (countEl) countEl.textContent = msgRequests.pending ? `(${msgRequests.pending})` : '';
    const list = msgRequests[_requestsTab] || [];
    if (!list.length) {
      const msg = { incoming: 'No message requests', ignored: 'No ignored requests', outgoing: 'You have no requests waiting' }[_requestsTab];
      const sub = _requestsTab === 'incoming' ? 'When someone who isn\u2019t your friend messages you, it shows up here first. Nothing reaches your conversations until you accept.' : '';
      el.innerHTML = `<div class="friends-empty">${msg}${sub ? `<div class="req-empty-sub">${sub}</div>` : ''}</div>`;
      return;
    }
    el.innerHTML = list.map(r => {
      const outgoing = r.direction === 'outgoing';
      const p = outgoing ? r.recipient : r.sender;
      if (!p) return '';
      const name = p.display_name || p.username;
      const avatar = p.avatar ? `<img src="${versionedMediaUrl(p.avatar)}" style="width:100%;height:100%;object-fit:cover;" />` : identiconImg(p.id);
      const mutual = outgoing ? '' : (r.mutual_servers?.length
        ? `<div class="req-meta">Mutual servers: ${r.mutual_servers.map(s => escapeHtml(s.name)).join(', ')}</div>`
        : `<div class="req-meta">No mutual servers</div>`);
      const preview = r._text == null
        ? `<div class="req-preview req-locked">This message could not be decrypted on this device.</div>`
        : `<div class="req-preview">${escapeHtml(r._text.length > 280 ? r._text.slice(0, 280) + '…' : r._text)}</div>`;
      const keyNote = r._keyStatus === 'changed' ? `<div class="req-warn">This sender's encryption key differs from the one this device first saw. Verify before accepting.</div>` : '';
      const status = outgoing ? 'Waiting for a reply' : (_requestsTab === 'ignored' ? 'Ignored' : 'Pending');
      const actions = outgoing
        ? `<button class="req-btn" onclick="cancelMessageRequest('${r.id}')">Cancel request</button>`
        : `<button class="req-btn primary" onclick="acceptMessageRequest('${r.id}')">Accept</button>
           ${_requestsTab === 'ignored' ? '' : `<button class="req-btn" onclick="ignoreMessageRequest('${r.id}')">Ignore</button>`}
           <button class="req-btn danger" data-deny="${r.id}" onclick="denyMessageRequest('${r.id}', this)">Deny</button>`;
      return `<div class="req-card" data-request-id="${r.id}">
        <div class="req-head">
          <div class="fr-avatar" style="background:${hashColor(name)}">${avatar}</div>
          <div class="req-who">
            <div class="fr-name">${escapeHtml(name)}</div>
            <div class="fr-sub">@${escapeHtml(p.username)} · ${status}</div>
            ${mutual}
          </div>
        </div>
        ${preview}${keyNote}
        <div class="req-actions">${actions}</div>
      </div>`;
    }).join('');
  }

  function _dropRequest(id) {
    for (const k of ['incoming', 'ignored', 'outgoing']) msgRequests[k] = msgRequests[k].filter(r => r.id !== id);
  }
  async function acceptMessageRequest(id) {
    const r = [...msgRequests.incoming, ...msgRequests.ignored].find(x => x.id === id);
    if (r?.sender && r.sender_public_key && keyPinStatus(r.sender.id, r.sender_public_key) === 'new') pinKey(r.sender.id, r.sender_public_key, false);
    const res = await api('POST', `/message-requests/${encodeURIComponent(id)}/accept`);
    if (!res || res.error) return toast(res?.error || 'Could not accept the request');
    _dropRequest(id);
    if (msgRequests.pending > 0 && r && !r._wasIgnored) msgRequests.pending = Math.max(0, msgRequests.incoming.length);
    updateRequestsBadge();
    await loadDMs();
    await openRoom(res.room_id);
  }
  async function ignoreMessageRequest(id) {
    const res = await api('POST', `/message-requests/${encodeURIComponent(id)}/ignore`);
    if (!res || res.error) return toast(res?.error || 'Could not ignore the request');
    _dropRequest(id);
    msgRequests.pending = msgRequests.incoming.length;
    updateRequestsBadge(); renderMessageRequests();
  }
  // Deny is permanent and the sender is blocked from re-sending for a while, so it
  // takes two clicks (inline — no browser confirm popup).
  async function denyMessageRequest(id, btn) {
    if (btn && btn.dataset.armed !== '1') {
      btn.dataset.armed = '1'; btn.textContent = 'Confirm deny';
      setTimeout(() => { if (btn.isConnected) { btn.dataset.armed = ''; btn.textContent = 'Deny'; } }, 3500);
      return;
    }
    const res = await api('POST', `/message-requests/${encodeURIComponent(id)}/deny`);
    if (!res || res.error) return toast(res?.error || 'Could not deny the request');
    _dropRequest(id);
    msgRequests.pending = msgRequests.incoming.length;
    updateRequestsBadge(); renderMessageRequests();
  }
  async function cancelMessageRequest(id) {
    const res = await api('DELETE', `/message-requests/${encodeURIComponent(id)}`);
    if (!res || res.error) return toast(res?.error || 'Could not cancel the request');
    _dropRequest(id); renderMessageRequests(); refreshOpenProfileMessageBox();
  }

  // Encrypts the one initial message on THIS device for the recipient (and for
  // me, so I can see what I sent) and submits it. No room is created.
  async function sendMessageRequest(userId, text) {
    if (_requestSending) return;
    if (msgRequests.outgoing.some(r => r.recipient?.id === userId)) { toast('You already have a message request waiting for this person'); return; }
    _requestSending = true;
    const input = document.getElementById('up-message-input');
    if (input) input.disabled = true;
    try {
      if (typeof nacl === 'undefined' || !nacl.box) throw new Error('Encryption is unavailable on this device');
      const data = await api('GET', `/users/${encodeURIComponent(userId)}`);
      const u = data?.user;
      if (!u) throw new Error('User not found');
      if (!u.public_key) throw new Error(`${u.display_name || u.username} has not set up encryption yet`);
      const myPriv = localStorage.getItem('nyxie_private_key_' + currentUser.id);
      const myPub = localStorage.getItem('nyxie_public_key_' + currentUser.id);
      if (!myPriv || !myPub) throw new Error('Your encryption key is unavailable on this device');
      enforceKeyPin({ id: u.id, public_key: u.public_key, display_name: u.display_name, username: u.username });
      const key = nacl.randomBytes(32), nonce = nacl.randomBytes(24);
      const ct = nacl.secretbox(nacl.util.decodeUTF8(text), nonce, key);
      const envelopes = {};
      for (const [id, pub] of [[currentUser.id, myPub], [u.id, u.public_key]]) {
        const n = nacl.randomBytes(24);
        envelopes[id] = { ciphertext: uint8ArrayToBase64(nacl.secretbox(key, n, deriveSharedKey(pub, myPriv))), nonce: uint8ArrayToBase64(n) };
      }
      const res = await api('POST', '/message-requests', {
        recipient_id: u.id, ciphertext: uint8ArrayToBase64(ct), nonce: uint8ArrayToBase64(nonce), key_envelopes: envelopes,
        sender_public_key: myPub, recipient_public_key: u.public_key
      });
      if (res?.code === 'ALREADY_FRIENDS' || res?.code === 'DM_EXISTS') {
        toast(res.error); closeUserProfilePopout();
        if (res.room_id) { await loadDMs(); await openRoom(res.room_id); }
        return;
      }
      if (!res || res.error) throw new Error(res?.error || 'Could not send the request');
      if (!msgRequests.outgoing.some(r => r.id === res.request.id)) msgRequests.outgoing.unshift(_prepRequest(res.request));
      if (input) input.value = '';
      closeUserProfilePopout();
      toast(`Message request sent to ${u.display_name || u.username}. They'll see it once they accept.`);
    } catch (e) {
      if (e.code !== 'KEY_CHANGED') toast(e.message || 'Could not send the request');
    } finally {
      _requestSending = false;
      if (input && input.isConnected) input.disabled = false;
    }
  }

  // The composer in a profile popout: a message to a non-friend is labelled as a request.
  function applyProfileMessageMode(user, isFriend) {
    const input = document.getElementById('up-message-input');
    const hint = document.getElementById('up-message-hint');
    if (!input) return;
    const name = user.display_name || user.username;
    const hasDm = dms.some(d => d._otherId === user.id);
    const waiting = msgRequests.outgoing.some(r => r.recipient?.id === user.id);
    input.disabled = false;
    if (isFriend || hasDm) { input.placeholder = `Message @${user.username}`; if (hint) hint.style.display = 'none'; return; }
    if (waiting) {
      input.disabled = true; input.value = '';
      input.placeholder = 'Message request sent';
      if (hint) { hint.textContent = `Waiting for ${name} to respond.`; hint.style.display = 'block'; }
      return;
    }
    input.placeholder = `Send a message request to @${user.username}`;
    if (hint) { hint.textContent = `You aren't friends, so this is sent as a message request. ${name} chooses whether to accept it.`; hint.style.display = 'block'; }
  }
  function refreshOpenProfileMessageBox() {
    if (!_profileUserId || document.getElementById('user-profile-popout')?.style.display === 'none') return;
    const dm = dms.find(d => d._otherId === _profileUserId);
    applyProfileMessageMode({ id: _profileUserId, username: '', display_name: '' , ...(dm ? { username: dm._username || '' } : {}) }, friends.some(f => f.id === _profileUserId));
  }

  function handleMessageRequestEvent(msg) {
    const r = msg.request;
    if (!r || msgRequests.incoming.some(x => x.id === r.id)) return;
    msgRequests.incoming.unshift(_prepRequest(r));
    msgRequests.pending = msg.pending_count ?? msgRequests.incoming.length;
    updateRequestsBadge();
    if (document.getElementById('requests-panel')?.style.display === 'flex') renderMessageRequests();
    // Deliberately a quiet toast with no sender text, and no DM sound or unread badge:
    // a request is not a conversation.
    toast('New message request');
  }
  function handleMessageRequestSentEvent(msg) {
    const r = msg.request;
    if (r && !msgRequests.outgoing.some(x => x.id === r.id)) { msgRequests.outgoing.unshift(_prepRequest(r)); }
  }
  function handleMessageRequestUpdatedEvent(msg) {
    const prev = [...msgRequests.outgoing, ...msgRequests.incoming, ...msgRequests.ignored].find(x => x.id === msg.request_id);
    if (msg.status === 'ignored') {
      // my own other session ignored it
      msgRequests.incoming = msgRequests.incoming.filter(x => x.id !== msg.request_id);
      if (_requestsTab === 'ignored') loadIgnoredRequests().then(renderMessageRequests);
    } else {
      _dropRequest(msg.request_id);
    }
    if (typeof msg.pending_count === 'number') msgRequests.pending = msg.pending_count;
    else msgRequests.pending = msgRequests.incoming.length;
    updateRequestsBadge();
    if (prev && prev.direction === 'outgoing') {
      const who = prev.recipient?.display_name || prev.recipient?.username || 'They';
      if (msg.status === 'accepted') toast(`${who} accepted your message request`);
      else if (msg.status === 'declined') toast('Your message request was declined');
    }
    if (document.getElementById('requests-panel')?.style.display === 'flex') renderMessageRequests();
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  REPORTING A PRIVATE MESSAGE — only ever by the reader's own deliberate action
  //  The server cannot read the message; the reporter decrypts it on their own
  //  device, sees exactly what will be sent, and chooses whether to send it.
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  async function reportDmMessage(msgId) {
    const m = window._messagesById.get(msgId);
    const text = String(m?.content || '').trim();   // already decrypted on this device
    if (!text) return toast('Only text messages can be reported from here');
    const senderName = m.display_name || m.username || 'unknown';
    document.getElementById('report-msg-modal')?.remove();
    const host = document.getElementById('view-app') || document.body;
    const overlay = document.createElement('div');
    overlay.id = 'report-msg-modal'; overlay.className = 'kv-overlay';
    overlay.innerHTML = `
      <div class="kv-modal" role="dialog" aria-modal="true" aria-label="Report message">
        <h3>Report this message</h3>
        <p class="kv-text">This conversation is end-to-end encrypted, so Nyxie staff cannot see it. Reporting sends <b>only what is shown below</b> to the Nyxie team, decrypted on your device. Nothing else from this conversation is shared.</p>
        <div class="req-preview" id="rm-preview"></div>
        <p class="kv-status">From: ${escapeHtml(senderName)}</p>
        <label class="kv-text" for="rm-reason">What is wrong with it? (required)</label>
        <textarea id="rm-reason" class="rm-reason" maxlength="500" rows="3"></textarea>
        <div class="kv-actions">
          <button class="kv-btn" id="rm-cancel">Cancel</button>
          <button class="kv-btn primary" id="rm-send">Send this report</button>
        </div>
      </div>`;
    host.appendChild(overlay);
    overlay.querySelector('#rm-preview').textContent = text.slice(0, 1500);
    overlay.querySelector('#rm-cancel').onclick = () => overlay.remove();
    overlay.querySelector('#rm-send').onclick = async () => {
      const reason = overlay.querySelector('#rm-reason').value.trim();
      if (reason.length < 5) return toast('Please say what is wrong (at least 5 characters)');
      const res = await api('POST', '/reports', {
        category: 'GENERAL', title: 'Reported message',
        description: `Reason: ${reason}\n\nMessage content submitted by the reporter (from ${senderName}, sent ${new Date().toISOString().slice(0, 10)}):\n${text.slice(0, 1500)}`
      });
      if (!res || res.error) return toast(res?.error || 'Could not send the report');
      overlay.remove(); toast('Report sent. Only the content you reviewed was shared.');
    };
  }

  // ─── USER SETTINGS POPOUT ───────────────────────────────
  function openUserSettingsModal() {
    if (document.getElementById('user-settings-modal')) return;
    const tpl = document.getElementById('tpl-settings');
    if (!tpl) return;
    const overlay = document.createElement('div');
    overlay.id = 'user-settings-modal';
    overlay.className = 'user-settings-modal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'User Settings');
    overlay.addEventListener('click', e => {
      if (e.target === overlay) closeUserSettingsModal();
    });
    overlay.appendChild(tpl.content.cloneNode(true));
    document.body.appendChild(overlay);
    const view = overlay.querySelector('#view-settings');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'user-settings-close';
    close.setAttribute('aria-label', 'Close user settings');
    close.title = 'Close';
    close.innerHTML = '&times;';
    close.onclick = closeUserSettingsModal;
    view?.appendChild(close);
    view?.querySelector('.settings-container')?.classList.add('settings-modal-container');
    try { if (typeof initSettingsView === 'function') initSettingsView(); }
    catch (err) { console.error('Failed to initialize user settings:', err); }
    requestAnimationFrame(() => overlay.classList.add('open'));
  }

  function closeUserSettingsModal() {
    const modal = document.getElementById('user-settings-modal');
    if (!modal) return;
    try { if (typeof destroySettingsView === 'function') destroySettingsView(); }
    catch (err) { console.error('Settings teardown error:', err); }
    modal.classList.remove('open');
    setTimeout(() => modal.remove(), 140);
  }

  document.addEventListener('click', (e) => {
    const popout = document.getElementById('user-profile-popout');
    if (popout.style.display === 'block' && !popout.contains(e.target) && !e.target.closest('.msg-author') && !e.target.closest('.ml-row')) {
      closeUserProfilePopout();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const up = document.getElementById('user-profile-popout');
    if (up.style.display === 'block') { closeUserProfilePopout(); return; }
    const pp = document.getElementById('profile-popout');
    if (pp.style.display === 'block') {
      if (window.ProfileEditor && ProfileEditor.isEditing()) { ProfileEditor.onEscape(); return; }
      const sub = document.getElementById('pp-status-submenu');
      if (sub.style.display === 'block') { toggleStatusMenu(); return; }
      toggleProfilePopout();
    }
  });

  // Profile badge row (self + other-user popouts). Ownership and appearance
  // both come from the badge system (js/badges.js ← /api/badges/*), which is
  // server-controlled — nothing about who has which badge is decided here.
  // The row collapses when the user has none, as before.
  function renderProfileBadges(container, user) {
    Badges.renderInto(container, user.id, { size: 'md', container: true });
  }

  // ─── SELF PROFILE, STATUS, EDIT PROFILE ──────────────────
  // Keeps the bottom-left user panel in sync with the chosen status: the pip
  // on the avatar plus a text label under the name, so you can see your
  // status without opening the profile popout.
  function updateUserPanelStatus(status) {
    const pip = document.getElementById('up-status-pip');
    if (pip) { pip.className = pipClass(status); pip.setAttribute('aria-label', presenceLabel(status)); }
    const tag = document.getElementById('up-tag');
    if (tag) tag.textContent = presenceLabel(status);
    const info = document.getElementById('up-info');
    if (info && currentUser) info.title = '@' + currentUser.username;
  }
  async function setStatus(status) {
    document.getElementById('pp-status-submenu').style.display = 'none';
    document.getElementById('pp-status-menu-row').setAttribute('aria-expanded', 'false');
    document.querySelectorAll('.pp-sub-btn').forEach(b => {
      const active = b.dataset.status === status;
      b.classList.toggle('active', active);
      b.setAttribute('aria-checked', String(active));
    });
    const curDot = document.getElementById('pp-cur-dot');
    if (curDot) curDot.className = `pp-dot ${pipClass(status)}`;
    document.getElementById('pp-cur-label').textContent = presenceLabel(status);
    updateUserPanelStatus(status);
    document.getElementById('pp-avatar-status').className = `pp-avatar-status ${pipClass(status)}`;
    localStorage.setItem('nyxie_status', status);
    currentUser._status = status;
    currentUser.status = status;
    await api('PATCH', '/users/status', { status });
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'set_status', status }));
    toast('Status updated');
  }
  // Applies a status change that arrived from elsewhere — another one of
  // this user's own open tabs/devices, via the 'self_status' WS message —
  // without re-sending it back out. Keeps this session's UI in sync
  // (showing "Invisible" rather than the "offline" other people see)
  // without a refresh.
  function applySelfStatus(status) {
    currentUser._status = status;
    currentUser.status = status;
    localStorage.setItem('nyxie_status', status);
    const curDot = document.getElementById('pp-cur-dot');
    if (curDot) curDot.className = `pp-dot ${pipClass(status)}`;
    const curLabel = document.getElementById('pp-cur-label');
    if (curLabel) curLabel.textContent = presenceLabel(status);
    document.querySelectorAll('.pp-sub-btn').forEach(b => {
      const active = b.dataset.status === status;
      b.classList.toggle('active', active);
      b.setAttribute('aria-checked', String(active));
    });
    updateUserPanelStatus(status);
    const ppAvatarStatus = document.getElementById('pp-avatar-status');
    if (ppAvatarStatus) ppAvatarStatus.className = `pp-avatar-status ${pipClass(status)}`;
  }
  function toggleStatusMenu() {
    const sub = document.getElementById('pp-status-submenu');
    const row = document.getElementById('pp-status-menu-row');
    const open = sub.style.display !== 'block';
    sub.style.display = open ? 'flex' : 'none';
    row.setAttribute('aria-expanded', String(open));
  }
  function toggleProfilePopout(event) {
  if (event) event.stopPropagation();
    const pp = document.getElementById('profile-popout');
    if (pp.style.display === 'block') {
      // In-place editor (profileEditor.js): unsaved edits keep the popout
      // open (the editor flags the Save/Cancel bar instead); otherwise
      // closing the popout simply ends edit mode.
      if (window.ProfileEditor) {
        if (ProfileEditor.guardClose()) return;
        ProfileEditor.stop();
      }
      pp.style.display = 'none'; pp.classList.remove('pp-open'); return;
    }
    fillProfilePopout(pp);
    pp.style.display = 'block';
    const selfEffect = pp.querySelector('.profile-effect-host');
    if (selfEffect) { selfEffect.classList.remove('profile-effect-active'); void selfEffect.offsetWidth; selfEffect.classList.add('profile-effect-active'); }
    pp.classList.remove('pp-open'); void pp.offsetWidth; pp.classList.add('pp-open');
    loadOwnProfileExtras();
  }
  // Paints the self popout from currentUser. Split out of
  // toggleProfilePopout so the in-place editor can re-render the same card
  // after a save without closing and reopening it.
  function fillProfilePopout(pp) {
    const name = currentUser.display_name || currentUser.username;
    const letter = name[0].toUpperCase();
    const color = hashColor(name);
    const avEl = document.getElementById('pp-avatar-letter');
    avEl.textContent = letter;
    avEl.style.background = color;
    if (currentUser.avatar) avEl.innerHTML = `<img src="${versionedMediaUrl(currentUser.avatar)}" style="width:100%;height:100%;object-fit:cover;" />`;
    else { avEl.innerHTML = identiconImg(currentUser.id); avEl.style.background = color; }
    applyAvatarDecoration(document.getElementById('pp-avatar-decoration'), currentUser.avatar_decoration);
    applyCardDecoration(pp, currentUser.card_decoration);
    applyProfileEffect(pp, currentUser.profile_effect);
    document.getElementById('pp-name').textContent = name;
    document.getElementById('pp-tag').textContent = '@' + currentUser.username;
    const pronounsEl = document.getElementById('pp-pronouns');
    if (currentUser.pronouns) { pronounsEl.textContent = currentUser.pronouns; pronounsEl.style.display = 'inline'; } else { pronounsEl.style.display = 'none'; pronounsEl.textContent = ''; }
    renderProfileBadges(document.getElementById('pp-badges'), currentUser);
    const bioEl = document.getElementById('pp-bio');
    if (currentUser.bio) { bioEl.textContent = currentUser.bio; bioEl.style.display = 'block'; } else { bioEl.style.display = 'none'; bioEl.textContent = ''; }
    const bannerEl = document.getElementById('pp-banner');
    bannerEl.classList.toggle('has-custom-banner', !!(currentUser.banner || currentUser.banner_color));
    if (currentUser.banner) bannerEl.style.background = `url("${versionedMediaUrl(currentUser.banner)}") center/cover no-repeat`;
    else if (currentUser.banner_color) bannerEl.style.background = currentUser.banner_color;
    else bannerEl.style.background = `linear-gradient(135deg, ${hashColor(currentUser.username)}, #fd6671)`;
    const curStatus = currentUser._status || currentUser.status || 'online';
    const curDot = document.getElementById('pp-cur-dot');
    if (curDot) curDot.className = `pp-dot ${pipClass(curStatus)}`;
    document.getElementById('pp-cur-label').textContent = presenceLabel(curStatus);
    document.querySelectorAll('.pp-sub-btn').forEach(b => {
      const active = b.dataset.status === curStatus;
      b.classList.toggle('active', active);
      b.setAttribute('aria-checked', String(active));
    });
    document.getElementById('pp-avatar-status').className = `pp-avatar-status ${pipClass(curStatus)}`;
    document.getElementById('pp-status-submenu').style.display = 'none';
    document.getElementById('pp-status-menu-row').setAttribute('aria-expanded', 'false');
    renderProfileExtras('pp', currentUser.custom_status, currentUser._connections);
    renderProfileStats();
  }
  // Stats row + wallet row in the self popout (fills the card's empty space).
  function renderProfileStats() {
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    const created = currentUser.created_at;
    set('pp-stat-since', created ? new Date(created).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) : '—');
    set('pp-stat-friends', String((friends || []).length));
    set('pp-stat-servers', String((servers || []).length));
  }
  function openWalletFromProfile() {
    const pp = document.getElementById('profile-popout');
    if (pp) { pp.style.display = 'none'; pp.classList.remove('pp-open'); }
    navigateTo('wallet');
  }
  // Custom status line + linked accounts, for both the self popout (prefix
  // 'pp') and other people's popout (prefix 'up').
  function renderProfileExtras(prefix, customStatus, connections) {
    const statusEl = document.getElementById(prefix + '-custom-status');
    if (statusEl) {
      if (customStatus) { statusEl.textContent = customStatus; statusEl.style.display = 'block'; }
      else { statusEl.textContent = ''; statusEl.style.display = 'none'; }
    }
    const connEl = document.getElementById(prefix + '-connections');
    if (connEl) {
      const list = (Array.isArray(connections) ? connections : []).filter(c => c && typeof c.url === 'string' && /^https:\/\//.test(c.url));
      connEl.innerHTML = list.map(c => `<a class="pp-conn" href="${escapeHtml(c.url)}" target="_blank" rel="noopener noreferrer nofollow" title="${escapeHtml(c.label)} (not verified)"><span class="pp-conn-label">${escapeHtml(c.label)}</span><span class="pp-conn-handle">${escapeHtml(c.platform === 'website' ? String(c.handle).replace(/^https:\/\//, '').replace(/\/$/, '') : c.handle)}</span></a>`).join('');
      connEl.style.display = list.length ? 'flex' : 'none';
    }
  }
  // The self popout only knows what currentUser carries; the custom status
  // and linked accounts come from the profile endpoint, so fetch them when
  // the popout opens (stale values stay on screen until it answers).
  async function loadOwnProfileExtras() {
    const data = await api('GET', `/users/${currentUser.id}`);
    if (!data?.user) return;
    currentUser.custom_status = data.user.custom_status || null;
    currentUser._connections = data.user.connections || [];
    if (data.user.created_at) currentUser.created_at = data.user.created_at;
    const pp = document.getElementById('profile-popout');
    if (pp && pp.style.display === 'block') renderProfileStats();
    if (typeof walletApi === 'function') {
      walletApi('GET', '/').then(d => {
        const el = document.getElementById('pp-wallet-amount');
        if (el && d && d.wallet) el.textContent = d.wallet.balanceDisplay + ' NX';
      }).catch(() => {});
    }
    // Never repaint underneath an edit in progress.
    if (pp && pp.style.display === 'block' && !(window.ProfileEditor && ProfileEditor.isEditing())) {
      renderProfileExtras('pp', currentUser.custom_status, currentUser._connections);
    }
    if (window.ProfileEditor) ProfileEditor.onExtrasLoaded();
  }
  function copyUserId(id) {
    navigator.clipboard.writeText(id || currentUser.id).then(() => toast('User ID copied!'));
  }
  // Inline onclick attributes run in global scope and can't see
  // _profileUserId (a closure-scoped variable in this IIFE), so the
  // "Copy User ID" button on another user's popout goes through this
  // small wrapper instead of referencing _profileUserId directly.
  function copyProfileUserId() { copyUserId(_profileUserId); }
  async function syncProfileRelationshipState(user) {
    const friendBtn = document.getElementById('up-friend-btn');
    const removeBtn = document.getElementById('up-remove-friend-btn');
    const blockBtn = document.getElementById('up-block-btn');
    const blockLabel = document.getElementById('up-block-label');
    if (!friendBtn || !blockBtn || !blockLabel) return;
    try {
      const [fRes, rRes] = await Promise.all([api('GET', '/friends'), api('GET', '/friends/requests')]);
      friends = fRes?.friends || friends || [];
      friendRequests = { incoming: rRes?.incoming || [], outgoing: rRes?.outgoing || [] };
    } catch (_) {}
    const isFriend = friends.some(f => f.id === user.id);
    applyProfileMessageMode(user, isFriend);
    const hasOutgoing = friendRequests.outgoing.some(r => r.to_id === user.id);
    const hasIncoming = friendRequests.incoming.some(r => r.from_id === user.id);
    friendBtn.disabled = false;
    friendBtn.classList.remove('pending', 'friend');
    if (isFriend) {
      friendBtn.title = 'Friends';
      friendBtn.setAttribute('aria-label', 'Friends');
      friendBtn.classList.add('friend');
    } else if (hasOutgoing) {
      friendBtn.title = 'Request Sent';
      friendBtn.setAttribute('aria-label', 'Request Sent');
      friendBtn.classList.add('pending');
    } else if (hasIncoming) {
      friendBtn.title = 'Accept Friend Request';
      friendBtn.setAttribute('aria-label', 'Accept Friend Request');
    } else {
      friendBtn.title = 'Add Friend';
      friendBtn.setAttribute('aria-label', 'Add Friend');
    }
    if (removeBtn) removeBtn.style.display = isFriend ? 'flex' : 'none';
    blockLabel.textContent = user.is_blocked ? 'Unblock' : 'Block';
    blockBtn.classList.toggle('danger', !user.is_blocked);
    blockBtn.classList.toggle('safe', !!user.is_blocked);
  }

  async function profileFriendAction(event) {
    event?.stopPropagation();
    if (!_profileUserId) return;
    const userId = _profileUserId;
    const btn = document.getElementById('up-friend-btn');
    if (btn?.classList.contains('friend')) return;
    const req = friendRequests.incoming.find(r => r.from_id === userId);
    if (req) {
      await acceptFriendRequest(req.id, req.from_name || req.from_username || 'User');
    } else if (!friendRequests.outgoing.some(r => r.to_id === userId)) {
      const user = await api('GET', `/users/${userId}`);
      if (user?.user) await sendFriendRequestTo(userId, user.user.display_name || user.user.username);
    }
    try { const data = await api('GET', `/users/${userId}`); if (data?.user) await syncProfileRelationshipState(data.user); } catch (_) {}
  }

  function toggleProfileMoreMenu(event) {
    event?.stopPropagation();
    const menu = document.getElementById('up-more-menu');
    const button = document.getElementById('up-more-btn');
    if (!menu || !button) return;
    const open = menu.style.display !== 'block';
    menu.style.display = open ? 'block' : 'none';
    button.setAttribute('aria-expanded', String(open));
  }
  function closeProfileMoreMenu() {
    const menu = document.getElementById('up-more-menu');
    const button = document.getElementById('up-more-btn');
    if (menu) menu.style.display = 'none';
    if (button) button.setAttribute('aria-expanded', 'false');
  }
  async function removeProfileFriend() {
    if (!_profileUserId) return;
    const userId = _profileUserId;
    await removeFriend(userId);
    try { const data = await api('GET', `/users/${userId}`); if (data?.user) await syncProfileRelationshipState(data.user); } catch (_) {}
  }
  async function toggleProfileBlock() {
    if (!_profileUserId) return;
    const userId = _profileUserId;
    const data = await api('GET', `/users/${userId}`);
    if (!data?.user) return;
    const blocked = !!data.user.is_blocked;
    const result = blocked ? await api('DELETE', `/friends/block/${userId}`) : await api('POST', `/friends/block/${userId}`, {});
    if (!result?.ok) return toast(result?.error || `Failed to ${blocked ? 'unblock' : 'block'} user`);
    toast(blocked ? 'User unblocked' : 'User blocked');
    try { await loadFriendsData(); } catch (_) {}
    try { const fresh = await api('GET', `/users/${userId}`); if (fresh?.user) await syncProfileRelationshipState(fresh.user); } catch (_) {}
  }
  // Admin shortcut: profile → Manage Badges. Opens the Admin panel's Badges
  // tab with this user already selected (see initAdminPanel in admin.js).
  function manageBadgesFromProfile() {
    if (!_profileUserId || currentUser.role !== 'ADMIN') return;
    window._adminInitialTab = 'badges';
    window._adminInitialBadgeUser = _profileUserId;
    closeUserProfilePopout();
    navigateTo('admin');
  }
  function openEditProfileModal() {
    const modal = document.getElementById('edit-profile-modal');
    modal.style.display = 'flex';
    document.getElementById('edit-username').value = currentUser.username || '';
    document.getElementById('edit-displayname').value = currentUser.display_name || '';
    document.getElementById('edit-pronouns').value = currentUser.pronouns || '';
    document.getElementById('edit-bio').value = currentUser.bio || '';
    const preview = document.getElementById('edit-avatar-preview');
    if (currentUser.avatar) { preview.src = versionedMediaUrl(currentUser.avatar); preview.style.display = 'block'; }
    else preview.style.display = 'none';
    document.getElementById('edit-current-password').value = '';
    document.getElementById('edit-new-password').value = '';
    document.getElementById('edit-confirm-password').value = '';
  }
  function closeEditProfileModal() {
    document.getElementById('edit-profile-modal').style.display = 'none';
  }
  // Renaming yourself only updates currentUser + the profile popout by
  // default — every message you've already sent this session keeps the
  // display_name it was rendered with, both in the DOM and in the stored
  // msg objects in window._messagesById (which reply quotes and the
  // reply-preview bar read from). Patch both so old messages pick up the
  // new name immediately instead of waiting for a reload (which re-fetches
  // messages, so the server-side display_name comes back fresh).
  function refreshOwnDisplayNameEverywhere() {
    const name = currentUser.display_name || currentUser.username;
    if (!window._messagesById) return;
    for (const msg of window._messagesById.values()) {
      if (msg.user_id === currentUser.id) msg.display_name = currentUser.display_name;
    }
    document.querySelectorAll('#messages-container [data-msg-id]').forEach(row => {
      const msg = window._messagesById.get(row.dataset.msgId);
      if (!msg || msg.user_id !== currentUser.id) return;
      const authorEl = row.querySelector('.msg-author');
      if (authorEl) authorEl.textContent = name;
    });
  }

  document.getElementById('editProfileForm').addEventListener('submit', async function(e) {
    e.preventDefault();
    const username = document.getElementById('edit-username').value.trim();
    const display_name = document.getElementById('edit-displayname').value.trim();
    const pronouns = document.getElementById('edit-pronouns').value.trim();
    const bio = document.getElementById('edit-bio').value.trim();
    const current_password = document.getElementById('edit-current-password').value;
    const new_password = document.getElementById('edit-new-password').value;
    const confirm_password = document.getElementById('edit-confirm-password').value;
    if (!username || username.length < 3 || username.length > 30 || !/^[a-zA-Z0-9_-]+$/.test(username)) { toast('Invalid username'); return; }
    if (display_name && display_name.length > 64) { toast('Display name too long'); return; }
    if (pronouns && pronouns.length > 40) { toast('Pronouns too long (max 40 chars)'); return; }
    if (bio && bio.length > 500) { toast('Bio too long'); return; }
    if (new_password && new_password !== confirm_password) { toast('Passwords do not match'); return; }
    if (new_password && new_password.length < 8) { toast('New password must be at least 8 characters'); return; }
    if (new_password && !current_password) { toast('Current password is required to change password'); return; }
    const payload = {};
    if (username !== currentUser.username) payload.username = username;
    if (display_name !== currentUser.display_name) payload.display_name = display_name;
    if (pronouns !== (currentUser.pronouns || '')) payload.pronouns = pronouns;
    if (bio !== (currentUser.bio || '')) payload.bio = bio;
    if (new_password) { payload.current_password = current_password; payload.new_password = new_password; }
    if (Object.keys(payload).length === 0) { toast('No changes made'); return; }
    const saveBtn = document.getElementById('edit-profile-save-btn');
    saveBtn.disabled = true; saveBtn.textContent = 'Saving...';
    try {
      const res = await fetch('/api/users/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Update failed');
      if (data.user) {
        currentUser.username = data.user.username;
        currentUser.display_name = data.user.display_name;
        currentUser.pronouns = data.user.pronouns;
        currentUser.bio = data.user.bio;
        localStorage.setItem('nyxie_user', JSON.stringify(currentUser));
        document.getElementById('up-name').textContent = currentUser.display_name || currentUser.username;
        updateUserPanelStatus(currentUser._status || currentUser.status || 'online');
        refreshOwnDisplayNameEverywhere();
        toast('Profile updated');
        closeEditProfileModal();
        renderDMList();
        if (document.getElementById('profile-popout').style.display === 'block') {
          toggleProfilePopout();
          setTimeout(toggleProfilePopout, 50);
        }
      } else { toast('Update successful'); closeEditProfileModal(); }
    } catch (err) { toast(err.message); }
    finally { saveBtn.disabled = false; saveBtn.textContent = 'Save Changes'; }
  });
  async function uploadAvatarFromEdit(file) {
    if (!file) return;
    const formData = new FormData(); formData.append('avatar', file);
    try {
      const res = await fetch('/api/users/avatar', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
        body: formData
      });
      const data = await res.json();
      if (data.ok) {
        currentUser.avatar = data.avatar;
        localStorage.setItem('nyxie_user', JSON.stringify(currentUser));
        document.getElementById('edit-avatar-preview').src = versionedMediaUrl(data.avatar, true);
        document.getElementById('edit-avatar-preview').style.display = 'block';
        updateAvatarUI(data.avatar);
        toast('Avatar updated');
      } else toast(data.error || 'Upload failed');
    } catch (err) { toast('Upload error'); }
  }
  function updateAvatarUI(avatarUrl) {
    const upAv = document.getElementById('up-avatar');
    if (avatarUrl) upAv.innerHTML = `<img src="${versionedMediaUrl(avatarUrl)}" style="width:100%;height:100%;object-fit:cover;" />`;
    else { const name = currentUser.display_name || currentUser.username; upAv.style.background = hashColor(name); upAv.innerHTML = identiconImg(currentUser.id); }
    const ppAv = document.getElementById('pp-avatar-letter');
    if (avatarUrl) ppAv.innerHTML = `<img src="${versionedMediaUrl(avatarUrl)}" style="width:100%;height:100%;object-fit:cover;" />`;
    else { const name = currentUser.display_name || currentUser.username; ppAv.style.background = hashColor(name); ppAv.innerHTML = identiconImg(currentUser.id); }
  }

  // ─── FRIENDS AND DMs ──────────────────────────────────────
  function showCtxMenu(e, roomId) {
    e.preventDefault();
    ctxRoomId = roomId;
    const menu = document.getElementById('ctx-menu');
    menu.style.display = 'block';
    menu.style.left = Math.min(e.clientX, window.innerWidth - 180) + 'px';
    menu.style.top = Math.min(e.clientY, window.innerHeight - 100) + 'px';
  }
  function ctxOpen() { document.getElementById('ctx-menu').style.display = 'none'; const dm = dms.find(d => d.id === ctxRoomId); if (dm) openRoom(dm.id); }
  function ctxDelete() { document.getElementById('ctx-menu').style.display = 'none'; chatToDelete = ctxRoomId; document.getElementById('delete-chat-modal').style.display = 'flex'; }
  document.addEventListener('click', e => {
    if (!document.getElementById('ctx-menu').contains(e.target)) document.getElementById('ctx-menu').style.display = 'none';
    const pp = document.getElementById('profile-popout');
    if (pp.style.display === 'block' && !pp.contains(e.target) && !document.getElementById('user-panel').contains(e.target)) {
      // The editor's own popovers/pickers live outside #profile-popout, and
      // unsaved edits must not be thrown away by a stray click.
      if (window.ProfileEditor && ProfileEditor.isEditing()) return;
      pp.style.display = 'none';
    }
  });
  function deleteCurrentChat() { if (!currentRoom) return; chatToDelete = currentRoom.id; document.getElementById('delete-chat-modal').style.display = 'flex'; }
  async function confirmDeleteChat() {
    if (!chatToDelete) return;
    await api('POST', `/rooms/${chatToDelete}/leave`);
    document.getElementById('delete-chat-modal').style.display = 'none';
    if (currentRoom?.id === chatToDelete) { currentRoom = null; document.getElementById('chat-view').style.display = 'none'; navigateTo('home'); }
    dms = dms.filter(d => d.id !== chatToDelete);
    delete unreadCounts[chatToDelete];
    chatToDelete = null;
    renderDMList();
    toast('Conversation removed');
  }
  async function showNewDmModal() {
    document.getElementById('new-dm-modal').style.display = 'flex';
    const input = document.getElementById('dm-search-input');
    input.value = '';
    document.getElementById('dm-search-results').innerHTML = '';
    setTimeout(() => input.focus(), 50);
    if (!friends.length) { try { await loadFriendsData(); } catch (_) {} }
    searchUsers('');
  }
  // Lists YOUR FRIENDS (filtered locally; no user search request). A new
  // one-to-one conversation can only start with a friend — anyone else needs
  // a friend request or a message request.
  function searchUsers(q) {
    const results = document.getElementById('dm-search-results');
    const lq = String(q || '').trim().toLowerCase().replace(/^@/, '');
    const list = friends.filter(f => !lq || (f.display_name || '').toLowerCase().includes(lq) || (f.username || '').toLowerCase().includes(lq));
    if (!list.length) {
      results.innerHTML = `<div style="color:var(--text-muted);padding:10px;font-size:.85rem;text-align:center">${friends.length ? 'No friends match' : 'You have no friends yet'}</div>`;
      return;
    }
    results.innerHTML = list.map(u => {
      const name = u.display_name || u.username;
      const avatarHtml = u.avatar ? `<img src="${versionedMediaUrl(u.avatar)}" style="width:100%;height:100%;object-fit:cover;" />` : identiconImg(u.id);
      return `<div class="search-result-item" onclick="startDM('${u.id}','${escapeJs(name)}')">
        <div class="mini-avatar" style="background:${hashColor(name)}">${avatarHtml}</div>
        <div>
          <div style="font-size:.88rem;font-weight:600">${escapeHtml(name)}</div>
          <div style="font-size:.75rem;color:var(--text-muted)">@${escapeHtml(u.username)}</div>
        </div>
      </div>`;
    }).join('');
  }
  async function startDM(targetUserId, targetName) {
    const res = await api('POST', '/rooms/dm', { target_user_id: targetUserId });
    if (res?.error) return toast(res.error);
    document.getElementById('new-dm-modal').style.display = 'none';
    let dm = dms.find(d => d.id === res.room_id);
    if (!dm) {
      const fakeDm = { id: res.room_id, is_dm: 1, display_name: targetName, _otherId: targetUserId, _status: 'offline', _avatar: null, last_message: null, last_message_at: null };
      dms = [fakeDm, ...dms]; renderDMList(); wsJoin(res.room_id);
      await loadDMs();
      const updatedDm = dms.find(d => d.id === res.room_id);
      if (updatedDm) dm = updatedDm; else dm = dms.find(d => d.id === res.room_id) || fakeDm;
    }
    openRoom(dm.id);
  }
  // Paints the server rail and friends list from the encrypted per-account
  // cache while the real requests are still in flight. Cached entries carry
  // no permissions or presence: they are display-only until the network
  // answers a moment later and replaces them.
  async function hydrateFromCache() {
    if (!window.NyxCache || !NyxCache.supported || !currentUser) return;
    try {
      if (!(await NyxCache.useUser(currentUser.id))) return;
      const cachedServers = await NyxCache.get('servers');
      if (Array.isArray(cachedServers) && !servers.length) {
        servers = cachedServers.map(s => ({ id: s.id, name: s.name, icon: s.icon || null, description: '', owner_id: null, my_role: null, my_permissions: 0, is_owner: false }));
        renderServerRail();
      }
      const cachedFriends = await NyxCache.get('friends');
      if (Array.isArray(cachedFriends) && !friends.length) friends = cachedFriends.map(f => ({ ...f, status: 'offline' }));
    } catch (e) { console.warn('cache hydrate failed', e); }
  }
  async function loadFriendsData() {
    const [fRes, rRes, bRes] = await Promise.all([ api('GET', '/friends'), api('GET', '/friends/requests'), api('GET', '/friends/blocked') ]);
    friends = fRes?.friends || [];
    if (fRes && window.NyxCache) NyxCache.put('friends', friends.map(f => ({ id: f.id, username: f.username, display_name: f.display_name, avatar: f.avatar, avatar_decoration: f.avatar_decoration })));
    blockedUsers = bRes?.blocked || [];
    friendRequests = { incoming: rRes?.incoming || [], outgoing: rRes?.outgoing || [] };
    updateFriendsBadge();
    return { friends, friendRequests };
  }
  function updateFriendsBadge() {
    const pending = friendRequests.incoming.length;
    // The one badge on the existing Friends item covers friend requests AND message requests.
    const total = pending + (msgRequests && msgRequests.pending || 0);
    const badge = document.getElementById('nav-friends-badge');
    if (badge) { if (total > 0) { badge.style.display = 'inline'; badge.textContent = total > 99 ? '99+' : total; } else badge.style.display = 'none'; }
    // Blocked only appears while there is at least one blocked user.
    const bTab = document.getElementById('ftab-blocked');
    if (bTab) bTab.style.display = blockedUsers.length ? '' : 'none';
    const bc = document.getElementById('ftab-blocked-count'); if (bc) bc.textContent = blockedUsers.length ? `(${blockedUsers.length})` : '';
    document.getElementById('ftab-pending-count').textContent = pending ? `(${pending})` : '';
    // The Pending tab only exists while there's at least one request (in or out).
    const pTab = document.getElementById('ftab-pending');
    if (pTab) pTab.style.display = (friendRequests.incoming.length + friendRequests.outgoing.length) ? '' : 'none';
  }
  function switchFriendsTab(tab) {
    currentFriendsTab = tab;
    document.querySelectorAll('.ftab').forEach(b => b.classList.remove('active'));
    document.getElementById('ftab-' + tab)?.classList.add('active');
    const addView = document.getElementById('add-friend-view');
    const listEl = document.getElementById('friends-list');
    if (addView) addView.style.display = tab === 'add' ? 'block' : 'none';
    if (listEl) listEl.style.display = tab === 'add' ? 'none' : '';
    if (tab === 'add') { setTimeout(() => document.getElementById('add-friend-input')?.focus(), 30); return; }
    renderFriendsList();
  }
  async function unblockUser(id) {
    const res = await api('DELETE', `/friends/block/${encodeURIComponent(id)}`);
    if (!res?.ok) return toast(res?.error || 'Could not unblock');
    toast('User unblocked');
    await loadFriendsData();
    if (!blockedUsers.length) switchFriendsTab('all'); else renderFriendsList();
  }

  // ── Inbox (Friends header): message requests, mentions, unreads ──
  function _inboxUnreadList() { return dms.filter(d => (unreadCounts[d.id] || 0) > 0); }
  function inboxCount() { return (msgRequests.pending || 0) + mentionInbox.length + _inboxUnreadList().length; }
  function updateInboxBadge() {
    const b = document.getElementById('inbox-badge');
    if (b) { const n = inboxCount(); b.style.display = n ? 'inline-block' : 'none'; b.textContent = n > 99 ? '99+' : String(n); }
    if (document.getElementById('inbox-panel')?.style.display !== 'none') renderInbox();
  }
  function toggleInbox(ev) {
    ev?.stopPropagation();
    const p = document.getElementById('inbox-panel'); if (!p) return;
    const open = p.style.display === 'none';
    p.style.display = open ? 'block' : 'none';
    document.getElementById('inbox-btn')?.setAttribute('aria-expanded', String(open));
    if (open) { _inboxTab = null; renderInbox(); }
  }
  function closeInbox() { const p = document.getElementById('inbox-panel'); if (p) p.style.display = 'none'; document.getElementById('inbox-btn')?.setAttribute('aria-expanded', 'false'); }
  document.addEventListener('click', e => { if (!e.target.closest?.('.inbox-wrap')) closeInbox(); });
  function setInboxTab(t) { _inboxTab = t; renderInbox(); }
  function inboxMarkAllRead() {
    unreadCounts = {}; mentionInbox = [];
    renderDMList(); updateInboxBadge();
  }
  function inboxMarkRead(roomId) { clearUnread(roomId); }
  function inboxDismissIntro() { try { localStorage.setItem('nyxie_inbox_intro_seen', '1'); } catch (_) {} renderInbox(); }
  function _inboxAvatar(dm) {
    const name = dm.display_name || dm.name || 'Unknown';
    const inner = dm._avatar ? `<img src="${versionedMediaUrl(dm._avatar)}" style="width:100%;height:100%;object-fit:cover;" />` : (dm._otherId ? identiconImg(dm._otherId) : escapeHtml(name[0].toUpperCase()));
    return `<div class="fr-avatar" style="background:${hashColor(name)}">${inner}</div>`;
  }
  function renderInbox() {
    const tabsEl = document.getElementById('inbox-tabs'), body = document.getElementById('inbox-body');
    if (!tabsEl || !body) return;
    const unreadList = _inboxUnreadList();
    // The Message Requests section only exists while someone has sent one.
    const tabs = [['unread', 'Unread', unreadList.length], ['mentions', 'Mentions', mentionInbox.length]];
    if (msgRequests.incoming.length) tabs.push(['requests', 'Message Requests', msgRequests.incoming.length]);
    if (!tabs.some(t => t[0] === _inboxTab)) _inboxTab = msgRequests.incoming.length ? 'requests' : 'unread';
    tabsEl.innerHTML = tabs.map(([k, label, n]) => `<button class="inbox-tab${k === _inboxTab ? ' active' : ''}" onclick="setInboxTab('${k}')">${label}${n ? ` <span class="inbox-count">${n}</span>` : ''}</button>`).join('');
    const card = (dm, av, title, sub, bodyHtml, actions, jump) => `<div class="inbox-card">
        <div class="inbox-card-head">${av}<div class="inbox-card-who"><div class="inbox-card-title">${escapeHtml(title)}</div><div class="inbox-card-sub">${sub}</div></div><div class="inbox-card-actions">${actions}</div></div>
        ${bodyHtml ? `<div class="inbox-card-body"${jump ? ` onclick="${jump}"` : ''}>${bodyHtml}</div>` : ''}</div>`;
    let intro = '';
    try { if (_inboxTab !== 'requests' && !localStorage.getItem('nyxie_inbox_intro_seen')) intro = `<div class="inbox-intro"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg><div><b>Stay up to date with the latest messages!</b><p>Unread messages and mentions from your conversations show up here. Time to get to that zero inbox!</p><button class="inbox-gotit" onclick="inboxDismissIntro()">Got it!</button></div></div>`; } catch (_) {}
    const check = id => `<button class="inbox-icon-btn" title="Mark as read" aria-label="Mark as read" onclick="event.stopPropagation();inboxMarkRead('${id}')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></button>`;
    if (_inboxTab === 'requests') {
      body.innerHTML = msgRequests.incoming.map(r => {
        const p = r.sender; if (!p) return '';
        const name = p.display_name || p.username;
        const av = `<div class="fr-avatar" style="background:${hashColor(name)}">${p.avatar ? `<img src="${versionedMediaUrl(p.avatar)}" style="width:100%;height:100%;object-fit:cover;" />` : identiconImg(p.id)}</div>`;
        const mutual = r.mutual_servers?.length ? `${r.mutual_servers.length} mutual server${r.mutual_servers.length > 1 ? 's' : ''}` : 'No mutual servers';
        const text = r._text == null ? '<i>This message can’t be decrypted on this device.</i>' : escapeHtml(r._text.length > 200 ? r._text.slice(0, 200) + '…' : r._text);
        return card(null, av, name, `@${escapeHtml(p.username)} · ${mutual}`, text,
          `<button class="req-btn primary" onclick="closeInbox();acceptMessageRequest('${r.id}')">Accept</button><button class="req-btn" onclick="ignoreMessageRequest('${r.id}')">Ignore</button>`);
      }).join('') + `<button class="inbox-more" onclick="closeInbox();navigateTo('requests')">View all requests</button>`;
    } else if (_inboxTab === 'mentions') {
      body.innerHTML = intro + (mentionInbox.length ? mentionInbox.map(m => {
        const dm = dms.find(x => x.id === m.room_id);
        const who = m.from?.display_name || m.from?.username || 'Someone';
        const av = dm ? _inboxAvatar(dm) : `<div class="fr-avatar" style="background:${hashColor(who)}">${identiconImg(m.from?.id || m.room_id)}</div>`;
        const where = dm ? (dm.is_group ? 'Group chat' : 'Direct message') : 'Conversation';
        return card(dm, av, dm ? (dm.display_name || dm.name || who) : who, where, `<b>${escapeHtml(who)}</b> mentioned you`, check(m.room_id), `closeInbox();openRoom('${escapeJs(m.room_id)}')`);
      }).join('') : `<div class="friends-empty">No mentions</div>`);
    } else {
      body.innerHTML = intro + (unreadList.length ? unreadList.map(dm => {
        const name = dm.display_name || dm.name || 'Unknown';
        const n = unreadCounts[dm.id];
        return card(dm, _inboxAvatar(dm), name, `${dm.is_group ? 'Group chat' : 'Direct message'} · ${n} unread`, dmPreviewHtml(dm), check(dm.id), `closeInbox();openRoom('${dm.id}')`);
      }).join('') : `<div class="friends-empty">You’re all caught up</div>`);
    }
  }
  async function openAddFriend() {
    await navigateTo('friends');
    switchFriendsTab('add');
  }
  function focusAddFriend() { switchFriendsTab('add'); }
  function updateFriendNoteCount() {
    const ta = document.getElementById('add-friend-note');
    const c = document.getElementById('add-friend-note-count');
    if (ta && c) { c.textContent = `${[...ta.value].length}/120`; }
  }
  function setAddFriendStatus(kind, text) {
    const el = document.getElementById('add-friend-status');
    if (!el) return;
    el.className = 'af-status' + (kind ? ' ' + kind : '');
    el.textContent = text || '';
    el.style.display = text ? 'block' : 'none';
  }
  function goDiscoverServers() { if (typeof showDiscoverView === 'function') showDiscoverView(); }
  let _friendSending = false;
  // In-memory only (never persisted, never contains message text): who @mentioned us this session.
  let mentionInbox = [];
  let blockedUsers = [];
  let _inboxTab = null;
  function renderFriendsList() {
    if (currentFriendsTab === 'add') return;   // the Add Friend view has its own content
    const el = document.getElementById('friends-list');
    const { incoming, outgoing } = friendRequests;
    const pendingTab = document.getElementById('ftab-pending');
    if (pendingTab) pendingTab.style.display = (incoming.length + outgoing.length) ? '' : 'none';
    if (currentFriendsTab === 'blocked' && !blockedUsers.length) currentFriendsTab = 'all';
    if (currentFriendsTab === 'pending' && !incoming.length && !outgoing.length) {
      // last request was handled while viewing Pending: fall back to All
      currentFriendsTab = 'all';
      document.querySelectorAll('.ftab').forEach(b => b.classList.remove('active'));
      document.getElementById('ftab-all')?.classList.add('active');
    }
    if (currentFriendsTab === 'blocked') {
      el.innerHTML = blockedUsers.map(u => {
        const name = u.display_name || u.username;
        const av = u.avatar ? `<img src="${versionedMediaUrl(u.avatar)}" style="width:100%;height:100%;object-fit:cover;" />` : identiconImg(u.id);
        return `<div class="friend-row"><div class="fr-avatar-wrap"><div class="fr-avatar" style="background:${hashColor(name)}">${av}</div></div>
          <div class="fr-info"><div class="fr-name">${escapeHtml(name)}</div><div class="fr-sub">@${escapeHtml(u.username)} · Blocked</div></div>
          <div class="fr-actions"><button class="req-btn" onclick="unblockUser('${u.id}')">Unblock</button></div></div>`;
      }).join('');
      return;
    }
    if (currentFriendsTab === 'pending') {
      if (!incoming.length && !outgoing.length) { el.innerHTML = `<div class="friends-empty">No pending requests</div>`; return; }
      let out = '';
      if (incoming.length) {
        out += `<div style="padding:6px 16px 4px;font-size:.72rem;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:.06em">Incoming — ${incoming.length}</div>`;
        out += incoming.map(r => {
          const name = r.from_name || r.from_username;
          let avatarHtml = identiconImg(r.from_id);
          if (r.from_avatar) avatarHtml = `<img src="${versionedMediaUrl(r.from_avatar)}" style="width:100%;height:100%;object-fit:cover;" />`;
          return `<div class="friend-row">
            <div class="fr-avatar-wrap">
              ${avatarDecorationHtml(r.from_avatar_decoration, r.from_id)}
              <div class="fr-avatar" style="background:${hashColor(name)}">${avatarHtml}</div>
            </div>
            <div class="fr-info">
              <div class="fr-name">${escapeHtml(name)}</div>
              <div class="fr-sub">@${escapeHtml(r.from_username)} · Incoming${r.message ? ' · “' + escapeHtml(r.message) + '”' : ''}</div>
            </div>
            <div class="fr-actions">
              <button class="fr-btn accept" onclick="acceptFriendRequest('${r.id}','${escapeJs(name)}')">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="20 6 9 17 4 12"/>
                </svg>
              </button>
              <button class="fr-btn decline" onclick="declineFriendRequest('${r.id}')">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18"/>
                  <line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
              </button>
            </div>
          </div>`;
        }).join('');
      }
      if (outgoing.length) {
        out += `<div style="padding:6px 16px 4px;font-size:.72rem;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:.06em">Outgoing — ${outgoing.length}</div>`;
        out += outgoing.map(r => {
          const name = r.to_name || r.to_username;
          let avatarHtml = identiconImg(r.to_id);
          if (r.to_avatar) avatarHtml = `<img src="${versionedMediaUrl(r.to_avatar)}" style="width:100%;height:100%;object-fit:cover;" />`;
          return `<div class="friend-row">
            <div class="fr-avatar-wrap">
              ${avatarDecorationHtml(r.to_avatar_decoration, r.to_id)}
              <div class="fr-avatar" style="background:${hashColor(name)}">${avatarHtml}</div>
            </div>
            <div class="fr-info">
              <div class="fr-name">${escapeHtml(name)}</div>
              <div class="fr-sub">@${escapeHtml(r.to_username)} · Waiting</div>
            </div>
            <div class="fr-actions">
              <button class="fr-btn decline" onclick="cancelFriendRequest('${r.id}')">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18"/>
                  <line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
              </button>
            </div>
          </div>`;
        }).join('');
      }
      el.innerHTML = out;
      return;
    }
    let list = [...friends];
    // "Online" means visible/available — everyone who isn't Invisible (or
    // truly disconnected). The server already masks a friend's status to
    // 'offline' in exactly those two cases (see effectiveStatus in
    // server/services/presence.js), so Idle and DND friends correctly
    // stay in this tab; only literally-offline/invisible friends drop out.
    if (currentFriendsTab === 'online') list = list.filter(f => (f.status || 'offline') !== 'offline');
    if (!list.length) { el.innerHTML = `<div class="friends-empty">${currentFriendsTab === 'online' ? 'No friends online' : 'No friends yet'}</div>`; return; }
    el.innerHTML = list.map(f => {
      const name = f.display_name || f.username;
      let avatarHtml = identiconImg(f.id);
      if (f.avatar) avatarHtml = `<img src="${versionedMediaUrl(f.avatar)}" style="width:100%;height:100%;object-fit:cover;" />`;
      return `<div class="friend-row" onclick="messageFriend('${f.id}','${escapeJs(name)}')">
        <div class="fr-avatar-wrap">
          ${avatarDecorationHtml(f.avatar_decoration, f.id)}
          <div class="fr-avatar" style="background:${hashColor(name)}">${avatarHtml}</div>
          <div class="status-pip ${pipClass(f.status||'offline')}" style="--pip-ring:var(--bg-secondary)"></div>
        </div>
        <div class="fr-info">
          <div class="fr-name-row">
            <div class="fr-name">${escapeHtml(name)}</div>
          </div>
          <div class="fr-sub">@${escapeHtml(f.username)} · ${presenceLabel(f.status||'offline').toLowerCase()}</div>
        </div>
        <div class="fr-actions">
          <button class="fr-btn" onclick="event.stopPropagation();messageFriend('${f.id}','${escapeJs(name)}')">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>
            </svg>
          </button>
          <button class="fr-btn decline" onclick="event.stopPropagation();removeFriend('${f.id}')">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <line x1="18" y1="6" x2="6" y2="18"/>
              <line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>
      </div>`;
    }).join('');
  }
  async function sendFriendRequest() {
    if (_friendSending) return;
    const input = document.getElementById('add-friend-input');
    const note = document.getElementById('add-friend-note');
    const btn = document.getElementById('add-friend-send');
    const uname = input.value.trim().replace(/^@/, '');
    if (!uname) { setAddFriendStatus('error', 'Enter a username.'); return; }
    if (uname.toLowerCase() === (currentUser.username || '').toLowerCase()) { setAddFriendStatus('error', 'You cannot send a friend request to yourself.'); return; }
    if ([...note.value].length > 120) { setAddFriendStatus('error', 'Personal messages are limited to 120 characters.'); return; }
    _friendSending = true; btn.disabled = true; btn.classList.add('loading'); const _lbl = btn.textContent; btn.textContent = 'Sending…';
    try {
      const res = await api('POST', '/friends/request', { username: uname, message: note.value.trim() || undefined });
      if (res?.error) {
        const pending = res.code === 'REQUEST_PENDING' || res.code === 'ALREADY_FRIENDS';
        setAddFriendStatus(pending ? 'pending' : 'error', res.code === 'USER_NOT_FOUND' ? `No user named "${uname}". Check the spelling.` : res.error);
        return;
      }
      input.value = ''; note.value = ''; updateFriendNoteCount();
      setAddFriendStatus('success', res.auto_accepted ? `You and ${uname} are now friends!` : `Friend request sent to ${res.to?.display_name || uname}.`);
      await loadFriendsData();
    } finally { _friendSending = false; btn.disabled = false; btn.classList.remove('loading'); btn.textContent = _lbl; }
  }
  async function sendFriendRequestTo(userId, displayName) {
    const res = await api('POST', '/friends/request', { to_id: userId });
    if (res?.error) return toast(res.error);
    if (res?.auto_accepted) {
      toast(`You and ${displayName} are now friends!`);
      await loadFriendsData();
      if (document.getElementById('friends-panel').style.display === 'flex') renderFriendsList();
      else await startDM(userId, displayName);
    } else {
      toast(`Friend request sent to ${displayName}`);
      await loadFriendsData();
      if (document.getElementById('friends-panel').style.display === 'flex') renderFriendsList();
    }
  }
  async function acceptFriendRequest(reqId, fromName) {
    const req = friendRequests.incoming.find(r => r.id === reqId);
    const res = await api('POST', `/friends/requests/${reqId}/accept`);
    if (res?.error) return toast(res.error);
    toast(`You and ${fromName} are now friends!`);
    await loadFriendsData();
    if (document.getElementById('friends-panel').style.display === 'flex') renderFriendsList();
    else if (req?.from_id) await startDM(req.from_id, fromName);
  }
  async function acceptFriendRequestByUserId(userId) {
    const req = friendRequests.incoming.find(r => r.from_id === userId);
    if (!req) return toast('Request not found');
    const fromName = req.from_name || req.from_username || 'them';
    await acceptFriendRequest(req.id, fromName);
  }
  async function declineFriendRequest(reqId) {
    await api('POST', `/friends/requests/${reqId}/decline`);
    await loadFriendsData();
    if (document.getElementById('friends-panel').style.display === 'flex') renderFriendsList();
    toast('Request declined');
  }
  async function cancelFriendRequest(reqId) {
    await api('DELETE', `/friends/requests/${reqId}`);
    await loadFriendsData();
    if (document.getElementById('friends-panel').style.display === 'flex') renderFriendsList();
    toast('Request cancelled');
  }
  async function removeFriend(userId) {
    await api('DELETE', `/friends/${userId}`);
    friends = friends.filter(f => f.id !== userId);
    if (document.getElementById('friends-panel').style.display === 'flex') renderFriendsList();
    toast('Friend removed');
  }
  async function messageFriend(userId, name) {
    document.getElementById('friends-panel').style.display = 'none';
    await startDM(userId, name);
  }
  function searchFriendUsers(q) {
    clearTimeout(_friendSearchTimer);
    const results = document.getElementById('add-friend-results');
    if (q.length < 2) { results.innerHTML = ''; return; }
    _friendSearchTimer = setTimeout(async () => {
      const res = await api('GET', `/users/search?q=${encodeURIComponent(q)}`);
      if (!res?.users?.length) { results.innerHTML = `<div style="color:var(--text-muted);padding:8px;font-size:.82rem;text-align:center">No users found</div>`; return; }
      results.innerHTML = res.users.map(u => {
        const name = u.display_name || u.username;
        const isFriend = friends.some(f => f.id === u.id);
        const hasPendingOut = friendRequests.outgoing.some(r => r.to_id === u.id);
        const hasPendingIn = friendRequests.incoming.some(r => r.from_id === u.id);
        const avatarHtml = u.avatar ? `<img src="${versionedMediaUrl(u.avatar)}" style="width:100%;height:100%;object-fit:cover;" />` : identiconImg(u.id);
        return `<div class="search-result-item" style="justify-content:space-between">
          <div style="display:flex;align-items:center;gap:8px">
            <div class="mini-avatar" style="background:${hashColor(name)}">${avatarHtml}</div>
            <div>
              <div style="font-size:.85rem;font-weight:600">${escapeHtml(name)}</div>
              <div style="font-size:.75rem;color:var(--text-muted)">@${escapeHtml(u.username)}</div>
            </div>
          </div>
          ${isFriend ? `<span style="font-size:.75rem;color:var(--online);font-weight:600">Friends ✓</span>`
            : hasPendingIn ? `<button class="add-friend-btn" style="padding:4px 10px;font-size:.78rem;background:var(--online)" onclick="acceptFriendRequestByUserId('${u.id}')">Accept</button>`
            : hasPendingOut ? `<span style="font-size:.75rem;color:var(--text-muted)">Pending…</span>`
            : `<button class="add-friend-btn" style="padding:4px 10px;font-size:.78rem" onclick="sendFriendRequestTo('${u.id}','${escapeJs(name)}')">Add</button>`}
        </div>`;
      }).join('');
    }, 250);
  }
  document.getElementById('add-friend-input').addEventListener('input', function() { searchFriendUsers(this.value); });

  // ─── SELECT MODE ──────────────────────────────────────────
  function toggleDMSelect(roomId, itemEl) {
    if (!window.selectModeActive) return;
    if (selectedRoomIds.has(roomId)) { selectedRoomIds.delete(roomId); itemEl.classList.remove('selected'); }
    else { selectedRoomIds.add(roomId); itemEl.classList.add('selected'); }
    updateMSBar();
  }
  function updateMSBar() {
    const n = selectedRoomIds.size;
    document.getElementById('msb-count').textContent = n === 0 ? '0 selected' : `${n} conversation${n>1?'s':''} selected`;
    document.getElementById('msb-delete-btn').disabled = n === 0;
  }
  async function deleteSelectedChats() {
    if (!selectedRoomIds.size) return;
    const ids = [...selectedRoomIds];
    for (const id of ids) {
      await api('POST', `/rooms/${id}/leave`);
      dms = dms.filter(d => d.id !== id);
      delete unreadCounts[id];
      if (currentRoom?.id === id) { currentRoom = null; document.getElementById('chat-view').style.display = 'none'; navigateTo('home'); }
    }
    selectedRoomIds.clear();
    toggleSelectMode();
    renderDMList();
    toast(`${ids.length} conversation${ids.length>1?'s':''} removed`);
  }
  // #search-inner / #search-input: filters ONLY the conversations already in
  // the list (by display name, @username or group name), in memory — no API
  // request, never shows arbitrary users, never creates a conversation.
  let _sidebarQuery = '';
  function filterSidebar(q) {
    _sidebarQuery = String(q || '').trim().toLowerCase().replace(/^@/, '');
    applySidebarFilter();
  }
  function applySidebarFilter() {
    const list = document.getElementById('dm-list');
    if (!list) return;
    const q = _sidebarQuery;
    let shown = 0;
    list.querySelectorAll('.dm-item').forEach(el => {
      const dm = dms.find(d => d.id === el.dataset.roomId);
      const hay = [dm?.display_name, dm?.name, dm?._username, el.querySelector('.dm-name')?.textContent].filter(Boolean).join(' ').toLowerCase();
      const match = !q || hay.includes(q);
      el.style.display = match ? '' : 'none';
      if (match) shown++;
    });
    let empty = list.querySelector('.dm-filter-empty');
    if (q && !shown && dms.length) {
      if (!empty) { empty = document.createElement('div'); empty.className = 'dm-empty dm-filter-empty'; empty.textContent = 'No matching conversations'; list.appendChild(empty); }
    } else if (empty) empty.remove();
  }
  // NOTE: the real startCall() lives in voice.js's initVoiceFeatures()
  // (window.startCall = async function... — actual WebRTC call logic).
  // There used to be a placeholder stub here that got wired up via
  // `window.startCall = startCall` below, which raced against voice.js's
  // real assignment and could permanently win if initVoiceFeatures() ever
  // failed to run before this synchronous code executed. Removed so
  // voice.js is the single source of truth for window.startCall.

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  INIT
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  (async () => {
    try {
      await EmojiDB.load();
      renderEmojiPicker('');
      const me = await api('GET', '/auth/me');
      if (!me?.user) { logout(); return; }
      currentUser = me.user;
      localStorage.setItem('nyxie_user', JSON.stringify(currentUser));
      // The server's persisted preference is authoritative (see
      // server/services/presence.js) — trust it over whatever's cached in
      // localStorage, which was only ever meant as an optimistic local
      // copy. This is what lets a manually-picked DND/Idle/Invisible
      // survive a page refresh instead of quietly reverting to Online.
      currentUser._status = STATUSES.includes(currentUser.status) ? currentUser.status : 'online';
      localStorage.setItem('nyxie_status', currentUser._status);
      const name = currentUser.display_name || currentUser.username;
      const letter = name[0].toUpperCase();
      const color = hashColor(name);
      const upAvatar = document.getElementById('up-avatar');
      if (currentUser.avatar) upAvatar.innerHTML = `<img src="${versionedMediaUrl(currentUser.avatar)}" style="width:100%;height:100%;object-fit:cover;" />`;
      else { upAvatar.innerHTML = identiconImg(currentUser.id); upAvatar.style.background = color; }
      const upWrap = document.getElementById('up-avatar-wrap');
      upWrap.dataset.fxUid = currentUser.id;
      setAvatarFx(upWrap, !!currentUser.profile_effect);
      applyAvatarDecoration(document.getElementById('user-panel-avatar-decoration'), currentUser.avatar_decoration);
      document.getElementById('up-name').textContent = name;
      updateUserPanelStatus(currentUser._status);
      // Cosmetic only — hides the nav link for non-admins so it doesn't
      // invite clicks that just bounce back (see router.js's 'admin'
      // auth guard and navigateTo('admin') above for the actual gate).
      document.getElementById('nav-admin').style.display = currentUser.role === 'ADMIN' ? 'flex' : 'none';
      // Same idea for the Developer workspace (DEVELOPER role or ADMIN).
      document.getElementById('nav-developer').style.display = (currentUser.role === 'DEVELOPER' || currentUser.role === 'ADMIN') ? 'flex' : 'none';
      await hydrateFromCache();
      try { await ensureE2EEKeys(); } catch (e) { console.error('E2EE key setup failed:', e); toast('⚠️ Encryption setup failed — private messages cannot be sent until it works'); }
      connectWS();
      if (typeof initVoiceFeatures === 'function') { try { initVoiceFeatures(); } catch (e) { console.error('Voice feature init failed:', e); } }
      await loadDMs();
      await loadFriendsData();
      try { await loadMessageRequests(); } catch (e) { console.warn('message requests load failed', e); }
      await loadServers();
      // Set by router.js's '/wallets' or '/app/rooms/:roomId' route
      // before calling initDashboardView() — lets a direct navigation,
      // page refresh, or browser back/forward land on that specific
      // section or conversation instead of always resetting to 'home'.
      if (window._initialRoomId) {
        const roomId = window._initialRoomId;
        window._initialRoomId = null;
        if (dms.find(d => d.id === roomId)) {
          openRoom(roomId, { fromRoute: true });
        } else {
          // Deep link to a conversation we don't actually have (bad
          // link, or it was left/deleted elsewhere) — fall back to home
          // rather than getting stuck on a broken room URL.
          toast('Conversation not found');
          window.history.replaceState({}, '', '/app');
          navigateTo('home');
        }
      } else if (window._initialServerId) {
        // Set by router.js's '/servers/:serverId' or
        // '/servers/:serverId/channels/:channelId' route — lets a direct
        // navigation, page refresh, or browser back/forward land back on
        // that exact guild/channel instead of resetting to home.
        const serverId = window._initialServerId;
        const channelId = window._initialChannelId;
        window._initialServerId = null;
        window._initialChannelId = null;
        if (servers.find(s => s.id === serverId)) {
          selectServer(serverId, { fromRoute: true, initialChannelId: channelId });
        } else {
          // Deep link to a server we're not a member of (or that no
          // longer exists) — fall back to home rather than getting stuck
          // on a broken server URL.
          toast('Server not found');
          window.history.replaceState({}, '', '/app');
          navigateTo('home');
        }
      } else {
        if (window._initialSection === 'discover') {
          const cat = window._initialDiscoverCategory;
          window._initialDiscoverCategory = null;
          window._initialSection = null;
          showDiscoverView({ fromRoute: true, category: cat });
        } else {
          navigateTo(window._initialSection || 'home');
          window._initialSection = null;
        }
      }
      _dashboardPollTimer = setInterval(async () => {
        const data = await api('GET', '/rooms');
        if (!data) return;
        const fresh = (data.rooms || []).filter(r => r.is_dm || r.is_dm === 1);
        const newOnes = fresh.filter(r => !dms.find(d => d.id === r.id));
        if (newOnes.length) {
          await Promise.all(newOnes.map(async dm => {
            let otherPublicKey = null;
            if (dm._otherId) {
              const udata = await api('GET', `/users/${dm._otherId}`);
              dm._status = udata?.user?.status || 'offline';
              dm._avatar = udata?.user?.avatar || null;
              otherPublicKey = udata?.user?.public_key || null;
            }
            if (dm.last_message_nonce) dm.last_message = await decryptDmPreview(dm.last_message, dm.last_message_nonce, dm._otherId, otherPublicKey, dm.id, dm.last_message_key_envelopes, dm.last_message_user_id);
          }));
          dms = [...newOnes, ...dms];
          renderDMList();
          newOnes.forEach(d => wsJoin(d.id));
        }
      }, 30000);
    } catch (err) { console.error('Init error:', err); toast('Failed to initialize – please refresh'); }
  })();

  // ─── TOGGLE SELECT MODE ──────────────────────────────────
  function toggleSelectMode() {
    selectModeActive = !selectModeActive;
    window.selectModeActive = selectModeActive;
    selectedRoomIds.clear();
    document.body.classList.toggle('select-mode', selectModeActive);
    updateMSBar();
    renderDMList();
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  GLOBAL EXPOSURE
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  window.selectEmoji = selectEmoji;
  window.selectShortcode = selectShortcode;
  window.selectMention = selectMention;
  window.toggleEmojiPicker = toggleEmojiPicker;
  window.clearEmojiSearch = clearEmojiSearch;
  window.renderEmojiPicker = renderEmojiPicker;
  window.setReplyTo = setReplyTo;
  window.cancelReply = cancelReply;
  // Reply quotes' onclick (see buildReplyQuoteHtml) calls this directly —
  // it has to be reachable from global scope like every other inline
  // onclick handler here, or clicking a quote silently no-ops.
  window.jumpToMessage = jumpToMessage;
  window.openRoom = openRoom;
  window.hideDM = hideDM;
  window.closeDM = closeDM;
  window.editMsg = editMsg;
  window.deleteMsg = deleteMsg;
  window.toggleReactionPicker = toggleReactionPicker;
  window.openFullReactionPicker = openFullReactionPicker;
  window.closeFullReactionPicker = closeFullReactionPicker;
  window.renderReactionEmojiPicker = renderReactionEmojiPicker;
  window.clearReactionEmojiSearch = clearReactionEmojiSearch;
  window.selectReactionEmoji = selectReactionEmoji;
  window.quickReact = quickReact;
  window.toggleMoreMenu = toggleMoreMenu;
  window.closeMoreMenu = closeMoreMenu;
  window.copyMsgText = copyMsgText;
  window.searchInChat = searchInChat;
  window.closeChatSearch = closeChatSearch;
  window.chatSearchNav = chatSearchNav;
  window.filterChatMessages = filterChatMessages;
  window.showUserProfile = showUserProfile;
  window.closeUserProfilePopout = closeUserProfilePopout;
  window.startDMFromProfile = startDMFromProfile;
  window.sendMessageFromProfile = sendMessageFromProfile;
  window.openUserSettingsModal = openUserSettingsModal;
  window.closeUserSettingsModal = closeUserSettingsModal;
  window.toggleStatusMenu = toggleStatusMenu;
  window.setStatus = setStatus;
  window.toggleProfilePopout = toggleProfilePopout;
  window.copyUserId = copyUserId;
  window.copyProfileUserId = copyProfileUserId;
  window.profileFriendAction = profileFriendAction;
  window.toggleProfileMoreMenu = toggleProfileMoreMenu;
  window.closeProfileMoreMenu = closeProfileMoreMenu;
  window.removeProfileFriend = removeProfileFriend;
  window.toggleProfileBlock = toggleProfileBlock;
  window.manageBadgesFromProfile = manageBadgesFromProfile;
  // Lets notifications.js (a separate, non-module script that has no
  // access to this IIFE's closure) check the current manually-picked
  // status without duplicating any state — used to mute the one-shot
  // notification sound while Do Not Disturb is selected.
  window.getCurrentUserStatus = function() { return (currentUser && (currentUser._status || currentUser.status)) || 'online'; };
  window.openEditProfileModal = openEditProfileModal;
  window.closeEditProfileModal = closeEditProfileModal;
  window.uploadAvatarFromEdit = uploadAvatarFromEdit;
  window.showCtxMenu = showCtxMenu;
  window.ctxOpen = ctxOpen;
  window.ctxDelete = ctxDelete;
  window.deleteCurrentChat = deleteCurrentChat;
  window.confirmDeleteChat = confirmDeleteChat;
  // ── "New" menu in the conversations header ────────────────────────
  // One labelled button replaces two unlabelled icon buttons: it opens a small
  // menu that says what each choice does (works the same on touch screens,
  // where the old tooltips never showed).
  function convNewMenuEls() {
    return { btn: document.getElementById('conv-new-btn'), menu: document.getElementById('conv-new-menu') };
  }
  function closeConvNewMenu(returnFocus) {
    const { btn, menu } = convNewMenuEls();
    if (!menu || !menu.classList.contains('open')) return;
    menu.classList.remove('open');
    btn.setAttribute('aria-expanded', 'false');
    if (returnFocus) btn.focus();
  }
  function toggleConvNewMenu(ev) {
    if (ev) ev.stopPropagation();
    const { btn, menu } = convNewMenuEls();
    if (!menu) return;
    const opening = !menu.classList.contains('open');
    if (!opening) return closeConvNewMenu(false);
    menu.classList.add('open');
    btn.setAttribute('aria-expanded', 'true');
    // keyboard users land on the first choice; pointer users are unaffected
    if (ev && ev.detail === 0) { const first = menu.querySelector('[role="menuitem"]'); if (first) first.focus(); }
  }
  function convNewChoose(kind) {
    closeConvNewMenu(false);
    if (kind === 'group') showNewGroupModal(); else showNewDmModal();
  }
  document.addEventListener('click', (e) => {
    const { menu } = convNewMenuEls();
    if (menu && menu.classList.contains('open') && !e.target.closest('.conv-new-wrap')) closeConvNewMenu(false);
  });
  document.addEventListener('keydown', (e) => {
    const { menu } = convNewMenuEls();
    if (!menu || !menu.classList.contains('open')) return;
    if (e.key === 'Escape') { e.preventDefault(); closeConvNewMenu(true); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = [...menu.querySelectorAll('[role="menuitem"]')];
      const i = items.indexOf(document.activeElement);
      const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i <= 0 ? items.length - 1 : i - 1);
      items[next].focus();
    }
    if (e.key === 'Tab') closeConvNewMenu(false);
  });
  window.toggleConvNewMenu = toggleConvNewMenu;
  window.convNewChoose = convNewChoose;
  window.showNewDmModal = showNewDmModal;
  window.searchUsers = searchUsers;
  window.startDM = startDM;
  window.switchFriendsTab = switchFriendsTab;
  window.openAddFriend = openAddFriend;
  window.focusAddFriend = focusAddFriend;
  window.updateFriendNoteCount = updateFriendNoteCount;
  window.goDiscoverServers = goDiscoverServers;
  window.switchRequestsTab = switchRequestsTab;
  window.toggleInbox = toggleInbox;
  window.closeInbox = closeInbox;
  window.setInboxTab = setInboxTab;
  window.inboxMarkAllRead = inboxMarkAllRead;
  window.inboxMarkRead = inboxMarkRead;
  window.inboxDismissIntro = inboxDismissIntro;
  window.unblockUser = unblockUser;
  window.acceptMessageRequest = acceptMessageRequest;
  window.ignoreMessageRequest = ignoreMessageRequest;
  window.denyMessageRequest = denyMessageRequest;
  window.cancelMessageRequest = cancelMessageRequest;
  window.openKeyVerification = openKeyVerification;
  window.rotateMyKey = rotateMyKey;
  window.reportDmMessage = reportDmMessage;
  // Used by the Refresh button's inline onclick in index.html.
  window.loadFriendsData = loadFriendsData;
  window.renderFriendsList = renderFriendsList;
  window.sendFriendRequest = sendFriendRequest;
  window.sendFriendRequestTo = sendFriendRequestTo;
  window.acceptFriendRequest = acceptFriendRequest;
  window.acceptFriendRequestByUserId = acceptFriendRequestByUserId;
  window.declineFriendRequest = declineFriendRequest;
  window.cancelFriendRequest = cancelFriendRequest;
  window.removeFriend = removeFriend;
  window.messageFriend = messageFriend;
  window.searchFriendUsers = searchFriendUsers;
  window.toggleDMSelect = toggleDMSelect;
  window.deleteSelectedChats = deleteSelectedChats;
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  SERVERS
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  // Inline SVG crown shown next to a server's owner in the member list —
  // driven purely by member.is_owner, which the server derives from
  // servers.owner_id (see GET /servers/:id/members), never from role
  // name, array position, or anything client-side.
  function ownerCrownSvg() {
    return `<svg class="owner-crown" viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-label="Server owner" role="img"><title>Server owner</title><path d="M3 19h18v2H3v-2zm.4-2 1.2-9L9 12l3-7 3 7 4.4-4L21 17H3.4z"/></svg>`;
  }

  async function loadServers() {
    const data = await api('GET', '/servers');
    if (!data) return;
    servers = data.servers || [];
    // Only what the rail needs — no permissions — goes into the cache.
    if (window.NyxCache) NyxCache.put('servers', servers.map(s => ({ id: s.id, name: s.name, icon: s.icon || null })));
    renderServerRail();
  }

  function renderServerRail() {
    const list = document.getElementById('server-rail-list');
    if (!list) return;
    list.innerHTML = servers.map(s => {
      const initials = (s.name || '?').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
      const inner = s.icon ? `<img src="${versionedMediaUrl(s.icon)}" />` : initials;
      return `<div class="server-pill${currentServerId === s.id ? ' active' : ''}" data-server-id="${s.id}"
        onclick="selectServer('${escapeJs(s.id)}')" title="${escapeHtml(s.name)}">${inner}</div>`;
    }).join('');
    document.getElementById('server-pill-home').classList.toggle('active', !currentServerId && !inDiscoverView);
    document.getElementById('server-pill-discover')?.classList.toggle('active', inDiscoverView);
  }

  function showDMView() {
    currentServerId = null;
    currentRoom = null;
    inDiscoverView = false;
    showMainView(null);
    document.getElementById('server-panel').classList.add('hidden');
    const serverSettingsBtn = document.getElementById('server-settings-btn');
    if (serverSettingsBtn) serverSettingsBtn.style.display = '';
    document.getElementById('conv-header').classList.remove('hidden');
    document.getElementById('search-wrap').classList.remove('hidden');
    document.getElementById('dm-section').style.display = '';
    document.getElementById('chat-view').style.display = 'none';
    // Restore the normal global sidebar nav (Home/Friends/Marketplace/
    // Wallet/Admin) that selectServer() hides — see the .in-server-view
    // rule in dashboard.css.
    document.getElementById('sidebar').classList.remove('in-server-view');
    renderServerRail();
    if (window.location.pathname.startsWith('/servers/') || window.location.pathname.startsWith('/discover')) {
      window.history.replaceState({}, '', '/app');
    }
    navigateTo('home');
  }

  // `fromRoute: true` means router.js already matched '/servers/:serverId'
  // or '/servers/:serverId/channels/:channelId' and mounted the dashboard
  // for it (page load, refresh, or browser back/forward) — the address
  // bar is already correct, so this and openChannel() below skip pushing
  // a new history entry. Every other caller (clicking a server pill) is a
  // real navigation and should push its own URL, same pattern as
  // openRoom()'s fromRoute for DMs.
  async function selectServer(serverId, { fromRoute = false, initialChannelId = null } = {}) {
    inDiscoverView = false;
    currentServerId = serverId;
    currentRoom = null;
    showMainView(null);
    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));

    document.getElementById('conv-header').classList.add('hidden');
    document.getElementById('search-wrap').classList.add('hidden');
    document.getElementById('dm-section').style.display = 'none';
    document.getElementById('server-panel').classList.remove('hidden');
    // Server view gets its own nav (server rail + channel list); the
    // global sidebar-nav has no place inside it, so hide it for as long
    // as a server is active. Restored by showDMView().
    document.getElementById('sidebar').classList.add('in-server-view');
    renderServerRail();

    const server = servers.find(s => s.id === serverId);
    if (!server) {
      toast('Server not found');
      return showDMView();
    }
    document.getElementById('server-panel-name').textContent = server.name;
    // Server Settings is a management surface. Only the owner or a member
    // with MANAGE_SERVER (bit 3 / value 8) should be able to open it.
    const canManageServer = !!(window.ServerSettings && ServerSettings.canOpen(server));
    const serverSettingsBtn = document.getElementById('server-settings-btn');
    if (serverSettingsBtn) serverSettingsBtn.style.display = canManageServer ? '' : 'none';
    document.getElementById('channel-list').innerHTML = `<div style="padding:10px;color:var(--text-muted);font-size:0.85rem">Loading…</div>`;

    await loadServerChannels(serverId);
    await loadServerRoles();

    const wanted = initialChannelId && serverChannels.find(c => c.id === initialChannelId);
    if (wanted) {
      openChannel(wanted.id, { fromRoute });
    } else if (serverChannels.length) {
      openChannel(serverChannels[0].id, { fromRoute });
    } else if (!fromRoute) {
      window.history.pushState({}, '', `/servers/${serverId}`);
    }
  }

  async function loadServerChannels(serverId) {
    const data = await api('GET', `/servers/${serverId}/channels`);
    if (serverId !== currentServerId) return; // switched servers while loading
    serverChannels = data?.channels || [];
    serverCategories = data?.categories || [];
    serverChannels.forEach(c => (c.server_id = serverId));
    renderChannelList();
    serverChannels.forEach(c => wsJoin(c.id));
  }

  async function loadServerRoles() {
    if (!currentServerId) return;
    const data = await api('GET', `/servers/${currentServerId}/roles`);
    currentServerRoles = data?.roles || [];
  }

  function renderChannelList() {
    const list = document.getElementById('channel-list');
    if (!serverChannels.length) {
      list.innerHTML = `<div style="padding:10px;color:var(--text-muted);font-size:0.85rem">No channels yet</div>`;
      return;
    }
    const item = c => `
      <div class="channel-item${currentRoom?.id === c.id ? ' active' : ''}" data-channel-id="${c.id}" onclick="openChannel('${c.id}')">
        <span class="channel-hash">#</span><span>${escapeHtml(c.name)}</span>
      </div>`;
    const byPos = (a, b) => (a.position || 0) - (b.position || 0);
    // Uncategorised channels first, then each category (in its saved order)
    // with its channels.
    const known = new Set(serverCategories.map(k => k.id));
    const loose = serverChannels.filter(c => !c.category_id || !known.has(c.category_id)).sort(byPos);
    let html = loose.map(item).join('');
    serverCategories.slice().sort(byPos).forEach(k => {
      const chans = serverChannels.filter(c => c.category_id === k.id).sort(byPos);
      if (!chans.length) return;   // empty categories are only shown in Server Settings
      html += `<div class="channel-category" style="padding:14px 8px 4px;font-size:0.68rem;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:var(--text-muted)">${escapeHtml(k.name)}</div>` + chans.map(item).join('');
    });
    list.innerHTML = html;
  }

  function openChannel(channelId, { fromRoute = false } = {}) {
    const channel = serverChannels.find(c => c.id === channelId);
    if (!channel) return toast('Channel not found');
    const loadToken = ++_roomLoadToken;
    // Leave the previously active channel's WebSocket subscription (if
    // any) before joining the new one, so live events (new messages,
    // typing, presence) are scoped to the channel actually being viewed
    // rather than accumulating across every channel ever opened this
    // session. DMs/groups are unaffected — they stay joined for
    // notifications regardless of which view is open.
    if (currentRoom && currentRoom.server_id && currentRoom.id !== channelId && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'leave_room', room_id: currentRoom.id }));
    }
    currentRoom = channel;
    clearTypingAll();
    currentRoomMembers = [];
    closeMentionSuggest();

    const targetPath = `/servers/${channel.server_id}/channels/${channel.id}`;
    if (!fromRoute && window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }

    document.querySelectorAll('.channel-item').forEach(el => el.classList.remove('active'));
    const el = document.querySelector(`[data-channel-id="${channelId}"]`);
    if (el) el.classList.add('active');

    showMainView('chat');
    showMobileDetail();

    document.getElementById('member-list-toggle-btn').style.display = 'flex';
    document.getElementById('member-list-toggle-btn').classList.add('active');
    document.getElementById('member-list-panel').style.display = 'flex';
    document.getElementById('member-list-panel').classList.remove('force-open');
    loadChannelMemberList();

    wsJoin(channel.id);

    const chAvatar = document.getElementById('ch-avatar');
    chAvatar.innerHTML = '#';
    chAvatar.style.background = hashColor(channel.name);
    document.getElementById('chat-room-name-text').textContent = '# ' + channel.name;
    document.getElementById('chat-status-text').textContent = channel.description || 'Text channel';
    document.getElementById('ch-status-dot').className = 'ch-status-dot';
    document.getElementById('ch-status-dot').style.display = 'none';
    document.getElementById('msg-input').placeholder = 'Message #' + channel.name;

    const container = document.getElementById('messages-container');
    container.innerHTML = `<div style="color:var(--text-muted);padding:32px;text-align:center">Loading...</div>`;
    api('GET', `/channels/${channel.id}/messages`).then(async data => {
      if (loadToken !== _roomLoadToken) return;
      container.innerHTML = '';
      window._lastMsgUserId = null;
      window._lastMsgTime = 0;
      window._lastMsgDate = null;
      if (data?.messages?.length) {
        _roomHasMessages = true;
        for (const m of data.messages) {
          if (loadToken !== _roomLoadToken) return;
          await appendMessage(m);
        }
        scrollToBottom();
      } else {
        container.innerHTML = `
          <div class="conversation-start">
            <div class="start-header">
              <h3>Welcome to the beginning of</h3>
              <h1>#${escapeHtml(channel.name)}</h1>
            </div>
          </div>
        `;
        _roomHasMessages = false;
      }
    });
  }

  function showAddServerModal() {
    document.getElementById('add-server-modal').style.display = 'flex';
    ensureDiscoverCategoriesLoaded().then(populateCategorySelects);
    switchAddServerTab('create');
  }

  function switchAddServerTab(tab) {
    document.getElementById('as-tab-create').classList.toggle('active', tab === 'create');
    document.getElementById('as-tab-join').classList.toggle('active', tab === 'join');
    document.getElementById('as-pane-create').style.display = tab === 'create' ? '' : 'none';
    document.getElementById('as-pane-join').style.display = tab === 'join' ? '' : 'none';
  }

  async function submitCreateServer() {
    const name = document.getElementById('create-server-name').value.trim();
    const description = document.getElementById('create-server-desc').value.trim();
    const category = document.getElementById('create-server-category').value || null;
    const isDiscoverable = document.getElementById('create-server-discoverable').checked;
    if (!name) return toast('Server name required');
    const data = await api('POST', '/servers', { name, description, category, is_discoverable: isDiscoverable });
    if (!data?.server) return toast(data?.error || 'Failed to create server');
    document.getElementById('add-server-modal').style.display = 'none';
    document.getElementById('create-server-name').value = '';
    document.getElementById('create-server-desc').value = '';
    document.getElementById('create-server-category').value = '';
    document.getElementById('create-server-discoverable').checked = false;
    await loadServers();
    selectServer(data.server.id);
    toast(`Server "${data.server.name}" created`);
  }

  async function joinDiscoveredServer(serverId, btnEl) {
    if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'Joining…'; }
    const data = await api('POST', `/servers/${serverId}/join`);
    if (!data?.ok) {
      toast(data?.error || 'Failed to join server');
      if (btnEl) { btnEl.disabled = false; btnEl.textContent = 'Join'; }
      return;
    }
    if (btnEl) btnEl.textContent = 'Joined';
    await loadServers();
    const card = btnEl?.closest('.discover-card');
    if (card) card.classList.add('joined');
    toast('Joined server');
    selectServer(serverId);
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  SERVER DISCOVERY — its own rail button + dedicated page.
  //  Everything here is backend/database-driven (GET /servers/discover,
  //  GET /servers/categories) — never a client-side filter/sort over
  //  servers already sitting in the browser.
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  async function ensureDiscoverCategoriesLoaded() {
    if (discoverCategoriesLoaded) return discoverCategories;
    const data = await api('GET', '/servers/categories');
    discoverCategories = data?.categories || [];
    discoverCategoriesLoaded = true;
    return discoverCategories;
  }

  // Fills the two <select> elements (create-server modal + server
  // settings overview) with the canonical category list, preserving
  // whatever value was already selected.
  function populateCategorySelects() {
    ['create-server-category', 'ss-category-input'].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      const current = el.value;
      el.innerHTML = `<option value="">No category</option>` +
        discoverCategories.map(c => `<option value="${c.key}">${escapeHtml(c.label)}</option>`).join('');
      el.value = current;
    });
  }

  function renderDiscoverCategoryTabs() {
    const wrap = document.getElementById('discover-category-tabs');
    if (!wrap) return;
    const tabs = [{ key: '', label: 'Home' }, ...discoverCategories];
    wrap.innerHTML = tabs.map(c => `
      <button class="discover-cat-tab${discoverActiveCategory === c.key ? ' active' : ''}" onclick="switchDiscoverCategory('${c.key}')">${escapeHtml(c.label)}</button>
    `).join('');
  }

  function switchDiscoverCategory(key) {
    if (discoverActiveCategory === key) return;
    discoverActiveCategory = key;
    renderDiscoverCategoryTabs();
    const path = key ? `/discover/${key}` : '/discover';
    if (window.location.pathname !== path) window.history.replaceState({}, '', path);
    loadDiscoverResults({ reset: true });
  }

  function onDiscoverSearchInput(value) {
    clearTimeout(_discoverDebounceTimer);
    _discoverDebounceTimer = setTimeout(() => {
      discoverActiveQuery = value.trim();
      loadDiscoverResults({ reset: true });
    }, 300);
  }

  function discoverCardHtml(s) {
    const initials = (s.name || '?').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
    const iconHtml = s.icon ? `<img src="${versionedMediaUrl(s.icon)}" />` : initials;
    // No banner image support yet (see server settings) — fall back to a
    // deterministic gradient derived from the server name, same idea as
    // the initials-avatar fallback, so every card still looks intentional
    // instead of leaving a blank rectangle.
    const bannerColor = hashColor(s.name || s.id);
    const categoryLabel = discoverCategories.find(c => c.key === s.category)?.label;
    const joinBtn = s.already_member
      ? `<button class="discover-join-btn" disabled>Joined</button>`
      : `<button class="discover-join-btn" onclick="event.stopPropagation();joinDiscoveredServer('${escapeJs(s.id)}', this)">Join</button>`;
    return `<div class="discover-card${s.already_member ? ' joined' : ''}" onclick="if(${s.already_member ? 'true' : 'false'})selectServer('${escapeJs(s.id)}')">
      <div class="discover-card-banner" style="background:${bannerColor}"></div>
      <div class="discover-card-body">
        <div class="discover-card-head">
          <div class="discover-card-icon">${iconHtml}</div>
          <div class="discover-card-name">${escapeHtml(s.name)}</div>
        </div>
        ${s.description ? `<div class="discover-card-desc">${escapeHtml(s.description)}</div>` : ''}
        <div class="discover-card-meta">
          <span class="discover-card-members"><span class="discover-dot online"></span>${s.member_count.toLocaleString()} member${s.member_count === 1 ? '' : 's'}</span>
          ${categoryLabel ? `<span class="discover-card-category">${escapeHtml(categoryLabel)}</span>` : ''}
        </div>
        ${joinBtn}
      </div>
    </div>`;
  }

  async function loadDiscoverResults({ reset = false } = {}) {
    const grid = document.getElementById('discover-grid');
    const statusArea = document.getElementById('discover-status-area');
    const loadMoreBtn = document.getElementById('discover-load-more');
    const token = ++_discoverLoadToken;
    if (reset) {
      discoverPage = 1;
      discoverResults = [];
      grid.innerHTML = `<div class="discover-skeleton-grid">${'<div class="discover-skeleton-card"></div>'.repeat(6)}</div>`;
      statusArea.innerHTML = '';
      loadMoreBtn.style.display = 'none';
    } else {
      loadMoreBtn.disabled = true;
      loadMoreBtn.textContent = 'Loading…';
    }

    let data;
    try {
      const params = new URLSearchParams({ page: String(discoverPage), page_size: '20' });
      if (discoverActiveCategory) params.set('category', discoverActiveCategory);
      if (discoverActiveQuery) params.set('query', discoverActiveQuery);
      data = await api('GET', `/servers/discover?${params.toString()}`);
    } catch (e) {
      data = null;
    }
    if (token !== _discoverLoadToken) return; // a newer load superseded this one

    if (!data) {
      grid.innerHTML = '';
      statusArea.innerHTML = `<div class="discover-status discover-error">Couldn't load servers. <button class="discover-retry-btn" onclick="loadDiscoverResults({reset:true})">Try again</button></div>`;
      loadMoreBtn.style.display = 'none';
      return;
    }

    const results = data.servers || [];
    discoverResults = reset ? results : discoverResults.concat(results);
    discoverHasMore = !!data.has_more;

    if (!discoverResults.length) {
      grid.innerHTML = '';
      statusArea.innerHTML = `<div class="discover-empty">
        <div class="discover-empty-title">No communities found.</div>
        <div class="discover-empty-sub">Try another search or category.</div>
      </div>`;
      loadMoreBtn.style.display = 'none';
      return;
    }

    grid.innerHTML = discoverResults.map(discoverCardHtml).join('');
    statusArea.innerHTML = '';
    loadMoreBtn.style.display = discoverHasMore ? '' : 'none';
    loadMoreBtn.disabled = false;
    loadMoreBtn.textContent = 'Load more';
  }

  function loadMoreDiscoverResults() {
    if (!discoverHasMore) return;
    discoverPage += 1;
    loadDiscoverResults({ reset: false });
  }

  // Opens the dedicated Discovery page — the server rail's own
  // "Discover" pill, never a modal tab, and never accidentally selects
  // one of the user's existing servers.
  async function showDiscoverView({ fromRoute = false, category = null } = {}) {
    inDiscoverView = true;
    currentServerId = null;
    currentRoom = null;
    document.getElementById('server-panel').classList.add('hidden');
    document.getElementById('conv-header').classList.add('hidden');
    document.getElementById('search-wrap').classList.add('hidden');
    document.getElementById('dm-section').style.display = 'none';
    showMainView('discover');
    document.getElementById('sidebar').classList.remove('in-server-view');
    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
    renderServerRail();
    showMobileDetail();

    const validCategory = await ensureDiscoverCategoriesLoaded().then(cats =>
      category && cats.some(c => c.key === category) ? category : ''
    );
    discoverActiveCategory = validCategory;
    document.getElementById('discover-search-input').value = '';
    discoverActiveQuery = '';
    renderDiscoverCategoryTabs();
    populateCategorySelects();

    const path = discoverActiveCategory ? `/discover/${discoverActiveCategory}` : '/discover';
    if (!fromRoute && window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    loadDiscoverResults({ reset: true });
  }

  function extractInviteCode(input) {
    const trimmed = (input || '').trim();
    const match = trimmed.match(/([A-Za-z0-9_-]{4,16})\/?$/);
    return match ? match[1] : trimmed;
  }

  async function onJoinCodeInput(value) {
    clearTimeout(_searchTimer);
    const code = extractInviteCode(value);
    const preview = document.getElementById('join-server-preview');
    if (!code) { preview.innerHTML = ''; joinPreviewInvite = null; return; }
    _searchTimer = setTimeout(async () => {
      const data = await api('GET', `/invites/${encodeURIComponent(code)}`);
      if (!data?.server) { preview.innerHTML = `<div style="color:var(--danger);font-size:0.82rem;margin-top:6px">Invite not found</div>`; joinPreviewInvite = null; return; }
      joinPreviewInvite = { code, ...data };
      if (data.banned) {
        preview.innerHTML = `<div style="color:var(--danger);font-size:0.82rem;margin-top:6px">You are banned from this server</div>`;
      } else if (!data.valid) {
        preview.innerHTML = `<div style="color:var(--danger);font-size:0.82rem;margin-top:6px">${escapeHtml(data.error || 'This invite is no longer valid')}</div>`;
      } else {
        preview.innerHTML = `<div class="picker-row" style="margin-top:8px">
          <div class="picker-avatar">${data.server.icon ? `<img src="${versionedMediaUrl(data.server.icon)}" />` : escapeHtml((data.server.name||'?')[0].toUpperCase())}</div>
          <div class="picker-info">
            <div class="picker-name">${escapeHtml(data.server.name)}</div>
            <div class="picker-sub">${data.server.member_count} member${data.server.member_count === 1 ? '' : 's'}${data.already_member ? ' · already a member' : ''}</div>
          </div>
        </div>`;
      }
    }, 300);
  }

  async function submitJoinServer() {
    const code = extractInviteCode(document.getElementById('join-server-code').value);
    if (!code) return toast('Enter an invite code or link');
    const data = await api('POST', `/invites/${encodeURIComponent(code)}/join`);
    if (!data?.ok) return toast(data?.error || 'Failed to join server');
    document.getElementById('add-server-modal').style.display = 'none';
    document.getElementById('join-server-code').value = '';
    document.getElementById('join-server-preview').innerHTML = '';
    await loadServers();
    if (data.server_id) selectServer(data.server_id);
    toast('Joined server');
  }

  function showCreateChannelModal() {
    document.getElementById('create-channel-name').value = '';
    document.getElementById('create-channel-topic').value = '';
    document.getElementById('create-channel-modal').style.display = 'flex';
  }

  async function submitCreateChannel() {
    const name = document.getElementById('create-channel-name').value.trim();
    const description = document.getElementById('create-channel-topic').value.trim();
    if (!name) return toast('Channel name required');
    if (!currentServerId) return;
    const data = await api('POST', `/servers/${currentServerId}/channels`, { name, description });
    if (!data?.channel) return toast(data?.error || 'Failed to create channel');
    document.getElementById('create-channel-modal').style.display = 'none';
    data.channel.server_id = currentServerId;
    if (!serverChannels.find(c => c.id === data.channel.id)) {
      serverChannels = [...serverChannels, data.channel];
      renderChannelList();
    }
    openChannel(data.channel.id);
  }

  // ─── Server Settings ────────────────────────────────────────
  // The settings UI lives in js/serverSettings.js (+ Panels). This file only
  // opens it and keeps its own server/channel/member state in sync via hooks.

  async function syncServerSettingsServer() {
    await loadServers();
    const server = servers.find(s => s.id === currentServerId);
    if (!server) return;
    document.getElementById('server-panel-name').textContent = server.name;
    const btn = document.getElementById('server-settings-btn');
    if (btn) btn.style.display = ServerSettings.canOpen(server) ? '' : 'none';
    ServerSettings.syncServer(server);
  }

  function showServerSettingsModal(section) {
    if (!currentServerId) return;
    const server = servers.find(s => s.id === currentServerId);
    if (!server) return;
    if (!window.ServerSettings || !ServerSettings.canOpen(server)) {
      return toast('You do not have permission to manage this server');
    }
    ServerSettings.open(server, {
      onServerChanged: async () => { await syncServerSettingsServer(); if (currentRoom?.server_id === currentServerId) loadChannelMemberList(); },
      onMembersChanged: () => { loadServerRoles(); if (currentRoom?.server_id === currentServerId) loadChannelMemberList(); },
      onChannelsChanged: () => loadServerChannels(currentServerId),
      onLeft: () => { servers = servers.filter(s => s.id !== currentServerId); renderServerRail(); showDMView(); }
    }, typeof section === 'string' ? section : undefined);
  }

  // Kept under its old name: websocket handlers call it when members change.
  async function renderServerMembersIfOpen() {
    if (currentRoom?.server_id === currentServerId) loadChannelMemberList();
  }

  // ─── Right-side member list (persistent, not the settings modal's
  // management list above) — shown whenever a server channel is open.
  // Grouped ONLINE/OFFLINE like a typical Discord-style roster; DMs and
  // group chats have no server roster so this stays hidden for those
  // (see openRoom()/showDMView()).
  async function loadChannelMemberList() {
    const container = document.getElementById('member-list');
    const countEl = document.getElementById('member-list-count');
    const serverId = currentServerId;
    if (!serverId) return;

    const [membersData, rolesData] = await Promise.all([
      api('GET', `/servers/${serverId}/members`),
      api('GET', `/servers/${serverId}/roles`)
    ]);
    if (currentServerId !== serverId) return; // switched servers while loading

    const members = membersData?.members || [];
    const roles = (rolesData?.roles || []).slice().sort((a, b) => (b.position || 0) - (a.position || 0));
    countEl.textContent = `${members.length} Member${members.length === 1 ? '' : 's'}`;

    // Discord-style behavior:
    // - only roles marked display_separately create their own member section;
    // - a member appears in one section only, using their highest displayed role;
    // - everyone else goes into the normal Members section;
    // - offline users are kept in a separate Offline section.
    const displayRoles = roles.filter(r => r.display_separately);
    const displayRoleMap = new Map(displayRoles.map(r => [r.id, r]));
    const groups = new Map(displayRoles.map(r => [r.id, []]));
    const membersGroup = [];
    const offlineGroup = [];

    function getDisplayedRole(member) {
      // The current Nyxie membership model assigns one role per member.
      // Sorting by position here also makes this future-proof if the API
      // later returns multiple roles on a member.
      const candidates = [];
      if (member.role?.id) candidates.push(member.role);
      if (Array.isArray(member.roles)) candidates.push(...member.roles);
      return candidates
        .map(role => displayRoleMap.get(role.id) || (role.display_separately ? role : null))
        .filter(Boolean)
        .sort((a, b) => (b.position || 0) - (a.position || 0))[0] || null;
    }

    function isOffline(member) {
      return (member.status || member._status || 'offline') === 'offline';
    }

    function row(m) {
      const status = m.status || m._status || 'offline';
      const isOfflineMember = status === 'offline';
      const avatarHtml = m.avatar
        ? `<img src="${versionedMediaUrl(m.avatar)}" />`
        : identiconImg(m.id);
      const role = getDisplayedRole(m) || m.role;
      return `<div class="ml-row ${isOfflineMember ? 'offline' : ''}" onclick="showUserProfile(event, '${m.id}')">
        <div class="ml-avatar-wrap" data-fx-uid="${m.id}">
        ${m.profile_effect ? AVATAR_FX_HTML : ''}
        ${avatarDecorationHtml(m.avatar_decoration, m.id)}
        <div class="ml-avatar">
          ${avatarHtml}
          <span class="ml-status-dot pip-${isOfflineMember ? 'offline' : (status === 'idle' ? 'idle' : status === 'dnd' ? 'dnd' : 'online')}"></span>
        </div>
        </div>
        <div class="ml-info">
          <div class="ml-name-row">
            <div class="ml-name">${escapeHtml(m.display_name || m.username)}${m.is_owner ? ownerCrownSvg() : ''}</div>
          </div>
          ${role?.name ? `<div class="ml-sub">${escapeHtml(role.name)}</div>` : ''}
        </div>
      </div>`;
    }

    for (const member of members) {
      if (isOffline(member)) {
        offlineGroup.push(member);
        continue;
      }
      const displayedRole = getDisplayedRole(member);
      if (displayedRole && groups.has(displayedRole.id)) {
        groups.get(displayedRole.id).push(member);
      } else {
        membersGroup.push(member);
      }
    }

    // Stable ordering inside each section: display name/username.
    const sortMembers = list => list.sort((a, b) =>
      String(a.display_name || a.username || '').localeCompare(
        String(b.display_name || b.username || ''), undefined, { sensitivity: 'base' }
      )
    );
    groups.forEach(sortMembers);
    sortMembers(membersGroup);
    sortMembers(offlineGroup);

    let html = '';
    for (const role of displayRoles) {
      const group = groups.get(role.id) || [];
      if (!group.length) continue;
      html += `<div class="ml-group-label ml-role-group-label">${escapeHtml(role.name)} — ${group.length}</div>`;
      html += group.map(row).join('');
    }
    if (membersGroup.length) {
      html += `<div class="ml-group-label ml-role-group-label">Members — ${membersGroup.length}</div>`;
      html += membersGroup.map(row).join('');
    }
    if (offlineGroup.length) {
      html += `<div class="ml-group-label ml-offline-group-label">Offline — ${offlineGroup.length}</div>`;
      html += offlineGroup.map(row).join('');
    }

    container.innerHTML = html || `<div style="padding:10px;color:var(--text-muted)">No members</div>`;
  }

  // Toggles the member list panel. On wide layouts it's a normal flex
  // sibling (CSS handles show/hide via display:none by default until
  // this sets 'flex'); below the 1100px breakpoint (see dashboard.css)
  // it's hidden by default and this instead adds .force-open, which the
  // media query turns into a floating overlay panel.
  function toggleMemberList() {
    const panel = document.getElementById('member-list-panel');
    const btn = document.getElementById('member-list-toggle-btn');
    const narrow = window.innerWidth <= 1100;
    if (narrow) {
      const open = panel.classList.toggle('force-open');
      panel.style.display = open ? 'flex' : 'none';
      btn.classList.toggle('active', open);
    } else {
      const open = panel.style.display !== 'flex';
      panel.style.display = open ? 'flex' : 'none';
      btn.classList.toggle('active', open);
    }
  }


  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  //  GROUP CHATS
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  function showNewGroupModal() {
    document.getElementById('new-group-name').value = '';
    const list = document.getElementById('new-group-friend-list');
    if (!friends.length) {
      list.innerHTML = `<div style="padding:10px;color:var(--text-muted)">Add some friends first to start a group.</div>`;
    } else {
      list.innerHTML = friends.map(f => `
        <label class="picker-row" style="cursor:pointer">
          <input type="checkbox" value="${f.id}" class="new-group-friend-check" style="margin-right:2px" />
          <div class="picker-avatar">${f.avatar ? `<img src="${versionedMediaUrl(f.avatar)}" />` : identiconImg(f.id)}</div>
          <div class="picker-info">
            <div class="picker-name">${escapeHtml(f.display_name || f.username)}</div>
            <div class="picker-sub">@${escapeHtml(f.username)}</div>
          </div>
        </label>
      `).join('');
    }
    document.getElementById('new-group-modal').style.display = 'flex';
  }

  async function submitCreateGroup() {
    const name = document.getElementById('new-group-name').value.trim();
    const memberIds = Array.from(document.querySelectorAll('.new-group-friend-check:checked')).map(el => el.value);
    if (!name) return toast('Group name required');
    if (!memberIds.length) return toast('Select at least one friend');
    const data = await api('POST', '/groups', { name, member_ids: memberIds });
    if (!data?.group) return toast(data?.error || 'Failed to create group');
    document.getElementById('new-group-modal').style.display = 'none';
    if (!dms.find(d => d.id === data.group.id)) {
      dms = [{ id: data.group.id, is_dm: 1, is_group: 1, display_name: data.group.name, name: data.group.name, icon: data.group.icon, _avatar: data.group.icon || null, last_message: null, last_message_at: null }, ...dms];
      renderDMList();
      wsJoin(data.group.id);
    }
    openRoom(data.group.id);
    toast(`Group "${data.group.name}" created`);
  }

  // Called from the chat header's ch-info click — dispatches to the
  // right "info" surface depending on what's currently open: a group
  // chat's member list, or nothing for a channel/1:1 DM (which already
  // has its own profile popout elsewhere).
  function openRoomInfo(event) {
    if (currentRoom?.is_group) return openGroupInfoModal(currentRoom.id);
    if (currentRoom?.server_id) return; // channels: no per-channel info surface yet
    if (currentRoom?._otherId) return showUserProfile(event, currentRoom._otherId);
  }

  async function openGroupInfoModal(groupId) {
    const data = await api('GET', `/groups/${groupId}`);
    if (!data?.group) return toast('Group not found');
    const group = data.group;
    document.getElementById('group-info-title').textContent = group.name;
    const isCreator = group.created_by === currentUser.id;
    const memberIds = new Set(group.members.map(m => m.user_id));
    const addable = friends.filter(f => !memberIds.has(f.id));

    const memberRows = group.members.map(m => `
      <div class="picker-row">
        <div class="picker-avatar">${m.avatar ? `<img src="${versionedMediaUrl(m.avatar)}" />` : identiconImg(m.id)}</div>
        <div class="picker-info">
          <div class="picker-name">${escapeHtml(m.display_name || m.username)}${m.user_id === group.created_by ? ' <span class="picker-owner-tag">Creator</span>' : ''}</div>
          <div class="picker-sub">@${escapeHtml(m.username)}</div>
        </div>
        ${(isCreator && m.user_id !== group.created_by) ? `<button class="picker-action-btn" onclick="removeGroupMember('${groupId}','${m.user_id}')">Remove</button>` : ''}
      </div>
    `).join('');

    const addSection = addable.length ? `
      <div style="margin-top:14px">
        <label>Add friends</label>
        <div class="picker-list">
          ${addable.map(f => `
            <label class="picker-row" style="cursor:pointer">
              <input type="checkbox" value="${f.id}" class="group-add-friend-check" style="margin-right:2px" />
              <div class="picker-avatar">${f.avatar ? `<img src="${versionedMediaUrl(f.avatar)}" />` : identiconImg(f.id)}</div>
              <div class="picker-info"><div class="picker-name">${escapeHtml(f.display_name || f.username)}</div></div>
            </label>
          `).join('')}
        </div>
        <button class="btn-primary" style="margin-top:8px" onclick="submitAddGroupMembers('${groupId}')">Add Selected</button>
      </div>` : '';

    document.getElementById('group-info-body').innerHTML = `
      <div class="picker-sub" style="margin-bottom:8px">${group.member_count} member${group.member_count === 1 ? '' : 's'}</div>
      <div class="picker-list">${memberRows}</div>
      ${addSection}
    `;
    document.getElementById('group-leave-btn').onclick = () => confirmLeaveGroupById(groupId);
    document.getElementById('group-info-modal').style.display = 'flex';
  }

  async function submitAddGroupMembers(groupId) {
    const ids = Array.from(document.querySelectorAll('.group-add-friend-check:checked')).map(el => el.value);
    if (!ids.length) return toast('Select at least one friend');
    const data = await api('POST', `/groups/${groupId}/members`, { user_ids: ids });
    if (!data?.group) return toast(data?.error || 'Failed to add members');
    toast('Members added');
    openGroupInfoModal(groupId);
  }

  function removeGroupMember(groupId, userId) {
    if (!confirm('Remove this member from the group?')) return;
    api('DELETE', `/groups/${groupId}/members/${userId}`).then(data => {
      if (!data?.ok) return toast(data?.error || 'Failed to remove member');
      openGroupInfoModal(groupId);
    });
  }

  function confirmLeaveGroup() {
    if (currentRoom?.is_group) confirmLeaveGroupById(currentRoom.id);
  }

  function confirmLeaveGroupById(groupId) {
    if (!confirm('Leave this group?')) return;
    api('DELETE', `/groups/${groupId}/members/${currentUser.id}`).then(data => {
      if (!data?.ok) return toast(data?.error || 'Failed to leave group');
      document.getElementById('group-info-modal').style.display = 'none';
      dms = dms.filter(d => d.id !== groupId);
      renderDMList();
      if (currentRoom?.id === groupId) { currentRoom = null; document.getElementById('chat-view').style.display = 'none'; showDMView(); }
      toast('Left group');
    });
  }

  window.loadServers = loadServers;
  window.selectServer = selectServer;
  window.showDMView = showDMView;
  window.openChannel = openChannel;
  window.toggleMemberList = toggleMemberList;
  window.showAddServerModal = showAddServerModal;
  window.switchAddServerTab = switchAddServerTab;
  window.submitCreateServer = submitCreateServer;
  window.joinDiscoveredServer = joinDiscoveredServer;
  window.showDiscoverView = showDiscoverView;
  window.switchDiscoverCategory = switchDiscoverCategory;
  window.onDiscoverSearchInput = onDiscoverSearchInput;
  window.loadMoreDiscoverResults = loadMoreDiscoverResults;
  window.onJoinCodeInput = onJoinCodeInput;
  window.submitJoinServer = submitJoinServer;
  window.showCreateChannelModal = showCreateChannelModal;
  window.submitCreateChannel = submitCreateChannel;
  window.showServerSettingsModal = showServerSettingsModal;
  window.showNewGroupModal = showNewGroupModal;
  window.submitCreateGroup = submitCreateGroup;
  window.openRoomInfo = openRoomInfo;
  window.submitAddGroupMembers = submitAddGroupMembers;
  window.removeGroupMember = removeGroupMember;
  window.confirmLeaveGroup = confirmLeaveGroup;

  window.toggleSelectMode = toggleSelectMode;
  window.filterSidebar = filterSidebar;
  window.handleFileUpload = handleFileUpload;
  window.openImageLightbox = openImageLightbox;
  window.closeImageLightbox = closeImageLightbox;
  window.logout = logout;
  // Hooks for profileEditor.js (a separate classic script that cannot see
  // this function's closure). Everything here is the dashboard's own
  // existing rendering/sync logic — the editor reuses it, it does not copy it.
  window.NyxProfileHooks = {
    hashColor, applyAvatarDecoration, applyCardDecoration, applyProfileEffect,
    updateAvatarUI, refreshOwnDisplayNameEverywhere, renderDMList, updateUserPanelStatus,
    fillProfilePopout, renderProfileExtras, syncAvatarDecoration, cosmeticId,
    refreshBadges: () => { try { Badges.refresh(currentUser.id); } catch (_) {} },
    refreshOwnCards: () => {
      const pp = document.getElementById('profile-popout');
      if (pp && pp.style.display === 'block') fillProfilePopout(pp);
    },
  };
  window.destroyDashboardView = destroyDashboardView;
  window.navigateTo = navigateTo;
  window.openWalletFromProfile = openWalletFromProfile;
  window.toggleSidebar = toggleSidebar;
  // Exposed so settings.js — the /settings page's own separate "edit
  // profile" form, a different module entirely from this file's
  // edit-profile-modal — can also refresh already-rendered messages when
  // it's the one that changes your display name.
  window.refreshOwnDisplayNameEverywhere = refreshOwnDisplayNameEverywhere;
} // <--- Closes initDashboardView()