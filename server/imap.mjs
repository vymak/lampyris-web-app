/*
 * E-mail statement sync: the web server reads bank statements from the user's mailbox over IMAP (the browser cannot
 * open TCP connections). Off unless IMAP_ENABLED=true and FIREFLY_URL is set.
 *
 *   POST /imap/test   log in, list the folders, say whether the server keeps custom keywords
 *   POST /imap/scan   messages matching the rules and not marked yet, with their statement attachments (Base64)
 *                     and, for rules with card payments, the text of the message
 *   POST /imap/ack    mark messages as processed: keyword $LampyrisImported, optionally \Seen, optionally move
 *
 * The mailbox credentials come with every request from the browser (where they are stored encrypted) and are
 * forgotten when the request ends: never stored, never logged, never part of an error. Every request must
 *   - come over HTTPS: X-Forwarded-Proto (or Forwarded) https from a trusted reverse proxy (TRUST_PROXY, see
 *     netGuard.mjs; the value the proxy appended counts, not one the client sent), a direct TLS socket, or a loopback
 *     client without forwarded headers (development and tests); IMAP_REQUIRE_HTTPS=false turns the check off for tests;
 *   - carry a Firefly III token that FIREFLY_URL accepts (GET /api/v1/about/user, a positive answer is cached for a
 *     few minutes), so knowing the app's address is not enough to use this server as an IMAP client;
 *   - name a mail server allowed by IMAP_ALLOWED_HOSTS ("host" = ports 993 and 143, "host:port" = that port).
 *     Without it any host name on port 993 or 143 that resolves only to public addresses: no IP literal, nothing in
 *     the local networks, loopback or link-local, and the connection goes to the address checked (no second DNS
 *     lookup that could answer differently), with the certificate verified against the name.
 * The connection is TLS (port 993) or STARTTLS, which must succeed (a server without STARTTLS is refused); the
 * certificate is verified. Errors are short codes the app maps to its own texts.
 */
import { createHash } from 'node:crypto';
import { matchRule, normalizeExtensions, wantedAttachment } from './imapRules.mjs';
import { isTrustedProxy, parseTrustProxy, publicAddresses } from './netGuard.mjs';

export const KEYWORD = '$LampyrisImported';

const LIMITS = {
  body: 1024 * 1024,
  sessions: 4,
  rules: 20,
  processed: 5000,
  candidates: 5000,
  messages: 20,
  fileBytes: 5 * 1024 * 1024,
  bodyBytes: 1024 * 1024,
  totalBytes: 20 * 1024 * 1024,
  ack: 200,
  deadline: { test: 30_000, scan: 120_000, ack: 60_000 },
};
const AUTH_CACHE_MS = 5 * 60_000;
const DEFAULT_PORTS = [993, 143];

const isTrue = (v, fallback) => (v === undefined || v.trim() === '' ? fallback : /^(true|1|yes|on)$/i.test(v.trim()));

/** "host" or "host:port" entries of IMAP_ALLOWED_HOSTS. */
export function parseAllowedHosts(value) {
  const out = [];
  for (const raw of String(value ?? '').split(',')) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    const m = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/.exec(entry);
    if (m) out.push({ host: m[1], port: m[2] ? Number(m[2]) : null });
  }
  return out;
}

/** The IMAP part of the environment. */
export function imapConfig(env, fixedServer) {
  const wanted = isTrue(env.IMAP_ENABLED, false);
  return {
    enabled: wanted && !!fixedServer,
    misconfigured: wanted && !fixedServer,
    requireHttps: isTrue(env.IMAP_REQUIRE_HTTPS, true),
    allowedHosts: parseAllowedHosts(env.IMAP_ALLOWED_HOSTS),
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
  };
}

export function hostAllowed(config, host, port) {
  if (config.allowedHosts.length === 0) return DEFAULT_PORTS.includes(port);
  return config.allowedHosts.some((a) => a.host === host && (a.port === null ? DEFAULT_PORTS.includes(port) : a.port === port));
}

function isLoopback(address) {
  const a = String(address ?? '');
  return a === '::1' || a.startsWith('127.') || a.startsWith('::ffff:127.');
}

/** The last entry of a comma-separated header: the one the nearest proxy appended. */
const lastEntry = (value) => String(value ?? '').split(',').map((v) => v.trim()).filter(Boolean).at(-1) ?? '';

