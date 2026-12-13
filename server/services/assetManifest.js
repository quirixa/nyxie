// server/services/assetManifest.js — what the service worker precaches.
//
// The build id is a hash of the CONTENT of every precached file, so it
// changes exactly when an asset changes. GET /sw.js embeds it in the worker,
// which makes the browser install a new worker (new bytes) on the next visit,
// and the worker caches the new files under a new cache name.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PRECACHE_EXT = new Set(['.html', '.css', '.js', '.json', '.png', '.ico', '.svg', '.webp']);
const SKIP = new Set(['sw.js']);

function walk(dir, base, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { walk(full, base, out); continue; }
    if (!PRECACHE_EXT.has(path.extname(entry.name).toLowerCase())) continue;
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (SKIP.has(rel)) continue;
    out.push(rel);
  }
}

function buildManifest(publicDir) {
  const files = [];
  walk(publicDir, publicDir, files);
  files.sort();
  const hash = crypto.createHash('sha256');
  for (const rel of files) {
    hash.update(rel); hash.update('\0');
    hash.update(fs.readFileSync(path.join(publicDir, rel)));
    hash.update('\0');
  }
  return { build: hash.digest('hex').slice(0, 16), urls: files.map(f => '/' + f) };
}

// Re-hashing on every request would be wasteful; re-check at most every
// couple of seconds, and only re-read when a file's size/mtime changed.
function createManifestProvider(publicDir, ttlMs = 2000) {
  let cached = null, at = 0, stamp = '';
  const statStamp = () => {
    const files = []; walk(publicDir, publicDir, files);
    return files.sort().map(f => { const s = fs.statSync(path.join(publicDir, f)); return f + s.size + ':' + s.mtimeMs; }).join('|');
  };
  return function get() {
    const now = Date.now();
    if (cached && now - at < ttlMs) return cached;
    const s = statStamp();
    if (!cached || s !== stamp) { cached = buildManifest(publicDir); stamp = s; }
    at = now;
    return cached;
  };
}

function renderServiceWorker(publicDir, manifest) {
  const tpl = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8');
  return tpl.replace('__BUILD__', manifest.build).replace('__PRECACHE__', JSON.stringify(manifest.urls));
}

module.exports = { buildManifest, createManifestProvider, renderServiceWorker };
