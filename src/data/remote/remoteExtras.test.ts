import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FireflyError } from '@/domain/errors';
import type { DataSource } from '@/domain/repository';
import { setLanguageForTests, t } from '@/i18n/i18n';
import { csvRecords, rowsOfDay, unescapeFormula } from './exportCsv';
import { createRemoteDataSource } from './index';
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

const page = (data: unknown[], totalPages = 1, currentPage = 1) =>
  json({ data, meta: { pagination: { total: data.length, count: data.length, per_page: 100, current_page: currentPage, total_pages: totalPages } } });
const linkType = (id: string, name: string, editable = false) => ({ type: 'link_types', id, attributes: { name, inward: 'is refunded by', outward: 'refunds', editable } });
const link = (id: string | number, inward: string | number, outward: string | number, notes: string | null = null) =>
  ({ type: 'transaction_links', id, attributes: { link_type_id: 2, inward_id: inward, outward_id: outward, notes } });

describe('transaction links', () => {
  it('reads link types from every page, sorted by name, and caches them', async () => {
    server.enqueue(page([linkType('3', 'refund'), linkType('1', 'Related')], 2, 1), page([linkType('2', 'Paid'), { type: 'link_types', id: '9', attributes: {} }], 2, 2));
    const types = await source.extras.linkTypes();
    expect(types.map((x) => x.name)).toEqual(['Paid', 'refund', 'Related']);
    expect(server.take().query.get('limit')).toBe('100');
    await source.extras.linkTypes();
    expect(server.requests).toHaveLength(1); // the second page only: the third call was served from the cache
  });

  it('reads links by journal id, sorted by id, with numeric ids as strings', async () => {
    server.enqueue(page([link(12, 5, 7, ' '), link('3', '9', '5', 'pozn.')]));
    const links = await source.extras.linksOfJournal(' 5 ');
    expect(server.take().path).toBe('transaction-journals/5/links');
    expect(links).toEqual([
      { id: '3', linkTypeId: '2', inwardJournalId: '9', outwardJournalId: '5', notes: 'pozn.' },
      { id: '12', linkTypeId: '2', inwardJournalId: '5', outwardJournalId: '7', notes: null },
    ]);
  });

  it('treats a journal id that cannot exist as not found without a request', async () => {
    expect((await rejection(source.extras.linksOfJournal('abc'))).kind).toBe('notFound');
    expect((await rejection(source.extras.groupOfJournal('0'))).kind).toBe('notFound');
    expect(server.requests).toEqual([]);
  });

  it('creates a link with the journal ids as JSON numbers and emits a change', async () => {
    server.enqueue(json({ data: link('20', '5', '7', 'vratka') }));
    const created = await source.extras.createLink('2', ' 5', '7 ', '  vratka ');
    const request = server.take();
    expect([request.method, request.path]).toEqual(['POST', 'transaction-links']);
    expect(request.body).toEqual({ link_type_id: 2, inward_id: 5, outward_id: 7, notes: 'vratka' });
    expect(created.id).toBe('20');
    expect(changes).toBe(1);
    server.enqueue(json({ data: link('21', '5', '8') }));
    await source.extras.createLink('2', '5', '8', '   ');
    expect('notes' in (server.take().body as object)).toBe(false);
  });

  it('reports a pair that is linked already in the UI language', async () => {
    server.enqueue(json({ message: 'x', errors: { outward_id: ['Already have a link between inward and outward.'] } }, 422));
    const error = await rejection(source.extras.createLink('2', '5', '7'));
    expect(error.message).toBe(t('data_link_already_linked'));
    expect(Object.keys(error.fieldErrors).sort()).toEqual(['inward_id', 'outward_id']);
    expect(changes).toBe(0);
  });

  it('recognises a linked pair from the links when the server words the error differently', async () => {
    server.enqueue(json({ message: 'x', errors: { inward_id: ['Something else.'] } }, 422), page([link('1', '7', '5')]));
    expect((await rejection(source.extras.createLink('2', '5', '7'))).message).toBe(t('data_link_already_linked'));
    server.take();
    expect(server.take().path).toBe('transaction-journals/5/links');
  });

  it('maps unknown journals and an unknown type, and drops the cached types', async () => {
    server.enqueue(json({ message: 'x', errors: { inward_id: ['Invalid inward ID.'], notes: ['Zpráva serveru'] } }, 422), page([]));
    const unknown = await rejection(source.extras.createLink('2', '5', '7'));
    expect(unknown.fieldErrors).toEqual({ inward_id: [t('data_link_unknown_journal')], notes: ['Zpráva serveru'] });

    server.enqueue(page([linkType('2', 'Refund')]));
    await source.extras.linkTypes();
    server.enqueue(json({ message: 'x', errors: { link_type_id: ['The selected link type id is invalid.'] } }, 422), page([linkType('2', 'Refund')]));
    expect((await rejection(source.extras.createLink('2', '5', '7'))).message).toBe(t('data_link_unknown_type'));
    await source.extras.linkTypes();
    expect(server.requests.filter((r) => r.path === 'link-types')).toHaveLength(2); // reloaded
  });

  it('rejects a self-link, bad ids and too long notes without a request', async () => {
    expect((await rejection(source.extras.createLink('2', '5', '5'))).fieldErrors).toEqual({
      inward_id: [t('data_link_same_journal')],
      outward_id: [t('data_link_same_journal')],
    });
    expect((await rejection(source.extras.createLink('x', '5', '7'))).fieldErrors).toHaveProperty('link_type_id');
    expect((await rejection(source.extras.createLink('2', '-5', '7'))).fieldErrors).toHaveProperty('inward_id');
    expect((await rejection(source.extras.createLink('2', '5', '7', 'a'.repeat(32_769)))).fieldErrors).toHaveProperty('notes');
    expect(server.requests).toEqual([]);
  });

  it('deletes a link with a content type and emits a change', async () => {
    server.enqueue(noContent());
    await source.extras.deleteLink('20');
    const request = server.take();
    expect([request.method, request.path, request.headers.get('Content-Type')]).toEqual(['DELETE', 'transaction-links/20', 'application/json']);
    expect(changes).toBe(1);
  });
});

