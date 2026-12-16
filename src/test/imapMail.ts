/*
 * Test e-mails for the IMAP tests (server tests and e2e): raw RFC 5322 messages with attachments, a minimal ZIP
 * writer, and GreenMail helpers (create a user through its REST API, put messages into a folder over IMAP, read flags
 * back). Test mailboxes only: GreenMail in Docker, never a real mailbox.
 */
import { ImapFlow } from 'imapflow';
import { crc32, deflateRawSync } from 'node:zlib';

export interface MailAttachment {
  name: string;
  content: Uint8Array | string;
  type?: string;
}

export interface Mail {
  from: string;
  to?: string;
  subject: string;
  messageId?: string;
  date?: Date;
  text?: string;
  /** An HTML body next to the text one (multipart/alternative). */
  html?: string;
  attachments?: MailAttachment[];
}

const encodeWord = (text: string) => (/^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`);

function fileNameParams(name: string, key: 'name' | 'filename'): string {
  if (/^[\x20-\x7e]*$/.test(name)) return `${key}="${name.replace(/"/g, '')}"`;
  return `${key}*=UTF-8''${encodeURIComponent(name)}`;
}

const wrap = (b64: string) => b64.replace(/.{1,76}/g, '$&\r\n');

/** A raw message (CRLF line ends) with a text part and the attachments, Base64-encoded. */
export function buildMail(m: Mail): string {
  const boundary = `----lampyris-${Math.random().toString(36).slice(2)}`;
  const part = (type: string, text: string) => [`Content-Type: ${type}; charset=utf-8`, 'Content-Transfer-Encoding: base64', '', wrap(Buffer.from(text, 'utf8').toString('base64'))];
  const text = m.text ?? 'Výpis z účtu v příloze.';
  const inner = `${boundary}-alt`;
  const lines = [
    `From: ${m.from}`,
    `To: ${m.to ?? 'test@example.test'}`,
    `Subject: ${encodeWord(m.subject)}`,
    `Date: ${(m.date ?? new Date()).toUTCString()}`,
    ...(m.messageId ? [`Message-ID: <${m.messageId}>`] : []),
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    ...(m.html === undefined
      ? part('text/plain', text)
      : [`Content-Type: multipart/alternative; boundary="${inner}"`, '', `--${inner}`, ...part('text/plain', text), `--${inner}`, ...part('text/html', m.html), `--${inner}--`]),
  ];
  for (const a of m.attachments ?? []) {
    const bytes = typeof a.content === 'string' ? Buffer.from(a.content, 'utf8') : Buffer.from(a.content);
    lines.push(
      `--${boundary}`,
      `Content-Type: ${a.type ?? 'application/octet-stream'}; ${fileNameParams(a.name, 'name')}`,
      `Content-Disposition: attachment; ${fileNameParams(a.name, 'filename')}`,
      'Content-Transfer-Encoding: base64',
      '',
      wrap(bytes.toString('base64')),
    );
  }
  lines.push(`--${boundary}--`, '');
  return lines.join('\r\n');
}

/** A ZIP archive (deflated entries, no encryption) of [files]. */
export function zipOf(files: { name: string; content: Uint8Array | string }[]): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const data = typeof f.content === 'string' ? Buffer.from(f.content, 'utf8') : Buffer.from(f.content);
    const packed = deflateRawSync(data);
    const name = Buffer.from(f.name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

export interface MailboxAccess {
  host: string;
  port: number;
  user: string;
  password: string;
  /** PEM of the test CA (GreenMail's certificate is signed by it). */
  ca: string | Buffer;
}

/** Creates a GreenMail user through its REST API ([api] = "http://host:8080"). */
export async function createGreenmailUser(api: string, email: string, password: string): Promise<void> {
  const r = await fetch(`${api}/api/user`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, login: email, password }),
  });
  if (!r.ok) throw new Error(`GreenMail user: HTTP ${r.status}`);
}

async function withClient<T>(access: MailboxAccess, run: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = new ImapFlow({
    host: access.host,
    port: access.port,
    secure: true,
    auth: { user: access.user, pass: access.password },
    logger: false,
    tls: { ca: access.ca },
  });
  client.on('error', () => {});
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

/** Appends raw messages to [folder] (created when missing). */
export async function appendMails(access: MailboxAccess, mails: string[], folder = 'INBOX'): Promise<void> {
  await withClient(access, async (client) => {
    if (folder !== 'INBOX') await client.mailboxCreate(folder).catch(() => undefined);
    for (const raw of mails) await client.append(folder, raw);
  });
}

/** Message-ID (without <>) → flags of every message in [folder]; an empty map when the folder does not exist. */
export async function flagsByMessageId(access: MailboxAccess, folder = 'INBOX'): Promise<Map<string, string[]>> {
  return withClient(access, async (client) => {
    const out = new Map<string, string[]>();
    const list = await client.list();
    if (!list.some((f) => f.path === folder)) return out;
    const lock = await client.getMailboxLock(folder);
    try {
      if ((client.mailbox ? client.mailbox.exists : 0) === 0) return out;
      for await (const m of client.fetch('1:*', { envelope: true, flags: true })) {
        out.set(String(m.envelope?.messageId ?? '').replace(/^<|>$/g, ''), [...(m.flags ?? [])]);
      }
    } finally {
      lock.release();
    }
    return out;
  });
}

/** The paths of every folder. */
export async function folderPaths(access: MailboxAccess): Promise<string[]> {
  return withClient(access, async (client) => (await client.list()).map((f) => f.path));
}
