/*
 * Files shared to the installed app (Web Share Target, "Sdílet do Lampyris") wait here until the receipts screen takes
 * them. The service worker (public/sw.js) writes them with the same schema, so keep both in step:
 *
 *   IndexedDB database "lampyris-share", version 1, object store "files" (autoIncrement keys), values
 *   { name: string, type: string, blob: Blob, at: number (epoch ms), text?: string (shared text or URL) }
 *
 * Shared files are dropped after a day, so nothing lingers when the user never opens the app.
 */

export const SHARE_DB = 'lampyris-share';
export const SHARE_STORE = 'files';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface SharedItem {
  name: string;
  type: string;
  blob: Blob;
  at: number;
  text?: string;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(SHARE_STORE)) req.result.createObjectStore(SHARE_STORE, { autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Adds shared items (used by tests and as the reference for the service worker). */
export async function putSharedItems(items: SharedItem[]): Promise<void> {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, 'readwrite');
      for (const item of items) tx.objectStore(SHARE_STORE).add(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Takes (reads and deletes) every waiting item, oldest first; items older than a day are dropped. */
export async function takeSharedItems(now = Date.now()): Promise<SharedItem[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await open();
  try {
    return await new Promise<SharedItem[]>((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, 'readwrite');
      const store = tx.objectStore(SHARE_STORE);
      const all = store.getAll();
      all.onsuccess = () => {
        store.clear();
      };
      tx.oncomplete = () => resolve(((all.result as SharedItem[]) ?? []).filter((i) => now - i.at <= MAX_AGE_MS));
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Drops everything that waits: on sign-out, so a receipt shared by one user is not offered to the next. */
export async function clearSharedInbox(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(SHARE_DB);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

/** Whether something waits (without taking it). */
export async function hasSharedItems(): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false;
  const db = await open();
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const req = db.transaction(SHARE_STORE, 'readonly').objectStore(SHARE_STORE).count();
      req.onsuccess = () => resolve(req.result > 0);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}
