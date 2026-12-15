import { beforeEach, describe, expect, it } from 'vitest';
import { Big } from '@/lib/decimal';
import { setLanguageForTests } from '@/i18n/i18n';
import {
  accountField, accountKindOf, deepEqual, fieldKey, foreignRequired, formDateTime, formTimeOf, formTotal, groupToEditorForm, initialTypeOf,
  isFormDirty, isTransferCompatible, mapServerErrors, matching, mergeTags, newEditorForm, parseTagInput, splitForm, suggestionBalanceLabel,
  toDraft, transferDestinationTypes, validateForm, withAddedSplit, withEarlierTransaction, withExistingNames, withPickedAccount,
  withPreselectedAccount, withTagInput, withType, withoutSplit, type EditorForm,
} from './editorLogic';
import { CZK, EUR, KWD, account, group, split } from './testFixtures';

beforeEach(() => setLanguageForTests('cs'));

const asset = accountField({ text: 'Běžný účet', id: '1', type: 'Asset account', currency: CZK });
const euroAsset = accountField({ text: 'Eurový účet', id: '5', type: 'Asset account', currency: EUR });

function form(fields: Partial<EditorForm> = {}): EditorForm {
  return { ...newEditorForm('WITHDRAWAL', '2026-12-10', '14:05', 1), asset, ...fields };
}

const errorTexts = (f: EditorForm, currency = CZK) => Object.fromEntries([...validateForm(f, currency)].map(([k, e]) => [k, e.text]));

describe('parsing', () => {
  it('splits tags on commas and merges them without case duplicates', () => {
    expect(parseTagInput(' a, b ,,c ')).toEqual(['a', 'b', 'c']);
    expect(mergeTags(['Týden'], ['týden', 'rodina'])).toEqual(['Týden', 'rodina']);
  });

  it('adds up the split amounts that parse, calculations included', () => {
    const f = form({ splits: [splitForm(1, { amount: '120+85,50' }), splitForm(2, { amount: 'x' }), splitForm(3, { amount: '-5' }), splitForm(4, { amount: '10' })] });
    expect(formTotal(f, CZK).toString()).toBe('215.5');
  });

  it('reads the type from the URL', () => {
    expect(initialTypeOf('DEPOSIT')).toBe('DEPOSIT');
    expect(initialTypeOf('transfer')).toBe('TRANSFER');
    expect(initialTypeOf('opening balance')).toBe('WITHDRAWAL');
    expect(initialTypeOf(null)).toBe('WITHDRAWAL');
  });

  it('reads the balance out of name_with_balance', () => {
    const s = { id: '1', name: 'Běžný účet', nameWithBalance: 'Běžný účet (1 234,00 Kč)', type: 'Asset account', currency: CZK };
    expect(suggestionBalanceLabel(s)).toBe('1 234,00 Kč');
    expect(suggestionBalanceLabel({ ...s, nameWithBalance: 'Jiný (5 Kč)' })).toBeNull();
  });

  it('maps API account types', () => {
    expect(accountKindOf('Mortgage')).toEqual({ type: 'LIABILITY', liabilityType: 'mortgage' });
    expect(accountKindOf('Expense account').type).toBe('EXPENSE');
    expect(accountKindOf(null).type).toBe('OTHER');
  });
});

describe('transfers', () => {
  it('allows asset to asset and liability to liability', () => {
    expect(transferDestinationTypes('Asset account')).toEqual(['Asset account']);
    expect(transferDestinationTypes('Loan')).toEqual(['Loan', 'Debt', 'Mortgage']);
    expect(isTransferCompatible(asset, accountField({ id: '9', text: 'Hypotéka', type: 'Mortgage' }))).toBe(false);
    expect(isTransferCompatible(asset, accountField({ id: '1', text: 'Běžný účet', type: 'Asset account' }))).toBe(false);
    expect(isTransferCompatible(asset, euroAsset)).toBe(true);
  });

  it('needs the arriving amount between currencies', () => {
    const f = form({ type: 'TRANSFER', destination: euroAsset, splits: [splitForm(1, { amount: '2500', description: 'Spoření' })] });
    expect(foreignRequired(f)).toBe(true);
    expect(errorTexts(f)).toEqual({ 'FOREIGN_AMOUNT:1': 'editor_error_foreign_amount_required' });
    const filled = { ...f, splits: [{ ...f.splits[0], foreignAmount: '100' }] };
    expect(errorTexts(filled)).toEqual({});
    const draft = toDraft(filled, '2026-12-10T09:30:00+01:00', CZK);
    expect(draft.splits[0].foreignAmount?.toString()).toBe('100');
    expect(draft.splits[0].foreignCurrencyCode).toBe('EUR');
    expect(draft.splits[0].sourceId).toBe('1');
    expect(draft.splits[0].destinationId).toBe('5');
  });

  it('clears a destination that does not fit the new source', () => {
    const f = form({ type: 'TRANSFER', destination: euroAsset });
    expect(withPickedAccount(f, 'ASSET', accountField({ id: '8', text: 'Půjčka', type: 'Loan' })).destination).toEqual(accountField());
    expect(withPickedAccount(f, 'ASSET', accountField({ id: '2', text: 'Spořicí', type: 'Asset account' })).destination).toBe(euroAsset);
  });
});

