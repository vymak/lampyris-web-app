/*
 * The e-mail statement sync of the web server (server/imap.mjs) against a real IMAP server: GreenMail
 * (greenmail/standalone, Apache 2.0) in Docker with a test CA, so TLS is verified as in production. A fake Firefly III
 * answers the token check. Runs with IMAP_TESTS=1 (npm run test:imap) where Docker is available; skipped otherwise
 * (e.g. in the image build).
 *
 * Covered: the HTTPS rule (loopback, X-Forwarded-Proto, refusal from a LAN address), the Firefly III token check and
 * its cache, IMAP_ALLOWED_HOSTS, login and folders, wrong password, STARTTLS (and refusal of a server without it), an
 * untrusted certificate, scanning by rule (sender, subject, extensions, ZIP always, keyword, processed ids, missing
 * folder, the message cap), acknowledging (keyword, \Seen, move into a new folder, stale UIDVALIDITY), and that no
 * credential ever reaches the server's output.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createTcpServer, type Server as TcpServer } from 'node:net';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { appendMails, buildMail, createGreenmailUser, flagsByMessageId, folderPaths, zipOf, type MailboxAccess } from './imapMail';

const ENABLED = process.env.IMAP_TESTS === '1' && spawnSync('docker', ['version'], { stdio: 'ignore' }).status === 0;
const GOOD_TOKEN = 'Bearer imap-test-token';
const PASSWORD = 'imap-secret-Pa55';
const ROOT = process.cwd();
const CONTAINER = `lampyris-imap-test-${process.pid}`;

let imaps = 0;
let imapPlain = 0;
let api = '';
let ca = '';
let firefly: Server;
let fireflyCalls = 0;
let noStartTls: TcpServer;
let noStartTlsPort = 0;
const servers: { child: ChildProcess; output: string[] }[] = [];

function lanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  return null;
}

async function startWebServer(port: number, env: Record<string, string>): Promise<void> {
  const output: string[] = [];
  const child = spawn(process.execPath, [join(ROOT, 'server/server.mjs')], { env: { ...process.env, PORT: String(port), ...env }, stdio: 'pipe' });
  child.stdout?.on('data', (d) => output.push(String(d)));
  child.stderr?.on('data', (d) => output.push(String(d)));
  servers.push({ child, output });
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('web server did not start');
}

/** The published port; Docker Desktop may list it only a moment after the container started. */
async function dockerPort(containerPort: number): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const out = spawnSync('docker', ['port', CONTAINER, `${containerPort}/tcp`], { encoding: 'utf8' }).stdout;
    const m = /:(\d+)\s*$/m.exec(out.split('\n')[0] ?? '');
    if (m) return Number(m[1]);
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no published port for ${containerPort}`);
}

const PORT = 18_960 + Math.floor(Math.random() * 30);
const untrustedPort = PORT + 40;

beforeAll(async () => {
  if (!ENABLED) return;
  const certs = spawnSync('bash', ['tools/greenmail-certs.sh', '.greenmail'], { cwd: ROOT, stdio: 'inherit' });
  if (certs.status !== 0) throw new Error('certificates');
  ca = readFileSync(join(ROOT, '.greenmail/ca.pem'), 'utf8');
  const run = spawnSync(
    'docker',
    [
      'run', '-d', '--rm', '--name', CONTAINER,
      '-p', '127.0.0.1::3993', '-p', '127.0.0.1::3143', '-p', '127.0.0.1::8080',
      '-v', `${join(ROOT, '.greenmail/greenmail.p12')}:/certs/greenmail.p12:ro`,
      '-e', 'GREENMAIL_OPTS=-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.tls.keystore.file=/certs/greenmail.p12 -Dgreenmail.tls.keystore.password=changeit -Dgreenmail.users.login=email',
      'greenmail/standalone:2.1.18',
    ],
    { encoding: 'utf8' },
  );
  if (run.status !== 0) throw new Error(`GreenMail did not start: ${run.stderr}`);
  imaps = await dockerPort(3993);
  imapPlain = await dockerPort(3143);
  api = `http://127.0.0.1:${await dockerPort(8080)}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${api}/api/service/readiness`)).ok) break;
    } catch {
      // starting
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  await createGreenmailUser(api, 'bank@example.test', PASSWORD);

  firefly = createHttpServer((req, res) => {
    fireflyCalls++;
    const ok = req.url === '/api/v1/about/user' && req.headers.authorization === GOOD_TOKEN;
    res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(ok ? { data: { id: '1', attributes: { email: 'u@example.test' } } } : { message: 'Unauthenticated.' }));
  });
  await new Promise<void>((r) => firefly.listen(0, '127.0.0.1', () => r()));
  const fireflyUrl = `http://127.0.0.1:${(firefly.address() as AddressInfo).port}`;

  // An IMAP server that offers no STARTTLS: a client must refuse to log in there.
  noStartTls = createTcpServer((socket) => {
    socket.write('* OK IMAP4rev1 test server ready\r\n');
    socket.on('data', (d) => {
      for (const line of String(d).split('\r\n').filter(Boolean)) {
        const [tag, command] = line.split(' ');
        if (command?.toUpperCase() === 'CAPABILITY') socket.write(`* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n${tag} OK done\r\n`);
        else if (command?.toUpperCase() === 'LOGOUT') socket.end(`* BYE\r\n${tag} OK bye\r\n`);
        else socket.write(`${tag} BAD unexpected\r\n`);
      }
    });
    socket.on('error', () => {});
  });
  await new Promise<void>((r) => noStartTls.listen(0, '127.0.0.1', () => r()));
  noStartTlsPort = (noStartTls.address() as AddressInfo).port;

  const env = {
    FIREFLY_URL: fireflyUrl,
    IMAP_ENABLED: 'true',
    IMAP_ALLOWED_HOSTS: `localhost:${imaps},localhost:${imapPlain},127.0.0.1:${noStartTlsPort}`,
  };
  await startWebServer(PORT, { ...env, NODE_EXTRA_CA_CERTS: join(ROOT, '.greenmail/ca.pem') });
  // The same, but without the test CA: GreenMail's certificate is not trusted there.
  await startWebServer(untrustedPort, env);
}, 120_000);

