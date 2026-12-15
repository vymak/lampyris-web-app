/*
 * The installable app (PWA): the manifest, the service worker (registration, offline start of the app shell, the
 * share target, updates), the offline banner and opt-in offline reading. http://localhost is a secure context, so
 * the worker runs here as it does over HTTPS.
 *
 * Not the demo's errorWatch fixture: offline, the browser itself logs every failed request as a console error.
 */
import { test, expect, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UPSTREAM_PORT = 8099;
const UPSTREAM = `http://127.0.0.1:${UPSTREAM_PORT}`;
const SW_FILE = join(process.env.DIST_DIR ?? join(process.cwd(), 'dist'), 'sw.js');

/** A fake Firefly III with just enough for the Settings screen; counts the requests it got. */
let upstream: Server;
let upstreamHits = 0;

test.beforeAll(async () => {
  upstream = createServer((req, res) => {
    upstreamHits++;
    const path = (req.url ?? '').replace(/^\/api\/v1\//, '').split('?')[0];
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (path === 'about') return json(200, { data: { version: '6.7.15', api_version: '6.7.15' } });
    if (path === 'about/user') return json(200, { data: { type: 'users', id: '1', attributes: { email: 'pwa@example.invalid', role: 'owner' } } });
    if (path === 'currencies/primary') return json(200, { data: { id: '1', attributes: { code: 'CZK', symbol: 'Kč', decimal_places: 2, name: 'Czech koruna' } } });
    if (path === 'accounts') return json(200, { data: [], meta: { pagination: { total: 0, count: 0, per_page: 50, current_page: 1, total_pages: 1 } } });
    return json(404, { message: 'not found' });
  });
  await new Promise<void>((resolve) => upstream.listen(UPSTREAM_PORT, '127.0.0.1', () => resolve()));
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
});

async function openDemo(page: Page, path = '/') {
  await page.addInitScript(() => {
    if (!localStorage.getItem('lampyris.settings')) localStorage.setItem('lampyris.settings', JSON.stringify({ connectionMode: 'demo' }));
  });
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toBeAttached();
}

/** Signs in to the fake server with an unencrypted remembered token (the format the app also reads). */
async function connectFake(page: Page, extra: Record<string, unknown> = {}) {
  const secret = Buffer.from(JSON.stringify({ token: 'fake-token-for-tests', headers: [] }), 'utf8').toString('base64');
  await page.addInitScript(
    ([serverUrl, payload, more]) => {
      if (localStorage.getItem('lampyris.secret')) return;
      localStorage.setItem('lampyris.settings', JSON.stringify({ connectionMode: 'server', serverUrl, ...more }));
      localStorage.setItem('lampyris.secret', JSON.stringify({ plain: payload }));
    },
    [UPSTREAM, secret, extra] as const,
  );
}

async function waitForController(page: Page) {
  await page.waitForFunction(() => navigator.serviceWorker?.controller !== null && navigator.serviceWorker?.controller !== undefined, null, { timeout: 30_000 });
}

const offlineEntries = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const req = indexedDB.open('lampyris-offline');
        req.onupgradeneeded = () => req.transaction?.abort();
        req.onerror = () => resolve(0);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('responses')) {
            db.close();
            return resolve(0);
          }
          const count = db.transaction('responses', 'readonly').objectStore('responses').count();
          count.onsuccess = () => {
            db.close();
            resolve(count.result);
          };
        };
      }),
  );

