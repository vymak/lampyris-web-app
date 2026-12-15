/*
 * UI models of the budget screens and the pure calculations behind them (Android: ui/budgets/BudgetModels.kt and the
 * colour helpers of BudgetComponents.kt / CategoryColor.kt), unit tested.
 */
import type { Budget, BudgetLimit, Currency, Money, NamedAmount, TransactionGroup } from '@/domain/models';
import { type Period, lengthInDays, periodContains } from '@/domain/period';
import { language } from '@/i18n/i18n';
import { addDays, dateOf, daysBetween, type LocalDate } from '@/lib/dates';
import { Big, ZERO } from '@/lib/decimal';

/** Number of named slices in a donut; the rest is folded into "Ostatní". */
export const MAX_DONUT_SLICES = 6;

/** Upper bound of transaction pages loaded for the cumulative chart of the budget detail. */
export const MAX_CHART_PAGES = 20;

const clampDecimals = (c: Currency) => Math.min(8, Math.max(0, c.decimals));

/**
 * One budget as the screens show it: the limit and the spending in one currency.
 * - currency: of the limit (the primary one when the budget has a limit in it), else of the spending, else primary.
 * - limit: sum of the limits in [currency] overlapping the period, prorated by days when a limit reaches outside the
 *   period; null = no limit in the period.
 * - spent: in [currency] in the period, positive; otherSpent: spending in other currencies, positive.
 */
export interface BudgetRow {
  id: string;
  name: string;
  active: boolean;
  currency: Currency;
  limit: Big | null;
  spent: Big;
  otherSpent: Money[];
  order: number | null;
}

/** Limit minus spent (negative when overspent); null without a limit. */
export const rowRemaining = (r: BudgetRow): Big | null => (r.limit ? r.limit.minus(r.spent) : null);
/** spent / limit (above 1 when overspent); 0 without a limit. */
export const rowFraction = (r: BudgetRow): number => (r.limit ? fractionOf(r.spent, r.limit) : 0);
export const rowOverspent = (r: BudgetRow): boolean => r.limit !== null && r.spent.gt(r.limit);

/** Totals of the active budgets with a limit, in the primary currency. */
export interface BudgetTotals {
  currency: Currency;
  /** Sum of the (prorated) limits. */
  budgeted: Big;
  /** Spent in the budgets that have a limit. */
  spent: Big;
  /** Spent in active budgets without a limit (shown as a note, not part of remaining). */
  spentWithoutLimit: Big;
  /** Whether at least one active budget has a limit in the primary currency. */
  hasLimits: boolean;
  /** Days left including today when the period contains today, else null. */
  daysLeft: number | null;
  /** remaining spread over daysLeft; null when nothing remains or the period is not the current one. */
  perDayLeft: Big | null;
}

export const totalsRemaining = (t: BudgetTotals) => t.budgeted.minus(t.spent);
export const totalsFraction = (t: BudgetTotals) => fractionOf(t.spent, t.budgeted);
export const totalsOverspent = (t: BudgetTotals) => t.hasLimits && t.spent.gt(t.budgeted);
/** Everything spent in active budgets (with and without a limit). */
export const totalsSpentAll = (t: BudgetTotals) => t.spent.plus(t.spentWithoutLimit);

/** A slice of the "expenses by budget" donut. [isOther] marks the folded "Ostatní" slice (its name is empty). */
export interface BudgetSlice {
  id: string | null;
  name: string;
  amount: Big;
  isOther: boolean;
}

/** Everything the budgets overview shows for one period. */
export interface BudgetsData {
  primary: Currency;
  totals: BudgetTotals;
  /** Active budgets with a limit, in the user's order. */
  limited: BudgetRow[];
  /** Active budgets without a limit. */
  unlimited: BudgetRow[];
  inactive: BudgetRow[];
  /** Expenses by budget (top MAX_DONUT_SLICES + "Ostatní"), largest first; empty when there were none. */
  slices: BudgetSlice[];
  slicesCurrency: Currency;
  /** The loaded budgets by id (with their limits and spending in the period), for the limit dialog. */
  budgetsById: Map<string, Budget>;
}

export const budgetsDataEmpty = (d: BudgetsData) => d.limited.length === 0 && d.unlimited.length === 0 && d.inactive.length === 0;

/** Derived numbers of the budget detail. */
export interface BudgetStats {
  /** Days of the period up to today (0 when the period has not started, its length when it is over). */
  elapsedDays: number;
  /** Spent per elapsed day; null before the period starts. */
  dailyAverage: Big | null;
  /** Spending extrapolated to the whole period; only for the current period after a few days. */
  projection: Big | null;
  daysLeft: number | null;
  perDayLeft: Big | null;
}

/**
 * Cumulative spending per day of the period. [cumulative] has one value per date; days after today are NaN (the line
 * ends today). [complete] is false when the period had more transactions than the chart loads.
 */
export interface SpendingChart {
  dates: LocalDate[];
  cumulative: number[];
  limit: number | null;
  complete: boolean;
}

// ------------------------------------------------------------------------------------------- Calculations

