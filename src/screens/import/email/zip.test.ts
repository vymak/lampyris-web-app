import { describe, expect, it } from 'vitest';
import { crc32, looksLikeZip, unzip, ZipError } from './zip';
import { ZIP_AES128, ZIP_AES256, ZIP_PLAIN, ZIP_ZIPCRYPTO } from './__fixtures__/zips';
import { zipOf } from '@/test/imapMail';

const bytes = (b64: string) => Uint8Array.from(Buffer.from(b64, 'base64'));
const CSV = Array.from({ length: 200 }, (_, i) => `radek;${i};hello world\n`).join('');
const text = (data: Uint8Array | undefined) => new TextDecoder().decode(data);

describe('unzip', () => {
  it('reads deflated and stored entries of a plain archive (Info-ZIP)', async () => {
    const entries = await unzip(bytes(ZIP_PLAIN));
    expect(entries.map((e) => e.name)).toEqual(['vypis.csv', 'small.xml']);
    expect(text(entries[0].data)).toBe(CSV);
    expect(text(entries[1].data)).toBe('tiny');
  });

  it('decrypts traditional PKWARE encryption ("ZipCrypto")', async () => {
    const entries = await unzip(bytes(ZIP_ZIPCRYPTO), { password: 'heslo123' });
    expect(entries.map((e) => [e.name, e.error ?? null])).toEqual([
      ['vypis.csv', null],
      ['small.xml', null],
    ]);
    expect(text(entries[0].data)).toBe(CSV);
    expect(text(entries[1].data)).toBe('tiny');
  });

  it('decrypts WinZip AES-128 and AES-256 (7-Zip)', async () => {
    const aes128 = await unzip(bytes(ZIP_AES128), { password: 'heslo123' });
    expect(text(aes128[0].data)).toBe(CSV);
    const aes256 = await unzip(bytes(ZIP_AES256), { password: 'heslo123' });
    expect(aes256.map((e) => e.name).sort()).toEqual(['small.xml', 'vypis.csv']);
    expect(text(aes256.find((e) => e.name === 'vypis.csv')!.data)).toBe(CSV);
    expect(text(aes256.find((e) => e.name === 'small.xml')!.data)).toBe('tiny');
  });

  it('reports a missing or wrong password per entry', async () => {
    for (const fixture of [ZIP_ZIPCRYPTO, ZIP_AES256]) {
      expect((await unzip(bytes(fixture))).map((e) => e.error)).toEqual(['passwordRequired', 'passwordRequired']);
      expect((await unzip(bytes(fixture), { password: 'spatne' })).every((e) => e.error === 'passwordWrong')).toBe(true);
    }
  });

  it('caps the size of an entry (a ZIP bomb stops early)', async () => {
    const bomb = zipOf([{ name: 'big.csv', content: 'a'.repeat(200_000) }]);
    expect((await unzip(bomb, { maxEntryBytes: 1000 }))[0].error).toBe('tooLarge');
  });

  it('unpacks only the wanted files and caps all of them together', async () => {
    const archive = zipOf([{ name: 'terms.pdf', content: 'p'.repeat(900) }, { name: 'a.csv', content: 'a'.repeat(600) }, { name: 'b.csv', content: 'b'.repeat(600) }, { name: 'c.csv', content: 'c' }]);
    const csv = (name: string) => name.endsWith('.csv');
    expect((await unzip(archive, { wanted: csv, maxTotalBytes: 1000 })).map((e) => [e.name, e.error ?? null])).toEqual([['a.csv', null], ['b.csv', 'tooLarge'], ['c.csv', null]]);
    expect((await unzip(archive, { wanted: csv, maxEntries: 2 })).map((e) => e.error ?? null)).toEqual([null, null, 'tooLarge']);
  });

  it('refuses what is not a ZIP and flags damaged data', async () => {
    await expect(unzip(new TextEncoder().encode('hello world, not a zip at all'))).rejects.toBeInstanceOf(ZipError);
    const archive = zipOf([{ name: 'a.csv', content: CSV }]);
    archive[40] ^= 0xff; // inside the deflated data
    expect((await unzip(archive))[0].error).toBe('corrupt');
  });

  it('recognises a ZIP by its signature and computes CRC-32', () => {
    expect(looksLikeZip(bytes(ZIP_PLAIN))).toBe(true);
    expect(looksLikeZip(new TextEncoder().encode('Cislo uctu;1'))).toBe(false);
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
});
