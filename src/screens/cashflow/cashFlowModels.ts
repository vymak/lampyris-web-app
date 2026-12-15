/*
 * UI model of the cash flow screen ("Peněžní tok") and the pure calculation behind it (Android:
 * ui/cashflow/CashFlowModels.kt), no React, no repository.
 *
 * The river: income (merged from its sources, the tributaries) flows down and splits into what happened to it:
 * saved, spent (broken down by budget or by category), planned (subscriptions still expected in the period) and
 * left in budgets. When the outflows are larger than the income, a deficit flows in as an extra source, so the
 * sources and the outflows always add up to the same total.
 *
 * The few helpers the Android code borrows from the budgets, statistics and subscriptions screens (budget rows,
 * the income breakdown, expected subscription dates) are ported here too, so this folder does not depend on the
 * other screens' folders.
 */
import { Big, ZERO, sum } from '@/lib/decimal';
import { type LocalDate, addDays, addMonths, daysBetween, parts } from '@/lib/dates';
import type { Budget, BudgetLimit, ChartSeries, Currency, NamedAmount, Subscription } from '@/domain/models';
import type { Period } from '@/domain/period';
import { isCzech } from '@/i18n/i18n';

/** PAST: ended before today. CURRENT: contains today. FUTURE: starts after today (nothing is loaded). */
export type CashFlowPhase = 'PAST' | 'CURRENT' | 'FUTURE';

/** How the spent stream is expanded. */
export type CashFlowBreakdown = 'SUMMARY' | 'BUDGETS' | 'CATEGORIES';

/**
 * What a stream of the river is (the screen labels and colours it by kind).
 * SOURCE: an income source with a revenue account id. CASH_SOURCE: Firefly III's cash account. OTHER_SOURCE: folded
 * sources plus income no source accounts for. INCOME_TOTAL: the whole income when the sources could not be loaded.
 * DEFICIT: outflows above the income. SAVED: income left over. BUDGET / CATEGORY: a breakdown row that can be
 * opened. UNBUDGETED / UNCATEGORIZED: spending without one. OTHER_CHILD: folded budgets or categories.
 */
export type StreamKind =
  | 'SOURCE' | 'CASH_SOURCE' | 'OTHER_SOURCE' | 'INCOME_TOTAL' | 'DEFICIT' | 'SAVED' | 'SPENT' | 'PLANNED' | 'LEFT'
  | 'BUDGET' | 'UNBUDGETED' | 'CATEGORY' | 'UNCATEGORIZED' | 'OTHER_CHILD';

/**
 * One stream of the river. key: stable and unique within the river ("src:<id>", "src:other", "income", "deficit",
 * "saved", "spent", "planned", "left", "b:<id>", "b:none", "b:other", "c:<id>", "c:none", "c:other"). name: the
 * server's name; empty for built-in kinds. amount: positive. targetId: budget, category or revenue account to open.
 * limit / overspent: BUDGET only. members: OTHER_SOURCE / OTHER_CHILD, the folded streams.
 */
export interface CashFlowStream {
  key: string;
  kind: StreamKind;
  name: string;
  amount: Big;
  targetId: string | null;
  limit: Big | null;
  overspent: Big | null;
  members: CashFlowStream[];
}

/** A subscription still expected in the period: dates today or later, amount = average × number of dates. */
export interface PlannedPayment {
  subscriptionId: string;
  name: string;
  dates: LocalDate[];
  amount: Big;
}

/** A budget with room left in the period. */
export interface BudgetLeft {
  budgetId: string;
  name: string;
  remaining: Big;
}

/**
 * Everything the cash flow screen shows for one period, in one currency (the primary one).
 * Invariant: Σ sources == Σ outflows == total; Σ byBudget == Σ byCategory == spent (when loaded).
 */
