#!/usr/bin/env node
/*
 * Lampyris web server: serves the built app (dist/) and forwards the app's API calls to Firefly III.
 *
 * Browsers cannot call Firefly III directly (it sends no CORS headers), so the app calls
 *   /proxy/api/v1/<path>
 * on this server, which forwards the request to <Firefly III>/api/v1/<path> with the user's own token. The token
 * stays in the user's browser and only passes through; it is never stored or logged here.
 *
 * Environment:
 *   PORT              port to listen on (default 8080)
 *   FIREFLY_URL       fixed Firefly III address (e.g. http://firefly:8080). When set, the app does not ask for an
 *                     address and every request goes there. Recommended whenever the app is reachable from the
 *                     internet, so this server cannot be used to reach other hosts.
 *   ALLOWED_SERVERS   without FIREFLY_URL: comma-separated list of allowed server origins
 *                     (e.g. https://money.example.com,http://192.168.0.10:8080). Unset = any http(s) server.
 *   UPSTREAM_TIMEOUT  seconds to wait for Firefly III (default 60)
 *   DEMO_ENABLED      false = hide "Try the demo" (an installation only for real data); default true
 *   IMAP_ENABLED      true = e-mail statement sync (/imap/*, see imap.mjs); needs FIREFLY_URL. Default false
 *   IMAP_ALLOWED_HOSTS  comma-separated mail servers ("host" = ports 993/143, "host:port"); unset = any host, 993/143
 *   IMAP_REQUIRE_HTTPS  false turns off the HTTPS check of /imap/* (tests only); default true
 *
 * PWA: /sw.js and the manifests are sent with no-cache (sw.js also with Service-Worker-Allowed: /); POST /share-target
 * is normally answered by the service worker and reaches this server only without one (see shareTarget()).
 *
 * Node 22+ (global fetch, web streams). The only npm dependency is imapflow, loaded when IMAP_ENABLED=true.
 */
import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, dirname } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createImapHandler, imapConfig } from './imap.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = resolve(process.env.DIST_DIR ?? join(ROOT, 'dist'));
const PORT = Number(process.env.PORT ?? 8080);
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT ?? 60) * 1000;
const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  } catch {
    return 'dev';
  }
})();

/** "https://host:port/base" without a trailing slash, or null when not an http(s) URL. */
function normalizeServer(value) {
  if (!value) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  let path = url.pathname.replace(/\/+$/, '');
  if (path.endsWith('/api/v1')) path = path.slice(0, -'/api/v1'.length);
  return `${url.protocol}//${url.host}${path}`;
}

const FIXED_SERVER = normalizeServer(process.env.FIREFLY_URL);
if (process.env.FIREFLY_URL && !FIXED_SERVER) {
  console.error('FIREFLY_URL is not a valid http(s) address');
  process.exit(1);
}
const DEMO_ENABLED = !/^(false|0|no|off)$/i.test((process.env.DEMO_ENABLED ?? 'true').trim());
const ALLOWED = (process.env.ALLOWED_SERVERS ?? '')
  .split(',')
  .map((s) => normalizeServer(s))
  .filter(Boolean);

function serverAllowed(server) {
  if (FIXED_SERVER) return server === FIXED_SERVER;
  if (ALLOWED.length === 0) return true;
  return ALLOWED.some((a) => server === a || server.startsWith(a + '/'));
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; " +
    "connect-src 'self' https://generativelanguage.googleapis.com; object-src 'none'; frame-src 'self' blob:; base-uri 'none'; form-action 'self'; " +
    "worker-src 'self'; manifest-src 'self'; " +
    "frame-ancestors 'none'",
};

function sendJson(res, status, body, extra = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...extra });
  res.end(JSON.stringify(body));
}

/** A failure of the proxy itself: the app maps X-Lampyris-Error to its own messages. */
function proxyError(res, status, error, upstreamStatus = 0) {
  sendJson(res, status, { message: error }, {
    'X-Lampyris-Error': error,
    'X-Lampyris-Upstream-Status': String(upstreamStatus),
  });
}

