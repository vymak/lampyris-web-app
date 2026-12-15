#!/usr/bin/env node
/*
 * The Firefly III the e-mail sync e2e tests need: only the token check of the IMAP endpoints
 * (GET /api/v1/about/user) for the test token. The app itself runs in Demo mode, so nothing else is asked here.
 */
import { createServer } from 'node:http';

const PORT = Number(process.env.PORT ?? 8098);
export const E2E_IMAP_TOKEN = 'Bearer e2e-imap-token';

createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end('{"ok":true}');
  }
  const ok = req.url === '/api/v1/about/user' && req.headers.authorization === E2E_IMAP_TOKEN;
  res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(ok ? { data: { type: 'users', id: '1', attributes: { email: 'e2e@example.invalid' } } } : { message: 'Unauthenticated.' }));
}).listen(PORT, '127.0.0.1');