export interface CashFlowData {
  period: Period;
  phase: CashFlowPhase;
  currency: Currency;
  income: Big;
  spent: Big;
  planned: Big;
  left: Big;
  /** Income left over (PAST: saved, CURRENT: projected); zero when there is a deficit. */
  saved: Big;
  /** Outflows above the income; zero when something is saved. */
  deficit: Big;
  /** The tributaries in order, the deficit last. */
  sources: CashFlowStream[];
  /** saved, spent, planned, left in this order (zero ones left out). */
  outflows: CashFlowStream[];
  /** null when the budgets breakdown could not be loaded. */
  byBudget: CashFlowStream[] | null;
  byCategory: CashFlowStream[] | null;
  plannedPayments: PlannedPayment[];
  budgetsLeft: BudgetLeft[];
  /** An active budget has a limit in the currency (CURRENT only). */
  hasLimits: boolean;
  overspentTotal: Big;
  daysLeft: number | null;
  perDayLeft: Big | null;
  /** Codes of other currencies with amounts in the period (not part of the river). */
  omittedCurrencies: string[];
  /** Some optional part (sources, breakdowns, budgets, subscriptions) failed to load. */
  incomplete: boolean;
}

/** Income plus deficit: the width of the river. */
export const cashFlowTotal = (d: CashFlowData): Big => d.income.plus(d.deficit);
export const isCashFlowEmpty = (d: CashFlowData): boolean => cashFlowTotal(d).eq(0);

/** Named income sources before the rest is folded into "Ostatní příjmy". */
export const MAX_RIVER_SOURCES = 4;
/** Named budgets or categories before the rest is folded into "Ostatní" (plus "Bez rozpočtu/kategorie"). */
export const MAX_RIVER_CHILDREN = 5;

/** What the repositories returned for one period; optional parts are null when they failed or were not requested. */
export interface CashFlowSources {
  period: Period;
  primary: Currency | null;
  history: ChartSeries[];
  incomeBySource: NamedAmount[] | null;
  expensesByBudget: NamedAmount[] | null;
  expensesByCategory: NamedAmount[] | null;
  budgets: Budget[] | null;
  subscriptions: Subscription[] | null;
}

/** The phase of period as of today. */
export function cashFlowPhase(period: Period, today: LocalDate): CashFlowPhase {
  if (period.end < today) return 'PAST';
  if (period.start > today) return 'FUTURE';
  return 'CURRENT';
}

// ---------------------------------------------------------------------------------------------------------------
// Small helpers

const UNKNOWN_CURRENCY: Currency = { id: '', code: '', symbol: '', decimals: 2, name: '' };

/** Same currency: equal codes (case-insensitive), or equal ids when the code is blank. */
export function sameCurrency(a: Currency, b: Currency | null | undefined): boolean {
  return !!b && (a.code.toLowerCase() === b.code.toLowerCase() || (a.code.trim() === '' && a.id === b.id));
}

/** Currency label for notes ("CZK"). */
export const currencyLabel = (c: Currency): string => c.code.trim() || c.symbol;

const atLeastZero = (v: Big): Big => (v.lt(0) ? ZERO : v);
const clampDecimals = (c: Currency) => Math.min(Math.max(c.decimals, 0), 8);

/** Name order of the UI language (Android: nameCollator). */
export function nameCollator(): Intl.Collator {
  return new Intl.Collator(isCzech() ? 'cs-CZ' : 'en-GB');
}

const byAmountThenName = (collator: Intl.Collator) => (a: { amount: Big; name: string }, b: { amount: Big; name: string }) =>
  b.amount.cmp(a.amount) || collator.compare(a.name, b.name);

function stream(key: string, kind: StreamKind, name: string, amount: Big, extra: Partial<CashFlowStream> = {}): CashFlowStream {
  return { key, kind, name, amount, targetId: null, limit: null, overspent: null, members: [], ...extra };
}

// ---------------------------------------------------------------------------------------------------------------
// Budgets (Android: ui/budgets/BudgetModels.kt)

interface BudgetRow {
  id: string;
  name: string;
  active: boolean;
  currency: Currency;
  limit: Big | null;
  spent: Big;
}

/** Number of days of limit inside period (0 when they do not overlap). */
function overlapDays(limit: BudgetLimit, period: Period): number {
  const from = limit.start > period.start ? limit.start : period.start;
  const to = limit.end < period.end ? limit.end : period.end;
  return to < from ? 0 : daysBetween(from, to) + 1;
}

/** The part of limit that belongs to period: the whole amount when the limit lies inside, else prorated by days. */
function proratedLimit(limit: BudgetLimit, period: Period): Big {
  const overlap = overlapDays(limit, period);
  if (overlap <= 0) return ZERO;
  const limitDays = daysBetween(limit.start, limit.end) + 1;
  if (limitDays <= 0 || overlap >= limitDays) return limit.amount;
  return limit.amount.times(overlap).div(limitDays).round(clampDecimals(limit.currency), Big.roundHalfUp);
}