/** spent / limit; spending against a zero limit counts as overspent (2.0). */
export function fractionOf(spent: Big, limit: Big): number {
  if (limit.gt(0)) return Number(spent.div(limit).toString());
  return spent.gt(0) ? 2 : 0;
}

/** Number of days of [limit] inside [period] (0 when they do not overlap). */
export function overlapDays(limit: Pick<BudgetLimit, 'start' | 'end'>, period: Period): number {
  const from = limit.start > period.start ? limit.start : period.start;
  const to = limit.end < period.end ? limit.end : period.end;
  return to < from ? 0 : daysBetween(from, to) + 1;
}

/** The part of [limit] that belongs to [period]: the whole amount when the limit lies inside, else prorated by days. */
export function proratedLimit(limit: BudgetLimit, period: Period): Big {
  const overlap = overlapDays(limit, period);
  if (overlap <= 0) return ZERO;
  const limitDays = daysBetween(limit.start, limit.end) + 1;
  if (limitDays <= 0 || overlap >= limitDays) return limit.amount;
  return limit.amount.times(overlap).div(limitDays).round(clampDecimals(limit.currency), Big.roundHalfUp);
}

/** Maps a budget to the row shown on the screens (see BudgetRow for the currency rules). */
export function budgetToRow(budget: Budget, primary: Currency, period: Period): BudgetRow {
  const overlapping = budget.limits.filter((l) => overlapDays(l, period) > 0);
  const limitCurrency = overlapping.find((l) => l.currency.code === primary.code)?.currency ?? overlapping[0]?.currency ?? null;
  const spentByCode = new Map<string, Money>();
  for (const m of budget.spent) {
    if (m.amount.eq(0)) continue;
    const prev = spentByCode.get(m.currency.code);
    spentByCode.set(m.currency.code, { amount: (prev?.amount ?? ZERO).plus(m.amount.abs()), currency: prev?.currency ?? m.currency });
  }
  const spentMoney = [...spentByCode.values()];
  const currency = limitCurrency ?? spentMoney.find((m) => m.currency.code === primary.code)?.currency ?? spentMoney[0]?.currency ?? primary;
  const limit = limitCurrency
    ? overlapping.filter((l) => l.currency.code === limitCurrency.code).reduce((acc, l) => acc.plus(proratedLimit(l, period)), ZERO)
    : null;
  return {
    id: budget.id,
    name: budget.name,
    active: budget.active,
    currency,
    limit,
    spent: spentMoney.find((m) => m.currency.code === currency.code)?.amount ?? ZERO,
    otherSpent: spentMoney.filter((m) => m.currency.code !== currency.code),
    order: budget.order,
  };
}

/** Days left in [period] including [today], or null when [today] is outside the period. */
export function daysLeftIn(period: Period, today: LocalDate): number | null {
  return periodContains(period, today) ? daysBetween(today, period.end) + 1 : null;
}

/** [remaining] per day for [days] days, rounded down to the currency's decimals; null when nothing remains. */
export function perDay(remaining: Big, days: number, currency: Currency): Big | null {
  return remaining.gt(0) && days > 0 ? remaining.div(days).round(clampDecimals(currency), Big.roundDown) : null;
}

