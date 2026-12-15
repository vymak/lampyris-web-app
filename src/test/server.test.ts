/*
 * The web server (server/server.mjs) against a fake Firefly III: request bodies reach the server (a write must not be
 * aborted once its body was read), redirects and unreachable servers are reported, the allow-list holds, the token
 * is passed on, and the security headers are set.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

let upstream: Server;
let upstreamUrl = '';
const seen: { method: string; url: string; auth?: string; body: string; extra?: string }[] = [];

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => resolve(body));
  });
}

async function startWebServer(port: number, env: Record<string, string>): Promise<ChildProcess> {
  const child = spawn(process.execPath, [join(process.cwd(), 'server/server.mjs')], { env: { ...process.env, PORT: String(port), ...env }, stdio: 'pipe' });
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) return child;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('web server did not start');
}

let web: ChildProcess;
let allowListed: ChildProcess;
const PORT = 18_900 + Math.floor(Math.random() * 50);

beforeAll(async () => {
  upstream = createServer(async (req, res) => {
    const body = await readBody(req);
    seen.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body, extra: req.headers['cf-access-client-id'] as string | undefined });
    if (req.url?.startsWith('/api/v1/redirect')) {
      res.writeHead(302, { Location: '/login' });
      return res.end();
    }
    if (req.url?.startsWith('/api/v1/attachments/1/download')) {
      // Like Firefly III: the file name raw (UTF-8 bytes) in Content-Disposition, next to a Content-Length.
      const file = Buffer.from('file bytes');
      req.socket.end(
        Buffer.concat([
          Buffer.from(`HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: ${file.length}\r\nConnection: close\r\n`),
          Buffer.concat([Buffer.from('Content-Disposition: attachment; filename="'), Buffer.from('účtenka.png', 'utf8'), Buffer.from('"\r\n\r\n')]),
          file,
        ]),
      );
      return;
    }
    if (req.url?.startsWith('/api/v1/slow')) {
      // Answers after a while, with a body streamed in parts.
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      }, 300);
      return;
    }
    res.writeHead(req.method === 'POST' ? 200 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ method: req.method, received: body }));
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  web = await startWebServer(PORT, {});
  allowListed = await startWebServer(PORT + 1, { ALLOWED_SERVERS: 'https://money.example.com', DEMO_ENABLED: 'false' });
});

afterAll(() => {
  web?.kill();
  allowListed?.kill();
  upstream?.close();
});

const proxy = (path: string, init: RequestInit = {}, port = PORT) =>
  fetch(`http://127.0.0.1:${port}/proxy/api/v1/${path}`, {
    ...init,
    headers: { 'X-Lampyris-Server': upstreamUrl, Authorization: 'Bearer test-token', Accept: 'application/json', ...(init.headers ?? {}) },
  });

describe('web server proxy', () => {
  it('forwards a POST body and returns the answer (regression: writes were aborted)', async () => {
    const body = JSON.stringify({ transactions: [{ type: 'transfer', amount: '7', description: 'x'.repeat(5000) }] });
    const r = await proxy('transactions', { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });
    expect(r.status).toBe(200);
    const json = await r.json();
    expect(json.received).toBe(body);
    expect(seen.at(-1)?.auth).toBe('Bearer test-token');
  });

  it('forwards PUT and DELETE', async () => {
    expect((await proxy('accounts/1', { method: 'PUT', body: '{"name":"a"}', headers: { 'Content-Type': 'application/json' } })).status).toBe(200);
    expect((await proxy('accounts/1', { method: 'DELETE', headers: { 'Content-Type': 'application/json' } })).status).toBe(200);
    expect(seen.at(-1)?.method).toBe('DELETE');
  });

  it('passes a download whose file name is not ASCII (regression: "účtenka.png" failed the download)', async () => {
    const r = await proxy('attachments/1/download');
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('file bytes');
    expect(r.headers.get('Content-Disposition')).toBe(`attachment; filename="uctenka.png"; filename*=UTF-8''${encodeURIComponent('účtenka.png')}`);
  });

  it('waits for a slow answer', async () => {
    const r = await proxy('slow', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    expect(r.status).toBe(200);
  });

  it('keeps the query string and passes extra headers', async () => {
    await proxy('transactions?page=2&type=withdrawal', { headers: { 'X-Lampyris-Fwd-CF-Access-Client-Id': 'abc' } });
    expect(seen.at(-1)?.url).toBe('/api/v1/transactions?page=2&type=withdrawal');
    expect(seen.at(-1)?.extra).toBe('abc');
  });

  it('reports a redirect instead of following it', async () => {
    const r = await proxy('redirect');
    expect(r.status).toBe(502);
    expect(r.headers.get('X-Lampyris-Error')).toBe('redirect');
    expect(r.headers.get('X-Lampyris-Upstream-Status')).toBe('302');
  });

  it('reports an unreachable server', async () => {
    const r = await fetch(`http://127.0.0.1:${PORT}/proxy/api/v1/about`, { headers: { 'X-Lampyris-Server': 'http://127.0.0.1:9' } });
    expect(r.status).toBe(502);
    expect(r.headers.get('X-Lampyris-Error')).toBe('network');
  });

  it('refuses servers outside ALLOWED_SERVERS', async () => {
    const r = await proxy('about', {}, PORT + 1);
    expect(r.status).toBe(403);
    expect(r.headers.get('X-Lampyris-Error')).toBe('server-not-allowed');
  });

  it('sends the security headers and the config', async () => {
    const r = await fetch(`http://127.0.0.1:${PORT}/config.json`);
    expect(r.headers.get('Content-Security-Policy')).toContain("connect-src 'self' https://generativelanguage.googleapis.com");
    expect(r.headers.get('X-Frame-Options')).toBe('DENY');
    const config = await r.json();
    expect(config.fixedServer).toBeNull();
    expect(config.demo).toBe(true);
    expect(config.imap).toBe(false);
  });

  it('keeps the e-mail sync off by default (IMAP_ENABLED unset)', async () => {
    const r = await fetch(`http://127.0.0.1:${PORT}/imap/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(r.status).toBe(404);
    expect(r.headers.get('X-Lampyris-Error')).toBe('imap-disabled');
  });

  it('hides the demo with DEMO_ENABLED=false', async () => {
    const r = await fetch(`http://127.0.0.1:${PORT + 1}/config.json`);
    expect((await r.json()).demo).toBe(false);
  });
});
