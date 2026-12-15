import { beforeEach, describe, expect, it } from 'vitest';
import type { ReceiptScan } from '@/domain/ai';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import { account, group, split } from '@/screens/editor/testFixtures';
import {
  applyScan, batchDuplicates, canSaveRow, defaultAccountId, duplicateRange, findDuplicate, isRowSelected, newRow, probeOf, rangeCovers, rowAttachment,
  rowDraft, rowProblems, totalOf, type ReceiptRow,
} from './receiptBatch';

beforeEach(() => setLanguageForTests('cs'));

const blob = new Blob([new Uint8Array(8)], { type: 'image/png' });
const row = (fields: Partial<ReceiptRow> = {}): ReceiptRow => ({ ...newRow('r1', blob, 'IMG_1.png', 'IMAGE', '2026-12-10', '1'), ...fields });

const scan = (fields: Partial<ReceiptScan> = {}): ReceiptScan => ({
  merchant: 'Albert',
  date: '2026-12-08',
  total: new Big('1275.5'),
  currencyCode: 'CZK',
  items: [],
  description: 'Nákup potravin – Albert',
  categoryName: 'Potraviny',
  notes: 'Rohlík 2× 7,80',
  warnings: [' Součet položek nesedí ', ''],
  ...fields,
});

describe('applyScan', () => {
  it('fills the row from the receipt', () => {
    const filled = applyScan(row({ notes: 'Sdíleno' }), scan(), { id: '20', name: 'Albert', nameWithBalance: null, type: 'Expense account', currency: null }, 'CZK');
    expect(filled).toMatchObject({
      scan: 'done',
      date: '2026-12-08',
      amount: '1275,50',
      foreignAmount: '',
      foreignCurrency: null,
      merchant: 'Albert',
      merchantId: '20',
      description: 'Nákup potravin – Albert',
      category: 'Potraviny',
      notes: 'Sdíleno\n\nRohlík 2× 7,80',
      warnings: ['Součet položek nesedí'],
    });
  });

  it('puts a receipt in another currency into the foreign amount', () => {
    const filled = applyScan(row(), scan({ currencyCode: 'EUR', total: new Big('12.4'), merchant: 'Trattoria Mare' }), null, 'CZK');
    expect(filled).toMatchObject({ amount: '', foreignAmount: '12,40', foreignCurrency: 'EUR', merchant: 'Trattoria Mare', merchantId: null });
    expect(rowProblems(filled)).toEqual(['amount']);
  });

  it('keeps what the receipt does not have', () => {
    const before = row({ amount: '99', merchant: 'Pekárna', category: 'Pečivo' });
    const filled = applyScan(before, scan({ merchant: null, total: null, date: null, description: null, categoryName: null, notes: null }), null, 'CZK');
    expect(filled).toMatchObject({ amount: '99', merchant: 'Pekárna', description: '', category: 'Pečivo', date: '2026-12-10' });
  });
});

describe('rows', () => {
  it('needs an amount, a description or merchant, an account and a date', () => {
    expect(rowProblems(row())).toEqual(['amount', 'description']);
    expect(rowProblems(row({ amount: '0', accountId: '', date: '2026-13-01' }))).toEqual(['amount', 'description', 'account', 'date']);
    const complete = row({ amount: '120', merchant: 'Lidl' });
    expect(rowProblems(complete)).toEqual([]);
    expect(canSaveRow(complete)).toBe(true);
    expect(canSaveRow({ ...complete, scan: 'reading' })).toBe(false);
    expect(canSaveRow({ ...complete, saved: { groupId: '5', attachmentFailed: false } })).toBe(false);
  });

  it('selects complete rows unless flagged or deselected', () => {
    const complete = row({ amount: '120', merchant: 'Lidl' });
    expect(isRowSelected(complete, false)).toBe(true);
    expect(isRowSelected(complete, true)).toBe(false);
    expect(isRowSelected({ ...complete, selected: true }, true)).toBe(true);
    expect(isRowSelected({ ...complete, selected: false }, false)).toBe(false);
    expect(isRowSelected({ ...row(), selected: true }, false)).toBe(false);
  });

  it('becomes a withdrawal from its account to the merchant', () => {
    const draft = rowDraft(row({ amount: '1 275,50', merchant: 'Albert', merchantId: '20', description: '', category: ' Potraviny ', budgetId: '7', notes: ' x ' }));
    expect(draft.type).toBe('WITHDRAWAL');
    const s = draft.splits[0];
    expect(s.amount.eq('1275.5')).toBe(true);
    expect(s).toMatchObject({ description: 'Albert', sourceId: '1', destinationId: '20', categoryName: 'Potraviny', budgetId: '7', notes: 'x' });
    expect(s.date.startsWith('2026-12-10T00:00:00')).toBe(true);
    expect(s.destinationName).toBeUndefined();

    const byName = rowDraft(row({ amount: '50', merchant: 'Nový obchod', description: 'Svačina', foreignAmount: '2', foreignCurrency: 'EUR' })).splits[0];
    expect(byName).toMatchObject({ destinationName: 'Nový obchod', description: 'Svačina', categoryName: null, budgetId: null, notes: null, foreignCurrencyCode: 'EUR' });
    expect(byName.foreignAmount?.eq(2)).toBe(true);
  });

  it('attaches the downscaled photo or the file itself', () => {
    const jpeg = new Blob([new Uint8Array(3)], { type: 'image/jpeg' });
    expect(rowAttachment(row({ jpeg }))).toEqual({ file: jpeg, name: 'uctenka-20261210.jpg' });
    expect(rowAttachment(row({ kind: 'PDF', name: 'faktura.pdf' }))).toEqual({ file: blob, name: 'faktura.pdf' });
  });

  it('starts with the default account when it is an active asset account', () => {
    const accounts = [account({ id: '1' }), account({ id: '2', active: false }), account({ id: '3' })];
    expect(defaultAccountId(accounts, '3')).toBe('3');
    expect(defaultAccountId(accounts, '2')).toBe('1');
    expect(defaultAccountId(accounts, null)).toBe('1');
    expect(defaultAccountId([], '1')).toBe('');
  });

  it('adds up the amounts', () => {
    expect(totalOf([row({ amount: '10,5' }), row({ amount: '' }), row({ amount: '4' })]).eq('14.5')).toBe(true);
  });
});

