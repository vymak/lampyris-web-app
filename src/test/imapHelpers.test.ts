/* Pure helpers of the server's e-mail sync (server/imap.mjs); the endpoints themselves: imapServer.test.ts. */
import { describe, expect, it } from 'vitest';
import { bodyPart, cameOverHttps, findCandidates, hostAllowed, imapConfig, imapErrorCode, markProcessed, parseAllowedHosts, uidSet } from '../../server/imap.mjs';
import { isInternalAddress, publicAddresses } from '../../server/netGuard.mjs';

const req = (headers: Record<string, string>, remoteAddress = '10.0.0.5', encrypted = false) => ({ headers, socket: { remoteAddress, encrypted } });

describe('configuration', () => {
  it('is off unless IMAP_ENABLED=true and FIREFLY_URL is set', () => {
    expect(imapConfig({}, 'http://ff').enabled).toBe(false);
    expect(imapConfig({ IMAP_ENABLED: 'true' }, 'http://ff').enabled).toBe(true);
    expect(imapConfig({ IMAP_ENABLED: 'true' }, null)).toMatchObject({ enabled: false, misconfigured: true });
    expect(imapConfig({ IMAP_ENABLED: 'true' }, 'http://ff').requireHttps).toBe(true);
    expect(imapConfig({ IMAP_ENABLED: 'true', IMAP_REQUIRE_HTTPS: 'false' }, 'http://ff').requireHttps).toBe(false);
  });

  it('allows the listed hosts (bare = 993/143), otherwise any host on 993/143', () => {
    const listed = imapConfig({ IMAP_ENABLED: 'true', IMAP_ALLOWED_HOSTS: ' imap.gmail.com , mail.example.test:3993, bad host ' }, 'http://ff');
    expect(listed.allowedHosts).toEqual([
      { host: 'imap.gmail.com', port: null },
      { host: 'mail.example.test', port: 3993 },
    ]);
    expect(hostAllowed(listed, 'imap.gmail.com', 993)).toBe(true);
    expect(hostAllowed(listed, 'imap.gmail.com', 143)).toBe(true);
    expect(hostAllowed(listed, 'imap.gmail.com', 3993)).toBe(false);
    expect(hostAllowed(listed, 'mail.example.test', 3993)).toBe(true);
    expect(hostAllowed(listed, 'imap.seznam.cz', 993)).toBe(false);
    const open = imapConfig({ IMAP_ENABLED: 'true' }, 'http://ff');
    expect(hostAllowed(open, 'imap.seznam.cz', 993)).toBe(true);
    expect(hostAllowed(open, '10.0.0.1', 22)).toBe(false);
    expect(parseAllowedHosts('')).toEqual([]);
  });
});