/** A budget as the budget screens show it: the limit and the spending in one currency. */
function budgetRow(budget: Budget, primary: Currency, period: Period): BudgetRow {
  const overlapping = budget.limits.filter((l) => overlapDays(l, period) > 0);
  const limitCurrency = overlapping.find((l) => l.currency.code === primary.code)?.currency ?? overlapping[0]?.currency ?? null;
  const spentByCode = new Map<string, { amount: Big; currency: Currency }>();
  for (const m of budget.spent) {
    if (m.amount.eq(0)) continue;
    const entry = spentByCode.get(m.currency.code);
    if (entry) entry.amount = entry.amount.plus(m.amount.abs());
    else spentByCode.set(m.currency.code, { amount: m.amount.abs(), currency: m.currency });
  }
  const spentMoney = [...spentByCode.values()];
  const currency = limitCurrency ?? spentMoney.find((m) => m.currency.code === primary.code)?.currency ?? spentMoney[0]?.currency ?? primary;
  const limit = limitCurrency
    ? sum(overlapping.filter((l) => l.currency.code === limitCurrency.code).map((l) => proratedLimit(l, period)))
    : null;
  return {
    id: budget.id,
    name: budget.name,
    active: budget.active,
    currency,
    limit,
    spent: spentMoney.find((m) => m.currency.code === currency.code)?.amount ?? ZERO,
  };
}

/** Days left in period including today, or null when today is outside the period. */
function daysLeftIn(period: Period, today: LocalDate): number | null {
  return today >= period.start && today <= period.end ? daysBetween(today, period.end) + 1 : null;
}