describe('validation', () => {
  it('reports missing values lazily and malformed ones eagerly', () => {
    const f = form({ asset: accountField(), splits: [splitForm(1, { amount: '12,34,5' })] });
    const errors = validateForm(f, CZK);
    expect(errors.get('ASSET')).toEqual({ text: 'editor_error_account_required', eager: false });
    expect(errors.get('AMOUNT:1')).toEqual({ text: 'editor_error_amount_invalid', eager: true });
    expect(errors.get('DESCRIPTION:1')).toEqual({ text: 'editor_error_description_required', eager: false });
  });

  it('does not show an unfinished calculation as an error while typing', () => {
    const errors = validateForm(form({ splits: [splitForm(1, { amount: '120+', description: 'x' })] }), CZK);
    expect(errors.get('AMOUNT:1')).toEqual({ text: 'editor_error_amount_invalid', eager: false });
    const zero = validateForm(form({ splits: [splitForm(1, { amount: '0', description: 'x' })] }), CZK);
    expect(zero.get('AMOUNT:1')).toEqual({ text: 'editor_error_amount_positive', eager: true });
  });

  it('wants a group title for splits and different transfer accounts', () => {
    const f = form({ splits: [splitForm(1, { amount: '1', description: 'a' }), splitForm(2, { amount: '2', description: 'b' })] });
    expect(errorTexts(f)).toEqual({ GROUP_TITLE: 'editor_error_group_title_required' });
    const same = form({ type: 'TRANSFER', destination: asset, splits: [splitForm(1, { amount: '1', description: 'a' })] });
    expect(validateForm(same, CZK).get('DESTINATION')).toEqual({ text: 'editor_error_same_account', eager: true });
  });

  it('wants a currency code for a foreign amount', () => {
    const f = form({ splits: [splitForm(1, { amount: '1', description: 'a', foreignAmount: '5' })] });
    expect(errorTexts(f)).toEqual({ 'FOREIGN_CURRENCY:1': 'editor_error_currency_required' });
  });
});

describe('building the form', () => {
  it('loads a withdrawal for editing', () => {
    let key = 0;
    const g = group([split({ foreignAmount: new Big('12.345'), foreignCurrency: KWD, subscriptionId: '3', subscriptionName: 'Netflix' })]);
    const f = groupToEditorForm(g, true, '2026-12-10', '14:05', () => ++key);
    expect(f.type).toBe('WITHDRAWAL');
    expect(f.asset.id).toBe('1');
    expect(f.asset.currency).toBe(CZK);
    expect(f.groupTitle).toBe('');
    const s = f.splits[0];
    expect(s).toMatchObject({ key: 1, journalId: '11', amount: '486,50', counterparty: { id: '20', text: 'Albert' }, category: 'Potraviny', budgetId: '7' });
    expect(s).toMatchObject({ foreignAmount: '12,345', foreignCurrencyCode: 'KWD', subscriptionId: '3' });
    expect(errorTexts(f)).toEqual({});
    // The stored foreign amount is read back with its currency's decimals.
    expect(toDraft(f, '2026-12-10T14:05:00+01:00', CZK).splits[0].foreignAmount?.toString()).toBe('12.345');
  });

  it('drops journal ids when duplicating and shows the cash account as empty', () => {
    const g = group([split({ type: 'DEPOSIT', sourceId: '30', sourceName: '(cash)', sourceType: 'Cash account', destinationId: '1', destinationName: 'Běžný účet', destinationType: 'Asset account' })]);
    const f = groupToEditorForm(g, false, '2026-12-15', null, () => 1);
    expect(f.splits[0].journalId).toBeNull();
    expect(f.splits[0].counterparty).toEqual(accountField());
    expect(f.asset.id).toBe('1');
  });

  it('uses the first description as the group title of a split without one', () => {
    const g = group([split(), split({ journalId: '12', description: 'Drogerie', order: 1 })]);
    expect(groupToEditorForm(g, true, '2026-12-10', null, () => 1).groupTitle).toBe('Nákup potravin');
  });

  it('reads the transfer destination currency from the foreign amount', () => {
    const g = group([split({ type: 'TRANSFER', destinationId: '5', destinationName: 'Eurový účet', destinationType: 'Asset account', foreignAmount: new Big(100), foreignCurrency: EUR })]);
    const f = groupToEditorForm(g, true, '2026-12-10', null, () => 1);
    expect(f.destination.currency).toBe(EUR);
    expect(f.splits[0].counterparty).toEqual(accountField());
  });

  it('keeps the time of a stored timestamp in its own offset', () => {
    expect(formTimeOf('2026-12-10T14:05:00+01:00')).toBe('14:05');
    expect(formTimeOf('2026-12-10T00:00:00+01:00')).toBeNull();
  });
});

