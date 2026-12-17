/*
 * The web server's PWA parts (server/server.mjs): the service worker and the manifests are revalidated on every use,
 * the worker may control the whole app, the CSP allows it, and POST /share-target without an active worker lands on
 * the receipts screen instead of failing.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { request } from 'node:http';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const PORT = 18_960 + Math.floor(Math.random() * 30);
const base = `http://127.0.0.1:${PORT}`;
let web: ChildProcess;
let dist: string;

beforeAll(async () => {
  // A minimal build folder, so the test does not depend on dist/ being built.
  dist = mkdtempSync(join(tmpdir(), 'lampyris-pwa-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Lampyris</title>');
  writeFileSync(join(dist, 'assets', 'index-abc.js'), 'console.log(1)');
  copyFileSync(join(process.cwd(), 'public/sw.js'), join(dist, 'sw.js'));
  copyFileSync(join(process.cwd(), 'public/manifest.webmanifest'), join(dist, 'manifest.webmanifest'));
  copyFileSync(join(process.cwd(), 'public/manifest.cs.webmanifest'), join(dist, 'manifest.cs.webmanifest'));
  web = spawn(process.execPath, [join(process.cwd(), 'server/server.mjs')], { env: { ...process.env, PORT: String(PORT), DIST_DIR: dist }, stdio: 'pipe' });
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('web server did not start');
});

afterAll(() => {
  web?.kill();
  rmSync(dist, { recursive: true, force: true });
  rmSync(`${dist}-old`, { recursive: true, force: true });
});

describe('web server PWA', () => {
  it('serves the service worker uncached with the whole app as its scope', async () => {
    const r = await fetch(`${base}/sw.js`);
    expect(r.status).toBe(200);
    expect(r.headers.get('Content-Type')).toContain('text/javascript');
    expect(r.headers.get('Cache-Control')).toBe('no-cache');
    expect(r.headers.get('Service-Worker-Allowed')).toBe('/');
  });

  it('serves both manifests as application/manifest+json, uncached', async () => {
    for (const path of ['/manifest.webmanifest', '/manifest.cs.webmanifest']) {
      const r = await fetch(`${base}${path}`);
      expect(r.status).toBe(200);
      expect(r.headers.get('Content-Type')).toBe('application/manifest+json');
      expect(r.headers.get('Cache-Control')).toBe('no-cache');
      expect((await r.json()).share_target.action).toBe('/share-target');
    }
  });

  it('keeps hashed assets immutable and other files revalidated', async () => {
    expect((await fetch(`${base}/assets/index-abc.js`)).headers.get('Cache-Control')).toContain('immutable');
    expect((await fetch(`${base}/index.html`)).headers.get('Cache-Control')).toBe('no-cache');
  });

  it('serves nothing outside the build folder, a folder with the same beginning included', async () => {
    mkdirSync(`${dist}-old`);
    writeFileSync(join(`${dist}-old`, 'secret.txt'), 'SECRET');
    // The path exactly as written: fetch() would resolve ".." before sending it.
    const body = await new Promise<string>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: PORT, path: `/../${basename(dist)}-old/secret.txt` }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve(text));
      });
      req.on('error', reject);
      req.end();
    });
    expect(body).toContain('<title>Lampyris</title>');
    expect(body).not.toContain('SECRET');
  });

  it('allows the worker and the manifest in the CSP', async () => {
    const csp = (await fetch(`${base}/`)).headers.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("worker-src 'self'");
    expect(csp).toContain("manifest-src 'self'");
  });

  it('answers POST /share-target without a worker with a redirect to the receipts', async () => {
    const form = new FormData();
    form.append('title', 'Účtenka');
    form.append('files', new Blob([new Uint8Array(200_000)], { type: 'image/jpeg' }), 'uctenka.jpg');
    const r = await fetch(`${base}/share-target`, { method: 'POST', body: form, redirect: 'manual' });
    expect(r.status).toBe(303);
    expect(r.headers.get('Location')).toBe('/receipts?shared=1');
    expect(r.headers.get('Cache-Control')).toBe('no-store');
    // The server keeps answering afterwards (the discarded body did not block the connection).
    expect((await fetch(`${base}/healthz`)).ok).toBe(true);
  });

  it('redirects GET /share-target too and refuses other methods', async () => {
    const r = await fetch(`${base}/share-target`, { redirect: 'manual' });
    expect(r.status).toBe(303);
    expect((await fetch(`${base}/share-target`, { method: 'PUT', body: 'x' })).status).toBe(405);
  });
});
