/*
 * Persistence of the AI settings (Android: AiKeyStorage.kt). Like the Firefly III token (src/data/settings.ts), the
 * Google AI Studio key is encrypted with an AES-GCM key that the browser keeps NON-EXTRACTABLE in IndexedDB (the web
 * counterpart of the Android Keystore); only the ciphertext is stored, together with the model and the consents, in
 * localStorage under "lampyris.ai". The AES key has its own id ("ai") in the shared "lampyris" database, so signing
 * out of Firefly III (which deletes the "credentials" key) keeps the AI setup, as on Android.
 */
import { canEncrypt, unwrapPlain, wrapPlain } from '@/data/secretBox';

/** What the repository persists. encryptedKey is the cipher's output, never the plain key. */
export interface StoredAiSettings {
  encryptedKey: string | null;
  modelId: string | null;
  modelDisplayName: string | null;
  consentGiven: boolean;
  textEntryConsentGiven: boolean;
  chatConsentGiven: boolean;
  mailConsentGiven: boolean;
  importConsentGiven: boolean;
}

export const EMPTY_STORED_AI_SETTINGS: StoredAiSettings = {
  encryptedKey: null,
  modelId: null,
  modelDisplayName: null,
  consentGiven: false,
  textEntryConsentGiven: false,
  chatConsentGiven: false,
  mailConsentGiven: false,
  importConsentGiven: false,
};

/** Synchronous settings store (localStorage in the app, in memory in tests). */
export interface AiSettingsStore {
  read(): StoredAiSettings;
  /** Replaces the stored settings with [transform] applied to the current ones; throws when it cannot store them. */
  update(transform: (current: StoredAiSettings) => StoredAiSettings): void;
  /** Changes made elsewhere (another tab); returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

/** Encryption of the API key at rest. */
export interface AiKeyCipher {
  encrypt(plain: string): Promise<string>;
  /** The plain key, or null when [stored] cannot be decrypted (key lost, corrupted data). */
  decrypt(stored: string): Promise<string | null>;
  /** Forgets the encryption key, so old ciphertexts become useless. */
  deleteKey(): Promise<void>;
}

const STORAGE_KEY = 'lampyris.ai';

function sanitize(value: unknown): StoredAiSettings {
  if (typeof value !== 'object' || value === null) return EMPTY_STORED_AI_SETTINGS;
  const v = value as Record<string, unknown>;
  const text = (x: unknown) => (typeof x === 'string' && x !== '' ? x : null);
  return {
    encryptedKey: text(v.encryptedKey),
    modelId: text(v.modelId),
    modelDisplayName: text(v.modelDisplayName),
    consentGiven: v.consentGiven === true,
    textEntryConsentGiven: v.textEntryConsentGiven === true,
    chatConsentGiven: v.chatConsentGiven === true,
    mailConsentGiven: v.mailConsentGiven === true,
    importConsentGiven: v.importConsentGiven === true,
  };
}

/** The settings in localStorage (or another Storage); a "storage" event from another tab notifies the listeners. */
export class LocalStorageAiSettingsStore implements AiSettingsStore {
  private cachedRaw: string | null | undefined;
  private cached: StoredAiSettings = EMPTY_STORED_AI_SETTINGS;

  constructor(private readonly storage: Storage = localStorage, private readonly key = STORAGE_KEY) {}

  read(): StoredAiSettings {
    let raw: string | null;
    try {
      raw = this.storage.getItem(this.key);
    } catch {
      raw = null;
    }
    if (raw !== this.cachedRaw) {
      this.cachedRaw = raw;
      try {
        this.cached = raw ? sanitize(JSON.parse(raw)) : EMPTY_STORED_AI_SETTINGS;
      } catch {
        this.cached = EMPTY_STORED_AI_SETTINGS;
      }
    }
    return this.cached;
  }

  update(transform: (current: StoredAiSettings) => StoredAiSettings): void {
    const next = sanitize(transform(this.read()));
    const empty = JSON.stringify(next) === JSON.stringify(EMPTY_STORED_AI_SETTINGS);
    if (empty) this.storage.removeItem(this.key);
    else this.storage.setItem(this.key, JSON.stringify(next));
  }

  subscribe(listener: () => void): () => void {
    if (typeof window === 'undefined') return () => {};
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === this.key) listener();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }
}

/** Where the AES key lives. */
export interface CryptoKeyVault {
  get(): Promise<CryptoKey | null>;
  put(key: CryptoKey): Promise<void>;
  delete(): Promise<void>;
}

const DB_NAME = 'lampyris';
const STORE = 'keys';
const KEY_ID = 'ai';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

/** An AES key in IndexedDB "lampyris" / "keys" under [id] ("ai"; the Firefly token's key is "credentials"). */
export function keyVault(id: string): CryptoKeyVault {
  return {
    async get() {
      return (await idb<CryptoKey | undefined>('readonly', (s) => s.get(id))) ?? null;
    },
    async put(key) {
      await idb('readwrite', (s) => s.put(key, id));
    },
    async delete() {
      await idb('readwrite', (s) => s.delete(id));
    },
  };
}

/** The AI key's vault (id "ai"). */
export const indexedDbVault: CryptoKeyVault = keyVault(KEY_ID);

const toB64 = (bytes: Uint8Array) => {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
};
const fromB64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** AES-GCM 256 with a non-extractable key from [vault]; the output is JSON {iv, data} in Base64. */
export class WebCryptoAiKeyCipher implements AiKeyCipher {
  private pendingKey: Promise<CryptoKey> | null = null;

  constructor(private readonly vault: CryptoKeyVault = indexedDbVault) {}

  private async key(create: true): Promise<CryptoKey>;
  private async key(create: false): Promise<CryptoKey | null>;
  private async key(create: boolean): Promise<CryptoKey | null> {
    const existing = await this.vault.get();
    if (existing || !create) return existing;
    // One key per tab even when two saves race.
    this.pendingKey ??= (async () => {
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await this.vault.put(key);
      return key;
    })().finally(() => {
      this.pendingKey = null;
    });
    return this.pendingKey;
  }

  async encrypt(plain: string): Promise<string> {
    // No WebCrypto without HTTPS (plain http on a LAN address): stored unencrypted; the key sheet says so.
    if (!canEncrypt()) return wrapPlain(plain);
    const key = await this.key(true);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain)));
    return JSON.stringify({ iv: toB64(iv), data: toB64(cipher) });
  }

  async decrypt(stored: string): Promise<string | null> {
    const unencrypted = unwrapPlain(stored);
    if (unencrypted !== null) return unencrypted;
    if (!canEncrypt()) return null;
    try {
      const key = await this.key(false);
      if (!key) return null;
      const { iv, data } = JSON.parse(stored) as { iv: string; data: string };
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(data));
      return new TextDecoder().decode(plain);
    } catch {
      return null;
    }
  }

  async deleteKey(): Promise<void> {
    await this.vault.delete();
  }
}
