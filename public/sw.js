/*
 * Lampyris service worker (plain JS, no library). Registered by src/pwa/serviceWorker.ts only in a secure context
 * (HTTPS or localhost) and in the production build; over plain http on a LAN address the app works without it.
 *
 * - App shell: the built files are precached per version (the list and the version are written into this file by
 *   the build, see swPrecache() in vite.config.ts) and served cache-first; /assets/* fetched later are cached as they
 *   come (their names carry a content hash). index.html is network-first with the cached copy as the offline
 *   fallback, so a new deploy is picked up on the next start and the app still starts offline.
 * - Never cached: the Firefly III proxy (/proxy/*), the e-mail sync (/imap/*), /config.json and anything that is not
 *   a GET of this origin. These requests are not intercepted at all, so they go to the network as without a worker.
 *   (Opt-in offline reading of API answers is done by the app itself, encrypted: src/pwa/offlineCache.ts.)
 * - Web Share Target: POST /share-target (manifest "share_target") stores the shared files, and the shared
 *   title/text/URL as one more item, into IndexedDB "lampyris-share" / "files" with the schema of
 *   src/pwa/sharedInbox.ts, then redirects to /receipts?shared=1 where the receipts screen takes them.
 * - Updates: a new version installs and waits; the app shows "A new version is available" and on "Reload" sends
 *   { type: 'SKIP_WAITING' }. Activation removes the caches of older versions.
 */

