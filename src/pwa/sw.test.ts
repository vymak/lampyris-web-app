/*
 * The service worker's pure parts (public/sw.js is plain JS for the browser; it is evaluated here in a sandbox and its
 * top-level functions are called directly): which requests it touches, and how a shared form becomes the items of
 * src/pwa/sharedInbox.ts.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { SharedItem } from './sharedInbox';

type Rule = 'share' | 'navigate' | 'asset' | 'shell' | 'pass';
interface SwApi {
  requestRule(url: URL, method: string, mode: string, origin: string): Rule;
  shareItemsFromForm(form: FormData, now: number, lang?: string): SharedItem[];
  SHARE_DB: string;
  SHARE_STORE: string;
  SHARE_REDIRECT: string;
}

function loadSw(): SwApi {
  const source = readFileSync(join(process.cwd(), 'public/sw.js'), 'utf8');
  const listeners: Record<string, unknown> = {};
  const sandbox = {
    self: { addEventListener: (type: string, fn: unknown) => (listeners[type] = fn), location: { origin: 'https://local.lampyris.app' } },
    URL,
    Blob,
    Response,
    Request,
    console,
  };
  // const/let declarations do not become properties of the context: expose them explicitly.
  runInNewContext(`${source}\n;this.__api = { requestRule, shareItemsFromForm, SHARE_DB, SHARE_STORE, SHARE_REDIRECT };`, sandbox);
  expect(Object.keys(listeners).sort()).toEqual(['activate', 'fetch', 'install', 'message']);
  return (sandbox as unknown as { __api: SwApi }).__api;
}

const sw = loadSw();
const ORIGIN = 'https://local.lampyris.app';
const rule = (path: string, method = 'GET', mode = 'cors', origin = ORIGIN) => sw.requestRule(new URL(path, origin), method, mode, ORIGIN);

describe('service worker cache rules', () => {
  it('never touches the API proxy, the e-mail sync, the config or the worker itself', () => {
    for (const path of ['/proxy/api/v1/accounts', '/proxy/api/v1/transactions?page=2', '/imap/sync', '/config.json', '/healthz', '/sw.js']) {
      expect(rule(path)).toBe('pass');
      expect(rule(path, 'GET', 'navigate')).toBe('pass');
    }
    expect(rule('/proxy/api/v1/transactions', 'POST')).toBe('pass');
  });

  it('serves hashed assets cache-first and the shell files network-first', () => {
    expect(rule('/assets/index-2oii4FhU.js')).toBe('asset');
    expect(rule('/assets/roboto-latin-400-normal-BqEyEoaF.woff2')).toBe('asset');
    expect(rule('/manifest.webmanifest')).toBe('shell');
    expect(rule('/icon-maskable-512.png')).toBe('shell');
  });

  it('answers page loads with index.html (network-first) and leaves other requests alone', () => {
    expect(rule('/', 'GET', 'navigate')).toBe('navigate');
    expect(rule('/transactions/42', 'GET', 'navigate')).toBe('navigate');
    expect(rule('/favicon.ico')).toBe('pass');
    expect(rule('/assets/x.js', 'GET', 'cors', 'https://cdn.example.com')).toBe('pass');
    expect(rule('/assets/x.js', 'HEAD')).toBe('pass');
  });

  it('handles only POST /share-target', () => {
    expect(rule('/share-target', 'POST', 'navigate')).toBe('share');
    expect(rule('/share-target', 'GET', 'navigate')).toBe('pass');
  });

  it('uses the shared inbox of the receipts screen', () => {
    expect(sw.SHARE_DB).toBe('lampyris-share');
    expect(sw.SHARE_STORE).toBe('files');
    expect(sw.SHARE_REDIRECT).toBe('/receipts?shared=1');
  });
});

describe('shared form → items', () => {
  const now = 1_765_800_000_000;

  it('keeps images and PDFs and adds the shared text as one item', async () => {
    const form = new FormData();
    form.append('title', 'Účtenka Albert');
    form.append('text', 'Nákup 15. 12.');
    form.append('url', 'Nákup 15. 12.');
    form.append('files', new File([new Uint8Array([1, 2, 3])], 'IMG_0001.jpg', { type: 'image/jpeg' }));
    form.append('files', new File([new Uint8Array([4])], 'faktura.pdf', { type: 'application/pdf' }));
    form.append('files', new File([new Uint8Array([5])], 'notes.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
    form.append('files', new File([], 'empty.jpg', { type: 'image/jpeg' }));
    const items = sw.shareItemsFromForm(form, now);
    expect(items.map((i) => [i.name, i.type, i.at])).toEqual([
      ['IMG_0001.jpg', 'image/jpeg', now],
      ['faktura.pdf', 'application/pdf', now],
      ['shared.txt', 'text/plain', now],
    ]);
    expect(items[0].blob.size).toBe(3);
    expect(items[2].text).toBe('Účtenka Albert\nNákup 15. 12.');
    expect(await items[2].blob.text()).toBe('Účtenka Albert\nNákup 15. 12.');
    expect(items[0].text).toBeUndefined();
  });

  it('accepts a file without a type by its name', () => {
    const form = new FormData();
    form.append('files', new File([new Uint8Array([1])], 'scan.PDF'));
    form.append('files', new File([new Uint8Array([1])], 'photo.heic'));
    form.append('files', new File([new Uint8Array([1])], 'archive.zip'));
    expect(sw.shareItemsFromForm(form, now).map((i) => [i.name, i.type])).toEqual([
      ['scan.PDF', 'application/pdf'],
      ['photo.heic', 'application/octet-stream'],
    ]);
  });

  it('stores nothing for an empty share and caps the number of files with a note', () => {
    expect(sw.shareItemsFromForm(new FormData(), now)).toEqual([]);
    const form = new FormData();
    form.append('text', '   ');
    for (let i = 0; i < 22; i++) form.append('files', new File([new Uint8Array([i])], `r${i}.png`, { type: 'image/png' }));
    const items = sw.shareItemsFromForm(form, now, 'cs-CZ');
    expect(items).toHaveLength(21);
    expect(items.slice(0, 20).every((i) => i.type === 'image/png')).toBe(true);
    expect(items[20]).toMatchObject({ name: 'skipped.txt', type: 'text/plain', at: now });
    expect(items[20].text).toBe(
      'Soubor „r20.png“ se nepřevzal: najednou jde sdílet nejvýš 20 souborů.\nSoubor „r21.png“ se nepřevzal: najednou jde sdílet nejvýš 20 souborů.',
    );
  });

  it('skips files over 20 MB (the attachment limit) and says so', () => {
    const form = new FormData();
    form.append('files', new File([new Uint8Array(20 * 1024 * 1024)], 'exactly-20.pdf', { type: 'application/pdf' }));
    form.append('files', new File([new Uint8Array(20 * 1024 * 1024 + 1)], 'scan.pdf', { type: 'application/pdf' }));
    const en = sw.shareItemsFromForm(form, now, 'en-US');
    expect(en.map((i) => i.name)).toEqual(['exactly-20.pdf', 'skipped.txt']);
    expect(en[1].text).toBe('The file “scan.pdf” (20.0 MB) was not taken: the largest allowed size is 20 MB.');
    expect(sw.shareItemsFromForm(form, now, 'cs')[1].text).toBe('Soubor „scan.pdf“ (20,0 MB) se nepřevzal: největší povolená velikost je 20 MB.');
  });
});
