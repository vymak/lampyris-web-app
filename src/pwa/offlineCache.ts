/*
 * Offline reading (opt-in, Settings → "Offline čtení", default off): the last successful GET answers of the Firefly III
 * API, kept in this browser so the screens can be read without a connection.
 *
 * Security, because the answers are financial data:
 * - Only the answer bodies are kept, never a request header (the token travels in Authorization and is not part of
 *   anything stored here). The service worker never caches /proxy/*; this store is written by the app (http.ts).
 * - Every body is encrypted with AES-GCM under a non-extractable key that lives in the same database, like the token
 *   (src/data/settings.ts). Entry keys are an HMAC of server + path + query, so search texts and dates in URLs are
 *   not readable either.
 * - Stored only while offline reading is on, Hide amounts is off, the token is remembered on this device (a tab-only
 *   sign-in leaves nothing behind) and the page is a secure context (no WebCrypto otherwise). See canStore().
 * - Removed as a whole (database and keys) on sign-out, when offline reading is turned off, and when the stored
 *   connection is gone. Entries older than MAX_AGE_MS are ignored and pruned; at most MAX_ENTRIES are kept.
 */

export const OFFLINE_DB = 'lampyris-offline';
const RESPONSES = 'responses';
const KEYS = 'keys';
export const MAX_ENTRIES = 300;
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Bodies larger than this are not kept (an export or a huge page would crowd out everything else). */
export const MAX_BODY_CHARS = 2_000_000;

export interface OfflinePolicyInput {
  offlineReading: boolean;
  hideAmounts: boolean;
  connectionMode: string;
  remembered: boolean;
  secureContext: boolean;
}

/** Whether a fresh answer may be stored now. */
export function canStore(p: OfflinePolicyInput): boolean {
  return p.offlineReading && !p.hideAmounts && p.connectionMode === 'server' && p.remembered && p.secureContext;
}

/** Whether a stored answer may be shown (Hide amounts only stops storing; the screens hide the amounts anyway). */
export function canRead(p: OfflinePolicyInput): boolean {
  return p.offlineReading && p.connectionMode === 'server' && p.remembered && p.secureContext;
}

/** API paths whose answers are kept: JSON reads only, no downloads, exports or cron. */
export function isCacheablePath(path: string): boolean {
  const p = path.replace(/^\/+/, '').split('?')[0];
  if (!p) return false;
  if (/(^|\/)download$/.test(p)) return false;
  if (p.startsWith('data/export') || p.startsWith('cron')) return false;
  return true;
}

/** The text the entry key is derived from. */
export function entryName(server: string, pathAndQuery: string): string {
  return `${server.replace(/\/+$/, '')}\n${pathAndQuery.replace(/^\/+/, '')}`;
}

/** Keys of entries to delete: too old, then the oldest beyond [max]. */
export function entriesToPrune(entries: { key: string; at: number }[], now: number, max = MAX_ENTRIES, maxAge = MAX_AGE_MS): string[] {
  const fresh = entries.filter((e) => now - e.at <= maxAge);
  const old = entries.filter((e) => now - e.at > maxAge).map((e) => e.key);
  const excess = [...fresh].sort((a, b) => b.at - a.at).slice(max).map((e) => e.key);
  return [...old, ...excess];
}

// ------------------------------------------------------------------------------------------------- Storage

interface StoredEntry {
  key: string;
  at: number;
  iv: Uint8Array;
  data: ArrayBuffer;
}

interface Keys {
  aes: CryptoKey;
  hmac: CryptoKey;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(OFFLINE_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(RESPONSES)) db.createObjectStore(RESPONSES, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(KEYS)) db.createObjectStore(KEYS);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run<T>(db: IDBDatabase, store: string, mode: IDBTransactionMode, body: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = body(tx.objectStore(store));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function loadKeys(db: IDBDatabase): Promise<Keys> {
  const existing = await run<Keys | undefined>(db, KEYS, 'readonly', (s) => s.get('keys'));
  if (existing?.aes && existing.hmac) return existing;
  const fresh: Keys = {
    aes: await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    hmac: await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
  };
  // Check again inside the write: another write (or tab) may have created the keys meanwhile; theirs win.
  return new Promise((resolve, reject) => {
    const tx = db.transaction(KEYS, 'readwrite');
    const store = tx.objectStore(KEYS);
    let result = fresh;
    const get = store.get('keys');
    get.onsuccess = () => {
      const other = get.result as Keys | undefined;
      if (other?.aes && other.hmac) result = other;
      else store.put(fresh, 'keys');
    };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function entryKey(keys: Keys, name: string): Promise<string> {
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', keys.hmac, new TextEncoder().encode(name)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
}

let writes = 0;

/** Stores one answer (encrypted). Errors are swallowed: offline reading is best effort. */
export async function storeOffline(server: string, pathAndQuery: string, body: string, now = Date.now()): Promise<void> {
  if (body.length > MAX_BODY_CHARS || !isCacheablePath(pathAndQuery)) return;
  try {
    const db = await openDb();
    try {
      const keys = await loadKeys(db);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, keys.aes, new TextEncoder().encode(body));
      const entry: StoredEntry = { key: await entryKey(keys, entryName(server, pathAndQuery)), at: now, iv, data };
      await run(db, RESPONSES, 'readwrite', (s) => s.put(entry));
      if (++writes % 25 === 1) await prune(db, now);
    } finally {
      db.close();
    }
  } catch {
    // quota, private mode, blocked storage: nothing is kept
  }
}

async function prune(db: IDBDatabase, now: number): Promise<void> {
  const all = (await run<StoredEntry[]>(db, RESPONSES, 'readonly', (s) => s.getAll())) ?? [];
  const remove = entriesToPrune(all.map((e) => ({ key: e.key, at: e.at })), now);
  if (remove.length) await run(db, RESPONSES, 'readwrite', (s) => { for (const k of remove) s.delete(k); });
}

/** The stored answer and when it was stored, or null. */
export async function readOffline(server: string, pathAndQuery: string, now = Date.now()): Promise<{ body: string; at: number } | null> {
  if (typeof indexedDB === 'undefined' || !isCacheablePath(pathAndQuery)) return null;
  try {
    const db = await openDb();
    try {
      const keys = await run<Keys | undefined>(db, KEYS, 'readonly', (s) => s.get('keys'));
      if (!keys?.aes || !keys.hmac) return null;
      const key = await entryKey(keys, entryName(server, pathAndQuery));
      const found = await run<StoredEntry | undefined>(db, RESPONSES, 'readonly', (s) => s.get(key));
      if (!found || now - found.at > MAX_AGE_MS) return null;
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: found.iv as Uint8Array<ArrayBuffer> }, keys.aes, found.data);
      return { body: new TextDecoder().decode(plain), at: found.at };
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** Deletes every stored answer and the keys. */
export async function clearOfflineCache(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(OFFLINE_DB);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    // Another tab still has it open: it is deleted as soon as that tab closes it.
    req.onblocked = () => resolve();
  });
}
