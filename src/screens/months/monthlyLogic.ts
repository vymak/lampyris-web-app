/*
 * "Měsíční srovnání" (web only): what the categories, budgets, merchants or tags cost month by month, compared with
 * the row's own average or with the same month a year ago. Pure calculations, unit tested.
 */
import type { ChartSeries, Currency, NamedAmount } from '@/domain/models';
import { type Period, monthPeriod } from '@/domain/period';
import { language } from '@/i18n/i18n';
import { addMonths, firstOfMonth, type LocalDate } from '@/lib/dates';
import { type Big, ZERO, sum, toChartNumber } from '@/lib/decimal';
import { currencyLabel, sameCurrency } from '@/screens/insights/insightsBreakdown';

export type MonthlyRows = 'CATEGORIES' | 'BUDGETS' | 'MERCHANTS' | 'TAGS';

/** Rows shown before the rest is folded into "Ostatní". */
export const MAX_ROWS = 20;
/** Differences up to this share are not coloured: every month is a little different. */
const QUIET = 0.05;

export interface Month extends Period {
  /** Over; the running month is left out of averages and comparisons. */
  complete: boolean;
}

/** [count] months ending with the month of [last], oldest first. */
export function monthsUntil(last: LocalDate, count: number, today: LocalDate): Month[] {
  return Array.from({ length: count }, (_, i) => {
    const month = monthPeriod(addMonths(firstOfMonth(last), i - count + 1));
    return { ...month, complete: month.end < today };
  });
}

/** The same months a year ago. */
export const yearBefore = (months: readonly Month[]): Month[] => months.map((m) => ({ ...monthPeriod(addMonths(m.start, -12)), complete: true }));

export interface MonthlyRow {
  key: string;
  /** null: the rest without a category, budget or tag, or a name the server gives no id for. */
  id: string | null;
  name: string;
  /** One value per month, positive. */
  values: Big[];
  /** A year ago; null until it is loaded. */
  before: Big[] | null;
}

export const rowKeyOf = (item: Pick<NamedAmount, 'id' | 'name'>) => (item.id !== null ? `id:${item.id}` : `name:${item.name}`);

export const rowTotal = (row: Pick<MonthlyRow, 'values'>) => sum(row.values);

/**
 * Which months averages and comparisons count: those that are over, from the first one with any money in it. Empty
 * months before it are from before the user started, not months without spending.
 */
export function countedMonths(months: readonly Month[], expenses: readonly Big[], income: readonly Big[]): boolean[] {
  const first = months.findIndex((_, i) => expenses[i].gt(0) || income[i].gt(0));
  return months.map((m, i) => first >= 0 && i >= first && m.complete);
}

/** Average of the [counted] months; null when there are none. */
export function averageOf(values: readonly Big[], counted: readonly boolean[]): Big | null {
  const over = values.filter((_, i) => counted[i]);
  return over.length > 0 ? sum(over).div(over.length) : null;
}

/**
 * One row per category (budget, merchant, tag) used in [current] or, when given, a year before; the most expensive
 * first. Only [primary] is counted, other currencies are never added up (see otherCurrencies).
 */
export function monthlyRows(current: readonly NamedAmount[][], before: readonly NamedAmount[][] | null, primary: Currency): MonthlyRow[] {
  const rows = new Map<string, MonthlyRow>();
  const add = (lists: readonly NamedAmount[][], target: 'values' | 'before') =>
    lists.forEach((items, month) => {
      for (const item of items) {
        if (!sameCurrency(item.currency, primary)) continue;
        const key = rowKeyOf(item);
        let row = rows.get(key);
        if (!row) {
          row = { key, id: item.id, name: item.name, values: current.map(() => ZERO), before: before ? before.map(() => ZERO) : null };
          rows.set(key, row);
        }
        const values = row[target];
        if (values) values[month] = values[month].plus(item.amount.abs());
      }
    });
  add(current, 'values');
  if (before) add(before, 'before');
  const collator = new Intl.Collator(language() === 'cs' ? 'cs-CZ' : 'en-GB');
  return [...rows.values()]
    .map((row) => ({ row, total: rowTotal(row), earlier: sum(row.before ?? []) }))
    .sort((a, b) => b.total.cmp(a.total) || b.earlier.cmp(a.earlier) || collator.compare(a.row.name, b.row.name))
    .map((r) => r.row);
}

