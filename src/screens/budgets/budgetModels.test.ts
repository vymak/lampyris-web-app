import { beforeAll, describe, expect, it } from 'vitest';
import type { Budget, BudgetLimit, Currency, NamedAmount, TransactionGroup, TransactionType } from '@/domain/models';
import { period } from '@/domain/period';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import {
  assignSliceColors, budgetSlices, budgetStats, budgetToRow, buildBudgetsData, buildSpendingChart, daysLeftIn, fractionOf,
  otherLabelClashes, overlapDays, perDay, proratedLimit, rowFraction, rowOverspent, rowRemaining, stableColorIndex,
  totalsOverspent, totalsRemaining,
} from './budgetModels';

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Česká koruna' };
const EUR: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
const DECEMBER = period('2026-12-01', '2026-12-31');

beforeAll(() => setLanguageForTests('cs'));

function limit(amount: string, start = '2026-12-01', end = '2026-12-31', currency = CZK, spent: string | null = null): BudgetLimit {
  return { id: `${start}-${amount}`, budgetId: 'b', start, end, amount: new Big(amount), currency, spent: spent ? new Big(spent) : null, period: null };
}

function budget(id: string, name: string, extra: Partial<Budget> = {}): Budget {
  return { id, name, active: true, spent: [], limits: [], autoBudgetType: null, autoBudgetAmount: null, autoBudgetPeriod: null, notes: null, order: null, ...extra };
}

const money = (amount: string, currency = CZK) => ({ amount: new Big(amount), currency });

describe('limits', () => {
  it('computes overlap and prorates limits reaching outside the period', () => {
    expect(overlapDays(limit('100'), DECEMBER)).toBe(31);
    expect(overlapDays(limit('100', '2026-11-01', '2026-11-30'), DECEMBER)).toBe(0);
    const yearly = limit('3650', '2026-01-01', '2026-12-31');
    expect(proratedLimit(yearly, DECEMBER).toString()).toBe('310');
    expect(proratedLimit(limit('100'), DECEMBER).toString()).toBe('100');
    expect(proratedLimit(limit('100', '2026-12-16', '2027-01-15'), DECEMBER).toFixed(2)).toBe('51.61');
  });

  it('computes fractions, also against a zero limit', () => {
    expect(fractionOf(new Big(50), new Big(200))).toBe(0.25);
    expect(fractionOf(new Big(5), new Big(0))).toBe(2);
    expect(fractionOf(new Big(0), new Big(0))).toBe(0);
  });
});

describe('budgetToRow', () => {
  it('uses the limit currency (primary first) and splits other currencies', () => {
    const row = budgetToRow(
      budget('1', 'Jídlo', { limits: [limit('10', undefined, undefined, EUR), limit('9000')], spent: [money('-3488.6'), money('-12', EUR), money('0', EUR)] }),
      CZK,
      DECEMBER,
    );
    expect(row.currency.code).toBe('CZK');
    expect(row.limit?.toString()).toBe('9000');
    expect(row.spent.toString()).toBe('3488.6');
    expect(row.otherSpent.map((m) => `${m.amount.toString()} ${m.currency.code}`)).toEqual(['12 EUR']);
    expect(rowRemaining(row)?.toString()).toBe('5511.4');
    expect(Math.round(rowFraction(row) * 100)).toBe(39);
    expect(rowOverspent(row)).toBe(false);
  });

  it('falls back to the spending currency without a limit', () => {
    const row = budgetToRow(budget('1', 'X', { spent: [money('5', EUR)] }), CZK, DECEMBER);
    expect(row.currency.code).toBe('EUR');
    expect(row.limit).toBeNull();
    expect(rowRemaining(row)).toBeNull();
    expect(rowFraction(row)).toBe(0);
  });
});

describe('buildBudgetsData', () => {
  const budgets = [
    budget('1', 'Zábava', { limits: [limit('2000')], spent: [money('-2640')], order: 3 }),
    budget('2', 'Jídlo', { limits: [limit('9000')], spent: [money('-3488.60')], order: 1 }),
    budget('3', 'Dárky', { spent: [money('-500')] }),
    budget('4', 'Staré', { active: false }),
    budget('5', 'Cestování', { limits: [limit('100', undefined, undefined, EUR)], spent: [money('20', EUR)] }),
  ];
  const data = buildBudgetsData(budgets, CZK, [], DECEMBER, '2026-12-15');

  it('splits sections and sorts by order then name', () => {
    expect(data.limited.map((r) => r.id)).toEqual(['2', '1', '5']);
    expect(data.unlimited.map((r) => r.id)).toEqual(['3']);
    expect(data.inactive.map((r) => r.id)).toEqual(['4']);
  });

  it('totals the primary currency limits', () => {
    const t = data.totals;
    expect(t.budgeted.toString()).toBe('11000');
    expect(t.spent.toString()).toBe('6128.6');
    expect(t.spentWithoutLimit.toString()).toBe('500');
    expect(totalsRemaining(t).toString()).toBe('4871.4');
    expect(totalsOverspent(t)).toBe(false);
    expect(t.daysLeft).toBe(17);
    expect(t.perDayLeft?.toString()).toBe('286.55');
    expect(data.budgetsById.get('3')?.name).toBe('Dárky');
  });

  it('has no days left outside the period', () => {
    expect(daysLeftIn(DECEMBER, '2027-01-01')).toBeNull();
    expect(buildBudgetsData(budgets, CZK, [], DECEMBER, '2027-01-02').totals.perDayLeft).toBeNull();
  });

  it('rounds the daily allowance down', () => {
    expect(perDay(new Big(10), 3, CZK)?.toString()).toBe('3.33');
    expect(perDay(new Big(-10), 3, CZK)).toBeNull();
  });
});