// Request headers passed to Firefly III as they are. Extra headers the user set up for a proxy in front of their
// server (Cloudflare Access and the like) come as X-Lampyris-Fwd-<Name> and are passed as <Name>.
const PASS_REQUEST_HEADERS = ['authorization', 'accept', 'content-type', 'content-length', 'content-disposition'];
const FWD_PREFIX = 'x-lampyris-fwd-';
const RESERVED = new Set(['host', 'authorization', 'accept', 'content-type', 'content-length', 'connection', 'cookie', 'transfer-encoding']);
const PASS_RESPONSE_HEADERS = ['content-type', 'content-length', 'content-disposition', 'date', 'x-ratelimit-limit', 'x-ratelimit-remaining'];

/** The custom headers of a request (X-Lampyris-Fwd-<Name>) as { name: value } for Firefly III. */
function forwardedHeaders(req) {
  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (!name.startsWith(FWD_PREFIX)) continue;
    const real = name.slice(FWD_PREFIX.length);
    if (real && !RESERVED.has(real) && typeof value === 'string') headers[real] = value;
  }
  return headers;
}

/**
 * A response header value Node can send, or null to leave it out. Firefly III sends the file name of an attachment
 * raw in Content-Disposition ("účtenka.png" as UTF-8 bytes), and res.writeHead throws on such a value next to a
 * Content-Length, which failed the whole download. Non-ASCII Content-Disposition is rewritten per RFC 6266 (ASCII
 * fallback + filename*); other non-ASCII values are dropped (the passed headers are ASCII by definition).
 */