/**
 * Whether the browser reached this server over HTTPS (see the top of the file). Forwarded headers count only from a
 * trusted proxy ([trust], TRUST_PROXY), and only their last entry: a proxy appends its own value to what the client
 * sent. A loopback client without forwarded headers is local development or a test.
 */
export function cameOverHttps(req, trust = parseTrustProxy(undefined)) {
  if (req.socket?.encrypted) return true;
  const remote = req.socket?.remoteAddress;
  const xfp = req.headers['x-forwarded-proto'];
  const forwarded = req.headers.forwarded;
  if (xfp === undefined && forwarded === undefined) return isLoopback(remote);
  if (!isTrustedProxy(trust, remote)) return false;
  if (xfp !== undefined) return lastEntry(xfp).toLowerCase() === 'https';
  return /(?:^|;)\s*proto="?https"?\s*(?:;|$)/i.test(lastEntry(forwarded));
}

/** The error code for an ImapFlow (or socket/TLS) failure. Never the message: it may contain the user name. */
export function imapErrorCode(e) {
  if (e?.authenticationFailed || e?.serverResponseCode === 'AUTHENTICATIONFAILED') return 'auth-failed';
  const code = String(e?.code ?? '');
  if (['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT', 'ETIMEOUT', 'ETIMEDOUT'].includes(code)) return 'timeout';
  if (
    e?.tlsFailed ||
    /^(ERR_TLS|ERR_SSL|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|HOSTNAME_MISMATCH|EPROTO)/.test(code) ||
    code === 'STARTTLS_INJECTION'
  ) {
    return 'tls';
  }
  if (e?.mailboxMissing || code === 'NotFound') return 'folder-missing';
  if (
    ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'EPIPE', 'NoConnection', 'EConnectionClosed', 'ClosedAfterConnectText', 'ClosedAfterConnectTLS'].includes(code)
  ) {
    return 'connect-failed';
  }
  return 'imap-error';
}

class RequestError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

async function readJson(req) {
  if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) throw new RequestError(415, 'bad-request');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > LIMITS.body) throw new RequestError(413, 'too-large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError(400, 'bad-request');
  }
}

const HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const str = (v, max) => (typeof v === 'string' && v.length <= max ? v : null);

/** The mailbox of a request, or a 400. */
function accountOf(body) {
  const a = body?.account;
  const host = str(a?.host, 253)?.trim().toLowerCase();
  const port = Number(a?.port);
  const security = a?.security;
  const user = str(a?.user, 320);
  const password = str(a?.password, 1024);
  if (!host || !HOST_RE.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) throw new RequestError(400, 'bad-request');
  if (security !== 'tls' && security !== 'starttls') throw new RequestError(400, 'bad-request');
  if (!user || !password) throw new RequestError(400, 'bad-request');
  return { host, port, security, user, password };
}

function rulesOf(body) {
  const list = Array.isArray(body?.rules) ? body.rules : null;
  if (!list || list.length === 0 || list.length > LIMITS.rules) throw new RequestError(400, 'bad-request');
  return list.map((r) => {
    const id = str(r?.id, 64);
    const from = str(r?.from, 200)?.trim();
    const subject = str(r?.subject ?? '', 200) ?? '';
    const named = (str(r?.folder ?? 'INBOX', 300) ?? '').trim() || 'INBOX';
    // INBOX is the same folder in any case.
    const folder = named.toUpperCase() === 'INBOX' ? 'INBOX' : named;
    const extensions = normalizeExtensions(r?.extensions);
    const cardPayments = r?.cardPayments === true;
    if (!id || !from || (extensions.length === 0 && !cardPayments)) throw new RequestError(400, 'bad-request');
    return { id, from, subject, folder, extensions, cardPayments };
  });
}

/** Leaf parts of a BODYSTRUCTURE that are attachments with a file name. */
function attachmentParts(node, out = []) {
  if (!node) return out;
  if (Array.isArray(node.childNodes) && node.childNodes.length > 0) {
    for (const child of node.childNodes) attachmentParts(child, out);
    return out;
  }
  const name = node.dispositionParameters?.filename ?? node.parameters?.name;
  if (name && node.part) out.push({ part: node.part, name: String(name), size: Number(node.size ?? 0), encoding: String(node.encoding ?? '').toLowerCase() });
  return out;
}