const VERSION = '__LAMPYRIS_SW_VERSION__';
// Filled in by the build: every file of dist/assets (JS, CSS, woff2).
const PRECACHE = /*__LAMPYRIS_PRECACHE__*/ [];
const CACHE_PREFIX = 'lampyris-shell-';
const CACHE = CACHE_PREFIX + VERSION;
const INDEX = '/index.html';
const SHELL = [INDEX, '/manifest.webmanifest', '/manifest.cs.webmanifest', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png'];

// Keep in step with src/pwa/sharedInbox.ts.
const SHARE_DB = 'lampyris-share';
const SHARE_STORE = 'files';
const SHARE_REDIRECT = '/receipts?shared=1';
const SHARE_MAX_FILES = 20;
// The receipts screen and Firefly III attachments take at most 20 MB per file.
const SHARE_MAX_FILE_BYTES = 20 * 1024 * 1024;

/** Paths that always go to the network and are never stored. */
const NETWORK_ONLY = [/^\/proxy\//, /^\/imap\//, /^\/config\.json$/, /^\/healthz$/, /^\/sw\.js$/];

/**
 * What the worker does with a request: 'share' (the share target), 'navigate' (network-first page), 'asset'
 * (cache-first, cached when fetched), 'shell' (network-first static file of the shell) or 'pass' (not intercepted:
 * the network as without a worker).
 */
function requestRule(url, method, mode, origin) {
  if (url.origin !== origin) return 'pass';
  const path = url.pathname;
  if (path === '/share-target') return method === 'POST' ? 'share' : 'pass';
  if (method !== 'GET') return 'pass';
  if (NETWORK_ONLY.some((re) => re.test(path))) return 'pass';
  if (path.startsWith('/assets/')) return 'asset';
  if (SHELL.includes(path)) return 'shell';
  if (mode === 'navigate') return 'navigate';
  return 'pass';
}

function acceptedType(type, name) {
  const t = (type || '').toLowerCase();
  if (t.startsWith('image/') || t === 'application/pdf') return true;
  // Some apps share without a type: judge by the name.
  return !t && /\.(pdf|jpe?g|png|webp|heic|heif|gif)$/i.test(name || '');
}

/** "31.2 MB" / "31,2 MB". */
function formatMegabytes(bytes, czech) {
  const text = (Math.round((bytes / (1024 * 1024)) * 10) / 10).toFixed(1);
  return `${czech ? text.replace('.', ',') : text} MB`;
}

/**
 * The note about shared files that were not kept (too large, or beyond the number of files), in the browser's
 * language (the app's own language choice is not readable here; the app follows the browser unless changed).
 */
function skippedNote(skipped, lang) {
  const czech = /^cs\b/i.test(lang || '');
  const limit = formatMegabytes(SHARE_MAX_FILE_BYTES, czech).replace(/[,.]0 MB$/, ' MB');
  return skipped
    .map((s) => {
      if (s.reason === 'size') {
        return czech
          ? `Soubor „${s.name}“ (${formatMegabytes(s.size, true)}) se nepřevzal: největší povolená velikost je ${limit}.`
          : `The file “${s.name}” (${formatMegabytes(s.size, false)}) was not taken: the largest allowed size is ${limit}.`;
      }
      return czech
        ? `Soubor „${s.name}“ se nepřevzal: najednou jde sdílet nejvýš ${SHARE_MAX_FILES} souborů.`
        : `The file “${s.name}” was not taken: at most ${SHARE_MAX_FILES} files can be shared at once.`;
    })
    .join('\n');
}

/**
 * The items to store for a shared form (multipart: title, text, url, files): one per accepted file, one with the
 * shared text (title, text and URL, each once) when there is any, and a note item (name "skipped.txt", the reasons
 * as its text) when files were left out because they were larger than SHARE_MAX_FILE_BYTES or beyond
 * SHARE_MAX_FILES. Files of other types are left out silently (the manifest accepts only images and PDFs). Values
 * follow src/pwa/sharedInbox.ts.
 */
function shareItemsFromForm(form, now, lang) {
  const items = [];
  const skipped = [];
  let files = 0;
  for (const entry of form.getAll('files')) {
    if (typeof entry === 'string' || !entry || entry.size === 0) continue;
    const name = entry.name || 'shared';
    if (!acceptedType(entry.type, name)) continue;
    if (entry.size > SHARE_MAX_FILE_BYTES) {
      skipped.push({ name, size: entry.size, reason: 'size' });
      continue;
    }
    if (files >= SHARE_MAX_FILES) {
      skipped.push({ name, size: entry.size, reason: 'count' });
      continue;
    }
    files++;
    items.push({ name, type: entry.type || (/\.pdf$/i.test(name) ? 'application/pdf' : 'application/octet-stream'), blob: entry, at: now });
  }
  const parts = [];
  for (const key of ['title', 'text', 'url']) {
    const value = form.get(key);
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed && !parts.includes(trimmed)) parts.push(trimmed);
  }
  if (parts.length) {
    const text = parts.join('\n');
    items.push({ name: 'shared.txt', type: 'text/plain', blob: new Blob([text], { type: 'text/plain' }), at: now, text });
  }
  if (skipped.length) {
    const note = skippedNote(skipped, lang);
    items.push({ name: 'skipped.txt', type: 'text/plain', blob: new Blob([note], { type: 'text/plain' }), at: now, text: note });
  }
  return items;
}

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(SHARE_STORE)) req.result.createObjectStore(SHARE_STORE, { autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function putSharedItems(items) {
  if (!items.length) return;
  const db = await openShareDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, 'readwrite');
      for (const item of items) tx.objectStore(SHARE_STORE).add(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function handleShare(request) {
  try {
    const form = await request.formData();
    await putSharedItems(shareItemsFromForm(form, Date.now(), self.navigator && self.navigator.language));
  } catch (e) {
    // Unreadable form or storage full: the receipts screen opens anyway (with nothing waiting).
    console.warn('Lampyris: shared files not stored', e);
  }
  return Response.redirect(new URL(SHARE_REDIRECT, self.location.origin).href, 303);
}

async function networkFirst(request, cacheKey) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    const type = response.headers.get('Content-Type') || '';
    if (response.ok && (cacheKey !== INDEX || type.includes('text/html'))) await cache.put(cacheKey, response.clone());
    return response;
  } catch (e) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
    if (cacheKey === INDEX) {
      return new Response('<!doctype html><meta charset="utf-8"><title>Lampyris</title><p>Offline.</p>', {
        status: 503,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    throw e;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll([...SHELL, ...PRECACHE].map((url) => new Request(url, { cache: 'reload' })));
      // The first worker takes over at once; a later version waits until the app asks (see the message handler).
      if (!self.registration.active) await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith(CACHE_PREFIX) && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') void self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  switch (requestRule(url, request.method, request.mode, self.location.origin)) {
    case 'share':
      event.respondWith(handleShare(request));
      return;
    case 'navigate':
      event.respondWith(networkFirst(request, INDEX));
      return;
    case 'shell':
      event.respondWith(networkFirst(request, url.pathname));
      return;
    case 'asset':
      event.respondWith(cacheFirst(request));
      return;
    default:
      // Not intercepted: the browser goes to the network itself.
      return;
  }
});