describe('changes', () => {
  it('clears what does not fit a new type', () => {
    const f = form({
      splits: [splitForm(1, { counterparty: accountField({ id: '20', text: 'Albert', type: 'Expense account' }), budgetId: '7', budgetName: 'Jídlo', subscriptionId: '3', foreignAmount: '5', foreignCurrencyCode: 'EUR' })],
    });
    const deposit = withType(f, 'DEPOSIT');
    expect(deposit.splits[0]).toMatchObject({ counterparty: { id: null, text: 'Albert' }, budgetId: null, subscriptionId: null, foreignAmount: '5' });
    const transfer = withType(f, 'TRANSFER');
    expect(transfer.splits[0]).toMatchObject({ counterparty: { text: '' }, foreignAmount: '', foreignCurrencyCode: '' });
    expect(withType(f, 'OPENING_BALANCE')).toBe(f);
  });

  it('preselects the account by its type', () => {
    const f = form({ asset: accountField() });
    expect(withPreselectedAccount(f, account(), false).asset.id).toBe('1');
    const revenue = account({ id: '40', name: 'Zaměstnavatel', type: 'REVENUE' });
    const turned = withPreselectedAccount(f, revenue, false);
    expect(turned.type).toBe('DEPOSIT');
    expect(turned.splits[0].counterparty).toMatchObject({ id: '40', text: 'Zaměstnavatel', type: 'Revenue account' });
    expect(withPreselectedAccount(f, revenue, true).type).toBe('WITHDRAWAL');
    expect(withPreselectedAccount(form(), account({ id: '2' }), false).asset).toBe(asset);
  });

  it('adds and removes splits', () => {
    const f = form({ splits: [splitForm(1, { description: ' Nákup ', counterparty: accountField({ text: 'Albert' }) })] });
    const added = withAddedSplit(f, 2);
    expect(added.groupTitle).toBe('Nákup');
    expect(added.splits[1]).toMatchObject({ key: 2, counterparty: { text: 'Albert' } });
    expect(withoutSplit(added, 1).splits.map((s) => s.key)).toEqual([2]);
    expect(withoutSplit(f, 1)).toBe(f);
  });

  it('commits tags typed before a comma', () => {
    const s = withTagInput(splitForm(1, { tags: ['a'] }), 'b, c,  d');
    expect(s.tags).toEqual(['a', 'b', 'c']);
    expect(s.tagInput).toBe('d');
  });

  it('fills empty fields from an earlier transaction with the same description', () => {
    const f = form({ asset: accountField(), splits: [splitForm(1, { description: 'Nákup potravin' })] });
    const filled = withEarlierTransaction(f, 1, 'Nákup potravin', group([split()]));
    expect(filled.asset).toMatchObject({ id: '1', currency: CZK });
    expect(filled.splits[0]).toMatchObject({ counterparty: { id: '20' }, category: 'Potraviny', budgetId: '7' });
    // Another type does not fill anything.
    expect(withEarlierTransaction(withType(f, 'DEPOSIT'), 1, 'Nákup potravin', group([split()])).splits[0].category).toBe('');
  });

  it('uses existing names that differ only in case', () => {
    const f = form({ splits: [splitForm(1, { counterparty: accountField({ text: 'rohlik.cz' }), category: 'potraviny', tags: ['TÝDEN', 'týden'] })] });
    const fixed = withExistingNames(f, [{ id: '9', name: 'Rohlik.cz', accountType: 'Expense account' }], ['Potraviny'], ['týden']);
    expect(fixed.splits[0]).toMatchObject({ counterparty: { id: '9', text: 'Rohlik.cz' }, category: 'Potraviny', tags: ['týden'] });
    expect(matching(['Abc', 'abc'], 'abc', (x) => x)).toBe('abc');
    expect(matching(['Abc'], '  ', (x) => x)).toBeNull();
  });
});

