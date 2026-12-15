import { afterEach, describe, expect, it, vi } from 'vitest';
import { canEncrypt, unwrapPlain, wrapPlain } from './secretBox';

afterEach(() => vi.unstubAllGlobals());

describe('secretBox', () => {
  it('round-trips unencrypted payloads, also with diacritics', () => {
    const text = JSON.stringify({ token: 'eyJ.abc', headers: [{ name: 'X', value: 'Účet' }] });
    expect(unwrapPlain(wrapPlain(text))).toBe(text);
  });

  it('does not mistake an encrypted payload for a plain one', () => {
    expect(unwrapPlain(JSON.stringify({ iv: 'AAAA', data: 'BBBB' }))).toBeNull();
    expect(unwrapPlain('not json')).toBeNull();
  });

  it('sees whether WebCrypto is available (not over plain http on a LAN address)', () => {
    expect(canEncrypt()).toBe(true);
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    expect(canEncrypt()).toBe(false);
  });
});