/** Codes of the currencies that are left out. */
export function otherCurrencies(lists: readonly NamedAmount[][], primary: Currency): string[] {
  const codes = lists.flat().filter((it) => !it.amount.eq(0) && !sameCurrency(it.currency, primary)).map((it) => currencyLabel(it.currency));
  return [...new Set(codes)].sort();
}

/** The first [max] rows and the sum of the others (null when they fit, or only one would be folded). */
export function foldRows(rows: readonly MonthlyRow[], max = MAX_ROWS): { shown: readonly MonthlyRow[]; rest: { count: number; values: Big[]; before: Big[] | null } | null } {
  if (rows.length <= max + 1) return { shown: rows, rest: null };
  const folded = rows.slice(max);
  const add = (lists: Big[][]) => lists[0].map((_, i) => sum(lists.map((l) => l[i])));
  const before = folded.map((r) => r.before);
  return {
    shown: rows.slice(0, max),
    rest: { count: folded.length, values: add(folded.map((r) => r.values)), before: before.every((b) => b !== null) ? add(before) : null },
  };
}

/** A line of FireflyRepository.incomeExpenseHistory ("earned" or "spent") by month, in [primary]. */
export function historyValues(history: readonly ChartSeries[], label: 'earned' | 'spent', months: readonly Month[], primary: Currency): Big[] {
  const points = history.filter((s) => s.label === label && sameCurrency(s.currency, primary)).flatMap((s) => s.points);
  return months.map((m) => sum(points.filter((p) => p.date >= m.start && p.date <= m.end).map((p) => p.value.abs())));
}

/** none: nothing in either; new: nothing a year ago; else the relative change (0.25 = a quarter more). */
export type Change = { kind: 'none' } | { kind: 'new' } | { kind: 'change'; ratio: number };

export function changeOf(now: Big, before: Big): Change {
  if (before.eq(0)) return now.eq(0) ? { kind: 'none' } : { kind: 'new' };
  return { kind: 'change', ratio: toChartNumber(now.minus(before).div(before)) };
}

/** The change of the [counted] months, all together. */
export function changeOfRange(values: readonly Big[], before: readonly Big[], counted: readonly boolean[]): Change {
  const over = (list: readonly Big[]) => sum(list.filter((_, i) => counted[i]));
  return changeOf(over(values), over(before));
}

export interface Tint {
  tone: 'above' | 'worse' | 'better';
  /** 0..1 */
  strength: number;
}

/** How much a counted month is above the row's average. */
export function averageTint(value: Big, average: Big | null): Tint | null {
  if (!average?.gt(0)) return null;
  const above = toChartNumber(value.minus(average).div(average));
  return above > QUIET ? { tone: 'above', strength: Math.min(1, 0.15 + above) } : null;
}

/** A year-on-year change: more spending is worse, more income is better. */
export function changeTint(change: Change, moreIsBetter: boolean): Tint | null {
  if (change.kind === 'new') return { tone: moreIsBetter ? 'better' : 'worse', strength: 1 };
  if (change.kind === 'none' || Math.abs(change.ratio) <= QUIET) return null;
  return { tone: change.ratio > 0 === moreIsBetter ? 'better' : 'worse', strength: Math.min(1, 0.15 + Math.abs(change.ratio)) };
}

/** One CSV field: quoted when needed; a text a spreadsheet would run as a formula gets an apostrophe. */
function csvField(text: string, separator: string): string {
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return safe.includes(separator) || /["\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/**
 * The table as CSV for a spreadsheet in the UI language: semicolons and decimal commas in Czech, commas and points in
 * English, with a BOM so Excel reads UTF-8.
 */
export function monthlyCsv(header: readonly string[], lines: readonly { name: string; values: readonly Big[] }[]): string {
  const czech = language() === 'cs';
  const separator = czech ? ';' : ',';
  const number = (value: Big) => (czech ? value.toFixed(2).replace('.', ',') : value.toFixed(2));
  const rows = [header.map((h) => csvField(h, separator)), ...lines.map((l) => [csvField(l.name, separator), ...l.values.map(number)])];
  return `﻿${rows.map((r) => r.join(separator)).join('\r\n')}\r\n`;
}