describe('dirty state', () => {
  it('ignores type, date and time of a new transaction', () => {
    const base = form();
    expect(isFormDirty('NEW', { ...base, type: 'DEPOSIT', date: '2026-12-01', time: null }, base)).toBe(false);
    expect(isFormDirty('NEW', { ...base, splits: [{ ...base.splits[0], amount: '5' }] }, base)).toBe(true);
    expect(isFormDirty('EDIT', { ...base, date: '2026-12-01' }, base)).toBe(true);
  });

  it('compares amounts by value', () => {
    expect(deepEqual({ a: new Big('1.0') }, { a: new Big('1') })).toBe(true);
    expect(deepEqual([1, { b: 2 }], [1, { b: 3 }])).toBe(false);
  });
});

describe('draft', () => {
  it('sends the stored date unless date or time changed', () => {
    const original = '2026-12-10T14:05:00+05:00';
    const f = form();
    expect(formDateTime(f, original, '2026-12-10', '14:05')).toBe(original);
    expect(formDateTime({ ...f, time: '15:00' }, original, '2026-12-10', '14:05')).toMatch(/^2026-12-10T15:00:00[+-]\d{2}:\d{2}$/);
    expect(formDateTime({ ...f, time: null }, null, null, null)).toMatch(/^2026-12-10T00:00:00/);
  });

  it('builds a withdrawal by id and by name', () => {
    const f = form({
      splits: [splitForm(1, { amount: '3×49,90', description: ' Káva ', counterparty: accountField({ text: ' Nová kavárna ' }), category: ' ', budgetId: '7', tags: ['a'], tagInput: 'b', notes: '  ', subscriptionId: '3' })],
    });
    const draft = toDraft(f, '2026-12-10T14:05:00+01:00', CZK);
    expect(draft).toMatchObject({ type: 'WITHDRAWAL', groupTitle: null, applyRules: true, fireWebhooks: true });
    expect(draft.splits[0]).toMatchObject({
      journalId: null,
      description: 'Káva',
      sourceId: '1',
      sourceName: 'Běžný účet',
      destinationId: null,
      destinationName: 'Nová kavárna',
      categoryName: null,
      budgetId: '7',
      tags: ['a', 'b'],
      notes: null,
      currencyCode: 'CZK',
      foreignAmount: null,
      foreignCurrencyCode: null,
      subscriptionId: '3',
    });
    expect(draft.splits[0].amount.toString()).toBe('149.7');
  });

  it('puts the counterparty of a deposit into the source and drops the budget', () => {
    const f = withType(form({ splits: [splitForm(1, { amount: '1', description: 'x', budgetId: '7' })] }), 'DEPOSIT');
    const s = toDraft({ ...f, asset }, '2026-12-10T14:05:00+01:00', CZK).splits[0];
    expect(s.destinationId).toBe('1');
    expect(s.budgetId).toBeNull();
  });
});

describe('server errors', () => {
  it('maps field paths to the form', () => {
    const f = form({ splits: [splitForm(1), splitForm(2)] });
    const mapped = mapServerErrors(f, {
      'transactions.1.amount': ['Too much'],
      'transactions.0.destination_name': ['Bad name'],
      'transactions.0.source_id': ['Bad source'],
      group_title: ['Needed'],
      'transactions.0.budget_id': ['Bad budget'],
      'transactions.0.piggy_bank_id': ['Unknown'],
      'transactions.5.amount': ['Out of range'],
    });
    expect(Object.fromEntries(mapped.fields)).toEqual({
      [fieldKey('AMOUNT', 2)]: 'Too much',
      [fieldKey('COUNTERPARTY', 1)]: 'Bad name',
      ASSET: 'Bad source',
      GROUP_TITLE: 'Needed',
      [fieldKey('BUDGET', 1)]: 'Bad budget',
    });
    expect(Object.keys(mapped.unmapped)).toEqual(['transactions.0.piggy_bank_id', 'transactions.5.amount']);
  });

  it('shows the fixed foreign currency of a transfer on the amount', () => {
    const f = form({ type: 'TRANSFER', destination: euroAsset });
    expect([...mapServerErrors(f, { 'transactions.0.foreign_currency_code': ['x'] }).fields.keys()]).toEqual(['FOREIGN_AMOUNT:1']);
  });
});
