import { beforeEach, describe, expect, it } from 'vitest';
import type { ReceiptScan } from '@/domain/ai';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import { account, group, split } from '@/screens/editor/testFixtures';
import {
  applyScan, batchDuplicates, canSaveRow, defaultAccountId, duplicateRange, findLost, findMatches, isMatchSettled, isRowSelected, missingFields, newRow, rangeCovers, rowAttachment,
  rowDraft, rowProblems, totalOf, withAccount, type ReceiptRow,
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

describe('withAccount', () => {
  const czk = account({ id: '1' });
  const eur = account({ id: '3', currency: { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' } });

  it('never changes the currency of an amount', () => {
    const crowns = applyScan(row(), scan(), null, 'CZK');
    const inEuro = withAccount(crowns, 'CZK', eur);
    expect(inEuro).toMatchObject({ accountId: '3', amount: '', foreignAmount: '1275,50', foreignCurrency: 'CZK' });
    expect(withAccount(inEuro, 'EUR', czk)).toMatchObject({ accountId: '1', amount: '1275,50', foreignAmount: '', foreignCurrency: null });
    // 2500 typed in crowns for a receipt over 100 euro: the euro account pays 100.
    const euros = { ...applyScan(row(), scan({ currencyCode: 'EUR', total: new Big(100) }), null, 'CZK'), amount: '2500' };
    expect(withAccount(euros, 'CZK', eur)).toMatchObject({ amount: '100', foreignAmount: '', foreignCurrency: null });
    // Read before the accounts were loaded.
    expect(withAccount(applyScan(row({ accountId: '' }), scan({ currencyCode: 'EUR' }), null, null), null, czk)).toMatchObject({ amount: '', foreignAmount: '1275,50', foreignCurrency: 'EUR' });
    expect(withAccount(row({ amount: '50' }), 'CZK', eur)).toMatchObject({ amount: '50', foreignCurrency: null });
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
  const receipt = (fields: Partial<ReceiptRow> = {}) => row({ amount: '1275,50', merchant: 'Albert', description: 'Nákup potravin', ...fields });
  /** "<group id>" of a sure match, "<group id>?" of one to confirm, null without any. */
  const match = (r: ReceiptRow, groups = stored, ignore?: Set<string>) => {
    const m = findMatches([r], groups, ignore).get(r.key);
    return m ? `${m.group.id}${m.sure ? '' : '?'}` : null;
  };
  const payment = (id: string, date: string, destinationName: string, fields = {}) =>
    group([split({ journalId: `j${id}`, amount: new Big('294'), date: `${date}T00:00:00+01:00`, destinationName, description: destinationName, ...fields })], null, id);

  it('finds the same amount within two days with a similar counterparty', () => {
    expect(match(receipt({ date: '2026-12-08' }))).toBe('100');
    // Stored before the day of the receipt: it may be another, equal payment.
    expect(match(receipt())).toBe('100?');
    expect(match(receipt({ amount: '1275,60' }))).toBeNull();
    // Used by this batch already.
    expect(match(receipt(), stored, new Set(['100']))).toBeNull();
    expect(match(receipt({ saved: { groupId: '100', attachmentFailed: false } }))).toBeNull();
    // A receipt in another currency is compared by its foreign amount; it needs no amount of its own to be attached.
    const foreign = row({ amount: '', foreignAmount: '12', foreignCurrency: 'EUR', merchant: 'Kavárna Kotva' });
    expect(match(foreign)).toBe('103');
    expect(canSaveRow(foreign)).toBe(false);
    expect(canSaveRow(foreign, true)).toBe(true);
  });

  it('is not sure about another shop with the same description', () => {
    const r = receipt({ amount: '294', merchant: 'Bistro', description: 'Oběd' });
    expect(match(r, [payment('1', '2026-12-10', 'Kantýna', { description: 'Oběd' })])).toBe('1?');
  });

  it('finds a creation whose answer was lost among the new transactions only', () => {
    const r = receipt({ amount: '294', lost: new Set(['1']) });
    const at = (id: string, fields = {}) => payment(id, '2026-12-10', 'Přejmenováno pravidlem', { sourceId: '1', ...fields });
    expect(findLost(r, [at('1'), at('2', { sourceId: '9' }), at('3')], new Set())?.id).toBe('3');
    expect(findLost(r, [at('3')], new Set(['3']))).toBeNull();
    expect(findLost({ ...r, lost: null }, [at('3')], new Set())).toBeNull();
  });

  it('knows a merchant with an apostrophe', () => {
    const mc = receipt({ amount: '294', date: '2026-12-15', merchant: "McDonald's", description: "Občerstvení – McDonald's" });
    expect(match(mc, [payment('200', '2026-12-15', 'McDonalds 20300102 Praha 9 CZ')])).toBe('200');
    expect(match({ ...mc, merchant: 'McDonald’s', description: '' }, [payment('200', '2026-12-15', 'MCDONALDS PRAHA')])).toBe('200');
  });

  it('asks about another counterparty and about a later booking', () => {
    const r = receipt({ amount: '294', date: '2026-12-10', merchant: 'Bistro', description: '' });
    expect(match(r, [payment('1', '2026-12-11', 'GASTRO PROVOZ SRO')])).toBe('1?');
    expect(match({ ...r, merchant: '' }, [payment('1', '2026-12-10', 'Bistro')])).toBe('1?');
    expect(match(r, [payment('1', '2026-12-16', 'Bistro Praha')])).toBe('1?');
    expect(match(r, [payment('1', '2026-12-16', 'GASTRO PROVOZ SRO')])).toBeNull();
    expect(match(r, [payment('1', '2026-12-18', 'Bistro Praha')])).toBeNull();
    // A receipt is never newer than its payment by more than the tolerance.
    expect(match(r, [payment('1', '2026-12-06', 'Bistro Praha')])).toBeNull();
  });

  it('needs the same currency, and an agreement to an uncertain match', () => {
    const r = receipt({ amount: '294', merchant: 'Bistro', description: '' });
    const groups = [payment('1', '2026-12-10', 'Bistro')];
    expect(findMatches([r], groups, new Set(), () => 'CZK').size).toBe(1);
    expect(findMatches([r], groups, new Set(), () => 'EUR').size).toBe(0);
    const unsure = findMatches([{ ...r, merchant: 'Jiný' }], groups).get('r1')!;
    expect(isMatchSettled(r, unsure)).toBe(false);
    expect(isMatchSettled({ confirmedGroup: '2' }, unsure)).toBe(false);
    expect(isMatchSettled({ confirmedGroup: '1' }, unsure)).toBe(true);
  });

  it('gives every transaction to one receipt, the best matches first', () => {
    const rows = [
      receipt({ key: 'a', amount: '294', date: '2026-12-11', merchant: 'Neznámý', description: '' }),
      receipt({ key: 'b', amount: '294', date: '2026-12-10', merchant: 'Bistro', description: '' }),
      receipt({ key: 'c', amount: '294', date: '2026-12-10', merchant: 'Bistro', description: '' }),
    ];
    const found = findMatches(rows, [payment('1', '2026-12-10', 'Bistro'), payment('2', '2026-12-12', 'Bistro')]);
    expect([...found].map(([key, m]) => [key, m.group.id, m.sure]).sort()).toEqual([['b', '1', true], ['c', '2', true]]);
  });

  it('attaches to the split with the amount', () => {
    const g = group([split({ journalId: 'x', amount: new Big('10'), date: '2026-12-10T00:00:00+01:00' }), split({ journalId: 'y', amount: new Big('294'), date: '2026-12-10T00:00:00+01:00', destinationName: 'Bistro' })], 'Oběd', '9');
    expect(findMatches([receipt({ amount: '294', merchant: 'Bistro' })], [g]).get('r1')?.journalId).toBe('y');
  });

  it('fills only what the transaction lacks', () => {
    const r = { category: 'Restaurace', budgetId: '7' };
    expect(missingFields(r, payment('1', '2026-12-10', 'Bistro', { categoryName: null, budgetId: null }))).toEqual({ categoryName: 'Restaurace', budgetId: '7' });
    expect(missingFields(r, payment('1', '2026-12-10', 'Bistro', { categoryName: 'Jídlo', budgetId: '3' }))).toEqual({ categoryName: null, budgetId: null });
    const two = group([split({ journalId: 'x', categoryName: null }), split({ journalId: 'y', categoryName: null })], 'Oběd', '9');
    expect(missingFields(r, two)).toEqual({ categoryName: null, budgetId: null });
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
    expect(range).toEqual({ from: '2026-11-28', to: '2026-12-17' });
    expect(duplicateRange([])).toBeNull();
    expect(rangeCovers({ from: '2026-11-01', to: '2026-12-31' }, range!)).toBe(true);
    expect(rangeCovers({ from: '2026-12-01', to: '2026-12-31' }, range!)).toBe(false);
    expect(rangeCovers(null, range!)).toBe(false);
  });
});
