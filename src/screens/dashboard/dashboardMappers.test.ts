import { beforeAll, describe, expect, it } from 'vitest';
import type { Account, Budget, BudgetLimit, ChartSeries, Currency, Money, NamedAmount, Subscription, Summary, TransactionGroup } from '@/domain/models';
import { setLanguageForTests } from '@/i18n/i18n';
import { addDays } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import {
  MAX_BUDGETS, MAX_TOP_MERCHANTS, balanceTrend, budgetOverspent, budgetProgress, budgetRemaining, cashFlowCurrentNet, cashFlowData,
  categoryBreakdown, dashboardAccounts, dashboardBudgets, dashboardBudgetsEmpty, nextPeriodStart, recentTransactions, shortAccountNumber,
  summaryData, topMerchants, trendChange, trendLatest, upcomingPayments, wholeUnits,
} from './dashboardMappers';
import { budgetLimitInfo, parseAmountInput, previousPeriod } from './budgetLimit';

const czkC: Currency = { id: '31', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Koruna' };
const eurC: Currency = { id: '1', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
const czk = (v: string): Money => ({ amount: new Big(v), currency: czkC });
const eur = (v: string): Money => ({ amount: new Big(v), currency: eurC });
const eq = (a: Big | null | undefined, b: string) => expect(a?.toString(), `expected ${b}`).toBe(new Big(b).toString());

beforeAll(() => setLanguageForTests('cs'));

function summary(p: Partial<Summary> = {}): Summary {
  return { balance: [], spent: [], earned: [], billsPaid: [], billsUnpaid: [], leftToSpend: [], netWorth: [], ...p };
}

describe('summary', () => {
  it('picks the primary currency and puts its net worth first', () => {
    const data = summaryData(
      summary({
        spent: [eur('-10'), czk('-2500.50')],
        earned: [czk('40000')],
        billsUnpaid: [czk('-1747')],
        leftToSpend: [czk('8000')],
        netWorth: [eur('1250'), czk('486210.55')],
      }),
      czkC,
    );
    expect(data.netWorth.map((m) => m.currency.code)).toEqual(['CZK', 'EUR']);
    eq(data.netWorth[0].amount, '486210.55');
    eq(data.spent?.amount, '2500.50');
    expect(data.spent?.currency.code).toBe('CZK');
    eq(data.earned?.amount, '40000');
    eq(data.leftToSpend?.amount, '8000');
    eq(data.unpaidBills?.amount, '1747');
  });

  it('hides the left-to-spend fallback and zero unpaid bills', () => {
    const data = summaryData(summary({ spent: [czk('-5000')], leftToSpend: [czk('-5000.000000')], billsUnpaid: [czk('0')], netWorth: [czk('1000')] }), czkC);
    expect(data.leftToSpend).toBeNull();
    expect(data.unpaidBills).toBeNull();
  });

  it('keeps an overspent left to spend', () => {
    eq(summaryData(summary({ spent: [czk('-5000')], leftToSpend: [czk('-1200')] }), czkC).leftToSpend?.amount, '-1200');
  });

  it('falls back to zero in the primary currency and to the first entry', () => {
    const empty = summaryData(summary(), czkC);
    expect(empty.netWorth).toHaveLength(1);
    eq(empty.netWorth[0].amount, '0');
    eq(empty.earned?.amount, '0');
    eq(empty.spent?.amount, '0');
    expect(summaryData(summary({ earned: [eur('12')] }), null).earned?.currency.code).toBe('EUR');
    const nothing = summaryData(summary(), null);
    expect(nothing.netWorth).toHaveLength(0);
    expect(nothing.earned).toBeNull();
  });
});

describe('balance trend', () => {
  it('sums the primary series per date', () => {
    const d1 = '2026-11-10';
    const d2 = '2026-11-11';
    const s = (label: string, currency: Currency, a: string, b: string, id: string): ChartSeries => ({
      label, currency, id, points: [{ date: d1, value: new Big(a) }, { date: d2, value: new Big(b) }],
    });
    const trend = balanceTrend([s('A', czkC, '100', '150', '1'), s('B', eurC, '999', '999', '2'), s('C', czkC, '-20', '-10', '3')], czkC)!;
    expect(trend.currency.code).toBe('CZK');
    expect(trend.values).toHaveLength(2);
    eq(trend.values[0], '80');
    eq(trend.values[1], '140');
    eq(trendChange(trend), '60');
    eq(trendLatest(trend), '140');
  });

  it('is null without series', () => {
    expect(balanceTrend([], czkC)).toBeNull();
    expect(balanceTrend([{ label: 'A', currency: czkC, points: [], id: null }], czkC)).toBeNull();
  });
});

function account(id: string, name: string, order: number | null, active = true, extra: Partial<Account> = {}): Account {
  return {
    id, name, type: 'ASSET', role: 'defaultAsset', currency: czkC, balance: new Big(1), balanceInPrimary: null, active, includeInNetWorth: true,
    accountNumber: null, iban: null, liabilityType: null, liabilityDirection: null, notes: null, lastActivity: null, order, groupTitle: null, groupId: null,
    ...extra,
  };
}

describe('accounts', () => {
  it('are active and ordered by order, then Czech name', () => {
    const result = dashboardAccounts([
      account('1', 'Čtvrtý', null),
      account('2', 'Cestovní', null),
      account('3', 'Hlavní', 2),
      account('4', 'Archiv', 1, false),
      account('5', 'Běžný', 1),
    ]);
    expect(result.map((a) => a.id)).toEqual(['5', '3', '2', '1']);
  });

  it('shortens account numbers like the Android app', () => {
    expect(shortAccountNumber(account('1', 'A', null, true, { iban: 'CZ65 0800 0000 1920 0014 5399' }))).toBe('CZ65 … 5399');
    expect(shortAccountNumber(account('1', 'A', null, true, { accountNumber: '19-123456789/0800' }))).toBe('…6789/0800');
    expect(shortAccountNumber(account('1', 'A', null, true, { accountNumber: '1234/0100' }))).toBe('1234/0100');
    expect(shortAccountNumber(account('1', 'A', null, true, { accountNumber: '123456789012' }))).toBe('…9012');
    expect(shortAccountNumber(account('1', 'A', null))).toBeNull();
  });
});

describe('cash flow', () => {
  const series = (label: string, points: [string, string][]): ChartSeries => ({
    label, currency: czkC, id: null, points: points.map(([date, v]) => ({ date, value: new Big(v) })),
  });

  it('has six months with zeros for the missing ones', () => {
    const data = cashFlowData([series('earned', [['2026-07-01', '50000'], ['2026-12-01', '58400']]), series('spent', [['2026-12-01', '23718.40']])], '2026-12')!;
    expect(data.months).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    eq(data.earned[0], '50000');
    eq(data.earned[1], '0');
    eq(data.spent[0], '0');
    eq(cashFlowCurrentNet(data), '34681.60');
    expect(cashFlowData([], '2026-12')).toBeNull();
  });

  it('leaves out leading empty months but keeps gaps', () => {
    const data = cashFlowData(
      [series('earned', [['2026-07-01', '0'], ['2026-09-01', '50000'], ['2026-12-01', '58400']]), series('spent', [['2026-09-01', '1200']])],
      '2026-12',
    )!;
    expect(data.months).toEqual(['2026-09', '2026-10', '2026-11', '2026-12']);
    expect(data.earned).toHaveLength(4);
    expect(data.spent).toHaveLength(4);
    eq(data.earned[0], '50000');
    eq(data.earned[1], '0');
    eq(cashFlowCurrentNet(data), '58400');
  });

  it('without any data keeps only the current month', () => {
    const data = cashFlowData([series('earned', []), series('spent', [])], '2026-12')!;
    expect(data.months).toEqual(['2026-12']);
    eq(cashFlowCurrentNet(data), '0');
  });
});

const named = (id: string | null, name: string, amount: string, currency: Currency = czkC): NamedAmount => ({ id, name, amount: new Big(amount), currency });

describe('categories', () => {
  it('fold the rest into other', () => {
    const items = [...Array.from({ length: 8 }, (_, i) => named(String(i + 1), `K${i + 1}`, String(1000 - (i + 1) * 100))), named('x', 'Euro', '5000', eurC)];
    const data = categoryBreakdown(items, czkC)!;
    expect(data.slices).toHaveLength(6);
    expect(data.slices.slice(0, 5).map((s) => s.id)).toEqual(['1', '2', '3', '4', '5']);
    expect(data.slices[5].isOther).toBe(true);
    eq(data.slices[5].amount, '900');
    eq(data.total, '4400');
  });

  it('use only the primary currency and name the omitted ones', () => {
    const usd: Currency = { id: '2', code: 'USD', symbol: '$', decimals: 2, name: 'Dollar' };
    const data = categoryBreakdown(
      [named('e', 'Dovolená', '5000', eurC), named('1', 'Potraviny', '8631.31'), named('u', 'Předplatné', '12', usd), named('2', 'Doprava', '400'), named('e2', 'Jídlo', '30', eurC)],
      czkC,
    )!;
    expect(data.currency.code).toBe('CZK');
    expect(data.slices.map((s) => s.id)).toEqual(['1', '2']);
    eq(data.total, '9031.31');
    expect(data.omittedCurrencies).toEqual(['EUR', 'USD']);
    expect(categoryBreakdown([named('1', 'Potraviny', '10')], czkC)!.omittedCurrencies).toEqual([]);
  });

  it('without primary expenses show one other currency', () => {
    const data = categoryBreakdown([named('e', 'Dovolená', '50', eurC), named('e2', 'Vlak', '20', eurC)], czkC)!;
    expect(data.currency.code).toBe('EUR');
    eq(data.total, '70');
    expect(data.omittedCurrencies).toEqual([]);
  });

  it('show a single leftover as itself', () => {
    const data = categoryBreakdown(Array.from({ length: 6 }, (_, i) => named(String(i + 1), `K${i + 1}`, '10')), czkC)!;
    expect(data.slices).toHaveLength(6);
    expect(data.slices.some((s) => s.isOther)).toBe(false);
    expect(categoryBreakdown([], czkC)).toBeNull();
  });
});

describe('top merchants', () => {
  it('take the largest and count the rest', () => {
    const items = [...Array.from({ length: 8 }, (_, i) => named(String(i + 1), `M${i + 1}`, String((i + 1) * 10))), named('9', 'Hotel', '5', eurC)];
    const top = topMerchants(items, czkC)!;
    expect(top.rows).toHaveLength(MAX_TOP_MERCHANTS);
    expect(top.rows.map((r) => r.id)).toEqual(['8', '7', '6', '5', '4']);
    expect(top.more).toBe(3);
    expect(top.omittedCurrencies).toEqual(['EUR']);
    // Whole-percent parts of ALL merchants (80 of 360 = 22 %).
    expect(top.rows[0].share).toBeCloseTo(0.22, 4);
  });

  it('are null without expenses', () => {
    expect(topMerchants([], czkC)).toBeNull();
    expect(topMerchants([named('1', 'A', '0')], czkC)).toBeNull();
  });
});

function limit(amount: string, spent: string | null, currency: Currency = czkC, start = '2026-12-01', end = '2026-12-31'): BudgetLimit {
  return { id: `l${amount}${start}`, budgetId: 'b', start, end, amount: new Big(amount), currency, spent: spent === null ? null : new Big(spent), period: 'monthly' };
}

function budget(id: string, limits: BudgetLimit[], spent: Money[] = [], active = true, extra: Partial<Budget> = {}): Budget {
  return { id, name: `B${id}`, active, spent, limits, autoBudgetType: null, autoBudgetAmount: null, autoBudgetPeriod: null, notes: null, order: null, ...extra };
}

describe('budgets', () => {
  it('are sorted by consumption and skip those without limits', () => {
    const result = budgetProgress(
      [
        budget('1', [limit('1000', '500')]),
        budget('2', [limit('1000', '1200')]),
        budget('3', [], [czk('300')]),
        budget('4', [limit('1000', '900')], [], false),
        budget('5', [limit('2000', null)], [czk('1500'), eur('10')]),
      ],
      czkC,
    );
    expect(result.map((b) => b.budgetId)).toEqual(['2', '5', '1']);
    expect(budgetOverspent(result[0])).toBe(true);
    eq(budgetRemaining(result[0]), '-200');
    eq(result[1].spent, '1500');
  });

  it('offer active budgets without a limit', () => {
    const result = dashboardBudgets(
      [
        budget('1', [limit('1000', '500')]),
        budget('2', [], [czk('300')]),
        budget('3', [], [czk('900'), eur('5')]),
        budget('4', [], [], false),
        budget('5', []),
        budget('6', [], [czk('10')]),
        budget('7', [], [eur('1')]),
      ],
      czkC,
    );
    expect(result.limited.map((b) => b.budgetId)).toEqual(['1']);
    expect(result.unlimited.map((b) => b.budgetId)).toEqual(['3', '2', '6']);
    expect(result.moreUnlimited).toBe(2);
    eq(result.unlimited[0].spent?.amount, '900');
    expect(result.unlimited[0].spent?.currency.code).toBe('CZK');
    expect(result.byId.size).toBe(7);
    expect(dashboardBudgetsEmpty(result)).toBe(false);
    expect(dashboardBudgetsEmpty(dashboardBudgets([], czkC))).toBe(true);
  });

  it('show at most five', () => {
    const result = budgetProgress(Array.from({ length: 8 }, (_, i) => budget(String(i + 1), [limit('100', String(i + 1))])), czkC);
    expect(result).toHaveLength(MAX_BUDGETS);
    expect(result[0].budgetId).toBe('8');
  });
});

describe('subscriptions', () => {
  it('next period start follows frequency and skip', () => {
    const date = '2026-12-12';
    expect(nextPeriodStart(date, 'monthly', 0)).toBe('2027-01-12');
    expect(nextPeriodStart(date, 'weekly', 1)).toBe('2026-12-26');
    expect(nextPeriodStart(date, 'half-year', 0)).toBe('2027-06-12');
    expect(nextPeriodStart(date, 'yearly', 0)).toBe('2027-12-12');
    expect(nextPeriodStart(date, 'something', 0)).toBe('2027-01-12');
  });

  const subscription = (id: string, payDates: string[], paidDates: string[] = [], active = true, frequency = 'monthly'): Subscription => ({
    id, name: `S${id}`, currency: czkC, amountMin: new Big('100.00'), amountMax: new Big('201.00'), date: null, endDate: null, repeatFrequency: frequency,
    skip: 0, active, payDates, paidDates: paidDates.map((date) => ({ transactionGroupId: 'g', transactionJournalId: 'j', date })), nextExpectedMatch: null,
    notes: null, groupTitle: null, groupId: null,
  });

  it('upcoming payments skip paid, out of range and inactive', () => {
    const today = '2026-12-10';
    const end = addDays(today, 30);
    const result = upcomingPayments(
      [
        subscription('1', [addDays(today, 5)]),
        subscription('2', [today], [today]),
        subscription('3', [addDays(today, 2)], [], false),
        subscription('4', [addDays(today, -1), addDays(end, 1)]),
        subscription('5', [addDays(today, 1), addDays(today, 8)], [addDays(today, 3)], true, 'weekly'),
      ],
      today,
      end,
    );
    expect(result.map((p) => [p.subscriptionId, p.date])).toEqual([
      ['1', addDays(today, 5)],
      ['5', addDays(today, 8)],
    ]);
    eq(result[0].amount, '150.50');
  });
});

describe('misc', () => {
  it('recent transactions are deduped and capped', () => {
    const groups = ['1', '1', '2', '3', '4', '5', '6', '7'].map((id): TransactionGroup => ({ id, title: null, splits: [] }));
    expect(recentTransactions(groups).map((g) => g.id)).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  it('whole units drop the decimals of the currency only', () => {
    const m = wholeUnits(czk('12345.67'));
    expect(m.currency.decimals).toBe(0);
    eq(m.amount, '12345.67');
  });
});

describe('budget limit sheet', () => {
  it('edits the exact limit and warns about overlapping ones', () => {
    const b = budget('1', [limit('1000', '300'), limit('500', '0', czkC, '2026-12-01', '2026-12-15'), limit('9', '0', eurC)], [czk('300')]);
    const info = budgetLimitInfo(b, '2026-12-01', '2026-12-31', czkC);
    eq(info.exact?.amount, '1000');
    expect(info.others.map((l) => l.amount.toString())).toEqual(['500']);
    expect(info.currency?.code).toBe('CZK');
    eq(info.spent, '300');
    expect(info.autoBudget).toBe('none');
  });

  it('without a limit uses the primary currency and the spending', () => {
    const info = budgetLimitInfo(budget('1', [], [czk('-120'), eur('5')], true, { autoBudgetType: 'rollover', autoBudgetPeriod: 'half-year' }), '2026-12-01', '2026-12-31', czkC);
    expect(info.exact).toBeNull();
    expect(info.currency?.code).toBe('CZK');
    eq(info.spent, '120');
    expect(info.autoBudget).toBe('rollover');
    expect(info.autoPeriod).toBe('half_year');
  });

  it('checks the typed amount', () => {
    setLanguageForTests('cs');
    expect(parseAmountInput(' ', 2).kind).toBe('blank');
    expect(parseAmountInput('abc', 2).kind).toBe('invalid');
    expect(parseAmountInput('-5', 2).kind).toBe('negative');
    expect(parseAmountInput('0', 2).kind).toBe('zero');
    expect(parseAmountInput('20000000000', 2).kind).toBe('tooLarge');
    expect(parseAmountInput('12,5', 0)).toEqual({ kind: 'tooManyDecimals', maxDecimals: 0 });
    const valid = parseAmountInput('1 000,50', 2);
    expect(valid.kind).toBe('valid');
    if (valid.kind === 'valid') eq(valid.amount, '1000.5');
    const sum = parseAmountInput('5000+250', 2);
    if (sum.kind === 'valid') eq(sum.amount, '5250');
    else throw new Error('expression not evaluated');
  });

  it('the previous period of a month is the previous month', () => {
    expect(previousPeriod('2026-12-01', '2026-12-31')).toEqual({ start: '2026-11-01', end: '2026-11-30' });
    expect(previousPeriod('2026-12-31', '2026-12-01')).toBeNull();
  });
});
