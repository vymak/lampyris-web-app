/*
 * The mailbox of the e-mail statement sync (web only): the IMAP server, the user, the options and the rules per bank,
 * in localStorage under "lampyris.imap". The mailbox password and the ZIP passwords are encrypted together with an
 * AES-GCM key the browser keeps NON-EXTRACTABLE in IndexedDB (id "imap", like the Firefly III token and the AI key);
 * only the ciphertext is stored. The web server never stores them: the app sends them with each sync request.
 *
 * A mail server without custom keywords cannot carry the "$LampyrisImported" mark: the app then keeps the processed
 * messages' ids here ("lampyris.imap.processed", per mailbox) and sends them with every scan.
 *
 * Signing out of Firefly III (or leaving the demo) removes all of it (signOut in settings.ts).
 */
import { useSyncExternalStore } from 'react';
import { WebCryptoAiKeyCipher, keyVault } from '@/data/ai/aiKeyStorage';

export type ImapPreset = 'gmail' | 'seznam' | 'icloud' | 'outlook' | 'custom';
export type ImapSecurity = 'tls' | 'starttls';

export interface ImapPresetInfo {
  host: string;
  port: number;
  security: ImapSecurity;
  /** Outlook / Microsoft 365 need OAuth, which the app does not offer yet. */
  supported: boolean;
}

export const IMAP_PRESETS: Record<ImapPreset, ImapPresetInfo> = {
  gmail: { host: 'imap.gmail.com', port: 993, security: 'tls', supported: true },
  seznam: { host: 'imap.seznam.cz', port: 993, security: 'tls', supported: true },
  icloud: { host: 'imap.mail.me.com', port: 993, security: 'tls', supported: true },
  outlook: { host: 'outlook.office365.com', port: 993, security: 'tls', supported: false },
  custom: { host: '', port: 993, security: 'tls', supported: true },
};

export const PRESET_ORDER: ImapPreset[] = ['gmail', 'seznam', 'icloud', 'outlook', 'custom'];

/** Attachment types the import reads (PDF statements are not supported). ZIP archives are always unpacked. */
export const OFFERED_EXTENSIONS = ['gpc', 'xml', 'csv', 'txt'] as const;
export const DEFAULT_EXTENSIONS = ['gpc', 'xml', 'csv'];
export const DEFAULT_MOVE_FOLDER = 'Lampyris/Importováno';
export const DEFAULT_SINCE_DAYS = 90;

export interface ImapMailbox {
  preset: ImapPreset;
  host: string;
  port: number;
  security: ImapSecurity;
  user: string;
  /** Also mark processed messages as read. */
  markSeen: boolean;
  /** Also move processed messages into this folder; null = leave them where they are. */
  moveTo: string | null;
  /** Look at messages of the last N days. */
  sinceDays: number;
}

/** Who reads card payments from the text of the e-mails: nobody, the parser for ČSOB, or the AI (any other bank). */
export type CardPayments = 'off' | 'csob' | 'ai';

export interface ImapRule {
  id: string;
  /** Sender pattern: "*@csob.cz", "vypisy@csob.cz" or a domain "csob.cz". */
  from: string;
  /** Optional text the subject must contain. */
  subject: string;
  folder: string;
  extensions: string[];
  cardPayments: CardPayments;
  /** A password for ZIP attachments is stored (encrypted) for this rule. */
  hasZipPassword: boolean;
}

export interface ImapSetup {
  mailbox: ImapMailbox | null;
  rules: ImapRule[];
  /** Whether the server keeps custom keywords (null = not known yet). */
  keywords: boolean | null;
  /** Folders seen at the last connection test (for the rule editor). */
  folders: string[];
}

interface Stored extends ImapSetup {
  secret: string | null;
}

export interface ImapSecrets {
  password: string;
  zipPasswords: Record<string, string>;
}

const KEY = 'lampyris.imap';
const PROCESSED_KEY = 'lampyris.imap.processed';
const MAX_PROCESSED = 2000;
const EMPTY: Stored = { mailbox: null, rules: [], keywords: null, folders: [], secret: null };

const cipher = new WebCryptoAiKeyCipher(keyVault('imap'));

