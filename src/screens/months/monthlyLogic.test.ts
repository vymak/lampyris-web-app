import { beforeAll, describe, expect, it } from 'vitest';
import type { ChartSeries, Currency, NamedAmount } from '@/domain/models';
import type { DataSource } from '@/domain/repository';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import { loadMonths, type MonthlyCache } from './monthlyData';
import {
  averageOf, averageTint, countedMonths, changeOf, changeOfRange, changeTint, foldRows, historyValues, monthlyCsv, monthlyRows, monthsUntil, otherCurrencies, rowTotal, yearBefore,
} from './monthlyLogic';

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Česká koruna' };
const EUR: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
const MONTHS = monthsUntil('2026-12-01', 3, '2026-12-17');
const big = (values: (string | number)[]) => values.map((v) => new Big(v));
const item = (id: string | null, name: string, amount: string, currency = CZK): NamedAmount => ({ id, name, amount: new Big(amount), currency });

beforeAll(() => setLanguageForTests('cs'));

describe('months', () => {
  it('end with the asked month; only the running one is not complete', () => {
    expect(MONTHS).toEqual([
      { start: '2026-10-01', end: '2026-10-31', complete: true },
      { start: '2026-11-01', end: '2026-11-30', complete: true },
      { start: '2026-12-01', end: '2026-12-31', complete: false },
    ]);
    expect(monthsUntil('2026-02-01', 2, '2026-12-17').map((m) => m.end)).toEqual(['2026-01-31', '2026-02-28']);
  });

  it('a leap February is compared with a whole one', () => {
    expect(yearBefore(monthsUntil('2029-02-01', 1, '2029-03-01'))[0].end).toBe('2028-02-29');
  });
});

describe('monthlyRows', () => {
  const current = [[item('1', 'Jídlo', '9000'), item(null, 'Bez kategorie', '100')], [item('1', 'Jídlo', '10000'), item('2', 'Sport', '500'), item('1', 'Jídlo', '20', EUR)], []];

  it('lines up the months, the most expensive row first', () => {
    const rows = monthlyRows(current, null, CZK);
    expect(rows.map((r) => [r.key, r.values.map(String).join(' '), r.before])).toEqual([
      ['id:1', '9000 10000 0', null],
      ['id:2', '0 500 0', null],
      ['name:Bez kategorie', '100 0 0', null],
    ]);
    expect(rowTotal(rows[0]).toString()).toBe('19000');
    expect(otherCurrencies(current, CZK)).toEqual(['EUR']);
  });

  it('adds what only cost something a year ago', () => {
    const rows = monthlyRows(current, [[item('3', 'Auto', '7000')], [], [item('1', 'Jídlo', '8000')]], CZK);
    expect(rows.map((r) => r.name)).toEqual(['Jídlo', 'Sport', 'Bez kategorie', 'Auto']);
    expect(rows[0].before?.map(String)).toEqual(['0', '0', '8000']);
    expect(rows[3].values.map(String)).toEqual(['0', '0', '0']);
  });

  it('folds the rest, but never a single row', () => {
    const rows = monthlyRows([[...Array(5)].map((_, i) => item(String(i), `K${i}`, String(100 - i)))], null, CZK);
    expect(foldRows(rows, 4).rest).toBeNull();
    const { shown, rest } = foldRows(rows, 3);
    expect(shown).toHaveLength(3);
    expect([rest?.count, rest?.values.map(String), rest?.before]).toEqual([2, ['193'], null]);
  });
});

