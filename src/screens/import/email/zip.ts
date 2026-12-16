/*
 * Reads ZIP attachments of bank e-mails in the browser, without a library: the central directory by hand, inflate
 * with DecompressionStream("deflate-raw"), and the two kinds of password protection banks use:
 *   - traditional PKWARE encryption ("ZipCrypto"), in plain TypeScript;
 *   - WinZip AES (AE-1/AE-2, 128/192/256 bit): PBKDF2-HMAC-SHA1 and AES-CTR from WebCrypto, the HMAC checked.
 * Every entry is size-capped while it is inflated (a ZIP bomb stops at the cap). ZIP64 and other methods than
 * stored/deflate are reported as unsupported per entry. Tests: zip.test.ts with archives made by zip and 7-Zip.
 */

export type ZipErrorCode = 'notZip' | 'passwordRequired' | 'passwordWrong' | 'unsupported' | 'corrupt' | 'tooLarge';

export class ZipError extends Error {
  constructor(readonly code: ZipErrorCode) {
    super(code);
    this.name = 'ZipError';
  }
}

export interface ZipEntryResult {
  name: string;
  data?: Uint8Array;
  error?: ZipErrorCode;
}

export interface UnzipOptions {
  password?: string | null;
  /** Largest uncompressed entry (default 10 MB). */
  maxEntryBytes?: number;
  /** Largest uncompressed size of all entries together (default 30 MB). */
  maxTotalBytes?: number;
  /** Most entries read (default 50); the rest are reported as too large. */
  maxEntries?: number;
  /** The files to read; the others are not even unpacked. */
  wanted?: (name: string) => boolean;
}

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Whether [bytes] start like a ZIP archive. */
export function looksLikeZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5) && (bytes[3] === 4 || bytes[3] === 6);
}

function decodeName(bytes: Uint8Array, utf8: boolean): string {
  if (!utf8) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      // Old archivers write names in a DOS code page; Czech banks' names are ASCII anyway.
      return new TextDecoder('windows-1250').decode(bytes);
    }
  }
  return new TextDecoder().decode(bytes);
}

interface CentralEntry {
  name: string;
  flags: number;
  method: number;
  modTime: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
  aes: { strength: number; method: number; version: number } | null;
}

function readCentralDirectory(bytes: Uint8Array): CentralEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError('notZip');
  const count = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new ZipError('unsupported');
  const entries: CentralEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== SIG_CENTRAL) throw new ZipError('corrupt');
    const flags = view.getUint16(p + 8, true);
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    const nameBytes = bytes.subarray(p + 46, p + 46 + nameLength);
    let aes: CentralEntry['aes'] = null;
    let e = p + 46 + nameLength;
    const extraEnd = e + extraLength;
    while (e + 4 <= extraEnd) {
      const id = view.getUint16(e, true);
      const size = view.getUint16(e + 2, true);
      if (id === 0x9901 && size >= 7) aes = { version: view.getUint16(e + 4, true), strength: bytes[e + 8], method: view.getUint16(e + 9, true) };
      e += 4 + size;
    }
    entries.push({
      name: decodeName(nameBytes, (flags & 0x0800) !== 0),
      flags,
      method: view.getUint16(p + 10, true),
      modTime: view.getUint16(p + 12, true),
      crc: view.getUint32(p + 16, true),
      compressedSize: view.getUint32(p + 20, true),
      size: view.getUint32(p + 24, true),
      localOffset: view.getUint32(p + 42, true),
      aes,
    });
    p = extraEnd + commentLength;
  }
  return entries;
}

function entryData(bytes: Uint8Array, entry: CentralEntry): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const p = entry.localOffset;
  if (p + 30 > bytes.length || view.getUint32(p, true) !== SIG_LOCAL) throw new ZipError('corrupt');
  const start = p + 30 + view.getUint16(p + 26, true) + view.getUint16(p + 28, true);
  const end = start + entry.compressedSize;
  if (end > bytes.length) throw new ZipError('corrupt');
  return bytes.subarray(start, end);
}

// ---- Traditional PKWARE encryption ----

class ZipCrypto {
  private k0 = 0x12345678;
  private k1 = 0x23456789;
  private k2 = 0x34567890;

  constructor(password: Uint8Array) {
    for (const b of password) this.update(b);
  }