function sanitizeRule(value: unknown): ImapRule | null {
  if (typeof value !== 'object' || value === null) return null;
  const r = value as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.from !== 'string') return null;
  return {
    id: r.id,
    from: r.from,
    subject: typeof r.subject === 'string' ? r.subject : '',
    folder: typeof r.folder === 'string' && r.folder.trim() ? r.folder : 'INBOX',
    extensions: Array.isArray(r.extensions) ? r.extensions.filter((x): x is string => typeof x === 'string') : [...DEFAULT_EXTENSIONS],
    cardPayments: r.cardPayments === 'csob' || r.cardPayments === 'ai' ? r.cardPayments : 'off',
    hasZipPassword: r.hasZipPassword === true,
  };
}

function sanitize(value: unknown): Stored {
  if (typeof value !== 'object' || value === null) return EMPTY;
  const v = value as Record<string, unknown>;
  const m = v.mailbox as Record<string, unknown> | null | undefined;
  const mailbox: ImapMailbox | null =
    m && typeof m.host === 'string' && typeof m.user === 'string' && typeof m.port === 'number'
      ? {
          preset: (typeof m.preset === 'string' && m.preset in IMAP_PRESETS ? m.preset : 'custom') as ImapPreset,
          host: m.host,
          port: m.port,
          security: m.security === 'starttls' ? 'starttls' : 'tls',
          user: m.user,
          markSeen: m.markSeen === true,
          moveTo: typeof m.moveTo === 'string' && m.moveTo.trim() ? m.moveTo : null,
          sinceDays: typeof m.sinceDays === 'number' && m.sinceDays > 0 ? m.sinceDays : DEFAULT_SINCE_DAYS,
        }
      : null;
  return {
    mailbox,
    rules: Array.isArray(v.rules) ? v.rules.map(sanitizeRule).filter((r): r is ImapRule => r !== null) : [],
    keywords: typeof v.keywords === 'boolean' ? v.keywords : null,
    folders: Array.isArray(v.folders) ? v.folders.filter((x): x is string => typeof x === 'string') : [],
    secret: typeof v.secret === 'string' ? v.secret : null,
  };
}

let cachedRaw: string | null | undefined;
let cached: Stored = EMPTY;
let cachedSetup: ImapSetup = { mailbox: null, rules: [], keywords: null, folders: [] };
const listeners = new Set<() => void>();

function read(): Stored {
  let raw: string | null = null;
  try {
    raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY);
  } catch {
    raw = null;
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    try {
      cached = raw ? sanitize(JSON.parse(raw)) : EMPTY;
    } catch {
      cached = EMPTY;
    }
    const { secret: _secret, ...setup } = cached;
    cachedSetup = setup;
  }
  return cached;
}

function write(next: Stored): void {
  if (!next.mailbox && next.rules.length === 0 && !next.secret) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, JSON.stringify(next));
  for (const l of [...listeners]) l();
}

export function getImapSetup(): ImapSetup {
  read();
  return cachedSetup;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === KEY) listener();
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

/** The mailbox setup as React state (without the secrets). */
export function useImapSetup(): ImapSetup {
  return useSyncExternalStore(subscribe, getImapSetup, getImapSetup);
}

/** The decrypted secrets, or null when none are stored or they cannot be decrypted (key lost). */
export async function loadImapSecrets(): Promise<ImapSecrets | null> {
  const secret = read().secret;
  if (!secret) return null;
  const plain = await cipher.decrypt(secret);
  if (plain === null) return null;
  try {
    const parsed = JSON.parse(plain) as Partial<ImapSecrets>;
    return { password: typeof parsed.password === 'string' ? parsed.password : '', zipPasswords: { ...(parsed.zipPasswords ?? {}) } };
  } catch {
    return null;
  }
}

async function storeSecrets(secrets: ImapSecrets): Promise<string> {
  return cipher.encrypt(JSON.stringify(secrets));
}

/** Whether [a] and [b] are the same mailbox: a stored password belongs to its server and user only. */
export const sameMailbox = (a: Pick<ImapMailbox, 'host' | 'port' | 'user'> | null, b: Pick<ImapMailbox, 'host' | 'port' | 'user'>) =>
  a !== null && a.host === b.host && a.port === b.port && a.user === b.user;