function rowComparator(): (a: BudgetRow, b: BudgetRow) => number {
  const collator = new Intl.Collator(language() === 'cs' ? 'cs' : 'en', { sensitivity: 'variant' });
  return (a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || collator.compare(a.name, b.name);
}

/** Builds the overview: rows split into sections, totals in the primary currency and the donut slices. */
export function buildBudgetsData(budgets: Budget[], primary: Currency, expenses: NamedAmount[], period: Period, today: LocalDate): BudgetsData {
  const order = rowComparator();
  const rows = budgets.map((b) => budgetToRow(b, primary, period));
  const active = rows.filter((r) => r.active);
  const limited = active.filter((r) => r.limit !== null).sort(order);
  const unlimited = active.filter((r) => r.limit === null).sort(order);
  const inactive = rows.filter((r) => !r.active).sort(order);

  const limitedPrimary = limited.filter((r) => r.currency.code === primary.code);
  const budgeted = limitedPrimary.reduce((acc, r) => acc.plus(r.limit ?? ZERO), ZERO);
  const spent = limitedPrimary.reduce((acc, r) => acc.plus(r.spent), ZERO);
  const spentWithoutLimit = unlimited.filter((r) => r.currency.code === primary.code).reduce((acc, r) => acc.plus(r.spent), ZERO);
  const daysLeft = daysLeftIn(period, today);
  const hasLimits = limitedPrimary.length > 0;
  const totals: BudgetTotals = {
    currency: primary,
    budgeted,
    spent,
    spentWithoutLimit,
    hasLimits,
    daysLeft,
    perDayLeft: hasLimits && daysLeft !== null ? perDay(budgeted.minus(spent), daysLeft, primary) : null,
  };

  const sliceCurrency = expenses.find((e) => e.currency.code === primary.code)?.currency ?? expenses[0]?.currency ?? primary;
  return {
    primary,
    totals,
    limited,
    unlimited,
    inactive,
    slices: budgetSlices(expenses, sliceCurrency),
    slicesCurrency: sliceCurrency,
    budgetsById: new Map(budgets.map((b) => [b.id, b])),
  };
}

/** Expenses in [currency], largest first: all of them when they fit, else the top MAX_DONUT_SLICES + "Ostatní". */
export function budgetSlices(expenses: NamedAmount[], currency: Currency): BudgetSlice[] {
  const rows = expenses.filter((e) => e.currency.code === currency.code && e.amount.gt(0)).sort((a, b) => b.amount.cmp(a.amount));
  const toSlice = (e: NamedAmount): BudgetSlice => ({ id: e.id, name: e.name, amount: e.amount, isOther: false });
  if (rows.length <= MAX_DONUT_SLICES + 1) return rows.map(toSlice);
  const rest = rows.slice(MAX_DONUT_SLICES).reduce((acc, e) => acc.plus(e.amount), ZERO);
  return [...rows.slice(0, MAX_DONUT_SLICES).map(toSlice), { id: null, name: '', amount: rest, isOther: true }];
}

/** Average, projection and days left of one budget in [period] as of [today]. */
export function budgetStats(row: BudgetRow, period: Period, today: LocalDate): BudgetStats {
  const length = lengthInDays(period);
  const elapsed = today < period.start ? 0 : today > period.end ? length : daysBetween(period.start, today) + 1;
  const scale = clampDecimals(row.currency);
  const average = elapsed > 0 ? row.spent.div(elapsed).round(scale, Big.roundHalfUp) : null;
  // Extrapolating from the first day or two is mostly noise, so the projection starts on the third day.
  const projection =
    periodContains(period, today) && elapsed >= Math.min(3, length) && elapsed < length
      ? row.spent.times(length).div(elapsed).round(scale, Big.roundHalfUp)
      : null;
  const daysLeft = daysLeftIn(period, today);
  const remaining = rowRemaining(row);
  return {
    elapsedDays: elapsed,
    dailyAverage: average,
    projection,
    daysLeft,
    perDayLeft: remaining !== null && daysLeft !== null ? perDay(remaining, daysLeft, row.currency) : null,
  };
}

/**
 * Cumulative withdrawals of the budget per day of [period] in [row]'s currency. Only splits of the budget count (a
 * split transaction can mix budgets); the line stops at [today].
 */
export function buildSpendingChart(groups: TransactionGroup[], budgetId: string, row: BudgetRow, period: Period, today: LocalDate, complete: boolean): SpendingChart {
  const daily = new Map<LocalDate, Big>();
  const seen = new Set<string>();
  for (const group of groups) {
    if (seen.has(group.id)) continue;
    seen.add(group.id);
    const own = group.splits.filter((s) => s.budgetId === budgetId);
    for (const split of own.length > 0 ? own : group.splits) {
      if (split.type !== 'WITHDRAWAL' || split.currency.code !== row.currency.code) continue;
      const day = dateOf(split.date);
      if (!periodContains(period, day)) continue;
      daily.set(day, (daily.get(day) ?? ZERO).plus(split.amount.abs()));
    }
  }
  const lastDay = today < period.end ? today : period.end;
  const dates: LocalDate[] = [];
  const values: number[] = [];
  let running = ZERO;
  for (let day = period.start; day <= period.end; day = addDays(day, 1)) {
    dates.push(day);
    if (day > lastDay) {
      values.push(Number.NaN);
    } else {
      running = running.plus(daily.get(day) ?? ZERO);
      values.push(Number(running.toString()));
    }
  }
  return { dates, cumulative: values, limit: row.limit ? Number(row.limit.toString()) : null, complete };
}

// ------------------------------------------------------------------------------------------- Colours

/** A stable palette slot for a name (FNV-1a over the trimmed, lower-cased name), as the Android app picks it. */
export function stableColorIndex(key: string, size: number): number {
  if (size <= 0) throw new Error('size must be positive');
  const s = key.trim().toLowerCase();
  let hash = 0x811c9dc5 | 0;
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % size;
}

/**
 * Distinct colours for chart slices: each name gets its stable palette slot unless an earlier slice took it, then the
 * next free slot. The "Ostatní" slices get [otherColor].
 */
export function assignSliceColors(names: string[], isOther: boolean[], palette: string[], otherColor: string): string[] {
  const used = new Set<number>();
  return names.map((name, i) => {
    if (isOther[i] || palette.length === 0) return otherColor;
    let index = stableColorIndex(name, palette.length);
    let tries = 0;
    while (used.has(index) && tries < palette.length) {
      index = (index + 1) % palette.length;
      tries++;
    }
    used.add(index);
    return palette[index];
  });
}

/** Whether the "Ostatní" label clashes with a real slice's name (then "Ostatní dohromady" is used). */
export function otherLabelClashes(plainLabel: string, realNames: string[]): boolean {
  const p = plainLabel.trim().toLowerCase();
  return realNames.some((n) => n.trim().toLowerCase() === p);
}