describe('cameOverHttps', () => {
  it('accepts the proxy header, Forwarded, a TLS socket and loopback clients only', () => {
    expect(cameOverHttps(req({}))).toBe(false);
    expect(cameOverHttps(req({ 'x-forwarded-proto': 'https' }))).toBe(true);
    expect(cameOverHttps(req({ 'x-forwarded-proto': 'http' }))).toBe(false);
    expect(cameOverHttps(req({ forwarded: 'for=1.2.3.4;proto=https' }))).toBe(true);
    expect(cameOverHttps(req({}, '10.0.0.5', true))).toBe(true);
    expect(cameOverHttps(req({}, '127.0.0.1'))).toBe(true);
    expect(cameOverHttps(req({}, '::ffff:127.0.0.1'))).toBe(true);
    expect(cameOverHttps(req({}, '::1'))).toBe(true);
  });

  it('reads the value the proxy appended, not the one the client sent (WEB-03)', () => {
    // The client sent "https" itself, the proxy appended what it saw: plain http.
    expect(cameOverHttps(req({ 'x-forwarded-proto': 'https, http' }))).toBe(false);
    expect(cameOverHttps(req({ 'x-forwarded-proto': 'http, https' }))).toBe(true);
    expect(cameOverHttps(req({ forwarded: 'proto=https, for=10.0.0.9;proto=http' }))).toBe(false);
    // A local proxy (loopback) that says http is believed: loopback alone counts only without forwarded headers.
    expect(cameOverHttps(req({ 'x-forwarded-proto': 'http' }, '127.0.0.1'))).toBe(false);
  });

  it('believes forwarded headers only from a trusted proxy (TRUST_PROXY)', () => {
    const header = { 'x-forwarded-proto': 'https' };
    // Default: loopback and private networks (the Docker network, the LAN), not a public client.
    expect(cameOverHttps(req(header, '172.18.0.2'))).toBe(true);
    expect(cameOverHttps(req(header, '::ffff:192.168.1.20'))).toBe(true);
    expect(cameOverHttps(req(header, '203.0.113.7'))).toBe(false);
    const only = imapConfig({ TRUST_PROXY: '172.18.0.5, 10.1.0.0/16' }, 'http://ff').trustProxy;
    expect(cameOverHttps(req(header, '172.18.0.5'), only)).toBe(true);
    expect(cameOverHttps(req(header, '10.1.2.3'), only)).toBe(true);
    expect(cameOverHttps(req(header, '172.18.0.6'), only)).toBe(false);
    const none = imapConfig({ TRUST_PROXY: 'false' }, 'http://ff').trustProxy;
    expect(cameOverHttps(req(header, '127.0.0.1'), none)).toBe(false);
    expect(cameOverHttps(req({}, '127.0.0.1'), none)).toBe(true);
    const all = imapConfig({ TRUST_PROXY: 'true' }, 'http://ff').trustProxy;
    expect(cameOverHttps(req(header, '203.0.113.7'), all)).toBe(true);
    // A list without one valid entry trusts nobody rather than everybody.
    expect(imapConfig({ TRUST_PROXY: 'proxy.local' }, 'http://ff').trustProxy.mode).toBe('none');
  });
});

describe('netGuard', () => {
  it('knows the internal addresses', () => {
    for (const a of ['127.0.0.1', '10.2.3.4', '172.20.0.1', '192.168.0.1', '169.254.169.254', '100.64.1.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', 'not-an-ip']) {
      expect(isInternalAddress(a), a).toBe(true);
    }
    for (const a of ['142.250.27.108', '77.75.79.52', '2a00:1450:4013:c00::6c', '::ffff:142.250.27.108']) {
      expect(isInternalAddress(a), a).toBe(false);
    }
  });

  it('refuses IP literals and names that resolve to an internal address', async () => {
    const dns = (answers: Record<string, string[]>) => async (host: string) => (answers[host] ?? []).map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    const resolve = dns({ 'imap.example.com': ['142.250.27.108'], 'evil.example.com': ['142.250.27.108', '10.0.0.5'], 'meta.example.com': ['169.254.169.254'] });
    await expect(publicAddresses('imap.example.com', resolve)).resolves.toEqual(['142.250.27.108']);
    await expect(publicAddresses('evil.example.com', resolve)).rejects.toMatchObject({ code: 'internal' });
    await expect(publicAddresses('meta.example.com', resolve)).rejects.toMatchObject({ code: 'internal' });
    await expect(publicAddresses('192.168.1.1', resolve)).rejects.toMatchObject({ code: 'internal' });
    await expect(publicAddresses('8.8.8.8', resolve)).rejects.toMatchObject({ code: 'internal' });
    await expect(publicAddresses('nowhere.example.com', resolve)).rejects.toMatchObject({ code: 'unresolved' });
  });
});