/** Saves the mailbox; [password] null keeps the stored one (for another server or user it is dropped). A changed server or user forgets what was learnt about it. */
export async function saveMailbox(mailbox: ImapMailbox, password: string | null): Promise<void> {
  const current = read();
  const secrets = (await loadImapSecrets()) ?? { password: '', zipPasswords: {} };
  const same = sameMailbox(current.mailbox, mailbox);
  if (password !== null) secrets.password = password;
  else if (!same) secrets.password = '';
  const secret = await storeSecrets(secrets);
  write({ ...current, mailbox, secret, keywords: same ? current.keywords : null, folders: same ? current.folders : [] });
}

/**
 * Saves the rules. [zipPasswords]: rule id → new password ('' removes it); rules not named keep theirs, passwords of
 * removed rules are dropped.
 */
export async function saveRules(rules: ImapRule[], zipPasswords: Record<string, string>): Promise<void> {
  const current = read();
  const secrets = (await loadImapSecrets()) ?? { password: '', zipPasswords: {} };
  const kept: Record<string, string> = {};
  for (const rule of rules) {
    const next = rule.id in zipPasswords ? zipPasswords[rule.id] : secrets.zipPasswords[rule.id];
    if (next) kept[rule.id] = next;
  }
  secrets.zipPasswords = kept;
  const secret = await storeSecrets(secrets);
  write({ ...current, rules: rules.map((r) => ({ ...r, hasZipPassword: !!kept[r.id] })), secret });
}

/** Remembers what a connection test or a sync learnt about the server. */
export function setImapStatus(status: { keywords?: boolean; folders?: string[] }): void {
  const current = read();
  if (!current.mailbox) return;
  write({ ...current, keywords: status.keywords ?? current.keywords, folders: status.folders ?? current.folders });
}

/** Forgets the mailbox, the rules, the secrets, the encryption key and the processed ids. */
export async function removeImapSetup(): Promise<void> {
  try {
    localStorage.removeItem(KEY);
    localStorage.removeItem(PROCESSED_KEY);
  } catch {
    // storage blocked
  }
  for (const l of [...listeners]) l();
  try {
    await cipher.deleteKey();
  } catch {
    // no key stored
  }
}

/** Identifies a mailbox for the processed-ids list. */
export const mailboxKey = (m: Pick<ImapMailbox, 'user' | 'host' | 'port'>) => `${m.user.toLowerCase()}@${m.host.toLowerCase()}:${m.port}`;

function readProcessed(): Record<string, string[]> {
  try {
    const parsed = JSON.parse(localStorage.getItem(PROCESSED_KEY) ?? '{}') as unknown;
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, string[]>) : {};
  } catch {
    return {};
  }
}

/** Ids of messages processed in this browser (only used when the server keeps no keywords). */
export function processedIds(mailbox: ImapMailbox): string[] {
  const list = readProcessed()[mailboxKey(mailbox)];
  return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
}

/** Adds [ids] to the processed list of [mailbox] (the newest MAX_PROCESSED are kept). */
export function rememberProcessed(mailbox: ImapMailbox, ids: string[]): void {
  if (ids.length === 0) return;
  const all = readProcessed();
  const key = mailboxKey(mailbox);
  const merged = [...(all[key] ?? []).filter((x) => !ids.includes(x)), ...ids].slice(-MAX_PROCESSED);
  all[key] = merged;
  try {
    localStorage.setItem(PROCESSED_KEY, JSON.stringify(all));
  } catch {
    // storage full: the next sync shows these again; the import finds them as duplicates
  }
}

/**
 * Whether the page may offer the e-mail sync: off when the server has it off (IMAP_ENABLED), "insecure" outside a
 * secure context (plain http on a LAN address: no encrypted storage for the mail password, and the server refuses).
 */
export function emailSyncState(imapOn: boolean): 'off' | 'insecure' | 'on' {
  if (!imapOn) return 'off';
  return typeof window !== 'undefined' && window.isSecureContext ? 'on' : 'insecure';
}

export function newRuleId(): string {
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** A new rule with the defaults. */
export function emptyRule(): ImapRule {
  return { id: newRuleId(), from: '', subject: '', folder: 'INBOX', extensions: [...DEFAULT_EXTENSIONS], cardPayments: 'off', hasZipPassword: false };
}