function headerValue(name, value) {
  if (/^[\t\x20-\x7e]*$/.test(value)) return value;
  if (name !== 'content-disposition') return null;
  // fetch hands header bytes over as Latin-1 characters: turn them back into the UTF-8 text.
  const text = /[^\x00-\xff]/.test(value) ? value : Buffer.from(value, 'latin1').toString('utf8');
  const type = text.split(';')[0].trim() || 'attachment';
  const fileName = /filename="([^"]*)"/i.exec(text)?.[1] ?? /filename=([^;]*)/i.exec(text)?.[1]?.trim();
  if (!fileName) return /^[\x20-\x7e]*$/.test(type) ? type : 'attachment';
  const ascii = fileName.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '_').trim() || 'file';
  return `${/^[\x20-\x7e]*$/.test(type) ? type : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

async function proxy(req, res, apiPath) {
  const server = FIXED_SERVER ?? normalizeServer(req.headers['x-lampyris-server']);
  if (!server) return proxyError(res, 400, 'no-server');
  if (!serverAllowed(server)) return proxyError(res, 403, 'server-not-allowed');

  const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  const target = `${server}/api/v1/${apiPath}${query}`;

  const headers = {};
  for (const name of PASS_REQUEST_HEADERS) {
    const value = req.headers[name];
    if (value !== undefined) headers[name] = value;
  }
  Object.assign(headers, forwardedHeaders(req));
  headers['user-agent'] = `Lampyris-Web/${VERSION}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  // The browser went away before the answer was sent: stop waiting for Firefly III. (Not req's 'close': that fires as
  // soon as the request body has been read, which aborted every write.)
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  let upstream;
  try {
    upstream = await fetch(target, {
      method: req.method,
      headers,
      body: hasBody ? Readable.toWeb(req) : undefined,
      duplex: hasBody ? 'half' : undefined,
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    if (res.headersSent) return res.destroy();
    return proxyError(res, 502, controller.signal.aborted ? 'timeout' : 'network');
  }

  // A redirect means a wrong address (http vs https) or a login page of a proxy in front of the server. Never pass
  // it on: the browser would follow it.
  if (upstream.status >= 300 && upstream.status < 400) {
    clearTimeout(timer);
    return proxyError(res, 502, 'redirect', upstream.status);
  }

  const out = { ...SECURITY_HEADERS, 'Cache-Control': 'no-store' };
  for (const name of PASS_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    const safe = value === null ? null : headerValue(name, value);
    if (safe !== null) out[name] = safe;
  }
  out['X-Lampyris-Upstream-Status'] = String(upstream.status);
  res.writeHead(upstream.status, out);
  if (!upstream.body) {
    clearTimeout(timer);
    return res.end();
  }
  try {
    for await (const chunk of upstream.body) res.write(chunk);
    res.end();
  } catch {
    res.destroy();
  } finally {
    clearTimeout(timer);
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

function serveFile(req, res, file, cache, extra = {}) {
  const stat = statSync(file);
  const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Cache-Control': cache, ...SECURITY_HEADERS, ...extra });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { message: 'method not allowed' });
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return sendJson(res, 400, { message: 'bad path' });
  }
  const file = normalize(join(DIST, decoded));
  if (file.startsWith(DIST) && existsSync(file) && statSync(file).isFile()) {
    // Vite puts content-hashed files into /assets: cache them for a year.
    // Everything else (index.html, the manifests, icons) is revalidated on every use.
    const cache = decoded.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    // The service worker: always checked for a new version; its scope is the whole app.
    const extra = decoded === '/sw.js' ? { 'Service-Worker-Allowed': '/' } : {};
    return serveFile(req, res, file, cache, extra);
  }
  if (decoded.startsWith('/assets/')) return sendJson(res, 404, { message: 'not found' });
  // Client-side routes: every other path gets the app.
  const index = join(DIST, 'index.html');
  if (!existsSync(index)) return sendJson(res, 503, { message: 'app not built (npm run build)' });
  return serveFile(req, res, index, 'no-cache');
}

/**
 * The Web Share Target of the installed app (manifest "share_target": POST /share-target, multipart). Normally the
 * service worker answers it and stores the shared files in the browser (public/sw.js). This answer is only reached
 * without an active worker (the very first start, plain http, a browser without service workers): the files cannot
 * be kept here (nothing is stored on the server), so the body is discarded and the receipts screen opens empty.
 */
function shareTarget(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { message: 'method not allowed' });
  req.resume();
  res.writeHead(303, { Location: '/receipts?shared=1', 'Cache-Control': 'no-store', 'Content-Length': 0, ...SECURITY_HEADERS });
  res.end();
}

const IMAP = imapConfig(process.env, FIXED_SERVER);
if (IMAP.misconfigured) console.warn('IMAP_ENABLED=true needs FIREFLY_URL: the e-mail statement sync stays off');
const imapHandler = createImapHandler({ config: IMAP, fixedServer: FIXED_SERVER, version: VERSION, sendJson, forwardedHeaders });

const server = createServer((req, res) => {
  const pathname = (req.url ?? '/').split('?')[0];
  if (pathname === '/healthz') return sendJson(res, 200, { ok: true });
  if (pathname === '/share-target') return shareTarget(req, res);
  if (pathname === '/config.json') {
    return sendJson(res, 200, { fixedServer: FIXED_SERVER, version: VERSION, demo: DEMO_ENABLED, imap: IMAP.enabled });
  }
  const imap = pathname.match(/^\/imap\/([a-z]+)$/);
  if (imap || pathname.startsWith('/imap/')) {
    if (!imapHandler || !imap) return sendJson(res, 404, { error: 'imap-disabled' }, { 'X-Lampyris-Error': 'imap-disabled' });
    imapHandler(req, res, imap[1]).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: 'imap-error' });
      else res.destroy();
    });
    return;
  }
  const m = pathname.match(/^\/proxy\/api\/v1\/(.*)$/);
  if (m) {
    proxy(req, res, m[1]).catch(() => {
      if (!res.headersSent) proxyError(res, 502, 'network');
      else res.destroy();
    });
    return;
  }
  serveStatic(req, res, pathname);
});

server.requestTimeout = 0; // uploads and exports may take long; upstream has its own timeout
server.listen(PORT, () => {
  const mode = FIXED_SERVER ? `fixed server ${FIXED_SERVER}` : ALLOWED.length ? `allowed: ${ALLOWED.join(', ')}` : 'any server';
  const imap = IMAP.enabled ? `, e-mail sync on${IMAP.allowedHosts.length ? ` (${IMAP.allowedHosts.length} allowed hosts)` : ''}${IMAP.requireHttps ? '' : ', HTTPS check OFF'}` : '';
  console.log(`Lampyris web ${VERSION} on port ${PORT} (${mode}${imap})`);
});

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
