import { beforeAll, describe, expect, it } from 'vitest';
import { setLanguageForTests } from '@/i18n/i18n';
import { connectionHeaderText } from './moreHeader';

describe('connectionHeaderText', () => {
  beforeAll(() => setLanguageForTests('en'));

  it('shows the demo texts in demo mode', () => {
    const r = connectionHeaderText({ demo: true, serverUrl: 'https://x.cz', serverVersion: '6.7.15', userEmail: 'a@b.cz' });
    expect(r.title).toBe('Sample data');
    expect(r.subtitle).toBe('Demo mode. Connect your own server in Settings.');
  });

  it('shows the address without the scheme, the version and the e-mail', () => {
    const r = connectionHeaderText({ demo: false, serverUrl: 'https://firefly.example.cz', serverVersion: '6.7.15', userEmail: 'jana@example.cz' });
    expect(r.title).toBe('firefly.example.cz');
    expect(r.subtitle).toBe('Firefly III 6.7.15 · jana@example.cz');
  });

  it('keeps only the address while /about is unknown', () => {
    const r = connectionHeaderText({ demo: false, serverUrl: 'http://192.168.0.10:8080', serverVersion: null, userEmail: '  ' });
    expect(r.title).toBe('192.168.0.10:8080');
    expect(r.subtitle).toBeNull();
  });

  it('falls back to "Unknown" without an address', () => {
    const r = connectionHeaderText({ demo: false, serverUrl: null, serverVersion: '6.7.15', userEmail: null });
    expect(r.title).toBe('Unknown');
    expect(r.subtitle).toBe('Firefly III 6.7.15');
  });
});
