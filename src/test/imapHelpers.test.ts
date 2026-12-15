/* Pure helpers of the server's e-mail sync (server/imap.mjs); the endpoints themselves: imapServer.test.ts. */
import { describe, expect, it } from 'vitest';
import { cameOverHttps, hostAllowed, imapConfig, imapErrorCode, parseAllowedHosts, uidSet } from '../../server/imap.mjs';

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
    expect(cameOverHttps(req({ 'x-forwarded-proto': 'https, http' }))).toBe(true);
    expect(cameOverHttps(req({ 'x-forwarded-proto': 'http' }))).toBe(false);
    expect(cameOverHttps(req({ forwarded: 'for=1.2.3.4;proto=https' }))).toBe(true);
    expect(cameOverHttps(req({}, '10.0.0.5', true))).toBe(true);
    expect(cameOverHttps(req({}, '127.0.0.1'))).toBe(true);
    expect(cameOverHttps(req({}, '::ffff:127.0.0.1'))).toBe(true);
    expect(cameOverHttps(req({}, '::1'))).toBe(true);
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

describe('uidSet', () => {
  it('compresses runs of UIDs', () => {
    expect(uidSet([1, 2, 3, 7, 9, 10])).toBe('1:3,7,9:10');
    expect(uidSet([5])).toBe('5');
    expect(uidSet([])).toBe('');
  });
});