describe('budgetSlices', () => {
  const named = (name: string, amount: string, currency = CZK): NamedAmount => ({ id: name, name, amount: new Big(amount), currency });

  it('keeps up to seven slices', () => {
    const slices = budgetSlices([named('a', '1'), named('b', '3'), named('c', '2'), named('e', '5', EUR), named('z', '0')], CZK);
    expect(slices.map((s) => s.name)).toEqual(['b', 'c', 'a']);
  });

  it('folds the rest into Other', () => {
    const list = ['1', '2', '3', '4', '5', '6', '7', '8'].map((v) => named(`n${v}`, v));
    const slices = budgetSlices(list, CZK);
    expect(slices).toHaveLength(7);
    expect(slices[6]).toMatchObject({ id: null, name: '', isOther: true });
    expect(slices[6].amount.toString()).toBe('3');
  });
});

describe('budgetStats', () => {
  const row = budgetToRow(budget('1', 'Jídlo', { limits: [limit('3100')], spent: [money('-1500')] }), CZK, DECEMBER);

  it('averages, projects and spreads what is left', () => {
    const s = budgetStats(row, DECEMBER, '2026-12-15');
    expect(s.elapsedDays).toBe(15);
    expect(s.dailyAverage?.toString()).toBe('100');
    expect(s.projection?.toString()).toBe('3100');
    expect(s.daysLeft).toBe(17);
    expect(s.perDayLeft?.toString()).toBe('94.11');
  });

  it('has no projection on the first two days or after the period', () => {
    expect(budgetStats(row, DECEMBER, '2026-12-02').projection).toBeNull();
    const after = budgetStats(row, DECEMBER, '2027-01-10');
    expect(after.elapsedDays).toBe(31);
    expect(after.projection).toBeNull();
    expect(after.daysLeft).toBeNull();
    expect(budgetStats(row, DECEMBER, '2026-11-30').dailyAverage).toBeNull();
  });
});

describe('buildSpendingChart', () => {
  function tx(id: string, date: string, splits: { amount: string; budgetId: string | null; type?: TransactionType; currency?: Currency }[]): TransactionGroup {
    return {
      id,
      title: null,
      splits: splits.map((s, i) => ({
        journalId: `${id}-${i}`, type: s.type ?? 'WITHDRAWAL', date: `${date}T10:00:00+01:00`, amount: new Big(s.amount), currency: s.currency ?? CZK,
        foreignAmount: null, foreignCurrency: null, description: id, sourceId: null, sourceName: null, sourceType: null, destinationId: null,
        destinationName: null, destinationType: null, categoryId: null, categoryName: null, budgetId: s.budgetId, budgetName: null,
        subscriptionId: null, subscriptionName: null, tags: [], notes: null, reconciled: false, hasAttachments: false, order: i,
      })),
    };
  }
  const row = budgetToRow(budget('b', 'Jídlo', { limits: [limit('1000')] }), CZK, DECEMBER);

  it('accumulates the budget splits per day and stops today', () => {
    const groups = [
      tx('1', '2026-12-01', [{ amount: '100', budgetId: 'b' }, { amount: '999', budgetId: 'other' }]),
      tx('2', '2026-12-03', [{ amount: '50', budgetId: 'b' }]),
      tx('2', '2026-12-03', [{ amount: '50', budgetId: 'b' }]),
      tx('3', '2026-12-03', [{ amount: '7', budgetId: 'b', type: 'DEPOSIT' }]),
      tx('4', '2026-12-02', [{ amount: '5', budgetId: 'b', currency: EUR }]),
    ];
    const chart = buildSpendingChart(groups, 'b', row, DECEMBER, '2026-12-04', true);
    expect(chart.dates).toHaveLength(31);
    expect(chart.cumulative.slice(0, 5)).toEqual([100, 100, 150, 150, Number.NaN]);
    expect(chart.limit).toBe(1000);
    expect(chart.complete).toBe(true);
  });
});

describe('colours', () => {
  it('matches the Android FNV-1a slot', () => {
    // Kotlin: stableColorIndex("Jídlo", 8) etc. FNV-1a over UTF-16 code units of the trimmed lower-cased name.
    expect(stableColorIndex(' Jídlo ', 8)).toBe(stableColorIndex('jídlo', 8));
    expect(stableColorIndex('a', 1000)).toBe(((Math.imul(0x811c9dc5 ^ 97, 0x01000193) >>> 0) % 1000));
  });

  it('gives distinct colours and grey to Other', () => {
    const palette = ['p0', 'p1', 'p2'];
    const colors = assignSliceColors(['a', 'a', 'a', ''], [false, false, false, true], palette, 'grey');
    expect(new Set(colors.slice(0, 3)).size).toBe(3);
    expect(colors[3]).toBe('grey');
  });

  it('detects a clash with the Other label', () => {
    expect(otherLabelClashes('Ostatní', [' ostatní '])).toBe(true);
    expect(otherLabelClashes('Ostatní', ['Jídlo'])).toBe(false);
  });
});
