/*
 * App settings (Android: SettingsRepository + DataStore). Plain preferences live in localStorage. The Personal Access
 * Token and the extra headers are encrypted with an AES-GCM key that the browser keeps non-extractable in IndexedDB
 * (the web counterpart of the Android Keystore): the stored ciphertext alone is useless. With "Remember on this
 * device" off, the ciphertext lives in sessionStorage and is gone when the tab closes.
 */
import { useSyncExternalStore } from 'react';
import { canEncrypt, unwrapPlain, wrapPlain } from './secretBox';
import { removeImapSetup } from './imapSettings';
import { clearOfflineCache } from '@/pwa/offlineCache';
import { clearSharedInbox } from '@/pwa/sharedInbox';

export type ThemeMode = 'system' | 'light' | 'dark';
/** The accent colour (web only): Lampyris = the Android colours; the others tint the theme with one hue (theme.css). */
export type AccentColor = 'lampyris' | 'rose' | 'orange' | 'yellow' | 'green' | 'blue' | 'violet';
export const ACCENT_COLORS: AccentColor[] = ['lampyris', 'rose', 'orange', 'yellow', 'green', 'blue', 'violet'];
export type ConnectionMode = 'none' | 'server' | 'demo';

export interface AppSettings {
  connectionMode: ConnectionMode;
  /** Normalized base URL, e.g. "https://firefly.example.com" (no trailing slash, no /api/v1). */
  serverUrl: string | null;
  /** Lampyris is dark first. */
  themeMode: ThemeMode;
  /** Accent colour (web only); missing in settings saved before it = lampyris. */
  accentColor?: AccentColor;
  /** Asset account preselected as the source of a new withdrawal. */
  defaultAccountId: string | null;
  /** Hide amounts until shown (privacy in public). */
  hideAmounts: boolean;
  /** The spending pace card leaves out payments linked to a subscription. */
  paceExcludesSubscriptions: boolean;
  /** Keep the last read API answers (encrypted) for reading offline; web only, off by default (src/pwa/offlineCache.ts). */
  offlineReading: boolean;
  /** Monthly income the budget planning counts with, as the user typed it ("54000.5"); none = the average (web only). */
  plannedIncome?: string | null;
}

export interface HttpHeader {
  name: string;
  value: string;
}

export interface Credentials {
  baseUrl: string;
  token: string;
  headers: HttpHeader[];
}

const DEFAULTS: AppSettings = {
  connectionMode: 'none',
  serverUrl: null,
  themeMode: 'dark',
  defaultAccountId: null,
  hideAmounts: false,
  paceExcludesSubscriptions: false,
  offlineReading: false,
};

const SETTINGS_KEY = 'lampyris.settings';
const SECRET_KEY = 'lampyris.secret';

function load(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

let current: AppSettings = typeof window === 'undefined' ? DEFAULTS : load();
const listeners = new Set<() => void>();

function save(next: AppSettings): void {
  current = next;
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // storage full or blocked: keep in memory
  }
  for (const l of [...listeners]) l();
}

export function getSettings(): AppSettings {
  return current;
}

export function updateSettings(patch: Partial<AppSettings>): void {
  save({ ...current, ...patch });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The settings as React state. */
export function useSettings(): AppSettings {
  return useSyncExternalStore(subscribe, getSettings, getSettings);
}

// ---- Encrypted credentials ----

const DB_NAME = 'lampyris';
const STORE = 'keys';
const KEY_ID = 'credentials';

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

async function cryptoKey(create: boolean): Promise<CryptoKey | null> {
  const existing = await idb<CryptoKey | undefined>('readonly', (s) => s.get(KEY_ID));
  if (existing || !create) return existing ?? null;
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await idb('readwrite', (s) => s.put(key, KEY_ID));
  return key;
}

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

let cachedCredentials: Credentials | null | undefined;

/** Saves a server connection and switches to SERVER mode. */
export async function saveCredentials(credentials: Credentials, remember: boolean): Promise<void> {
  const secret = JSON.stringify({ token: credentials.token, headers: credentials.headers });
  let payload: string;
  if (canEncrypt()) {
    const key = await cryptoKey(true);
    if (!key) throw new Error('no key');
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(secret)));
    payload = JSON.stringify({ iv: toB64(iv), data: toB64(cipher) });
  } else {
    // No WebCrypto without HTTPS (plain http on a LAN address): stored unencrypted; onboarding says so.
    payload = wrapPlain(secret);
  }
  localStorage.removeItem(SECRET_KEY);
  sessionStorage.removeItem(SECRET_KEY);
  (remember ? localStorage : sessionStorage).setItem(SECRET_KEY, payload);
  cachedCredentials = credentials;
  updateSettings({ connectionMode: 'server', serverUrl: credentials.baseUrl });
}

