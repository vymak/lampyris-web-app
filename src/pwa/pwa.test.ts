/*
 * The PWA's pure parts: the offline-reading policy and limits, the API client's use of the read store (only bodies,
 * only GETs, the stored answer only on a network failure), the install state, and the two manifests.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiClient, setReadCache, type ReadCache } from '@/data/api/http';
import { FireflyError } from '@/domain/errors';
import { canRead, canStore, entriesToPrune, entryName, isCacheablePath, MAX_AGE_MS, type OfflinePolicyInput } from './offlineCache';
import { installState, isIos } from './install';
import { manifestHref } from './initPwa';

const on: OfflinePolicyInput = { offlineReading: true, hideAmounts: false, connectionMode: 'server', remembered: true, secureContext: true };

describe('offline reading policy', () => {
  it('stores only when opted in, amounts visible, a remembered server sign-in and a secure context', () => {
    expect(canStore(on)).toBe(true);
    expect(canStore({ ...on, offlineReading: false })).toBe(false);
    expect(canStore({ ...on, hideAmounts: true })).toBe(false);
    expect(canStore({ ...on, remembered: false })).toBe(false);
    expect(canStore({ ...on, secureContext: false })).toBe(false);
    expect(canStore({ ...on, connectionMode: 'demo' })).toBe(false);
  });

  it('still reads with hidden amounts (the screens hide them), never when turned off', () => {
    expect(canRead({ ...on, hideAmounts: true })).toBe(true);
    expect(canRead({ ...on, offlineReading: false })).toBe(false);
    expect(canRead({ ...on, remembered: false })).toBe(false);
  });

  it('keeps JSON reads only', () => {
    expect(isCacheablePath('accounts?type=asset')).toBe(true);
    expect(isCacheablePath('/transactions?page=2')).toBe(true);
    expect(isCacheablePath('attachments/5/download')).toBe(false);
    expect(isCacheablePath('data/export/transactions?type=csv')).toBe(false);
    expect(isCacheablePath('cron/abc')).toBe(false);
    expect(isCacheablePath('')).toBe(false);
  });

  it('separates servers in the entry name', () => {
    expect(entryName('https://a.example/', '/accounts')).toBe('https://a.example\naccounts');
    expect(entryName('https://a.example', 'accounts')).not.toBe(entryName('https://b.example', 'accounts'));
  });

  it('prunes entries that are too old, then the oldest beyond the limit', () => {
    const now = 10 * MAX_AGE_MS;
    const entries = [
      { key: 'old', at: now - MAX_AGE_MS - 1 },
      { key: 'a', at: now - 3 },
      { key: 'b', at: now - 2 },
      { key: 'c', at: now - 1 },
    ];
    expect(entriesToPrune(entries, now, 2)).toEqual(['old', 'a']);
    expect(entriesToPrune(entries.slice(1), now, 10)).toEqual([]);
  });
});

describe('API client with a read store', () => {
  const credentials = { baseUrl: 'https://money.example.com', token: 'secret-token', headers: [{ name: 'CF-Access-Client-Id', value: 'abc' }] };
  const calls: string[] = [];
  const stored = new Map<string, string>();
  const served: boolean[] = [];
  const cache: ReadCache = {
    store: (server, path, body) => {
      calls.push(`store ${server} ${path}`);
      stored.set(`${server}|${path}`, body);
    },
    read: async (server, path) => {
      calls.push(`read ${server} ${path}`);
      const body = stored.get(`${server}|${path}`);
      return body ? { body, at: 1 } : null;
    },
    served: (fromNetwork) => served.push(fromNetwork),
  };

  afterEach(() => {
    setReadCache(null);
    vi.unstubAllGlobals();
    calls.length = 0;
    served.length = 0;
  });

  it('stores the body of a GET (no headers) and returns it when the network fails', async () => {
    setReadCache(cache);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"data":[{"id":"1"}]}', { status: 200, headers: { 'Content-Type': 'application/json' } })));
    const client = new ApiClient(credentials, { fixedServer: null });
    expect(await client.get('accounts', { type: 'asset' })).toEqual({ data: [{ id: '1' }] });
    expect(calls).toEqual(['store https://money.example.com accounts?type=asset']);
    expect([...stored.values()].join()).not.toContain('secret-token');

    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    expect(await client.get('accounts', { type: 'asset' })).toEqual({ data: [{ id: '1' }] });
    expect(served).toEqual([true, false]);
    // Nothing stored: the network error stays.
    await expect(client.get('budgets')).rejects.toMatchObject({ kind: 'network' });
  });

  it('does not fall back on server errors and never stores writes', async () => {
    setReadCache(cache);
    stored.set('https://money.example.com|accounts', '{"data":[]}');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"message":"Unauthenticated."}', { status: 401, headers: { 'Content-Type': 'application/json' } })));
    const client = new ApiClient(credentials, { fixedServer: null });
    await expect(client.get('accounts')).rejects.toBeInstanceOf(FireflyError);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"data":{}}', { status: 200, headers: { 'Content-Type': 'application/json' } })));
    await client.post('transactions', { x: 1 });
    expect(calls).toEqual([]);
  });
});

describe('install state', () => {
  it('prefers installed, then the browser prompt, then the iOS hint', () => {
    const base = { standalone: false, installed: false, prompt: false, ios: false, secure: true };
    expect(installState({ ...base, standalone: true, prompt: true })).toBe('installed');
    expect(installState({ ...base, prompt: true })).toBe('prompt');
    expect(installState({ ...base, ios: true })).toBe('ios');
    expect(installState({ ...base, ios: true, secure: false })).toBe('unavailable');
    expect(installState(base)).toBe('unavailable');
  });

  it('recognises iPhone and iPadOS', () => {
    expect(isIos('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15', 5)).toBe(true);
    expect(isIos('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 5)).toBe(true);
    expect(isIos('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 0)).toBe(false);
    expect(isIos('Mozilla/5.0 (Linux; Android 15; Pixel 7) Chrome/140.0 Mobile', 5)).toBe(false);
  });
});

describe('web app manifests', () => {
  const read = (file: string) => JSON.parse(readFileSync(join(process.cwd(), 'public', file), 'utf8'));
  const en = read('manifest.webmanifest');
  const cs = read('manifest.cs.webmanifest');

  it('differ only in texts', () => {
    const strip = (m: Record<string, unknown>) => ({
      ...m,
      name: null,
      description: null,
      lang: null,
      shortcuts: (m.shortcuts as { url: string }[]).map((s) => s.url),
    });
    expect(strip(cs)).toEqual(strip(en));
    expect(manifestHref('cs')).toBe('/manifest.cs.webmanifest');
    expect(manifestHref('en')).toBe('/manifest.webmanifest');
  });

  it('are installable: standalone, scope, icons that exist, a maskable icon', () => {
    for (const m of [en, cs]) {
      expect(m).toMatchObject({ id: '/', start_url: '/', scope: '/', display: 'standalone', short_name: 'Lampyris' });
      for (const icon of m.icons) expect(existsSync(join(process.cwd(), 'public', icon.src))).toBe(true);
      expect(m.icons.map((i: { sizes: string; purpose: string }) => `${i.sizes} ${i.purpose}`)).toEqual(['192x192 any', '512x512 any', '512x512 maskable']);
    }
  });

  it('have the shortcuts and the share target', () => {
    expect(cs.shortcuts.map((s: { name: string; url: string }) => `${s.name} ${s.url}`)).toEqual([
      'Nová transakce /transactions/new',
      'Import výpisu /import',
      'Účtenky /receipts',
    ]);
    expect(en.share_target).toEqual({
      action: '/share-target',
      method: 'POST',
      enctype: 'multipart/form-data',
      params: { title: 'title', text: 'text', url: 'url', files: [{ name: 'files', accept: ['image/*', 'application/pdf'] }] },
    });
  });
});