/** The part with the message's own text: the first HTML one, otherwise plain text; null when there is none. */
export function bodyPart(root) {
  const found = { html: null, text: null };
  const walk = (node) => {
    // A forwarded message is an attachment, not the text of this one.
    if (!node || node.type === 'message/rfc822') return;
    if (Array.isArray(node.childNodes) && node.childNodes.length > 0) return node.childNodes.forEach(walk);
    if (node.disposition === 'attachment' || node.dispositionParameters?.filename || node.parameters?.name) return;
    // A message that is not multipart has no part number; its text is part 1.
    if (node.type === 'text/html') found.html ??= { part: node.part ?? '1', html: true };
    else if (node.type === 'text/plain') found.text ??= { part: node.part ?? '1', html: false };
  };
  walk(root);
  return found.html ?? found.text;
}

async function readAll(stream, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > max) {
      stream.destroy?.();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Sorted UIDs as a compact IMAP sequence set: [1,2,3,7,9,10] → "1:3,7,9:10". */
export function uidSet(uids) {
  const parts = [];
  for (let i = 0; i < uids.length; i++) {
    const start = uids[i];
    while (i + 1 < uids.length && uids[i + 1] === uids[i] + 1) i++;
    parts.push(start === uids[i] ? String(start) : `${start}:${uids[i]}`);
  }
  return parts.join(',');
}

function addressOf(list) {
  const first = Array.isArray(list) ? list[0] : null;
  return first?.address ? String(first.address) : null;
}

function dateOf(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const hasKeyword = (flags) => [...(flags ?? [])].some((f) => String(f).toLowerCase() === KEYWORD.toLowerCase());

/**
 * The newest messages of the open folder received since [since], oldest first, with envelope and [marked] (carries
 * KEYWORD). The keyword is read from the flags, never searched for: a server may refuse UNKEYWORD or answer it with
 * nothing, which looks like an empty mailbox. When the date search finds nothing in a folder that has messages, the
 * newest ones are read and their dates compared here.
 */
export async function findCandidates(client, since, limit = LIMITS.candidates) {
  const exists = client.mailbox?.exists ?? 0;
  if (exists === 0) return { candidates: [], truncated: false };
  const items = { uid: true, envelope: true, flags: true, internalDate: true };
  const candidates = [];
  const add = (m) => candidates.push({ uid: m.uid, envelope: m.envelope, marked: hasKeyword(m.flags) });
  const found = (await client.search({ since }, { uid: true })) || [];
  let truncated = found.length > limit;
  if (found.length > 0) {
    const uids = [...found].sort((a, b) => a - b).slice(-limit);
    for await (const m of client.fetch(uidSet(uids), items, { uid: true })) add(m);
  } else {
    const first = Math.max(1, exists - limit + 1);
    let oldest = null;
    for await (const m of client.fetch(`${first}:*`, items)) {
      const received = new Date(m.internalDate ?? m.envelope?.date ?? NaN).getTime();
      if (!Number.isNaN(received) && (oldest === null || received < oldest)) oldest = received;
      // An unknown date is kept: better one e-mail too many than a lost statement.
      if (Number.isNaN(received) || received >= since.getTime()) add(m);
    }
    truncated = first > 1 && oldest !== null && oldest >= since.getTime();
  }
  candidates.sort((a, b) => a.uid - b.uid);
  return { candidates, truncated };
}

/**
 * Marks the messages [uids] of the open folder as processed; whether every one of them really carries KEYWORD then.
 * A server may offer custom keywords and still refuse or drop them: the browser has to remember the messages instead.
 */
export async function markProcessed(client, uids, { keywords, markSeen }) {
  const range = uids.join(',');
  if (markSeen) await client.messageFlagsAdd(range, ['\\Seen'], { uid: true });
  if (!keywords || !(await client.messageFlagsAdd(range, [KEYWORD], { uid: true }))) return false;
  const marked = new Set();
  for await (const m of client.fetch(range, { uid: true, flags: true }, { uid: true })) if (hasKeyword(m.flags)) marked.add(m.uid);
  return uids.every((uid) => marked.has(uid));
}

/**
 * The request handler for /imap/<op>, or null when the feature is off. [forwardedHeaders] gives the custom headers of
 * a request for Firefly III (the same the proxy passes on).
 */
export function createImapHandler({ config, fixedServer, version, sendJson, forwardedHeaders, fetchImpl = fetch, resolveHost = publicAddresses }) {
  if (!config.enabled) return null;
  const authCache = new Map();
  let sessions = 0;

  async function verifyFirefly(req) {
    const auth = req.headers.authorization;
    if (typeof auth !== 'string' || !/^Bearer\s+\S+$/.test(auth)) throw new RequestError(401, 'firefly-auth');
    const extra = forwardedHeaders(req);
    const key = createHash('sha256').update(auth).update('\n').update(JSON.stringify(extra)).digest('hex');
    const now = Date.now();
    const cached = authCache.get(key);
    if (cached && cached > now) return;
    let response;
    try {
      response = await fetchImpl(`${fixedServer}/api/v1/about/user`, {
        headers: { ...extra, authorization: auth, accept: 'application/json', 'user-agent': `Lampyris-Web/${version}` },
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
      await response.body?.cancel();
    } catch {
      throw new RequestError(502, 'firefly-unreachable');
    }
    if (response.status === 401 || response.status === 403) throw new RequestError(401, 'firefly-auth');
    if (response.status !== 200) throw new RequestError(502, 'firefly-unreachable');
    if (authCache.size > 200) authCache.clear();
    authCache.set(key, now + AUTH_CACHE_MS);
  }

  /**
   * Where to connect for [account]: a host of IMAP_ALLOWED_HOSTS as it is (the operator named it); otherwise the first
   * public address of the name, checked now and connected to directly, so a second DNS answer cannot point elsewhere.
   */
  async function target(account) {
    if (config.allowedHosts.length > 0) return { host: account.host, servername: undefined };
    try {
      const [address] = await resolveHost(account.host);
      return { host: address, servername: account.host };
    } catch (e) {
      if (e?.code === 'internal') throw new RequestError(403, 'host-not-allowed');
      throw new RequestError(502, 'connect-failed');
    }
  }

  async function connect(account) {
    const { ImapFlow } = await import('imapflow');
    const to = await target(account);
    const client = new ImapFlow({
      host: to.host,
      // The certificate is checked against the name the user gave, also when connecting to its address.
      ...(to.servername ? { servername: to.servername } : {}),
      port: account.port,
      secure: account.security === 'tls',
      // STARTTLS must succeed: never log in over a clear-text connection.
      doSTARTTLS: account.security === 'starttls' ? true : undefined,
      auth: { user: account.user, pass: account.password },
      logger: false,
      disableAutoIdle: true,
      clientInfo: { name: 'Lampyris web', version },
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 60_000,
      maxLiteralSize: 64 * 1024 * 1024,
      tls: { minVersion: 'TLSv1.2' },
    });
    client.on('error', () => {});
    await client.connect();
    return client;
  }

  async function opTest(client) {
    const list = await client.list();
    let keywords = false;
    const lock = await client.getMailboxLock('INBOX');
    try {
      keywords = client.mailbox?.permanentFlags?.has('\\*') ?? false;
    } finally {
      lock.release();
    }
    const folders = list
      .filter((f) => !f.flags?.has('\\Noselect') && !f.flags?.has('\\NonExistent'))
      .map((f) => ({ path: f.path, name: f.name, specialUse: f.specialUse ?? null }));
    return { ok: true, folders, keywords };
  }

  async function opScan(client, body) {
    const rules = rulesOf(body);
    const processed = new Set((Array.isArray(body?.processed) ? body.processed : []).slice(0, LIMITS.processed).filter((x) => typeof x === 'string'));
    const sinceDays = Number.isInteger(body?.sinceDays) && body.sinceDays > 0 && body.sinceDays <= 3650 ? body.sinceDays : 90;
    const since = new Date(Date.now() - sinceDays * 86_400_000);
    const folders = [...new Set(rules.map((r) => r.folder))];
    const messages = [];
    // The same e-mail can be in several folders (Gmail labels, copies): the first one counts.
    const seen = new Set();
    const folderErrors = [];
    const keywordSupport = [];
    let more = false;
    let truncated = false;
    let total = 0;
    // Why nothing was found, for the app: e-mails looked at, matching a rule, of those already processed, and the
    // names of attachments of types the rule does not take.
    const stats = { searched: 0, matched: 0, processed: 0, otherAttachments: [] };

    for (const folder of folders) {
      if (more) break;
      const folderRules = rules.filter((r) => r.folder === folder);
      let lock;
      try {
        lock = await client.getMailboxLock(folder, { readOnly: false });
      } catch (e) {
        const code = imapErrorCode(e);
        folderErrors.push({ folder, error: code === 'imap-error' ? 'folder-missing' : code });
        continue;
      }
      try {
        const mailbox = client.mailbox;
        const keywords = mailbox?.permanentFlags?.has('\\*') ?? false;
        keywordSupport.push(keywords);
        const uidValidity = String(mailbox?.uidValidity ?? '');
        const found = await findCandidates(client, since);
        if (found.truncated) truncated = true;
        stats.searched += found.candidates.length;
        const matched = [];
        for (const m of found.candidates) {
          const from = addressOf(m.envelope?.from);
          const subject = m.envelope?.subject ?? '';
          const rule = matchRule(folderRules, { from, subject });
          if (!rule) continue;
          stats.matched++;
          const messageId = m.envelope?.messageId ? String(m.envelope.messageId) : null;
          const trackingId = messageId ?? `${folder}:${uidValidity}:${m.uid}`;
          if (seen.has(trackingId)) continue;
          seen.add(trackingId);
          if (m.marked || processed.has(trackingId)) {
            stats.processed++;
            continue;
          }
          matched.push({ uid: m.uid, rule, from, subject, messageId, trackingId, date: dateOf(m.envelope?.date) });
        }
        // The newest first: e-mails that cannot be finished must not keep the new ones waiting for ever.
        for (const msg of matched.reverse()) {
          if (messages.length >= LIMITS.messages) {
            more = true;
            break;
          }
          const fetched = await client.fetchOne(String(msg.uid), { uid: true, bodyStructure: true }, { uid: true });
          const all = attachmentParts(fetched ? fetched.bodyStructure : null);
          const parts = all.filter((p) => wantedAttachment(p.name, msg.rule.extensions));
          const textPart = msg.rule.cardPayments ? bodyPart(fetched ? fetched.bodyStructure : null) : null;
          if (parts.length === 0 && !textPart) {
            for (const p of all) if (stats.otherAttachments.length < 5 && !stats.otherAttachments.includes(p.name)) stats.otherAttachments.push(p.name.slice(0, 120));
            continue;
          }
          const attachments = [];
          let size = 0;
          for (const p of parts) {
            const estimate = p.encoding === 'base64' ? Math.floor((p.size * 3) / 4) : p.size;
            if (estimate > LIMITS.fileBytes * 1.05) {
              attachments.push({ name: p.name, size: estimate, error: 'too-large' });
              continue;
            }
            const download = await client.download(String(msg.uid), p.part, { uid: true, maxBytes: LIMITS.fileBytes + 1, decodeText: false });
            const data = download?.content ? await readAll(download.content, LIMITS.fileBytes) : null;
            if (!data) {
              attachments.push({ name: p.name, size: estimate, error: download?.content ? 'too-large' : 'missing' });
              continue;
            }
            size += data.length;
            attachments.push({ name: p.name, size: data.length, content: data.toString('base64') });
          }
          let body;
          if (textPart) {
            // Decoded to UTF-8 by ImapFlow. Too long or missing: null, the app reports it.
            const download = await client.download(String(msg.uid), textPart.part, { uid: true, maxBytes: LIMITS.bodyBytes + 1 });
            const data = download?.content ? await readAll(download.content, LIMITS.bodyBytes) : null;
            body = data ? { html: textPart.html, text: data.toString('utf8') } : null;
            size += data?.length ?? 0;
          }
          if (messages.length > 0 && total + size > LIMITS.totalBytes) {
            more = true;
            break;
          }
          total += size;
          messages.push({
            folder,
            uid: msg.uid,
            uidValidity,
            messageId: msg.messageId,
            trackingId: msg.trackingId,
            from: msg.from,
            subject: msg.subject,
            date: msg.date,
            ruleId: msg.rule.id,
            attachments,
            ...(body === undefined ? {} : { body }),
          });
        }
      } finally {
        lock.release();
      }
    }
    // In the review the oldest comes first again.
    messages.reverse();
    return { messages, more, truncated, keywords: keywordSupport.length > 0 && keywordSupport.every(Boolean), folderErrors, stats };
  }

  async function moveTarget(client, wanted) {
    const list = await client.list();
    const exact = list.find((f) => f.path === wanted);
    if (exact) return exact.path;
    const segments = wanted.split('/').map((s) => s.trim()).filter(Boolean);
    const delimiter = list[0]?.delimiter ?? '/';
    const joined = segments.join(delimiter);
    const existing = list.find((f) => f.path === joined);
    if (existing) return existing.path;
    return (await client.mailboxCreate(segments)).path;
  }

  async function opAck(client, body) {
    const list = Array.isArray(body?.messages) ? body.messages : null;
    if (!list || list.length === 0 || list.length > LIMITS.ack) throw new RequestError(400, 'bad-request');
    const items = list.map((m) => {
      const folder = str(m?.folder, 300);
      const uid = Number(m?.uid);
      const uidValidity = str(String(m?.uidValidity ?? ''), 40);
      if (!folder || !Number.isInteger(uid) || uid < 1) throw new RequestError(400, 'bad-request');
      return { folder, uid, uidValidity };
    });
    const markSeen = body?.markSeen === true;
    const moveTo = (str(body?.moveTo ?? '', 300) ?? '').trim() || null;
    const target = moveTo ? await moveTarget(client, moveTo) : null;
    const results = [];
    const keywordSupport = [];
    for (const folder of [...new Set(items.map((i) => i.folder))]) {
      const mine = items.filter((i) => i.folder === folder);
      let lock;
      try {
        lock = await client.getMailboxLock(folder);
      } catch (e) {
        const code = imapErrorCode(e);
        for (const i of mine) results.push({ folder, uid: i.uid, ok: false, error: code === 'imap-error' ? 'folder-missing' : code });
        continue;
      }
      try {
        const keywords = client.mailbox?.permanentFlags?.has('\\*') ?? false;
        const current = String(client.mailbox?.uidValidity ?? '');
        // Another UIDVALIDITY means the UIDs may name other messages now: touch nothing.
        const valid = mine.filter((i) => !i.uidValidity || i.uidValidity === current);
        for (const i of mine) if (!valid.includes(i)) results.push({ folder, uid: i.uid, ok: false, error: 'stale' });
        if (valid.length === 0) {
          keywordSupport.push(keywords);
          continue;
        }
        const uids = valid.map((i) => i.uid);
        const range = uids.join(',');
        keywordSupport.push(await markProcessed(client, uids, { keywords, markSeen }));
        if (target && target !== folder) await client.messageMove(range, target, { uid: true });
        for (const i of valid) results.push({ folder, uid: i.uid, ok: true });
      } finally {
        lock.release();
      }
    }
    return { ok: true, keywords: keywordSupport.length > 0 && keywordSupport.every(Boolean), results };
  }

  const OPS = { test: opTest, scan: opScan, ack: opAck };

  function fail(res, status, code) {
    sendJson(res, status, { error: code }, { 'X-Lampyris-Error': code });
  }

  return async function handle(req, res, op) {
    const run = OPS[op];
    if (!run) return fail(res, 404, 'not-found');
    if (req.method !== 'POST') return fail(res, 405, 'bad-request');
    if (config.requireHttps && !cameOverHttps(req, config.trustProxy)) return fail(res, 403, 'https-required');
    let client = null;
    let counted = false;
    let finished = false;
    try {
      const body = await readJson(req);
      await verifyFirefly(req);
      const account = accountOf(body);
      if (!hostAllowed(config, account.host, account.port)) throw new RequestError(403, 'host-not-allowed');
      if (sessions >= LIMITS.sessions) throw new RequestError(429, 'busy');
      sessions++;
      counted = true;
      let timer;
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new RequestError(504, 'timeout')), LIMITS.deadline[op]);
      });
      const work = (async () => {
        const connected = await connect(account);
        // The deadline passed while connecting: the answer is already sent.
        if (finished) {
          connected.close();
          throw new RequestError(504, 'timeout');
        }
        client = connected;
        return run(connected, body);
      })();
      work.catch(() => {});
      try {
        sendJson(res, 200, await Promise.race([work, deadline]));
      } finally {
        clearTimeout(timer);
      }
    } catch (e) {
      if (e instanceof RequestError) return fail(res, e.status, e.code);
      const code = imapErrorCode(e);
      // Only the code: the message may carry the user name or the server's text.
      console.warn(`IMAP ${op} failed: ${code}${e?.code ? ` (${String(e.code).slice(0, 40)})` : ''}`);
      return fail(res, 502, code);
    } finally {
      finished = true;
      if (counted) sessions--;
      if (client) {
        const c = client;
        // LOGOUT politely, but never wait long for it.
        Promise.race([c.logout(), new Promise((r) => setTimeout(r, 2000))]).catch(() => {}).finally(() => c.close());
      }
    }
  };
}