test('the manifest is served in the UI language and is installable', async ({ page, request }) => {
  await openDemo(page);
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(href).toBe('/manifest.cs.webmanifest');
  for (const path of ['/manifest.cs.webmanifest', '/manifest.webmanifest']) {
    const r = await request.get(path);
    expect(r.headers()['content-type']).toBe('application/manifest+json');
    const m = await r.json();
    expect(m).toMatchObject({ id: '/', start_url: '/', scope: '/', display: 'standalone', share_target: { action: '/share-target', method: 'POST', enctype: 'multipart/form-data' } });
    for (const icon of m.icons) expect((await request.get(icon.src)).headers()['content-type']).toBe('image/png');
    expect(m.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
  }
  const sw = await request.get('/sw.js');
  expect(sw.headers()['service-worker-allowed']).toBe('/');
  // The build filled in the version and the precache list.
  const source = await sw.text();
  expect(source).not.toContain('__LAMPYRIS_SW_VERSION__');
  expect(source).toMatch(/const PRECACHE = \["\/assets\//);
});

test('the service worker controls the app and starts it offline', async ({ page, context }) => {
  await openDemo(page);
  await waitForController(page);
  await expect(page.getByRole('heading', { name: 'Přehled' })).toBeVisible();

  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Přehled' })).toBeVisible({ timeout: 20_000 });
    // Really offline: the network-only config cannot be fetched.
    expect(await page.evaluate(() => fetch('/config.json', { cache: 'no-store' }).then(() => 'online', () => 'offline'))).toBe('offline');
    // Another screen (a lazily loaded chunk) works too.
    await page.goto('/budgets');
    await expect(page.getByRole('heading', { name: 'Rozpočty' })).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
});

test('the share target stores the shared files and text and opens the receipts', async ({ page }) => {
  await openDemo(page);
  await waitForController(page);

  const result = await page.evaluate(async () => {
    const form = new FormData();
    form.append('title', 'Účtenka');
    form.append('text', 'Albert, 15. 12.');
    form.append('files', new File([new Uint8Array([1, 2, 3, 4])], 'uctenka.jpg', { type: 'image/jpeg' }));
    form.append('files', new File([new Uint8Array([5, 6])], 'faktura.pdf', { type: 'application/pdf' }));
    const r = await fetch('/share-target', { method: 'POST', body: form });
    const items = await new Promise<{ name: string; type: string; size: number; text?: string }[]>((resolve, reject) => {
      const req = indexedDB.open('lampyris-share', 1);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const all = req.result.transaction('files', 'readonly').objectStore('files').getAll();
        all.onsuccess = () => {
          resolve(all.result.map((i: { name: string; type: string; blob: Blob; text?: string }) => ({ name: i.name, type: i.type, size: i.blob.size, text: i.text })));
          req.result.close();
        };
      };
    });
    return { url: new URL(r.url).pathname + new URL(r.url).search, redirected: r.redirected, items };
  });
  expect(result.url).toBe('/receipts?shared=1');
  expect(result.redirected).toBe(true);
  expect(result.items).toEqual([
    { name: 'uctenka.jpg', type: 'image/jpeg', size: 4 },
    { name: 'faktura.pdf', type: 'application/pdf', size: 2 },
    { name: 'shared.txt', type: 'text/plain', size: 'Účtenka\nAlbert, 15. 12.'.length + 2, text: 'Účtenka\nAlbert, 15. 12.' },
  ]);
});

test('a share target navigation (as from the Android share sheet) lands on the receipts', async ({ page }) => {
  await openDemo(page);
  await waitForController(page);
  await page.evaluate(() => {
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = '/share-target';
    form.enctype = 'multipart/form-data';
    form.innerHTML = '<input type="text" name="title" value="Účtenka"><input type="file" name="files" id="share-files">';
    form.id = 'share-form';
    document.body.append(form);
  });
  await page.setInputFiles('#share-files', { name: 'uctenka.png', mimeType: 'image/png', buffer: Buffer.from([137, 80, 78, 71]) });
  await page.evaluate(() => (document.getElementById('share-form') as HTMLFormElement).submit());
  await expect(page).toHaveURL(/\/receipts\?shared=1$/);
});

test('a new version offers "Obnovit" and reloads into it', async ({ page }) => {
  await openDemo(page);
  await waitForController(page);
  const original = readFileSync(SW_FILE, 'utf8');
  try {
    writeFileSync(SW_FILE, `${original}\n// e2e update ${Date.now()}\n`);
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg?.update();
    });
    await expect(page.getByText('Je k dispozici nová verze')).toBeVisible({ timeout: 20_000 });
    const reloaded = page.waitForEvent('load', { timeout: 20_000 });
    await page.locator('.lp-snackbar').getByRole('button', { name: 'Obnovit' }).click();
    await reloaded;
    await expect(page.getByRole('heading', { name: 'Přehled' })).toBeVisible();
    await waitForController(page);
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting ?? null)).toBeNull();
    await expect(page.getByText('Je k dispozici nová verze')).toBeHidden();
  } finally {
    writeFileSync(SW_FILE, original);
  }
});

test('offline without stored data: a clear offline banner', async ({ page, context }) => {
  await connectFake(page);
  await page.goto('/settings');
  await expect(page.getByText('6.7.15 (API 6.7.15)')).toBeVisible({ timeout: 30_000 });
  await waitForController(page);
  // Offline reading is off by default: nothing kept.
  expect(await offlineEntries(page)).toBe(0);
  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.getByText('Jste offline', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Data se načtou, až se připojení obnoví.', { exact: false })).toBeVisible();
    await expect(page.getByText('6.7.15 (API 6.7.15)')).toBeHidden();
  } finally {
    await context.setOffline(false);
  }
});

test('offline reading (opt-in) shows the stored answers offline and is cleared when turned off', async ({ page, context }) => {
  await connectFake(page, { offlineReading: true });
  await page.goto('/settings');
  await expect(page.getByText('6.7.15 (API 6.7.15)')).toBeVisible({ timeout: 30_000 });
  await waitForController(page);
  await expect.poll(() => offlineEntries(page)).toBeGreaterThanOrEqual(3);
  // Nothing readable in the stored data: no token, no e-mail, no version in plain text.
  const raw = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const req = indexedDB.open('lampyris-offline');
        req.onsuccess = () => {
          const all = req.result.transaction('responses', 'readonly').objectStore('responses').getAll();
          all.onsuccess = () => {
            const text = all.result
              .map((e: { key: string; data: ArrayBuffer }) => e.key + new TextDecoder().decode(e.data))
              .join('|');
            req.result.close();
            resolve(text);
          };
        };
      }),
  );
  expect(raw).not.toContain('pwa@example.invalid');
  expect(raw).not.toContain('6.7.15');
  expect(raw).not.toContain('about');
  expect(raw).not.toContain('fake-token-for-tests');

  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.getByText('6.7.15 (API 6.7.15)')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Jste offline', { exact: true })).toBeVisible();
    await expect(page.getByText(/Zobrazují se data uložená \d/)).toBeVisible();
  } finally {
    await context.setOffline(false);
  }

  await page.reload();
  await expect(page.getByText('Jste offline', { exact: true })).toBeHidden();
  const toggle = page.getByRole('switch', { name: 'Offline čtení' });
  await expect(toggle).toBeChecked();
  await toggle.uncheck({ force: true });
  await expect(toggle).not.toBeChecked();
  await expect.poll(() => offlineEntries(page)).toBe(0);
});

test('hidden amounts store nothing for offline reading', async ({ page }) => {
  await connectFake(page, { offlineReading: true, hideAmounts: true });
  const hitsBefore = upstreamHits;
  await page.goto('/settings');
  await expect(page.getByText('6.7.15 (API 6.7.15)')).toBeVisible({ timeout: 30_000 });
  expect(upstreamHits).toBeGreaterThan(hitsBefore);
  await page.waitForTimeout(500);
  expect(await offlineEntries(page)).toBe(0);
});