  private update(b: number): void {
    this.k0 = (CRC_TABLE[(this.k0 ^ b) & 0xff] ^ (this.k0 >>> 8)) >>> 0;
    this.k1 = (Math.imul((this.k1 + (this.k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
    this.k2 = (CRC_TABLE[(this.k2 ^ (this.k1 >>> 24)) & 0xff] ^ (this.k2 >>> 8)) >>> 0;
  }

  decrypt(data: Uint8Array): Uint8Array {
    const out = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) {
      const t = (this.k2 | 2) & 0xffff;
      const c = data[i] ^ ((Math.imul(t, t ^ 1) >>> 8) & 0xff);
      this.update(c);
      out[i] = c;
    }
    return out;
  }
}

function zipCryptoDecrypt(data: Uint8Array, entry: CentralEntry, password: string): Uint8Array {
  if (data.length < 12) throw new ZipError('corrupt');
  const crypto = new ZipCrypto(new TextEncoder().encode(password));
  const header = crypto.decrypt(data.subarray(0, 12));
  // With a data descriptor (flag bit 3) the check byte is the high byte of the modification time.
  const check = (entry.flags & 0x08) !== 0 ? (entry.modTime >>> 8) & 0xff : (entry.crc >>> 24) & 0xff;
  if (header[11] !== check) throw new ZipError('passwordWrong');
  return crypto.decrypt(data.subarray(12));
}

// ---- WinZip AES ----

const AES_SIZES: Record<number, { key: number; salt: number }> = { 1: { key: 16, salt: 8 }, 2: { key: 24, salt: 12 }, 3: { key: 32, salt: 16 } };

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** WinZip's AES-CTR: a 16-byte little-endian counter starting at 1, one WebCrypto call per block (statements are small). */
async function aesCtrWinZip(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', keyBytes as BufferSource, 'AES-CTR', false, ['encrypt']);
  const out = new Uint8Array(data.length);
  const blocks = Math.ceil(data.length / 16);
  const BATCH = 512;
  for (let first = 0; first < blocks; first += BATCH) {
    const jobs: Promise<void>[] = [];
    for (let b = first; b < Math.min(blocks, first + BATCH); b++) {
      const counter = new Uint8Array(16);
      let n = b + 1;
      for (let i = 0; i < 8 && n > 0; i++) {
        counter[i] = n & 0xff;
        n = Math.floor(n / 256);
      }
      const chunk = data.subarray(b * 16, Math.min(data.length, b * 16 + 16));
      jobs.push(
        crypto.subtle.encrypt({ name: 'AES-CTR', counter, length: 128 }, key, chunk as BufferSource).then((plain) => {
          out.set(new Uint8Array(plain), b * 16);
        }),
      );
    }
    await Promise.all(jobs);
  }
  return out;
}

async function aesDecrypt(data: Uint8Array, entry: CentralEntry, password: string): Promise<Uint8Array> {
  const sizes = AES_SIZES[entry.aes!.strength];
  if (!sizes) throw new ZipError('unsupported');
  if (data.length < sizes.salt + 2 + 10) throw new ZipError('corrupt');
  const salt = data.subarray(0, sizes.salt);
  const verifier = data.subarray(sizes.salt, sizes.salt + 2);
  const cipher = data.subarray(sizes.salt + 2, data.length - 10);
  const authCode = data.subarray(data.length - 10);
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password) as BufferSource, 'PBKDF2', false, ['deriveBits']);
  const derived = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-1', salt: salt as BufferSource, iterations: 1000 }, base, (sizes.key * 2 + 2) * 8),
  );
  if (!sameBytes(derived.subarray(sizes.key * 2), verifier)) throw new ZipError('passwordWrong');
  const hmacKey = await crypto.subtle.importKey('raw', derived.subarray(sizes.key, sizes.key * 2) as BufferSource, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, cipher as BufferSource));
  if (!sameBytes(mac.subarray(0, 10), authCode)) throw new ZipError('corrupt');
  return aesCtrWinZip(derived.subarray(0, sizes.key), cipher);
}

// ---- Inflate ----

async function inflateRaw(data: Uint8Array, max: number): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        await reader.cancel();
        throw new ZipError('tooLarge');
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof ZipError) throw e;
    throw new ZipError('corrupt');
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

async function readEntry(bytes: Uint8Array, entry: CentralEntry, password: string | null, max: number): Promise<Uint8Array> {
  if (entry.size > max) throw new ZipError('tooLarge');
  let data = entryData(bytes, entry);
  let method = entry.method;
  const encrypted = (entry.flags & 0x01) !== 0;
  if (encrypted) {
    if (!password) throw new ZipError('passwordRequired');
    if (method === 99) {
      if (!entry.aes) throw new ZipError('corrupt');
      data = await aesDecrypt(data, entry, password);
      method = entry.aes.method;
    } else if ((entry.flags & 0x40) !== 0) {
      throw new ZipError('unsupported'); // PKWARE strong encryption
    } else {
      data = zipCryptoDecrypt(data, entry, password);
    }
  }
  let out: Uint8Array;
  if (method === 0) out = data.slice();
  else if (method === 8) out = await inflateRaw(data, max);
  else throw new ZipError('unsupported');
  if (out.length > max) throw new ZipError('tooLarge');
  // AE-2 stores no CRC (the HMAC protects the data); everything else is checked. ZipCrypto's check byte lets one wrong
  // password in 256 through: a CRC mismatch there means a wrong password.
  const checkCrc = !(entry.method === 99 && entry.aes?.version === 2);
  if (checkCrc && crc32(out) !== entry.crc) throw new ZipError(encrypted && entry.method !== 99 ? 'passwordWrong' : 'corrupt');
  return out;
}

/**
 * The files of a ZIP archive (directories left out), each with its data or the reason it could not be read. Throws
 * ZipError when [bytes] is not a readable archive at all.
 */
export async function unzip(bytes: Uint8Array, options: UnzipOptions = {}): Promise<ZipEntryResult[]> {
  const max = options.maxEntryBytes ?? 10 * 1024 * 1024;
  const maxEntries = options.maxEntries ?? 50;
  let left = options.maxTotalBytes ?? 30 * 1024 * 1024;
  const entries = readCentralDirectory(bytes).filter((e) => !e.name.endsWith('/') && (options.wanted?.(e.name) ?? true));
  const results: ZipEntryResult[] = [];
  for (const [index, entry] of entries.entries()) {
    try {
      if (index >= maxEntries) throw new ZipError('tooLarge');
      const data = await readEntry(bytes, entry, options.password ?? null, Math.min(max, left));
      left -= data.length;
      results.push({ name: entry.name, data });
    } catch (e) {
      results.push({ name: entry.name, error: e instanceof ZipError ? e.code : 'corrupt' });
    }
  }
  return results;
}
