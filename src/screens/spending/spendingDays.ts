/*
 * Daily expenses for the spending pace card and the spending calendar: every withdrawal of a period, summed per day in
 * one currency (Android: ui/spending/SpendingDays.kt). Pure except for loadWithdrawals.
 */
import type { Currency, TransactionGroup, TransactionSplit } from '@/domain/models';
import { pageHasMore } from '@/domain/models';
import type { FireflyRepository } from '@/domain/repository';
import { mergePage } from '@/domain/transactions';
import { addMonths, dateOf, lastOfMonth, lengthOfMonth, parts, yearMonthOf, type LocalDate } from '@/lib/dates';
import { ZERO, type Big } from '@/lib/decimal';

/** At most this many pages of 50 splits are read for one period (as the budget chart does). */
export const MAX_SPENDING_PAGES = 20;

/** The withdrawals of a period; complete false when MAX_SPENDING_PAGES were not enough. */
export interface Withdrawals {
  groups: TransactionGroup[];
  complete: boolean;
}

/** Reads every withdrawal from [start] to [end] (inclusive), merging groups split across pages. */
export async function loadWithdrawals(repository: FireflyRepository, start: LocalDate, end: LocalDate): Promise<Withdrawals> {
  let groups: TransactionGroup[] = [];
  let page = 1;
  for (;;) {
    const result = await repository.transactions(page, 'withdrawal', start, end);
    groups = mergePage(groups, result.items);
    if (!pageHasMore(result) || result.items.length === 0) return { groups, complete: true };
    if (page >= MAX_SPENDING_PAGES) return { groups, complete: false };
    page++;
  }
}

/**
 * Expenses per day in [currency]. Other currencies are never added up: their codes are in [omittedCurrencies]. A day
 * counts by the transaction's own date (as in the transaction list), so both always show the same days.
 */
export interface DailyExpenses {
  currency: Currency | null;
  byDay: Map<LocalDate, Big>;
  omittedCurrencies: string[];
}

export function dailyOn(daily: DailyExpenses, day: LocalDate): Big {
  return daily.byDay.get(day) ?? ZERO;
}

/** Sum of the days from [from] to [to] (inclusive). */
export function dailyTotal(daily: DailyExpenses, from: LocalDate, to: LocalDate): Big {
  let total = ZERO;
  for (const [day, amount] of daily.byDay) if (day >= from && day <= to) total = total.plus(amount);
  return total;
}

/**
 * The withdrawal splits of [groups] per day, in [primary] currency when there is any expense in it, else in the
 * currency with the most spending. [excludeSubscriptions] leaves out splits linked to a subscription.
 */
export function dailyExpenses(groups: TransactionGroup[], primary: Currency | null, excludeSubscriptions = false): DailyExpenses {
  const splits: [LocalDate, TransactionSplit][] = groups
    .flatMap((g) => g.splits.map((s) => [dateOf(g.splits[0].date), s] as [LocalDate, TransactionSplit]))
    .filter(([, s]) => s.type === 'WITHDRAWAL')
    .filter(([, s]) => !excludeSubscriptions || !s.subscriptionId?.trim());
  if (splits.length === 0) return { currency: primary, byDay: new Map(), omittedCurrencies: [] };

  const byCurrency = new Map<string, [LocalDate, TransactionSplit][]>();
  for (const entry of splits) {
    const code = entry[1].currency.code.toUpperCase();
    const list = byCurrency.get(code);
    if (list) list.push(entry);
    else byCurrency.set(code, [entry]);
  }
  const primaryCode = primary?.code.toUpperCase();
  let code: string;
  if (primaryCode !== undefined && byCurrency.has(primaryCode)) {
    code = primaryCode;
  } else {
    let best: string | null = null;
    let bestSum: Big = ZERO;
    for (const [c, list] of byCurrency) {
      const total = list.reduce((acc, [, s]) => acc.plus(s.amount), ZERO);
      if (best === null || total.gt(bestSum)) {
        best = c;
        bestSum = total;
      }
    }
    code = best!;
  }
  const chosen = byCurrency.get(code)!;
  const currency = primary && primary.code.toUpperCase() === code ? primary : chosen[0][1].currency;
  const byDay = new Map<LocalDate, Big>();
  for (const [day, split] of chosen) byDay.set(day, (byDay.get(day) ?? ZERO).plus(split.amount.abs()));
  const omittedCurrencies = [...byCurrency.keys()].filter((c) => c !== code).sort();
  return { currency, byDay, omittedCurrencies };
}

// ---- Months as "YYYY-MM" (Android: YearMonth) ----

export type YearMonth = string;

export const monthOfDate = (date: LocalDate): YearMonth => yearMonthOf(date);
export const monthStart = (month: YearMonth): LocalDate => `${month}-01`;
export const monthEnd = (month: YearMonth): LocalDate => lastOfMonth(monthStart(month));
export function monthLength(month: YearMonth): number {
  const { year, month: m } = parts(monthStart(month));
  return lengthOfMonth(year, m);
}
export const addMonthsTo = (month: YearMonth, n: number): YearMonth => yearMonthOf(addMonths(monthStart(month), n));
/** The [day]th day of [month]. */
export const dayOfMonth = (month: YearMonth, day: number): LocalDate => `${month}-${String(day).padStart(2, '0')}`;
/** "2026-12" when valid, else null. */
export function parseYearMonth(value: string | null | undefined): YearMonth | null {
  const m = value?.match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;
  const month = Number(m[2]);
  return month >= 1 && month <= 12 ? value! : null;
}