describe('insight charts', () => {
  beforeEach(() => {
    server.router = (r) => (r.path === 'currencies/primary' ? fixtureResponse('currency_primary.json') : undefined);
  });

  it('gives expenses by counterparty positive, one per account and currency, without zero rows, largest first', async () => {
    server.enqueue(json([
      { id: '10', name: 'Albert', difference: '-100', currency_id: '31', currency_code: 'CZK' },
      { id: '10', name: 'Albert', difference: '-50.5', currency_id: '31', currency_code: 'CZK' },
      { id: '11', name: 'Billa', difference: '-200', currency_id: '31', currency_code: 'CZK' },
      { id: '12', name: 'Nula', difference: '0', currency_id: '31', currency_code: 'CZK' },
      { id: '10', name: 'Albert', difference: '-3', currency_id: '2', currency_code: 'EUR' },
    ]));
    const result = await source.extras.expensesByCounterparty('2026-12-01', '2026-12-31');
    expect(result.map((r) => [r.id, r.name, r.amount.toFixed(2), r.currency.code])).toEqual([
      ['11', 'Billa', '200.00', 'CZK'],
      ['10', 'Albert', '150.50', 'CZK'],
      ['10', 'Albert', '3.00', 'EUR'],
    ]);
    expect(result[0].currency.symbol).toBe('Kč');
  });

  it('drops tag rows without an id and adds the untagged totals', async () => {
    server.router = (r) => {
      if (r.path === 'currencies/primary') return fixtureResponse('currency_primary.json');
      if (r.path === 'insight/expense/tag') return json([{ id: '4', name: 'dovolená', difference: '-300', currency_code: 'CZK' }, { difference: '-999', currency_code: 'EUR' }]);
      if (r.path === 'insight/expense/no-tag') return json([{ difference: '-40', currency_id: '31', currency_code: 'CZK' }]);
      return undefined;
    };
    const result = await source.extras.expensesByTag('2026-12-31', '2026-12-01');
    expect(result.map((r) => [r.id, r.name, r.amount.toFixed(2)])).toEqual([['4', 'dovolená', '300.00'], [null, t('data_no_tag'), '40.00']]);
    const request = server.requests.find((r) => r.path === 'insight/expense/tag')!;
    expect([request.query.get('start'), request.query.get('end')]).toEqual(['2026-12-01', '2026-12-31']);
  });

  it('still works when the primary currency cannot be read', async () => {
    server.router = (r) => (r.path === 'currencies/primary' ? json({ message: 'x' }, 500) : undefined);
    server.enqueue(json([{ id: '1', name: 'Zaměstnavatel', difference: '45000', currency_id: '31', currency_code: 'CZK' }]));
    const result = await source.extras.incomeByRevenue('2026-12-01', '2026-12-31');
    expect(result[0].currency.code).toBe('CZK');
    expect(result[0].amount.eq(45000)).toBe(true);
  });
});

