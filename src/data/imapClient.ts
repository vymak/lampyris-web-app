/*
 * Calls of the web server's e-mail endpoints (/imap/test, /imap/scan, /imap/ack; server/imap.mjs). Each request
 * carries the mailbox credentials (the server forgets them afterwards) and the Firefly III token with the custom
 * headers, which the server checks against FIREFLY_URL before it opens any IMAP connection. Failures become
 * ImapError with the server's code.
 */
import { loadCredentials } from '@/data/settings';
import type { ImapMailbox, ImapRule, ImapSecurity } from '@/data/imapSettings';

export type ImapErrorCode =
  | 'auth-failed'
  | 'host-not-allowed'
  | 'tls'
  | 'timeout'
  | 'folder-missing'
  | 'connect-failed'
  | 'https-required'
  | 'firefly-auth'
  | 'firefly-unreachable'
  | 'imap-disabled'
  | 'busy'
  | 'bad-request'
  | 'too-large'
  | 'imap-error'
  | 'network'
  | 'no-password';

const KNOWN: readonly string[] = [
  'auth-failed', 'host-not-allowed', 'tls', 'timeout', 'folder-missing', 'connect-failed', 'https-required', 'firefly-auth',
  'firefly-unreachable', 'imap-disabled', 'busy', 'bad-request', 'too-large', 'imap-error', 'network', 'no-password',
];

export class ImapError extends Error {
  constructor(readonly code: ImapErrorCode) {
    super(code);
    this.name = 'ImapError';
  }
}

export interface ImapAccount {
  host: string;
  port: number;
  security: ImapSecurity;
  user: string;
  password: string;
}

export interface ImapFolder {
  path: string;
  name: string;
  specialUse: string | null;
}

export interface ImapTestResult {
  folders: ImapFolder[];
  keywords: boolean;
}

export interface ImapAttachment {
  name: string;
  size: number;
  /** Base64 of the file; missing when [error] is set. */
  content?: string;
  error?: 'too-large' | 'missing';
}

export interface ImapMessage {
  folder: string;
  uid: number;
  uidValidity: string;
  messageId: string | null;
  /** Message-ID, or folder:uidValidity:uid when the message has none. */
  trackingId: string;
  from: string | null;
  subject: string;
  /** ISO date-time or null. */
  date: string | null;
  ruleId: string;
  attachments: ImapAttachment[];
  /** The message's own text, for a rule with card payments; null when the server could not read it. */
  body?: { html: boolean; text: string } | null;
}

/** What a scan looked at, to explain an empty result. */
export interface ImapScanStats {
  searched: number;
  /** Matching a rule's sender and subject, [processed] included. */
  matched: number;
  processed: number;
  /** Names of attachments of types the rules do not take (a few). */
  otherAttachments: string[];
}

export interface ImapScanResult {
  messages: ImapMessage[];
  /** More matching messages wait for the next sync. */
  more: boolean;
  /** The folder had more candidates than the server looks at in one scan. */
  truncated: boolean;
  keywords: boolean;
  folderErrors: { folder: string; error: ImapErrorCode }[];
  stats?: ImapScanStats;
}

export interface ImapAckResult {
  keywords: boolean;
  results: { folder: string; uid: number; ok: boolean; error?: string }[];
}

async function post<T>(op: 'test' | 'scan' | 'ack', body: unknown, signal?: AbortSignal): Promise<T> {
  const credentials = await loadCredentials();
  const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'application/json' });
  if (credentials) {
    for (const { name, value } of credentials.headers) headers.set(`X-Lampyris-Fwd-${name}`, value);
    headers.set('Authorization', `Bearer ${credentials.token}`);
  }
  let response: Response;
  try {
    response = await fetch(`/imap/${op}`, { method: 'POST', headers, body: JSON.stringify(body), signal, credentials: 'omit', redirect: 'error' });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ImapError('network');
  }
  let json: Record<string, unknown> | null = null;
  try {
    json = (await response.json()) as Record<string, unknown>;
  } catch {
    json = null;
  }
  if (!response.ok) {
    const code = typeof json?.error === 'string' && KNOWN.includes(json.error) ? (json.error as ImapErrorCode) : 'imap-error';
    throw new ImapError(response.status === 404 && code === 'imap-error' ? 'imap-disabled' : code);
  }
  if (!json) throw new ImapError('imap-error');
  return json as T;
}

export function accountOf(mailbox: ImapMailbox, password: string): ImapAccount {
  if (!password) throw new ImapError('no-password');
  return { host: mailbox.host.trim().toLowerCase(), port: mailbox.port, security: mailbox.security, user: mailbox.user.trim(), password };
}

export const imapApi = {
  test(account: ImapAccount): Promise<ImapTestResult> {
    return post('test', { account });
  },
  scan(account: ImapAccount, rules: ImapRule[], o: { processed: string[]; sinceDays: number }, signal?: AbortSignal): Promise<ImapScanResult> {
    return post(
      'scan',
      {
        account,
        rules: rules.map((r) => ({ id: r.id, from: r.from.trim(), subject: r.subject.trim(), folder: r.folder.trim() || 'INBOX', extensions: r.extensions, cardPayments: r.cardPayments !== 'off' })),
        processed: o.processed,
        sinceDays: o.sinceDays,
      },
      signal,
    );
  },
  ack(
    account: ImapAccount,
    messages: Pick<ImapMessage, 'folder' | 'uid' | 'uidValidity'>[],
    o: { markSeen: boolean; moveTo: string | null },
  ): Promise<ImapAckResult> {
    return post('ack', { account, messages: messages.map((m) => ({ folder: m.folder, uid: m.uid, uidValidity: m.uidValidity })), markSeen: o.markSeen, moveTo: o.moveTo });
  },
};