describe('duplicates', () => {
  const stored = [
    group([split({ journalId: '1', amount: new Big('1275.50'), date: '2026-12-09T10:00:00+01:00', destinationName: 'ALBERT ČR', description: 'Nákup' })], null, '100'),
    group([split({ journalId: '2', amount: new Big('1275.50'), date: '2026-12-01T10:00:00+01:00', destinationName: 'Albert', description: 'Nákup' })], null, '101'),
    group([split({ journalId: '3', type: 'DEPOSIT', amount: new Big('1275.50'), date: '2026-12-10T10:00:00+01:00', destinationName: 'Albert' })], null, '102'),
    group([split({ journalId: '4', amount: new Big('300'), date: '2026-12-10T10:00:00+01:00', destinationName: 'Kavárna Kotva', foreignAmount: new Big('12'), foreignCurrency: null })], null, '103'),
  ];
  const probe = (fields: Partial<ReceiptRow>) => probeOf(row({ amount: '1275,50', merchant: 'Albert', description: 'Nákup potravin', ...fields }));

  it('finds the same amount within two days with a similar counterparty', () => {
    expect(findDuplicate(probe({}), stored)?.id).toBe('100');
    expect(findDuplicate(probe({ date: '2026-12-12' }), stored)).toBeNull();
    expect(findDuplicate(probe({ merchant: 'Lidl', description: 'Lidl' }), stored)).toBeNull();
    expect(findDuplicate(probe({ amount: '1275,60' }), stored)).toBeNull();
    // Without a merchant or description the amount and the date decide.
    expect(findDuplicate(probe({ merchant: '', description: '' }), stored)?.id).toBe('100');
    // Saved from this batch: never a duplicate of itself.
    expect(findDuplicate(probe({}), stored, new Set(['100']))).toBeNull();
    // A receipt in another currency is compared by its foreign amount.
    expect(findDuplicate(probeOf(row({ amount: '', foreignAmount: '12', foreignCurrency: 'EUR', merchant: 'Kavárna Kotva' })), stored)?.id).toBe('103');
  });

  it('flags a receipt that is twice in the batch', () => {
    const rows = [
      row({ key: 'a', amount: '89', merchant: 'Pekárna U Mlýna' }),
      row({ key: 'b', amount: '89', merchant: 'Pekárna U Mlýna', date: '2026-12-11' }),
      row({ key: 'c', amount: '89', merchant: 'Lékárna' }),
      row({ key: 'd', amount: '' }),
    ];
    expect([...batchDuplicates(rows)]).toEqual([['b', 'a']]);
  });

  it('knows which dates it needs', () => {
    const range = duplicateRange([row({ date: '2026-12-10' }), row({ date: '2026-11-30' }), row({ date: 'x' })]);
    expect(range).toEqual({ from: '2026-11-28', to: '2026-12-12' });
    expect(duplicateRange([])).toBeNull();
    expect(rangeCovers({ from: '2026-11-01', to: '2026-12-31' }, range!)).toBe(true);
    expect(rangeCovers({ from: '2026-12-01', to: '2026-12-31' }, range!)).toBe(false);
    expect(rangeCovers(null, range!)).toBe(false);
  });
});
