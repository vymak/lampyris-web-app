import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FireflyError } from '@/domain/errors';
import type { DataSource } from '@/domain/repository';
import { setLanguageForTests, t } from '@/i18n/i18n';
import { MAX_UPLOAD_BYTES, safeFileName } from './remoteAttachments';
import { createRemoteDataSource, testConnection } from './index';
import { FakeServer, fixtureResponse, json, noContent, testClient } from './__fixtures__/support';

let server: FakeServer;
let source: DataSource;
let changes: number;

beforeEach(() => {
  setLanguageForTests('cs');
  server = new FakeServer();
  server.install();
  source = createRemoteDataSource(testClient());
  changes = 0;
  source.changes.subscribe(() => changes++);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function rejection(promise: Promise<unknown>): Promise<FireflyError> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(FireflyError);
    return e as FireflyError;
  }
  throw new Error('No error');
}

const attachment = (id: string, attributes: Record<string, unknown>) => ({ type: 'attachments', id, attributes });
const record = (id: string, size = 0, extra: Record<string, unknown> = {}) =>
  json({ data: attachment(id, { attachable_id: '902', attachable_type: 'TransactionJournal', filename: 'uctenka.jpg', title: 'Účtenka', mime: size ? 'image/jpeg' : '', size, created_at: '2026-12-10T14:35:00+01:00', ...extra }) });
const file = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], { type: 'image/jpeg' });