describe('imapErrorCode', () => {
  it('maps ImapFlow and socket errors to the codes the app knows', () => {
    expect(imapErrorCode({ authenticationFailed: true })).toBe('auth-failed');
    expect(imapErrorCode({ code: 'CONNECT_TIMEOUT' })).toBe('timeout');
    expect(imapErrorCode({ code: 'SELF_SIGNED_CERT_IN_CHAIN' })).toBe('tls');
    expect(imapErrorCode({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' })).toBe('tls');
    expect(imapErrorCode({ tlsFailed: true })).toBe('tls');
    expect(imapErrorCode({ code: 'ENOTFOUND' })).toBe('connect-failed');
    expect(imapErrorCode({ mailboxMissing: true })).toBe('folder-missing');
    expect(imapErrorCode(new Error('something with user@example.test'))).toBe('imap-error');
  });
});

describe('bodyPart', () => {
  const html = { type: 'text/html', part: '1.2' };
  const text = { type: 'text/plain', part: '1.1' };

  it('prefers HTML, skips attachments and forwarded messages', () => {
    expect(bodyPart({ type: 'multipart/mixed', childNodes: [{ type: 'multipart/alternative', childNodes: [text, html] }, { type: 'text/html', part: '2', disposition: 'attachment' }] })).toEqual({ part: '1.2', html: true });
    expect(bodyPart({ type: 'multipart/mixed', childNodes: [{ type: 'message/rfc822', part: '1', childNodes: [html] }, { type: 'text/plain', part: '2' }] })).toEqual({ part: '2', html: false });
    expect(bodyPart({ type: 'text/html' })).toEqual({ part: '1', html: true });
    expect(bodyPart({ type: 'application/pdf', part: '1' })).toBeNull();
  });
});

describe('markProcessed', () => {
  /** A server that answers STORE with [accepts] and then shows [keeps] on every message. */
  const server = (accepts: boolean, keeps: string[]) => {
    const stored: string[][] = [];
    return {
      stored,
      messageFlagsAdd: async (_range: string, flags: string[]) => {
        stored.push(flags);
        return accepts;
      },
      async *fetch(range: string) {
        for (const uid of range.split(',').map(Number)) yield { uid, flags: new Set(keeps) };
      },
    };
  };

  it('says yes only when every message carries the keyword afterwards', async () => {
    const good = server(true, ['$lampyrisimported']);
    expect(await markProcessed(good, [1, 2], { keywords: true, markSeen: true })).toBe(true);
    expect(good.stored).toEqual([['\\Seen'], ['$LampyrisImported']]);
    expect(await markProcessed(server(false, []), [1], { keywords: true, markSeen: false })).toBe(false);
    expect(await markProcessed(server(true, []), [1], { keywords: true, markSeen: false })).toBe(false);
    expect(await markProcessed(server(true, []), [1], { keywords: false, markSeen: false })).toBe(false);
  });
});

describe('findCandidates', () => {
  const day = (d: number) => new Date(Date.UTC(2026, 11, d));
  const mails = [
    { uid: 3, internalDate: day(1), flags: new Set<string>(), envelope: {} },
    { uid: 7, internalDate: day(15), flags: new Set(['$lampyrisimported']), envelope: {} },
    { uid: 9, internalDate: day(16), flags: new Set<string>(), envelope: {} },
  ];
  /** A mail server whose SEARCH answers [found] (false = refused). */
  const server = (found: number[] | false, queries: unknown[] = []) => ({
    mailbox: { exists: mails.length },
    search: async (query: unknown) => {
      queries.push(query);
      return found;
    },
    async *fetch(range: string, _items: unknown, o?: { uid?: boolean }) {
      const uids = range.split(',').map(Number);
      const first = Number(range.split(':')[0]);
      yield* o?.uid ? mails.filter((m) => uids.includes(m.uid)) : mails.slice(first - 1);
    },
  });

  it('never searches by keyword and reads it from the flags', async () => {
    const queries: unknown[] = [];
    const r = await findCandidates(server([9, 7], queries), day(10));
    expect(queries).toEqual([{ since: day(10) }]);
    expect(r.candidates.map((c) => [c.uid, c.marked])).toEqual([[7, true], [9, false]]);
    expect(r.truncated).toBe(false);
  });

  it('compares the dates itself when the search is refused or finds nothing', async () => {
    for (const answer of [false, []] as const) {
      const r = await findCandidates(server(answer as number[] | false), day(10));
      expect(r.candidates.map((c) => c.uid)).toEqual([7, 9]);
      expect(r.truncated).toBe(false);
    }
  });

  it('keeps the newest when there are too many', async () => {
    for (const answer of [[3, 7, 9], false] as const) {
      const r = await findCandidates(server(answer as number[] | false), new Date(0), 2);
      expect(r.candidates.map((c) => c.uid)).toEqual([7, 9]);
      expect(r.truncated).toBe(true);
    }
  });
});

describe('uidSet', () => {
  it('compresses runs of UIDs', () => {
    expect(uidSet([1, 2, 3, 7, 9, 10])).toBe('1:3,7,9:10');
    expect(uidSet([5])).toBe('5');
    expect(uidSet([])).toBe('');
  });
});
