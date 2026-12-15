import { describe, expect, it } from 'vitest';
import { Big } from '@/lib/decimal';
import { dateOf } from '@/lib/dates';
import { displayTitle, isSplit, totalAmount } from '@/domain/transactions';
import type { ChartSeries, Currency } from '@/domain/models';
import { listResponse, singleResource } from './dto';
import { parseDateTime, parseLocalDate, toApiDateTime } from './apiDates';
import { planBuckets } from './chartBuckets';
import {
  CurrencyResolver, accountTypeOf, amountOf, balanceSeries, budgetsOf, incomeExpenseSeries, insightRows,
  isSystemAccountType, namedAmounts, scaledTo, splitsBetween, summaryOf, toAccount, toAccountSuggestion, toBudgetLimit,
  toCategory, toDescriptionSuggestion, toPiggyBank, toSubscription, toSuggestion, toTag, toTransactionPage,
  withEndPoints, withInsightSums, type InsightRow,
} from './mappers';
import { fixture } from './__fixtures__/support';

const czk: Currency = { id: '31', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Czech koruna' };
const list = (name: string) => listResponse(fixture(name));
const big = (s: string) => new Big(s);
const values = (xs: { amount: Big }[]) => xs.map((x) => x.amount.toFixed(2));

describe('parsing helpers', () => {
  it('reads dates in all server formats', () => {
    expect(parseDateTime('2026-12-10T14:35:00+01:00')).toBe('2026-12-10T14:35:00+01:00');
    expect(parseDateTime('2026-12-08T13:35:00.000000Z')).toBe('2026-12-08T13:35:00Z');
    expect(dateOf(parseDateTime('2026-07-01')!)).toBe('2026-07-01');
    expect(parseDateTime('yesterday')).toBeNull();
    expect(parseDateTime(null)).toBeNull();
    expect(parseLocalDate('2026-12-31T23:59:59+01:00')).toBe('2026-12-31');
    expect(parseLocalDate('2026-12')).toBeNull();
  });

  it('parses amounts defensively and rounds half up', () => {
    expect(scaledTo(amountOf('123.450000000000')!, 2).eq('123.45')).toBe(true);
    expect(scaledTo(amountOf('-20.005000000000')!, 2).eq('-20.01')).toBe(true);
    expect(amountOf('1,5')).toBeNull();
    expect(amountOf('')).toBeNull();
    expect(amountOf(35)!.eq(35)).toBe(true);
    expect(toApiDateTime('2026-12-10T14:35:00.999+01:00')).toBe('2026-12-10T14:35:00+01:00');
    expect(toApiDateTime('2026-12-10T14:35+00:00')).toBe('2026-12-10T14:35:00Z');
  });
});

describe('accounts', () => {
  it('maps accounts', () => {
    const accounts = list('accounts_asset_page1.json').data.map(toAccount);
    const first = accounts[0];
    expect(first.id).toBe('1');
    expect(first.type).toBe('ASSET');
    expect(first.role).toBe('defaultAsset');
    expect(first.balance.eq('15230.40')).toBe(true);
    expect(first.balanceInPrimary).toBeNull();
    expect(first.currency.code).toBe('CZK');
    expect(first.currency.symbol).toBe('Kč');
    expect(accounts[1].groupTitle).toBe('Spoření');
    expect(dateOf(first.lastActivity!)).toBe('2026-12-09');

    const single = toAccount(singleResource(fixture('account_single.json')));
    expect(single.balanceInPrimary?.eq('15230.40')).toBe(true);
  });

  it('knows account types and system accounts', () => {
    const all = list('accounts_all.json').data;
    const types = Object.fromEntries(all.map((r) => [r.id, accountTypeOf(r.attributes.type)]));
    expect(types['10']).toBe('EXPENSE');
    expect(types['11']).toBe('REVENUE');
    expect(types['12']).toBe('CASH');
    expect(types['13']).toBe('INITIAL_BALANCE');
    expect(types['14']).toBe('RECONCILIATION');
    expect(types['15']).toBe('OTHER');
    expect(types['16']).toBe('LIABILITY');
    expect(all.filter((r) => !isSystemAccountType(r.attributes.type)).map((r) => r.id)).toEqual(['1', '10', '11', '12', '16']);
    expect(accountTypeOf('Asset account')).toBe('ASSET');
    expect(accountTypeOf('Mortgage')).toBe('LIABILITY');
  });
});

describe('transactions', () => {
  it('merges split groups of a page and maps splits', () => {
    const page = toTransactionPage(list('transactions_page.json'));
    expect([page.currentPage, page.totalPages, page.total]).toEqual([1, 2, 12]);
    expect(page.items.map((g) => g.id)).toEqual(['501', '502', '503', '504']);

    const simple = page.items[0].splits[0];
    expect(simple.type).toBe('WITHDRAWAL');
    expect(simple.amount.eq('123.45')).toBe(true);
    expect(simple.tags).toEqual(['nákup', 'víkend']);
    expect(simple.notes).toBe('Poznámka\nna dva řádky');
    expect(simple.budgetId).toBe('3');
    expect(simple.destinationType).toBe('Expense account');

    const split = page.items[1];
    expect(isSplit(split)).toBe(true);
    expect(split.splits.map((s) => s.journalId)).toEqual(['902', '903']);
    expect(displayTitle(split)).toBe('Velký nákup');
    expect(totalAmount(split).eq('450.50')).toBe(true);
    expect(split.splits[1].categoryName).toBeNull();

    const reconciliation = page.items[2].splits[0];
    expect(reconciliation.type).toBe('RECONCILIATION');
    expect(reconciliation.reconciled).toBe(true);

    const foreign = page.items[3].splits[0];
    expect(foreign.foreignCurrency?.code).toBe('EUR');
    expect(foreign.foreignAmount?.eq('0.80')).toBe(true);
    expect(foreign.subscriptionId).toBe('8');
    expect(foreign.subscriptionName).toBe('Kávové předplatné');
    expect(foreign.hasAttachments).toBe(true);
  });

  it('drops splits outside the asked days from a page', () => {
    const page = toTransactionPage(list('transactions_page.json'));
    const day = dateOf(page.items[0].splits[0].date);
    const filtered = splitsBetween(page, day, day);
    expect(filtered.items.length).toBeGreaterThan(0);
    expect(filtered.items.every((g) => g.splits.every((s) => dateOf(s.date) === day))).toBe(true);
    expect(filtered.total).toBe(page.total);
    expect(splitsBetween(page, '1999-01-01', '1999-01-01').items).toEqual([]);
  });

  it('tolerates ids as numbers, index-keyed lists and a missing date', () => {
    const page = toTransactionPage(
      listResponse({
        data: [
          { type: 'transactions', id: 7, attributes: { transactions: { 0: { transaction_journal_id: 70, type: 'deposit', date: '2026-12-01T10:00:00+01:00', amount: 5, currency_code: 'CZK' } } } },
          { type: 'transactions', id: '8', attributes: { transactions: [{ type: 'deposit', amount: '1' }] } },
        ],
      }),
    );
    expect(page.items.map((g) => g.id)).toEqual(['7']);
    expect(page.items[0].splits[0].journalId).toBe('70');
    expect(page.items[0].splits[0].amount.eq(5)).toBe(true);
    expect([page.currentPage, page.totalPages]).toEqual([1, 1]);
  });
});

describe('summary', () => {
  it('keeps server signs and currencies', () => {
    const summary = summaryOf(fixture('summary_basic.json'), new CurrencyResolver(czk));
    expect(values(summary.balance)).toEqual(['-1250.50']);
    expect(values(summary.spent)).toEqual(['-3250.50', '-12.34']);
    expect(summary.spent[0].currency).toBe(czk);
    expect(summary.spent[1].currency.code).toBe('EUR');
    expect(summary.spent[1].currency.symbol).toBe('€');
    expect(values(summary.earned)).toEqual(['2000.00']);
    expect(values(summary.billsPaid)).toEqual(['499.00']);
    expect(values(summary.billsUnpaid)).toEqual(['-1200.00']);
    expect(values(summary.leftToSpend)).toEqual(['4100.25']);
    expect(values(summary.netWorth)).toEqual(['125000.75']);

    const empty = summaryOf([], new CurrencyResolver(czk));
    expect(empty.spent).toEqual([]);
    expect(empty.netWorth).toEqual([]);
    expect(empty.leftToSpend).toEqual([]);
  });

  it('drops left to spend without budget limits', () => {
    // Without budget limits the server puts the plain spent amount under left-to-spend, flagged no_available_budgets.
    const summary = summaryOf(
      {
        'spent-in-CZK': { key: 'spent-in-CZK', monetary_value: '-500.000000000000', currency_id: '31', currency_code: 'CZK', currency_symbol: 'Kč', currency_decimal_places: 2 },
        'left-to-spend-in-CZK': { key: 'left-to-spend-in-CZK', no_available_budgets: true, monetary_value: '-500.000000000000', currency_id: '31', currency_code: 'CZK' },
        'left-to-spend-in-EUR': { key: 'left-to-spend-in-EUR', no_available_budgets: false, monetary_value: '-12.5', currency_id: '2', currency_code: 'EUR', currency_symbol: '€', currency_decimal_places: 2 },
      },
      new CurrencyResolver(czk),
    );
    expect(values(summary.spent)).toEqual(['-500.00']);
    // The CZK fallback is gone; a real (overspent, negative) value is kept.
    expect(summary.leftToSpend.map((m) => m.currency.code)).toEqual(['EUR']);
    expect(values(summary.leftToSpend)).toEqual(['-12.50']);
  });

  it('takes the currency from the key when the entry has no code', () => {
    const summary = summaryOf({ 'earned-in-EUR': { monetary_value: 3 } }, new CurrencyResolver(czk));
    expect(summary.earned[0].currency.code).toBe('EUR');
  });
});

describe('charts', () => {
  it('sorts, rounds and matches balance series to ids', () => {
    const datasets = fixture('chart_account_overview.json');
    const byIndex = balanceSeries(datasets, ['1', '2'], new Map());
    expect(byIndex.map((s) => s.id)).toEqual(['1', '2']);
    expect(byIndex[0].points.map((p) => p.date)).toEqual(['2026-12-08', '2026-12-09', '2026-12-10']);
    expect(byIndex[0].points.map((p) => p.value.toFixed(2))).toEqual(['15106.95', '-20.01', '15230.40']);
    expect(byIndex[1].points).toEqual([]);
    expect(byIndex[0].currency.code).toBe('CZK');

    // Names win over the order when they are unique; one requested id is always that id.
    const byName = balanceSeries(datasets, ['2', '1'], new Map([['1', 'Běžný účet'], ['2', 'Spořicí účet']]));
    expect(byName.map((s) => s.id)).toEqual(['1', '2']);
    const first = [(datasets as unknown[])[0]];
    expect(balanceSeries(first, ['7'], new Map())[0].id).toBe('7');
    // Fewer datasets than ids and no names: unknown.
    expect(balanceSeries(first, ['1', '2'], new Map())[0].id).toBeNull();
  });

  it('appends the balance at the end when no step lands on it', () => {
    const end = '2026-12-10';
    const series = (id: string | null, label: string, ...points: [string, string][]): ChartSeries => ({
      label, currency: czk, id, points: points.map(([date, value]) => ({ date, value: big(value) })),
    });
    const sampled = [
      series('1', 'Běžný účet', ['2026-11-10', '100.00'], ['2026-12-08', '120.00']),
      series('2', 'Spořicí účet', ['2026-12-10', '50.00']),
      series(null, 'Bez id', ['2026-12-01', '7.00']),
      series('4', 'Prázdný'),
    ];
    const ends = [
      series('2', 'Spořicí účet', [end, '55.00']),
      series('1', 'Běžný účet', [end, '130.00']),
      series(null, 'Bez id', [end, '8.00']),
      series('4', 'Prázdný', [end, '1.00']),
    ];
    const result = withEndPoints(sampled, ends, end);
    expect(result[0].points.map((p) => p.value.toFixed(2))).toEqual(['100.00', '120.00', '130.00']);
    expect(result[0].points.at(-1)?.date).toBe(end);
    expect(result[1]).toBe(sampled[1]); // already ends at `end`
    expect(result[2].points.at(-1)?.value.eq(8)).toBe(true); // matched by its unique label
    expect(result[3].points).toEqual([]); // no samples at all: left as it is
  });

  it('gives positive expenses by category, largest first, without zero rows', () => {
    const rows = insightRows(fixture('insight_expense_category.json'));
    const none = insightRows(fixture('insight_expense_no_category.json'));
    const result = namedAmounts(rows, none, 'Bez kategorie', new CurrencyResolver(czk));
    expect(result.map((r) => r.name)).toEqual(['Bydlení', 'Potraviny', 'Bez kategorie', 'Potraviny']);
    expect(values(result)).toEqual(['8500.50', '1360.00', '420.00', '12.34']);
    expect(result[2].id).toBeNull();
    expect(result[0].currency).toBe(czk);
    expect(result[3].currency.code).toBe('EUR');
  });

  it('builds income and expense series in the primary currency at bucket starts', () => {
    const buckets = [
      { start: '2026-10-15', end: '2026-10-31' },
      { start: '2026-11-01', end: '2026-11-30' },
    ];
    const row = (diff: string, code: string): InsightRow => ({ id: null, name: null, difference: diff, currencyId: code === 'CZK' ? '31' : '2', currencyCode: code });
    const totals: [InsightRow[], InsightRow[]][] = [
      [[row('1000.5', 'CZK')], [row('-200', 'CZK'), row('-999', 'EUR')]],
      [[], [row('-50.25', 'CZK')]],
    ];
    const series = incomeExpenseSeries(buckets, totals, new CurrencyResolver(czk), czk);
    // The primary-currency pair first, then one pair per other currency (nothing is silently dropped).
    expect(series.map((s) => s.label)).toEqual(['earned', 'spent', 'earned', 'spent']);
    expect(series.map((s) => s.currency.code)).toEqual(['CZK', 'CZK', 'EUR', 'EUR']);
    expect(series[0].points.map((p) => p.date)).toEqual(['2026-10-15', '2026-11-01']);
    expect(series[0].points.map((p) => p.value.toFixed(2))).toEqual(['1000.50', '0.00']);
    expect(series[1].points.map((p) => p.value.toFixed(2))).toEqual(['200.00', '50.25']);
    expect(series[0].currency).toBe(czk);
    expect(series[3].points.map((p) => p.value.toFixed(2))).toEqual(['999.00', '0.00']);

    // No row in the primary currency: the currency with the largest totals, and only that pair.
    const eurOnly = incomeExpenseSeries(buckets.slice(0, 1), [[[], [row('-999', 'EUR')]]], new CurrencyResolver(czk), czk);
    expect(eurOnly).toHaveLength(2);
    expect(eurOnly[0].currency.code).toBe('EUR');
    expect(eurOnly[1].points[0].value.eq(999)).toBe(true);
  });

  it('plans calendar aligned, clipped and coarsened buckets', () => {
    expect(planBuckets('2026-10-15', '2026-12-10', '1M')).toEqual([
      { start: '2026-10-15', end: '2026-10-31' },
      { start: '2026-11-01', end: '2026-11-30' },
      { start: '2026-12-01', end: '2026-12-10' },
    ]);
    const weeks = planBuckets('2026-12-02', '2026-12-15', '1W');
    expect(weeks[0]).toEqual({ start: '2026-12-02', end: '2026-12-06' }); // to Sunday
    expect(weeks[1].start).toBe('2026-12-07'); // Monday
    expect(weeks.at(-1)?.end).toBe('2026-12-15');
    expect(planBuckets('2026-02-10', '2026-12-31', '3M').map((b) => b.start.slice(5, 7))).toEqual(['02', '04', '07', '10']);
    // 365 days by day or week is too many: coarsened to months.
    expect(planBuckets('2026-01-01', '2026-12-31', '1D')).toHaveLength(12);
    // A reversed range is swapped; decades by year keep the latest 24 years.
    const years = planBuckets('2030-01-01', '1990-01-01', '1Y');
    expect(years).toHaveLength(24);
    expect(years.at(-1)?.end).toBe('2030-01-01');
  });
});

describe('budgets, categories, piggy banks, subscriptions, tags', () => {
  it('merges budgets with limits', () => {
    const budgets = budgetsOf(list('budgets.json').data, list('budget_limits.json').data);
    const household = budgets[0];
    expect(values(household.spent)).toEqual(['2350.75']);
    expect(household.spent[0].currency.code).toBe('CZK');
    expect(household.limits.map((l) => l.id)).toEqual(['20', '21']); // sorted by start
    expect(household.limits[0].spent?.eq(0)).toBe(true); // [] = nothing spent (v6.7.15 always reports spent)
    expect(household.limits[0].period).toBeNull(); // "" -> null
    expect(household.limits[1].spent?.eq('2350.75')).toBe(true);
    expect(household.limits[1].end).toBe('2026-12-31');
    expect(household.autoBudgetAmount?.eq(6000)).toBe(true);
    expect(household.autoBudgetType).toBe('reset');
    expect(budgets[1].spent).toEqual([]);
    expect(budgets[1].limits.map((l) => l.id)).toEqual(['22']);
    expect(budgets[2].active).toBe(false);
    expect(budgets[2].limits).toEqual([]);

    // Limits outside the asked period (the request may be one day wider) are dropped.
    const lastOfNovember = budgetsOf(list('budgets.json').data, list('budget_limits.json').data, '2026-11-30', '2026-11-30');
    expect(lastOfNovember[0].limits.map((l) => l.id)).toEqual(['20']);
    expect(lastOfNovember[1].limits).toEqual([]);

    // A limit without a spent field at all: not reported.
    const unreported = toBudgetLimit({
      id: '30',
      type: 'budget_limits',
      attributes: { start: '2026-12-01T00:00:00+01:00', end: '2026-12-31T23:59:59+01:00', budget_id: '3', currency_code: 'CZK', amount: '10' },
    });
    expect(unreported?.spent).toBeNull();
  });

  it('takes the sums of a single day from insight rows', () => {
    const categories = list('categories.json').data.map(toCategory);
    const row = (id: string, difference: string, code: string): InsightRow => ({ id, name: 'x', difference, currencyId: code === 'CZK' ? '31' : '2', currencyCode: code });
    const result = withInsightSums(
      categories,
      [row(categories[0].id, '-100.5', 'CZK'), row(categories[0].id, '-2', 'EUR')],
      [row(categories[1].id, '300', 'CZK')],
      new CurrencyResolver(czk),
    );
    expect(result.map((c) => c.id)).toEqual(categories.map((c) => c.id));
    expect(values(result[0].spent)).toEqual(['100.50', '2.00']);
    expect(result[0].spent[0].currency.symbol).toBe('Kč');
    expect(result[0].spent[1].currency.code).toBe('EUR');
    expect(result[0].earned).toEqual([]);
    expect(values(result[1].earned)).toEqual(['300.00']);
    expect(result[1].spent).toEqual([]); // the two-day list sums are replaced, not kept
    expect(result[2].spent).toEqual([]);
    expect(result[2].earned).toEqual([]);
  });

  it('gives categories positive spent and earned', () => {
    const categories = list('categories.json').data.map(toCategory);
    expect(values(categories[0].spent)).toEqual(['1360.00']);
    expect(values(categories[1].earned)).toEqual(['45000.00']);
    expect(categories[1].notes).toBe('Výplata');
    expect(categories[2].spent).toEqual([]);
  });

  it('maps piggy banks with and without a target', () => {
    const piggyBanks = list('piggy_banks.json').data.map(toPiggyBank);
    const holiday = piggyBanks[0];
    expect(holiday.targetAmount?.eq(20000)).toBe(true);
    expect(holiday.currentAmount.eq(7000)).toBe(true);
    expect(holiday.leftToSave?.eq(13000)).toBe(true);
    expect(holiday.percentage).toBeCloseTo(35, 4);
    expect(holiday.accounts.map((a) => a.accountId)).toEqual(['1', '2']);
    expect(holiday.targetDate).toBe('2027-06-30');

    const reserve = piggyBanks[1];
    expect(reserve.targetAmount).toBeNull();
    expect(reserve.percentage).toBeNull();
    expect(reserve.leftToSave).toBeNull();
    expect(reserve.accounts.map((a) => a.accountId)).toEqual(['2']);
  });

  it('computes the percentage when the server sends none', () => {
    const piggy = toPiggyBank({
      id: '9',
      type: 'piggy-banks',
      attributes: { currency_code: 'CZK', target_amount: '300', accounts: [{ account_id: '1', current_amount: '100' }], percentage: '' },
    });
    expect(piggy.currentAmount.eq(100)).toBe(true);
    expect(piggy.leftToSave?.eq(200)).toBe(true);
    expect(piggy.percentage).toBeCloseTo(33.3333, 4);
  });

  it('filters subscription pay dates and derives the next expected date', () => {
    const subscriptions = list('subscriptions.json').data.map((r) => toSubscription(r, '2026-12-01', '2026-12-31', '2026-12-10'));
    const [coffee, internet, insurance] = subscriptions;
    expect(coffee.payDates).toEqual(['2026-12-15']);
    expect(coffee.nextExpectedMatch).toBe('2026-12-15');
    expect(internet.payDates).toEqual([]); // 2027-01-03 lies after the period
    expect(internet.nextExpectedMatch).toBe('2027-01-03'); // derived
    expect(internet.paidDates[0].transactionGroupId).toBe('480');
    expect(internet.paidDates[0].date).toBe('2026-12-03');
    expect(internet.amountMin.eq(450)).toBe(true);
    expect(internet.amountMax.eq(550)).toBe(true);
    expect(insurance.repeatFrequency).toBe('half-year');
    expect(insurance.active).toBe(false);
    expect(insurance.nextExpectedMatch).toBeNull();

    // A single day (requested as day..day+1): dates of the extra day are dropped again.
    const single = list('subscriptions.json').data.map((r) => toSubscription(r, '2026-12-02', '2026-12-02', '2026-12-01'));
    expect(single[0].payDates).toEqual([]);
    expect(single[0].nextExpectedMatch).toBe('2026-12-15'); // server value 12-15 is outside: derived
    expect(single[1].paidDates).toEqual([]); // paid on 12-03, the day after
    const paidDay = toSubscription(list('subscriptions.json').data[1], '2026-12-03', '2026-12-03', '2026-12-10');
    expect(paidDay.paidDates[0].date).toBe('2026-12-03');
  });

  it('maps tags and autocomplete suggestions', () => {
    const tags = list('tags.json').data.map(toTag);
    expect(tags[0].name).toBe('dovolená');
    expect(tags[0].description).toBe('Léto u moře');

    const accounts = (fixture('autocomplete_accounts.json') as Record<string, unknown>[]).map(toAccountSuggestion);
    expect(accounts[0]?.type).toBe('Asset account');
    expect(accounts[0]?.currency?.code).toBe('CZK');
    expect(accounts[0]?.nameWithBalance).toBe('Běžný účet (15 230,40 Kč)');

    const tagSuggestions = (fixture('autocomplete_tags.json') as Record<string, unknown>[]).map(toSuggestion);
    expect(tagSuggestions.map((s) => s?.name)).toEqual(['dovolená', 'víkend']);

    const descriptions = (fixture('autocomplete_transactions.json') as Record<string, unknown>[]).map(toDescriptionSuggestion);
    expect(descriptions[0]?.id).toBe('501');
  });
});
