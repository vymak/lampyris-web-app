import { describe, expect, it } from 'vitest';
import { asksBeforeCleartext, cleartextKind } from './cleartext';

describe('cleartextKind', () => {
  it('tells https, http in a local network and http elsewhere apart', () => {
    expect(cleartextKind(null)).toBe('none');
    expect(cleartextKind('https://money.example.com')).toBe('none');
    for (const url of ['http://192.168.0.10:8080', 'http://10.0.0.5', 'http://172.20.1.1', 'http://localhost:8080', 'http://firefly', 'http://nas.local', 'http://money.lan', 'http://firefly.home.arpa']) {
      expect(cleartextKind(url), url).toBe('local');
    }
    for (const url of ['http://money.example.com', 'http://203.0.113.7:8080', 'http://172.32.0.1']) {
      expect(cleartextKind(url), url).toBe('public');
    }
  });
});

describe('asksBeforeCleartext', () => {
  it('asks only for http outside a local network that the user typed', () => {
    expect(asksBeforeCleartext(null, 'http://money.example.com')).toBe(true);
    expect(asksBeforeCleartext(null, 'http://192.168.0.10:8080')).toBe(false);
    expect(asksBeforeCleartext(null, 'https://money.example.com')).toBe(false);
    expect(asksBeforeCleartext(null, null)).toBe(false);
    // Fixed by the installation: the operator's choice.
    expect(asksBeforeCleartext('http://money.example.com', 'http://money.example.com')).toBe(false);
  });
});
