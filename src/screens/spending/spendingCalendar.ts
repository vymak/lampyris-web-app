/*
 * "Kalendář výdajů": a month grid of daily expenses (weeks from Monday) with a colour scale (Android:
 * ui/spending/SpendingCalendarModels.kt). Pure.
 */
import type { Currency, TransactionGroup } from '@/domain/models';
import { dateOf, dayOfWeek, parts, type LocalDate } from '@/lib/dates';
import { Big, ZERO } from '@/lib/decimal';
import { dailyExpenses, dayOfMonth, monthLength, monthOfDate, monthStart, type Withdrawals, type YearMonth } from './spendingDays';

/**
 * One month of the calendar. [weeks] are rows of 7 days from Monday; days outside the month are null. [scaleMax] is the
 * daily amount that gets the full colour: the 90th percentile of the days with spending, so one big day (rent) does
 * not make every other day pale. [average] is per day up to today in the current month, per day of the month else.
 */
export interface SpendingCalendarMonth {
  month: YearMonth;
  currency: Currency | null;
  weeks: (LocalDate | null)[][];
  byDay: Map<LocalDate, Big>;
  groupsByDay: Map<LocalDate, TransactionGroup[]>;
  total: Big;
  average: Big;
  scaleMax: Big;
  omittedCurrencies: string[];
  complete: boolean;
}

export const amountOn = (month: SpendingCalendarMonth, day: LocalDate): Big => month.byDay.get(day) ?? ZERO;

/** 0 for no spending, up to 1 at scaleMax and above. */
export const intensity = (month: SpendingCalendarMonth, day: LocalDate): number => intensityOf(amountOn(month, day), month.scaleMax);

/** The calendar of [month] from its withdrawals; [today] limits the average of the current month. */
export function spendingCalendarMonth(month: YearMonth, withdrawals: Withdrawals, primary: Currency | null, today: LocalDate): SpendingCalendarMonth {
  const inMonth = withdrawals.groups.filter((g) => monthOfDate(dateOf(g.splits[0].date)) === month);
  const daily = dailyExpenses(inMonth, primary);
  let total = ZERO;
  for (const amount of daily.byDay.values()) total = total.plus(amount);
  const thisMonth = monthOfDate(today);
  const days = month === thisMonth ? parts(today).day : month > thisMonth ? 0 : monthLength(month);
  const currencyCode = daily.currency?.code ?? null;
  // A day's list shows the expenses that count in its total; one in another currency is listed too (it is the
  // user's expense), the total just leaves it out (omittedCurrencies).
  const groupsByDay = new Map<LocalDate, TransactionGroup[]>();
  for (const g of inMonth) {
    const day = dateOf(g.splits[0].date);
    const list = groupsByDay.get(day);
    if (list) list.push(g);
    else groupsByDay.set(day, [g]);
  }
  return {
    month,
    currency: daily.currency,
    weeks: calendarWeeks(month),
    byDay: daily.byDay,
    groupsByDay,
    total,
    average: days > 0 ? total.div(days).round(2, Big.roundHalfUp) : ZERO,
    scaleMax: percentile90([...daily.byDay.values()].filter((v) => v.gt(0))),
    omittedCurrencies: currencyCode !== null ? daily.omittedCurrencies : [],
    complete: withdrawals.complete,
  };
}

/** Rows of 7 days from Monday covering [month]; the days of the neighbouring months are null. */
export function calendarWeeks(month: YearMonth): (LocalDate | null)[][] {
  const leading = dayOfWeek(monthStart(month)) - 1;
  const cells: (LocalDate | null)[] = [...Array<null>(leading).fill(null)];
  for (let d = 1; d <= monthLength(month); d++) cells.push(dayOfMonth(month, d));
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (LocalDate | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

/** The nearest-rank 90th percentile of [values]; zero for none. */
export function percentile90(values: Big[]): Big {
  if (values.length === 0) return ZERO;
  const sorted = [...values].sort((a, b) => a.cmp(b));
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(0.9 * sorted.length)));
  return sorted[rank - 1];
}

export function intensityOf(amount: Big, scaleMax: Big): number {
  if (amount.lte(0)) return 0;
  if (scaleMax.lte(0) || amount.gte(scaleMax)) return 1;
  return Math.min(1, Math.max(0, Number(amount.div(scaleMax).round(4, Big.roundHalfUp).toString())));
}