describe('figures', () => {
  it('leaves the running month out of averages and comparisons', () => {
    const counted = countedMonths(MONTHS, big([1, 1, 1]), big([0, 0, 0]));
    expect(counted).toEqual([true, true, false]);
    expect(averageOf(big([100, 200, 999]), counted)?.toString()).toBe('150');
    expect(averageOf(big([5]), [false])).toBeNull();
    expect(changeOfRange(big([100, 200, 5]), big([100, 100, 900]), counted)).toEqual({ kind: 'change', ratio: 0.5 });
  });

  it('does not count empty months from before the user started, but later ones', () => {
    const months = monthsUntil('2026-11-01', 4, '2026-12-17');
    expect(countedMonths(months, big([0, 0, 0, 5]), big([0, 100, 0, 0]))).toEqual([false, true, true, true]);
    expect(countedMonths(months, big([0, 0, 0, 0]), big([0, 0, 0, 0]))).toEqual([false, false, false, false]);
  });

  it('compares with a year ago', () => {
    expect(changeOf(new Big(0), new Big(0))).toEqual({ kind: 'none' });
    expect(changeOf(new Big(5), new Big(0))).toEqual({ kind: 'new' });
    expect(changeOf(new Big(0), new Big(5))).toEqual({ kind: 'change', ratio: -1 });
  });

  it('tints what stands out; more income is good, more spending is not', () => {
    const average = new Big(100);
    expect(averageTint(new Big(104), average)).toBeNull();
    expect(averageTint(new Big(150), average)).toEqual({ tone: 'above', strength: 0.65 });
    expect(averageTint(new Big(150), null)).toBeNull();
    expect(changeTint({ kind: 'change', ratio: 0.2 }, false)?.tone).toBe('worse');
    expect(changeTint({ kind: 'change', ratio: 0.2 }, true)?.tone).toBe('better');
    expect(changeTint({ kind: 'change', ratio: -0.2 }, false)?.tone).toBe('better');
    expect(changeTint({ kind: 'change', ratio: -0.03 }, false)).toBeNull();
    expect(changeTint({ kind: 'new' }, true)?.tone).toBe('better');
  });

  it('reads income and expenses by month', () => {
    const series = (label: string, currency: Currency, values: number[]): ChartSeries => ({ label, currency, id: null, points: values.map((v, i) => ({ date: MONTHS[i].start, value: new Big(v) })) });
    const history = [series('earned', CZK, [10, 20, 30]), series('spent', CZK, [1, 2, 3]), series('spent', EUR, [7, 7, 7])];
    expect(historyValues(history, 'spent', MONTHS, CZK).map(String)).toEqual(['1', '2', '3']);
    expect(historyValues([], 'earned', MONTHS, CZK).map(String)).toEqual(['0', '0', '0']);
  });
});

describe('CSV', () => {
  it('fits a Czech spreadsheet and never runs a name as a formula', () => {
    expect(monthlyCsv(['Kategorie', '2026-11'], [{ name: 'Jídlo; pití "doma"', values: big([1234.5]) }, { name: '=1+1', values: big([0]) }])).toBe(
      '﻿Kategorie;2026-11\r\n"Jídlo; pití ""doma""";1234,50\r\n\'=1+1;0,00\r\n',
    );
  });

  it('uses commas and points in English', () => {
    setLanguageForTests('en');
    expect(monthlyCsv(['A', 'B'], [{ name: 'x,y', values: big([1.5]) }])).toBe('﻿A,B\r\n"x,y",1.50\r\n');
    setLanguageForTests('cs');
  });
});

describe('loadMonths', () => {
  it('asks only for months it does not have, and again after a failure', async () => {
    const asked: string[] = [];
    let fail = true;
    const source = {
      firefly: {
        primaryCurrency: async () => CZK,
        incomeExpenseHistory: async () => [],
        expensesByCategory: async (start: string) => {
          asked.push(start);
          if (start === '2026-11-01' && fail) throw new Error('down');
          return [];
        },
      },
    } as unknown as DataSource;
    const cache: MonthlyCache = new Map();
    await expect(loadMonths(source, cache, 'CATEGORIES', MONTHS)).rejects.toThrow('down');
    fail = false;
    await loadMonths(source, cache, 'CATEGORIES', MONTHS);
    await loadMonths(source, cache, 'CATEGORIES', MONTHS.slice(1));
    expect(asked.filter((s) => s === '2026-11-01')).toHaveLength(2);
    expect(asked.filter((s) => s === '2026-10-01')).toHaveLength(1);
  });
});