describe('CSV export', () => {
  const header = 'user_id,group_id,journal_id,date,description,amount\n';
  const csv =
    header +
    '1,10,100,2026-12-05T10:00:00+01:00,Pekárna,\'-123.45\n' +
    '1,11,101,2026-12-06T09:00:00+01:00,"Dva\nřádky",\'-50.00\n' +
    '1,12,102,2026-12-05T23:00:00+01:00,"Uvozovky ""x""",10.00\n';
  const csvResponse = (text: string) => new Response(text, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });

  it('returns the CSV unchanged with start, end, type and a JSON Accept header', async () => {
    server.enqueue(csvResponse(csv));
    const blob = await source.extras.exportTransactionsCsv('2026-12-01', '2026-12-31');
    expect(await blob.text()).toBe(csv);
    const request = server.take();
    expect(request.path).toBe('data/export/transactions');
    expect([request.query.get('start'), request.query.get('end'), request.query.get('type')]).toEqual(['2026-12-01', '2026-12-31', 'csv']);
    expect(request.headers.get('Accept')).toBe('application/json');
  });

  it('asks a single day as day..day+1 and keeps only the rows of that day', async () => {
    server.enqueue(csvResponse(csv));
    const blob = await source.extras.exportTransactionsCsv('2026-12-05', '2026-12-05');
    const request = server.take();
    expect([request.query.get('start'), request.query.get('end')]).toEqual(['2026-12-05', '2026-12-06']);
    expect(await blob.text()).toBe(
      header + '1,10,100,2026-12-05T10:00:00+01:00,Pekárna,\'-123.45\n1,12,102,2026-12-05T23:00:00+01:00,"Uvozovky ""x""",10.00\n',
    );
  });

  it('treats JSON instead of the CSV as an error and maps export errors', async () => {
    server.enqueue(json({ data: [] }));
    expect((await rejection(source.extras.exportTransactionsCsv('2026-12-01', '2026-12-31'))).kind).toBe('server');
    server.enqueue(json({ message: 'The end date must be after the start date.', errors: { end: ['x'] } }, 422));
    expect((await rejection(source.extras.exportTransactionsCsv('2026-12-01', '2026-12-31'))).kind).toBe('validation');
  });

  it('reads quoted fields, line breaks inside fields, CRLF and a missing last line end', () => {
    const records = [...csvRecords('a,"b ""q""",c\r\n"x\ny",,z\nlast')];
    expect(records.map((r) => r.fields)).toEqual([['a', 'b "q"', 'c'], ['x\ny', '', 'z'], ['last']]);
    expect(records.map((r) => r.raw).join('')).toBe('a,"b ""q""",c\r\n"x\ny",,z\nlast');
    expect(() => [...csvRecords('"never closed', 5)]).toThrow(FireflyError);
    expect(unescapeFormula("'-12.00")).toBe('-12.00');
    expect(unescapeFormula("'abc")).toBe("'abc");
    expect(rowsOfDay('a,b\n1,2\n', '2026-12-05')).toBe('a,b\n1,2\n'); // no date column: nothing filtered
  });
});