/** remaining per day for days days, rounded down to the currency's decimals; null when nothing remains. */
export function perDay(remaining: Big, days: number, currency: Currency): Big | null {
  return remaining.gt(0) && days > 0 ? remaining.div(days).round(clampDecimals(currency), Big.roundDown) : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Income sources (Android: ui/insights/InsightsModels.kt, INCOME mode)

/** Name Firefly III stores for the per-user cash account (not localised). */
export const FIREFLY_CASH_ACCOUNT_NAME = 'Cash account';

interface IncomeRow {
  id: string | null;
  name: string;
  amount: Big;
  cash: boolean;
}

interface IncomeBreakdown {
  currency: Currency | null;
  rows: IncomeRow[];
  omittedCurrencies: string[];
}

function incomeBreakdown(items: NamedAmount[], primary: Currency | null): IncomeBreakdown {
  const positive = items.map((it) => (it.amount.lt(0) ? { ...it, amount: it.amount.abs() } : it)).filter((it) => it.amount.gt(0));
  let currency = positive.find((it) => sameCurrency(it.currency, primary))?.currency ?? null;
  if (!currency && positive.length) currency = positive.reduce((a, b) => (b.amount.gt(a.amount) ? b : a)).currency;
  if (!currency) return { currency: primary, rows: [], omittedCurrencies: [] };
  const cur = currency;
  const omitted = [...new Set(positive.filter((it) => !sameCurrency(it.currency, cur)).map((it) => currencyLabel(it.currency)))].sort();
  const merged = new Map<string, IncomeRow>();
  for (const it of positive.filter((x) => sameCurrency(x.currency, cur))) {
    const key = it.id !== null ? `id:${it.id}` : `name:${it.name}`;
    const existing = merged.get(key);
    if (existing) existing.amount = existing.amount.plus(it.amount);
    else merged.set(key, { id: it.id, name: it.name, amount: it.amount, cash: it.name.trim().toLowerCase() === FIREFLY_CASH_ACCOUNT_NAME.toLowerCase() });
  }
  const rows = [...merged.values()].sort(byAmountThenName(nameCollator()));
  return { currency: cur, rows, omittedCurrencies: omitted };
}

// ---------------------------------------------------------------------------------------------------------------
// Subscriptions (Android: ui/subscriptions/SubscriptionMath.kt)

type Unit = 'DAYS' | 'WEEKS' | 'MONTHS' | 'YEARS';
const MAX_STEPS = 10_000;

function frequencyStep(frequency: string): [Unit, number] | null {
  switch (frequency.trim().toLowerCase()) {
    case 'daily': return ['DAYS', 1];
    case 'weekly': return ['WEEKS', 1];
    case 'monthly': return ['MONTHS', 1];
    case 'quarterly': return ['MONTHS', 3];
    case 'half-year': case 'half_year': case 'halfyear': return ['MONTHS', 6];
    case 'yearly': return ['YEARS', 1];
    default: return null;
  }
}

function plus(date: LocalDate, n: number, unit: Unit): LocalDate {
  switch (unit) {
    case 'DAYS': return addDays(date, n);
    case 'WEEKS': return addDays(date, 7 * n);
    case 'MONTHS': return addMonths(date, n);
    case 'YEARS': return addMonths(date, 12 * n);
  }
}

/** Whole months from a to b like java.time (truncated towards zero). */
function monthsBetween(a: LocalDate, b: LocalDate): number {
  const pa = parts(a);
  const pb = parts(b);
  const packedA = (pa.year * 12 + pa.month - 1) * 32 + pa.day;
  const packedB = (pb.year * 12 + pb.month - 1) * 32 + pb.day;
  return Math.trunc((packedB - packedA) / 32);
}

function between(a: LocalDate, b: LocalDate, unit: Unit): number {
  switch (unit) {
    case 'DAYS': return daysBetween(a, b);
    case 'WEEKS': return Math.trunc(daysBetween(a, b) / 7);
    case 'MONTHS': return monthsBetween(a, b);
    case 'YEARS': return Math.trunc(monthsBetween(a, b) / 12);
  }
}

/** Expected payment dates from the anchor: anchor + n × (skip + 1) periods, from..until; null when unknown. */
function occurrences(s: Subscription, from: LocalDate, until: LocalDate): LocalDate[] | null {
  const anchor = s.date;
  if (!anchor) return null;
  const step = frequencyStep(s.repeatFrequency);
  if (!step) return null;
  const [unit, multiple] = step;
  const stride = multiple * (Math.max(s.skip, 0) + 1);
  const last = s.endDate && s.endDate < until ? s.endDate : until;
  const result: LocalDate[] = [];
  if (last < from || last < anchor) return result;
  let index = from > anchor ? Math.max(Math.trunc(between(anchor, from, unit) / stride) - 1, 0) : 0;
  let guard = 0;
  while (guard++ < MAX_STEPS) {
    const occurrence = plus(anchor, index * stride, unit);
    if (occurrence > last) break;
    if (occurrence >= from) result.push(occurrence);
    index++;
  }
  return result;
}

/** The expected dates in period that the payments on paidDates settle (each the nearest one); null when unknown. */
function settledOccurrences(s: Subscription, period: Period, paidDates: LocalDate[]): Set<LocalDate> | null {
  if (!s.date) return null;
  const step = frequencyStep(s.repeatFrequency);
  if (!step) return null;
  if (paidDates.length === 0) return new Set();
  const [unit, multiple] = step;
  const stride = multiple * (Math.max(s.skip, 0) + 1);
  const around = occurrences(s, plus(period.start, -stride, unit), plus(period.end, stride, unit));
  if (!around) return null;
  const settled = new Set<LocalDate>();
  for (const paid of paidDates) {
    let best: LocalDate | null = null;
    let bestDistance = Infinity;
    for (const o of around) {
      const distance = Math.abs(daysBetween(o, paid));
      if (distance < bestDistance) {
        best = o;
        bestDistance = distance;
      }
    }
    if (best && best >= period.start && best <= period.end) settled.add(best);
  }
  return settled;
}

/** (min + max) / 2 with two extra decimals. */
function averageAmount(s: Subscription): Big {
  return s.amountMin.plus(s.amountMax).div(2).round(clampDecimals(s.currency) + 2, Big.roundHalfUp);
}

/** Expected payment dates in period that are not paid yet, oldest first (Android: buildSubscriptionItem). */
function unpaidDates(s: Subscription, period: Period): LocalDate[] {
  if (!s.active) return [];
  const inPeriod = (d: LocalDate) => d >= period.start && d <= period.end;
  const paid = s.paidDates.filter((p) => inPeriod(p.date)).map((p) => p.date).sort();
  const lastPaid = paid.length ? paid[paid.length - 1] : null;
  const serverUnpaid = [...new Set(s.payDates.filter((d) => inPeriod(d) && (lastPaid === null || d > lastPaid)))].sort();
  const settled = settledOccurrences(s, period, paid);
  return settled ? serverUnpaid.filter((d) => !settled.has(d)) : serverUnpaid;
}

// ---------------------------------------------------------------------------------------------------------------
// The river

/** An empty river (nothing loaded or nothing happened). */
export function emptyCashFlow(period: Period, phase: CashFlowPhase, currency: Currency | null): CashFlowData {
  return {
    period, phase, currency: currency ?? UNKNOWN_CURRENCY, income: ZERO, spent: ZERO, planned: ZERO, left: ZERO, saved: ZERO,
    deficit: ZERO, sources: [], outflows: [], byBudget: [], byCategory: [], plannedPayments: [], budgetsLeft: [], hasLimits: false,
    overspentTotal: ZERO, daysLeft: null, perDayLeft: null, omittedCurrencies: [], incomplete: false,
  };
}

/**
 * Builds the river of one period:
 * - Only the primary currency counts; other currencies are listed in omittedCurrencies.
 * - Income and spent come from the income/expense history; a breakdown whose rows add up to more wins, so the
 *   breakdowns always sum exactly to their stream (the rest becomes "Ostatní příjmy" or "Bez rozpočtu/kategorie").
 * - Planned and left in budgets exist only in the CURRENT phase.
 */
export function buildCashFlowRiver(sources: CashFlowSources, today: LocalDate): CashFlowData {
  const period = sources.period;
  const phase = cashFlowPhase(period, today);
  const currency = sources.primary
    ?? sources.history.find((s) => s.label.toLowerCase() === 'earned')?.currency
    ?? sources.history[0]?.currency
    ?? null;
  if (phase === 'FUTURE' || !currency) return emptyCashFlow(period, phase, currency);
  const omitted = new Set<string>();

  // ---- Totals from the history (one pair of series per currency) ----
  const historyTotal = (label: string): Big => {
    let total = ZERO;
    for (const series of sources.history.filter((s) => s.label.toLowerCase() === label)) {
      const seriesSum = sum(series.points.map((p) => p.value.abs()));
      if (sameCurrency(series.currency, currency)) total = total.plus(seriesSum);
      else if (!seriesSum.eq(0)) omitted.add(currencyLabel(series.currency));
    }
    return total;
  };
  const historyIncome = historyTotal('earned');
  const historySpent = historyTotal('spent');

  // ---- Spent and its two breakdowns ----
  const primaryRows = (rows: NamedAmount[] | null): NamedAmount[] | null => {
    if (!rows) return null;
    const out: NamedAmount[] = [];
    for (const row of rows) {
      const amount = row.amount.abs();
      if (amount.eq(0)) continue;
      if (sameCurrency(row.currency, currency)) out.push({ ...row, amount });
      else omitted.add(currencyLabel(row.currency));
    }
    return out;
  };
  const budgetRows = primaryRows(sources.expensesByBudget);
  const categoryRows = primaryRows(sources.expensesByCategory);
  const spent = [historySpent, sum((budgetRows ?? []).map((r) => r.amount)), sum((categoryRows ?? []).map((r) => r.amount))]
    .reduce((a, b) => (b.gt(a) ? b : a));

  const budgetRowsById = new Map((sources.budgets ?? []).map((b) => [b.id, budgetRow(b, currency, period)] as const));
  const byBudget = budgetRows
    ? spentBreakdown(budgetRows, spent, 'b', 'BUDGET', 'UNBUDGETED', (s) => {
      const row = s.targetId !== null ? budgetRowsById.get(s.targetId) : undefined;
      const limit = row && sameCurrency(row.currency, currency) ? row.limit : null;
      if (!limit) return s;
      const over = s.amount.minus(limit);
      return { ...s, limit, overspent: over.gt(0) ? over : null };
    })
    : null;
  const byCategory = categoryRows ? spentBreakdown(categoryRows, spent, 'c', 'CATEGORY', 'UNCATEGORIZED') : null;

  // ---- Income and its sources ----
  const breakdown = sources.incomeBySource ? incomeBreakdown(sources.incomeBySource, currency) : null;
  breakdown?.omittedCurrencies.forEach((c) => omitted.add(c));
  let sourceRows: IncomeRow[] | null = null;
  if (breakdown) {
    if (breakdown.currency && sameCurrency(breakdown.currency, currency)) {
      sourceRows = breakdown.rows;
    } else {
      if (breakdown.currency && breakdown.rows.length) omitted.add(currencyLabel(breakdown.currency));
      sourceRows = [];
    }
  }
  const rowsTotal = sum((sourceRows ?? []).map((r) => r.amount));
  const income = historyIncome.gte(rowsTotal) ? historyIncome : rowsTotal;
  let tributaries: CashFlowStream[];
  if (income.eq(0)) {
    tributaries = [];
  } else if (!sourceRows || sourceRows.length === 0) {
    tributaries = [stream('income', 'INCOME_TOTAL', '', income)];
  } else {
    const streams = sourceRows.map((row) => {
      const kind: StreamKind = row.cash ? 'CASH_SOURCE' : 'SOURCE';
      return stream(row.id !== null ? `src:${row.id}` : `src:name:${row.name}`, kind, row.name, row.amount, {
        targetId: kind === 'SOURCE' ? row.id : null,
      });
    });
    const remainder = atLeastZero(income.minus(rowsTotal));
    tributaries = fold(streams, MAX_RIVER_SOURCES, remainder, (members, amount) => stream('src:other', 'OTHER_SOURCE', '', amount, { members }));
  }

  // ---- Planned subscriptions and room left in budgets (current period only) ----
  const current = phase === 'CURRENT';
  const planned_ = current ? plannedPayments(sources.subscriptions ?? [], currency, period, today, omitted) : [];
  const planned = sum(planned_.map((p) => p.amount));

  const rows = sources.budgets?.map((b) => budgetRow(b, currency, period)) ?? null;
  // The active budgets with a limit (Android: buildBudgetsData(...).limited), in the river's currency.
  const limitedRows = (rows ?? []).filter((r) => r.active && r.limit !== null && sameCurrency(r.currency, currency));
  const overspentTotal = sum(limitedRows.map((r) => atLeastZero(r.spent.minus(r.limit ?? ZERO))));
  const collator = nameCollator();
  const budgetsLeft: BudgetLeft[] = current
    ? limitedRows
      .map((r) => ({ budgetId: r.id, name: r.name, remaining: (r.limit ?? ZERO).minus(r.spent) }))
      .filter((b) => b.remaining.gt(0))
      .sort((a, b) => b.remaining.cmp(a.remaining) || collator.compare(a.name, b.name))
    : [];
  const left = sum(budgetsLeft.map((b) => b.remaining));
  const daysLeft = current && rows ? daysLeftIn(period, today) : null;
  // BudgetTotals.hasLimits: an active budget with a limit in the primary currency.
  const hasLimits = current && !!rows && rows.some((r) => r.active && r.limit !== null && r.currency.code === currency.code);

  // ---- Balance ----
  const out = spent.plus(planned).plus(left);
  const saved = atLeastZero(income.minus(out));
  const deficit = atLeastZero(out.minus(income));
  const outflows: CashFlowStream[] = [];
  if (saved.gt(0)) outflows.push(stream('saved', 'SAVED', '', saved));
  if (spent.gt(0)) outflows.push(stream('spent', 'SPENT', '', spent));
  if (planned.gt(0)) outflows.push(stream('planned', 'PLANNED', '', planned));
  if (left.gt(0)) outflows.push(stream('left', 'LEFT', '', left));
  const riverSources = deficit.gt(0) ? [...tributaries, stream('deficit', 'DEFICIT', '', deficit)] : tributaries;

  const incomplete = sources.incomeBySource === null || sources.expensesByBudget === null || sources.expensesByCategory === null ||
    sources.budgets === null || (current && sources.subscriptions === null);
  return {
    period,
    phase,
    currency,
    income,
    spent,
    planned,
    left,
    saved,
    deficit,
    sources: riverSources,
    outflows,
    byBudget,
    byCategory,
    plannedPayments: planned_,
    budgetsLeft,
    hasLimits,
    overspentTotal,
    daysLeft,
    perDayLeft: current && daysLeft !== null ? perDay(left, daysLeft, currency) : null,
    omittedCurrencies: [...omitted].sort(),
    incomplete,
  };
}

/**
 * The first max streams and one folded stream made by other from the rest plus extra; every stream when they fit
 * (max + 1 or fewer), with extra alone as the folded stream when it is above zero.
 */
function fold(streams: CashFlowStream[], max: number, extra: Big, other: (members: CashFlowStream[], amount: Big) => CashFlowStream): CashFlowStream[] {
  const fits = (streams.length <= max + 1 && extra.eq(0)) || streams.length <= max;
  const named = fits ? streams : streams.slice(0, max);
  const rest = fits ? [] : streams.slice(max);
  const restAmount = sum(rest.map((s) => s.amount)).plus(extra);
  return restAmount.gt(0) ? [...named, other(rest, restAmount)] : named;
}

/**
 * One breakdown of the spent stream: rows with an id are budgets (categories), merged by id, largest first and folded
 * to MAX_RIVER_CHILDREN + "Ostatní"; rows without an id and the part of spent no row accounts for become one
 * noneKind stream, always last. The result adds up to spent.
 */
function spentBreakdown(
  rows: NamedAmount[],
  spent: Big,
  prefix: string,
  namedKind: StreamKind,
  noneKind: StreamKind,
  decorate: (s: CashFlowStream) => CashFlowStream = (s) => s,
): CashFlowStream[] {
  const groups = new Map<string, NamedAmount[]>();
  for (const row of rows) {
    if (row.id === null) continue;
    const list = groups.get(row.id);
    if (list) list.push(row);
    else groups.set(row.id, [row]);
  }
  const named = [...groups.entries()]
    .map(([id, group]) => decorate(stream(`${prefix}:${id}`, namedKind, group[0].name, sum(group.map((g) => g.amount)), { targetId: id })))
    .sort(byAmountThenName(nameCollator()));
  const none = atLeastZero(spent.minus(sum(named.map((s) => s.amount))));
  const folded = fold(named, MAX_RIVER_CHILDREN, ZERO, (members, amount) => stream(`${prefix}:other`, 'OTHER_CHILD', '', amount, { members }));
  return none.gt(0) ? [...folded, stream(`${prefix}:none`, noneKind, '', none)] : folded;
}

/**
 * Active subscriptions in currency with payments still expected from today to the end of period (overdue ones are
 * left out), each payment counted at its average amount rounded to the currency, earliest first. Subscriptions in
 * other currencies with expected payments go to omitted.
 */
function plannedPayments(subscriptions: Subscription[], currency: Currency, period: Period, today: LocalDate, omitted: Set<string>): PlannedPayment[] {
  const collator = nameCollator();
  const scale = clampDecimals(currency);
  const result: PlannedPayment[] = [];
  for (const s of subscriptions.filter((x) => x.active)) {
    const due = unpaidDates(s, period).filter((d) => d >= today);
    if (due.length === 0) continue;
    if (!sameCurrency(s.currency, currency)) {
      omitted.add(currencyLabel(s.currency));
      continue;
    }
    const each = averageAmount(s).round(scale, Big.roundHalfUp);
    result.push({ subscriptionId: s.id, name: s.name, dates: due, amount: each.times(due.length) });
  }
  return result
    .filter((p) => p.amount.gt(0))
    .sort((a, b) => (a.dates[0] < b.dates[0] ? -1 : a.dates[0] > b.dates[0] ? 1 : collator.compare(a.name, b.name)));
}

/** The streams shown with breakdown by key: sources, outflows, the expanded breakdown and its folded members. */
export function streamsByKey(data: CashFlowData, breakdown: CashFlowBreakdown): Map<string, CashFlowStream> {
  const children = breakdownChildren(data, breakdown) ?? [];
  const all = [...data.sources, ...data.outflows, ...children];
  const map = new Map<string, CashFlowStream>();
  for (const s of [...all, ...all.flatMap((x) => x.members)]) map.set(s.key, s);
  return map;
}

/** The children of the spent stream for breakdown (null for SUMMARY or when not loaded). */
export function breakdownChildren(data: CashFlowData, breakdown: CashFlowBreakdown): CashFlowStream[] | null {
  switch (breakdown) {
    case 'SUMMARY': return null;
    case 'BUDGETS': return data.byBudget;
    case 'CATEGORIES': return data.byCategory;
  }
}

/** The key of the expanded stream for breakdown, or null when nothing is expanded. */
export function expandedKeyOf(data: CashFlowData, breakdown: CashFlowBreakdown): string | null {
  const children = breakdownChildren(data, breakdown);
  if (!children || children.length === 0) return null;
  return data.outflows.find((s) => s.kind === 'SPENT')?.key ?? null;
}
