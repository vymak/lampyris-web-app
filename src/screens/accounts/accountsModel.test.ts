import { beforeAll, describe, expect, it } from 'vitest';
import type { Account, AccountType, Currency, TransactionGroup, TransactionType } from '@/domain/models';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import {
  balanceRangePeriod, balanceRangeStart, buildAccountsTabModel, currencyTotals, dayTotalOnAccount, formatIban, groupByDay,
  historyChange, isTabEmpty, newAccountTypeFor, normalizeForSearch, parseAccountTab, shortAccountNumber, toBalanceHistory,
} from './accountsModel';

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Česká koruna' };
const EUR: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };

function account(id: string, name: string, balance: string, extra: Partial<Account> = {}): Account {
  return {
    id, name, type: 'ASSET' as AccountType, role: 'defaultAsset', currency: CZK, balance: new Big(balance), balanceInPrimary: null,
    active: true, includeInNetWorth: true, accountNumber: null, iban: null, liabilityType: null, liabilityDirection: null,
    notes: null, lastActivity: null, order: null, groupTitle: null, groupId: null, ...extra,
  };
}

function tx(id: string, date: string, amount: string, type: TransactionType, sourceId: string, destinationId: string, currency = CZK): TransactionGroup {
  return {
    id,
    title: null,
    splits: [{
      journalId: id, type, date, amount: new Big(amount), currency, foreignAmount: null, foreignCurrency: null, description: id,
      sourceId, sourceName: 'S', sourceType: null, destinationId, destinationName: 'D', destinationType: null, categoryId: null,
      categoryName: null, budgetId: null, budgetName: null, subscriptionId: null, subscriptionName: null, tags: [], notes: null,
      reconciled: false, hasAttachments: false, order: 0,
    }],
  };
}

beforeAll(() => setLanguageForTests('cs'));

describe('tabs', () => {
  it('parses ?tab= and maps tabs to new account types', () => {
    expect(parseAccountTab('expense')).toBe('expense');
    expect(parseAccountTab('LIABILITIES')).toBe('liabilities');
    expect(parseAccountTab('nonsense')).toBe('asset');
    expect(parseAccountTab(null)).toBe('asset');
    expect(newAccountTypeFor('liabilities')).toBe('LIABILITY');
    expect(newAccountTypeFor('revenue')).toBe('REVENUE');
    expect(newAccountTypeFor('asset')).toBe('ASSET');
  });
});

describe('buildAccountsTabModel', () => {
  const accounts = [
    account('1', 'Běžný účet', '1000', { groupTitle: 'Banka', order: 2, iban: 'CZ65 0800 0000 1920 0014 5399' }),
    account('2', 'Spořicí účet', '5000', { groupTitle: 'Banka', order: 1 }),
    account('3', 'Peněženka', '200'),
    account('4', 'Eura', '10', { currency: EUR }),
    account('5', 'Starý', '0', { active: false }),
    account('6', 'Mimo jmění', '99', { includeInNetWorth: false }),
  ];

  it('groups by title, puts ungrouped accounts into "other" and sorts by order', () => {
    const m = buildAccountsTabModel('asset', accounts, '', CZK);
    expect(m.sections.map((s) => [s.title, s.isOther, s.accounts.map((a) => a.id)])).toEqual([
      ['Banka', false, ['2', '1']],
      [null, true, ['4', '6', '3']],
    ]);
    expect(m.inactive.map((a) => a.id)).toEqual(['5']);
  });

  it('totals active accounts in net worth per currency, primary first', () => {
    const m = buildAccountsTabModel('asset', accounts, '', CZK);
    expect(m.totals.map((t) => `${t.amount.toString()} ${t.currency.code}`)).toEqual(['6200 CZK', '10 EUR']);
    expect(m.totalsCount).toBe(4);
  });

  it('has no totals for expense accounts or while searching', () => {
    expect(buildAccountsTabModel('expense', accounts, '', CZK).totals).toEqual([]);
    expect(buildAccountsTabModel('asset', accounts, 'spor', CZK).totals).toEqual([]);
  });

  it('searches names without diacritics and IBANs without spaces', () => {
    expect(buildAccountsTabModel('asset', accounts, 'sporici', CZK).sections[0].accounts.map((a) => a.id)).toEqual(['2']);
    expect(buildAccountsTabModel('asset', accounts, '0800 0000', CZK).sections[0].accounts.map((a) => a.id)).toEqual(['1']);
    expect(isTabEmpty(buildAccountsTabModel('asset', accounts, 'xyz', CZK))).toBe(true);
  });

  it('one section without a header when no account has a group', () => {
    const m = buildAccountsTabModel('asset', [account('1', 'B', '1'), account('2', 'A', '1')], '', null);
    expect(m.sections).toEqual([{ title: null, isOther: false, accounts: [expect.objectContaining({ id: '2' }), expect.objectContaining({ id: '1' })] }]);
  });

  it('keeps groups that differ only in case apart', () => {
    const m = buildAccountsTabModel('asset', [account('1', 'A', '1', { groupTitle: 'auto' }), account('2', 'B', '1', { groupTitle: 'Auto' })], '', null);
    expect(m.sections.map((s) => s.title)).toEqual(['Auto', 'auto']);
  });

  it('counts active liabilities', () => {
    const liabilities = [
      account('7', 'Hypotéka', '-2000000', { type: 'LIABILITY', includeInNetWorth: false }),
      account('8', 'Půjčka', '15000', { type: 'LIABILITY', active: false }),
    ];
    const m = buildAccountsTabModel('liabilities', liabilities, '', CZK);
    expect(m.totals.map((t) => t.amount.toString())).toEqual(['-2000000']);
    expect(m.totalsCount).toBe(1);
  });
});