afterAll(() => {
  for (const s of servers) s.child.kill();
  firefly?.close();
  noStartTls?.close();
  if (ENABLED) spawnSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' });
});

const access = (): MailboxAccess => ({ host: 'localhost', port: imaps, user: 'bank@example.test', password: PASSWORD, ca });
const account = (over: Record<string, unknown> = {}) => ({ host: 'localhost', port: imaps, security: 'tls', user: 'bank@example.test', password: PASSWORD, ...over });

async function call(op: string, body: unknown, o: { port?: number; host?: string; token?: string | null; headers?: Record<string, string> } = {}) {
  const r = await fetch(`http://${o.host ?? '127.0.0.1'}:${o.port ?? PORT}/imap/${op}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(o.token === null ? {} : { Authorization: o.token ?? GOOD_TOKEN }),
      ...(o.headers ?? {}),
    },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json()) as Record<string, any> };
}

const RULE = { id: 'csob', from: '*@csob.cz', subject: '', folder: 'INBOX', extensions: ['gpc', 'csv', 'xml'] };

describe.skipIf(!ENABLED)('IMAP endpoints against GreenMail', () => {
  it('publishes imap: true in the config', async () => {
    const config = await (await fetch(`http://127.0.0.1:${PORT}/config.json`)).json();
    expect(config.imap).toBe(true);
  });

  it('needs a Firefly III token that the server accepts, and caches the answer', async () => {
    expect((await call('test', { account: account() }, { token: null })).json.error).toBe('firefly-auth');
    expect((await call('test', { account: account() }, { token: 'Bearer wrong' })).json.error).toBe('firefly-auth');
    const before = fireflyCalls;
    expect((await call('test', { account: account() })).status).toBe(200);
    expect((await call('test', { account: account() })).status).toBe(200);
    expect(fireflyCalls - before).toBe(1);
  });

  it('refuses plain http from a LAN address, accepts X-Forwarded-Proto: https', async () => {
    const lan = lanAddress();
    if (!lan) return;
    const plain = await call('test', { account: account() }, { host: lan });
    expect(plain.status).toBe(403);
    expect(plain.json.error).toBe('https-required');
    const proxied = await call('test', { account: account() }, { host: lan, headers: { 'X-Forwarded-Proto': 'https' } });
    expect(proxied.status).toBe(200);
  });

  it('reaches only allowed hosts', async () => {
    const r = await call('test', { account: account({ host: 'imap.example.com', port: 993 }) });
    expect(r.status).toBe(403);
    expect(r.json.error).toBe('host-not-allowed');
  });

  it('logs in, lists the folders and reports keyword support', async () => {
    const r = await call('test', { account: account() });
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    expect(r.json.keywords).toBe(true);
    expect(r.json.folders.map((f: { path: string }) => f.path)).toContain('INBOX');
  });

  it('logs in with STARTTLS on the plain port', async () => {
    const r = await call('test', { account: account({ port: imapPlain, security: 'starttls' }) });
    expect(r.status).toBe(200);
  });

  it('reports a wrong password, a server without STARTTLS and an untrusted certificate', async () => {
    expect((await call('test', { account: account({ password: 'wrong' }) })).json.error).toBe('auth-failed');
    expect((await call('test', { account: account({ host: '127.0.0.1', port: noStartTlsPort, security: 'starttls' }) })).json.error).toBe('tls');
    expect((await call('test', { account: account() }, { port: untrustedPort })).json.error).toBe('tls');
  });

  it('scans by rule, then acknowledges: keyword, \\Seen and move', async () => {
    const day = new Date();
    await appendMails(access(), [
      buildMail({
        from: 'ČSOB <vypisy@csob.cz>',
        subject: 'Výpis z účtu 1',
        messageId: 'scan-1@test',
        date: day,
        attachments: [
          { name: 'výpis.gpc', content: 'GPC-1' },
          { name: 'podminky.pdf', content: '%PDF-1.4', type: 'application/pdf' },
        ],
      }),
      buildMail({ from: 'info@csob.cz', subject: 'Výpis 2', messageId: 'scan-2@test', date: day, attachments: [{ name: 'vypis.zip', content: zipOf([{ name: 'a.xml', content: '<x/>' }]) }] }),
      buildMail({ from: 'noreply@kb.cz', subject: 'Výpis KB', messageId: 'scan-3@test', date: day, attachments: [{ name: 'kb.csv', content: 'a;b' }] }),
      buildMail({ from: 'vypisy@csob.cz', subject: 'Bez přílohy', messageId: 'scan-4@test', date: day }),
    ]);

    const first = await call('scan', { account: account(), rules: [RULE] });
    expect(first.status).toBe(200);
    expect(first.json.keywords).toBe(true);
    const ids = first.json.messages.map((m: { messageId: string }) => m.messageId);
    expect(ids).toEqual(['<scan-1@test>', '<scan-2@test>']);
    const [one, two] = first.json.messages;
    expect(one.attachments.map((a: { name: string }) => a.name)).toEqual(['výpis.gpc']);
    expect(Buffer.from(one.attachments[0].content, 'base64').toString()).toBe('GPC-1');
    expect(one.ruleId).toBe('csob');
    expect(one.from).toBe('vypisy@csob.cz');
    expect(two.attachments[0].name).toBe('vypis.zip');

    // The subject filter and the processed ids of a browser without keywords.
    const bySubject = await call('scan', { account: account(), rules: [{ ...RULE, subject: 'VYPIS Z UCTU' }] });
    expect(bySubject.json.messages.map((m: { messageId: string }) => m.messageId)).toEqual(['<scan-1@test>']);
    const withProcessed = await call('scan', { account: account(), rules: [RULE], processed: ['<scan-1@test>'] });
    expect(withProcessed.json.messages.map((m: { messageId: string }) => m.messageId)).toEqual(['<scan-2@test>']);

    // A missing folder is reported per folder; the rest still scans.
    const missing = await call('scan', { account: account(), rules: [RULE, { ...RULE, id: 'x', folder: 'Neni' }] });
    expect(missing.json.folderErrors).toEqual([{ folder: 'Neni', error: 'folder-missing' }]);
    expect(missing.json.messages).toHaveLength(2);

    const ack = await call('ack', { account: account(), messages: [{ folder: 'INBOX', uid: one.uid, uidValidity: one.uidValidity }], markSeen: true, moveTo: 'Lampyris/Importováno' });
    expect(ack.status).toBe(200);
    expect(ack.json.keywords).toBe(true);
    expect(ack.json.results).toEqual([{ folder: 'INBOX', uid: one.uid, ok: true }]);
    const moved = (await folderPaths(access())).find((p) => p.startsWith('Lampyris') && p.endsWith('Importováno'));
    expect(moved).toBeTruthy();
    expect((await flagsByMessageId(access(), moved!)).get('scan-1@test')).toEqual(expect.arrayContaining(['$LampyrisImported', '\\Seen']));

    // Without moving: only the keyword, still in the inbox, never found again.
    await call('ack', { account: account(), messages: [{ folder: 'INBOX', uid: two.uid, uidValidity: two.uidValidity }], markSeen: false, moveTo: null });
    const inbox = await flagsByMessageId(access());
    expect(inbox.get('scan-2@test')).toEqual(['$LampyrisImported']);
    expect(inbox.get('scan-3@test')).toEqual([]);
    const empty = await call('scan', { account: account(), rules: [RULE] });
    expect(empty.json.messages).toEqual([]);
    expect(empty.json.stats).toEqual({ searched: 3, matched: 2, processed: 1, otherAttachments: [] });

    // A stale UIDVALIDITY touches nothing.
    const stale = await call('ack', { account: account(), messages: [{ folder: 'INBOX', uid: two.uid, uidValidity: '1' }] });
    expect(stale.json.results[0]).toMatchObject({ ok: false, error: 'stale' });
  }, 60_000);

  it('sends the text of an e-mail only for a rule with card payments', async () => {
    await createGreenmailUser(api, 'cards@example.test', PASSWORD);
    const cards = { ...access(), user: 'cards@example.test' };
    await appendMails(cards, [buildMail({ from: 'ČSOB <noreply@csob.cz>', subject: 'Moje info - Platba kartou', messageId: 'card-1@test', text: 'text', html: '<p>Částka transakce</p>' })]);
    const mailbox = account({ user: 'cards@example.test' });
    expect((await call('scan', { account: mailbox, rules: [RULE] })).json.messages).toEqual([]);
    const r = await call('scan', { account: mailbox, rules: [{ ...RULE, extensions: [], cardPayments: true }] });
    expect(r.json.messages).toHaveLength(1);
    expect(r.json.messages[0]).toMatchObject({ attachments: [], body: { html: true } });
    expect(r.json.messages[0].body.text.trim()).toBe('<p>Částka transakce</p>');
    expect((await call('scan', { account: mailbox, rules: [{ ...RULE, extensions: [] }] })).status).toBe(400);
  }, 60_000);

  it('returns an e-mail that is there twice only once, whatever case INBOX has', async () => {
    await createGreenmailUser(api, 'twice@example.test', PASSWORD);
    const mail = buildMail({ from: 'vypisy@csob.cz', subject: 'Výpis', messageId: 'twice@test', attachments: [{ name: 'v.gpc', content: 'G' }] });
    await appendMails({ ...access(), user: 'twice@example.test' }, [mail, mail]);
    const r = await call('scan', { account: account({ user: 'twice@example.test' }), rules: [RULE, { ...RULE, id: 'b', folder: 'inbox' }] });
    expect(r.json.messages.map((m: { messageId: string }) => m.messageId)).toEqual(['<twice@test>']);
    expect(r.json.folderErrors).toEqual([]);
  }, 60_000);

  it('returns at most 20 messages per scan and says more are waiting', async () => {
    await createGreenmailUser(api, 'many@example.test', PASSWORD);
    const many = { ...access(), user: 'many@example.test' };
    await appendMails(many, Array.from({ length: 22 }, (_, i) => buildMail({ from: 'vypisy@csob.cz', subject: `Výpis ${i}`, messageId: `many-${i}@test`, attachments: [{ name: `v${i}.gpc`, content: `G${i}` }] })));
    const r = await call('scan', { account: account({ user: 'many@example.test' }), rules: [RULE] });
    expect(r.json.messages).toHaveLength(20);
    expect(r.json.more).toBe(true);
    // The newest ones, so e-mails that cannot be finished never block the new ones; shown oldest first.
    expect(r.json.messages[0].messageId).toBe('<many-2@test>');
    expect(r.json.messages[19].messageId).toBe('<many-21@test>');
  }, 60_000);

  it('never prints a credential', () => {
    const all = servers.flatMap((s) => s.output).join('');
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toContain('bank@example.test');
    expect(all).not.toContain('imap-test-token');
  });
});