/** The stored connection, or null (not connected, or the tab-only token is gone). */
export async function loadCredentials(): Promise<Credentials | null> {
  if (cachedCredentials !== undefined) return cachedCredentials;
  const settings = getSettings();
  const payload = localStorage.getItem(SECRET_KEY) ?? sessionStorage.getItem(SECRET_KEY);
  if (settings.connectionMode !== 'server' || !settings.serverUrl || !payload) {
    cachedCredentials = null;
    return null;
  }
  try {
    let text = unwrapPlain(payload);
    if (text === null) {
      if (!canEncrypt()) throw new Error('no WebCrypto');
      const key = await cryptoKey(false);
      if (!key) throw new Error('no key');
      const { iv, data } = JSON.parse(payload);
      text = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(data)));
    }
    const { token, headers } = JSON.parse(text);
    cachedCredentials = { baseUrl: settings.serverUrl, token, headers: headers ?? [] };
  } catch {
    cachedCredentials = null;
  }
  return cachedCredentials;
}

/** Whether the token is kept on this device (localStorage) rather than only for this tab. */
export function isRemembered(): boolean {
  try {
    return localStorage.getItem(SECRET_KEY) !== null;
  } catch {
    return false;
  }
}

/** Replaces the custom headers of the stored connection, keeping the token and the remember choice. */
export async function updateHeaders(headers: HttpHeader[]): Promise<void> {
  const credentials = await loadCredentials();
  if (!credentials) throw new Error('not connected');
  await saveCredentials({ ...credentials, headers }, isRemembered());
}

/** Switches to the offline demo data. */
export function enableDemo(): void {
  cachedCredentials = null;
  updateSettings({ connectionMode: 'demo', serverUrl: null });
}

/**
 * Forgets the server and the token (and the key), the e-mail statement mailbox and the answers kept for offline
 * reading (which is turned off again: it is opted into per connection), and returns to onboarding. Other preferences
 * stay.
 */
export async function signOut(options: { otherTabs?: boolean } = {}): Promise<void> {
  cachedCredentials = null;
  localStorage.removeItem(SECRET_KEY);
  sessionStorage.removeItem(SECRET_KEY);
  try {
    await idb('readwrite', (s) => s.delete(KEY_ID));
  } catch {
    // nothing stored
  }
  await removeImapSetup();
  await clearOfflineCache();
  await clearSharedInbox().catch(() => undefined);
  updateSettings(SIGNED_OUT);
  if (options.otherTabs !== false) signOutChannel?.postMessage('sign-out');
}

const SIGNED_OUT = { connectionMode: 'none', serverUrl: null, defaultAccountId: null, offlineReading: false, plannedIncome: null } as const;

/**
 * Sign-out reaches every open tab and window of the app: each holds the token in memory (and, signed in for the tab
 * only, in its own sessionStorage) and would keep working until it is reloaded. Only a sign-out the user asked for is
 * announced ([signOut] with otherTabs: false is the tab that found its tab-only token gone, which says nothing about
 * the other tabs).
 */
const signOutChannel = typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('lampyris-sign-out') : null;
if (signOutChannel) signOutChannel.onmessage = () => forgetConnectionHere();

/** What a tab does when another one signed out: forgets the connection without touching the shared storage again. */
export function forgetConnectionHere(): void {
  cachedCredentials = null;
  try {
    sessionStorage.removeItem(SECRET_KEY);
  } catch {
    // blocked storage: nothing was kept there
  }
  current = { ...load(), ...SIGNED_OUT };
  for (const l of [...listeners]) l();
}

/** Normalizes a typed address: adds https://, drops a trailing slash and /api/v1. Null when not a valid URL. */
export function normalizeServerUrl(input: string): string | null {
  let text = input.trim();
  if (!text) return null;
  if (!/^https?:\/\//i.test(text)) text = `https://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  let path = url.pathname.replace(/\/+$/, '');
  if (path.endsWith('/api/v1')) path = path.slice(0, -'/api/v1'.length);
  return `${url.protocol}//${url.host}${path}`;
}