describe('RemoteAttachmentRepository', () => {
  it('creates the record for the journal, sends the raw bytes and reads the stored attachment', async () => {
    server.enqueue(record('30'), noContent(), record('30', 7));
    const result = await source.attachments.upload(' 902 ', file(), 'účtenka/12:30.jpg', '  Účtenka ');
    const create = server.take();
    expect([create.method, create.path]).toEqual(['POST', 'attachments']);
    expect(create.body).toEqual({ filename: 'účtenka_12_30.jpg', attachable_id: '902', attachable_type: 'TransactionJournal', title: 'Účtenka' });
    const upload = server.take();
    expect([upload.method, upload.path]).toEqual(['POST', 'attachments/30/upload']);
    expect(upload.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(upload.body).toBeInstanceOf(Blob);
    expect(server.take().path).toBe('attachments/30');
    expect([result.size, result.mime, result.journalId]).toEqual([7, 'image/jpeg', '902']);
    expect(changes).toBe(1);
  });

  it('still succeeds with the local size when reading the stored record fails', async () => {
    server.enqueue(record('30'), noContent(), json({ message: 'boom' }, 500));
    const result = await source.attachments.upload('902', file(), 'a.jpg', ' ');
    expect('title' in (server.take().body as object)).toBe(false); // a blank title is omitted
    expect([result.size, result.mime]).toEqual([7, null]);
  });

  it('deletes the record again when the server does not take the file', async () => {
    server.enqueue(record('30'), json([], 422), noContent());
    const error = await rejection(source.attachments.upload('902', file(), 'a.exe'));
    expect(error.message).toBe(t('data_attachment_rejected'));
    expect(error.fieldErrors).toHaveProperty('file');
    expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['POST attachments', 'POST attachments/30/upload', 'DELETE attachments/30']);
    expect(changes).toBe(1);
  });

  it('reports a 413 page of the proxy as too large for the server', async () => {
    server.enqueue(record('30'), new Response('<html>413</html>', { status: 413, headers: { 'Content-Type': 'text/html' } }), noContent());
    expect((await rejection(source.attachments.upload('902', file(), 'a.jpg'))).message).toBe(t('data_attachment_server_too_large'));
    expect(server.requests.at(-1)?.method).toBe('DELETE');
  });

  it('refuses large and empty files and a blank journal before any request', async () => {
    expect((await rejection(source.attachments.upload('902', new Blob([]), 'a.jpg'))).message).toBe(t('data_attachment_empty'));
    expect((await rejection(source.attachments.upload('902', new Blob([new Uint8Array(MAX_UPLOAD_BYTES + 1)]), 'a.jpg'))).message).toBe(t('data_attachment_too_large'));
    expect((await rejection(source.attachments.upload(' ', file(), 'a.jpg'))).message).toBe(t('data_attachment_missing_journal'));
    expect(server.requests).toEqual([]);
  });

  it('lists every page, skips unfinished uploads and sorts by creation', async () => {
    server.enqueue(json({
      data: [
        attachment('5', { filename: 'b.pdf', size: 10, created_at: '2026-12-10T10:00:00+01:00' }),
        attachment('4', { filename: 'ghost.jpg', size: 0, created_at: '2026-12-09T10:00:00+01:00' }),
        attachment('3', { filename: '', size: 5, created_at: '2026-12-09T10:00:00+01:00' }),
      ],
      meta: { pagination: { total: 3, count: 3, per_page: 50, current_page: 1, total_pages: 1 } },
    }));
    const list = await source.attachments.transactionAttachments('502');
    expect(server.take().path).toBe('transactions/502/attachments');
    expect(list.map((a) => [a.id, a.filename])).toEqual([['3', 'attachment-3'], ['5', 'b.pdf']]);
  });

  it('downloads the bytes and refuses JSON instead of the file', async () => {
    server.enqueue(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'application/octet-stream' } }), json({ data: {} }));
    const blob = await source.attachments.download('30');
    expect(blob.size).toBe(3);
    const request = server.take();
    expect([request.path, request.headers.get('Accept')]).toEqual(['attachments/30/download', 'application/json']);
    expect((await rejection(source.attachments.download('30'))).kind).toBe('server');
  });

  it('deletes and emits; an unknown id is not found', async () => {
    server.enqueue(noContent(), fixtureResponse('error_404.json', 404));
    await source.attachments.delete('30');
    expect(changes).toBe(1);
    expect((await rejection(source.attachments.delete('31'))).kind).toBe('notFound');
  });

  it('cleans and shortens file names with the extension kept', () => {
    expect(safeFileName('  ../tajné:soubor?.pdf  ')).toBe('_tajné_soubor_.pdf');
    expect(safeFileName('   ', 'fallback.png')).toBe('fallback.png');
    expect(safeFileName('...')).toBe('priloha');
    const long = safeFileName(`${'a'.repeat(300)}.jpeg`);
    expect(long).toHaveLength(255);
    expect(long.endsWith('.jpeg')).toBe(true);
  });
});

describe('testConnection', () => {
  it('checks the token with about/user and tolerates a missing primary currency', async () => {
    server.enqueue(fixtureResponse('about_user.json'), fixtureResponse('about.json'), json({ message: 'x' }, 500));
    const info = await testConnection(testClient());
    expect(server.requests.map((r) => r.path)).toEqual(['about/user', 'about', 'currencies/primary']);
    expect(info.version).not.toBe('');
    expect(info.userEmail).not.toBeNull();
    expect(info.primaryCurrency).toBeNull();
  });

  it('returns the primary currency and maps a bad token and a non-Firefly page', async () => {
    server.enqueue(fixtureResponse('about_user.json'), fixtureResponse('about.json'), fixtureResponse('currency_primary.json'));
    expect((await testConnection(testClient())).primaryCurrency?.code).toBe('CZK');
    server.enqueue(fixtureResponse('error_401.json', 401));
    expect((await rejection(testConnection(testClient()))).kind).toBe('unauthorized');
    server.enqueue(new Response('<!doctype html><title>Login</title>', { status: 200, headers: { 'Content-Type': 'text/html' } }));
    expect((await rejection(testConnection(testClient()))).kind).toBe('notFireflyApi');
    server.enqueue(json({ hello: 'world' }));
    expect((await rejection(testConnection(testClient()))).kind).toBe('server');
  });
});