describe('helpers', () => {
  it('normalizes for search', () => {
    expect(normalizeForSearch('  Spořicí   Účet ')).toBe('sporici ucet');
  });

  it('shortens account numbers', () => {
    expect(shortAccountNumber({ iban: 'CZ65 0800 0000 1920 0014 5399', accountNumber: null })).toBe('CZ65 … 5399');
    expect(shortAccountNumber({ iban: null, accountNumber: '2001234567/2010' })).toBe('…4567/2010');
    expect(shortAccountNumber({ iban: null, accountNumber: '123/0800' })).toBe('123/0800');
    expect(shortAccountNumber({ iban: null, accountNumber: '12345678901234' })).toBe('…1234');
    expect(shortAccountNumber({ iban: '', accountNumber: ' ' })).toBeNull();
  });

  it('formats IBANs in groups of four', () => {
    expect(formatIban('cz6508000000192000145399')).toBe('CZ65 0800 0000 1920 0014 5399');
  });

  it('sums totals per currency', () => {
    expect(currencyTotals([], CZK)).toEqual([]);
    const totals = currencyTotals([account('1', 'a', '1', { currency: EUR }), account('2', 'b', '2.5'), account('3', 'c', '1')], CZK);
    expect(totals.map((t) => `${t.amount.toString()} ${t.currency.code}`)).toEqual(['3.5 CZK', '1 EUR']);
  });
});

describe('balance history', () => {
  it('ranges start whole weeks before today for weekly samples', () => {
    expect(balanceRangeStart('ONE_MONTH', '2026-12-15')).toBe('2026-11-15');
    expect(balanceRangeStart('THREE_MONTHS', '2026-12-15')).toBe('2026-09-15');
    expect(balanceRangeStart('SIX_MONTHS', '2026-12-15')).toBe('2026-06-16');
    expect(balanceRangeStart('ONE_YEAR', '2026-12-15')).toBe('2025-12-16');
    expect(balanceRangePeriod('THREE_MONTHS')).toBe('1D');
    expect(balanceRangePeriod('ONE_YEAR')).toBe('1W');
  });

  it('picks the account series, sorts it and computes the change', () => {
    const h = toBalanceHistory(
      [
        { id: '9', label: 'x', currency: CZK, points: [{ date: '2026-12-01', value: new Big(1) }] },
        { id: '1', label: 'a', currency: CZK, points: [{ date: '2026-12-02', value: new Big('150.5') }, { date: '2026-12-01', value: new Big(100) }] },
      ],
      '1',
    );
    expect(h.dates).toEqual(['2026-12-01', '2026-12-02']);
    expect(h.values).toEqual([100, 150.5]);
    expect(historyChange(h)?.toString()).toBe('50.5');
    expect(historyChange(toBalanceHistory([], '1'))).toBeNull();
  });
});

describe('transactions by day', () => {
  const list = [
    tx('1', '2026-12-10T09:00:00+01:00', '100', 'WITHDRAWAL', 'A', 'X'),
    tx('2', '2026-12-10T08:00:00+01:00', '500', 'DEPOSIT', 'Y', 'A'),
    tx('3', '2026-12-09T08:00:00+01:00', '50', 'TRANSFER', 'B', 'A', EUR),
  ];

  it('groups by date in order of appearance', () => {
    expect(groupByDay(list).map((d) => [d.date, d.items.map((g) => g.id)])).toEqual([
      ['2026-12-10', ['1', '2']],
      ['2026-12-09', ['3']],
    ]);
  });

  it('sums the day on the account only in its currency', () => {
    const days = groupByDay(list);
    expect(dayTotalOnAccount(days[0].items, { id: 'A', currency: CZK })?.toString()).toBe('400');
    expect(dayTotalOnAccount(days[1].items, { id: 'A', currency: CZK })).toBeNull();
  });
});
