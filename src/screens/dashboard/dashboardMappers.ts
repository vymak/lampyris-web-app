/*
 * Pure functions that turn repository data into the dashboard's section models (Android: ui/dashboard/
 * DashboardMappers.kt, DashboardModels.kt and the pure parts of DashboardViewModel.kt). No React, unit tested.
 */
import type {
  Account, Budget, ChartSeries, Currency, Money, NamedAmount, Subscription, Summary, TransactionGroup,
} from '@/domain/models';
import { addDays, addMonths, addYears, type LocalDate } from '@/lib/dates';
import { Big, ZERO, toChartNumber } from '@/lib/decimal';
import { insightsBreakdown, nameCollator, sameCurrency, currencyLabel, type InsightRow } from '@/screens/insights/insightsBreakdown';
import { addMonthsTo, monthOfDate, type YearMonth } from '@/screens/spending/spendingDays';

/** Number of months in the income/expense bar chart (the current month included). */
export const CASH_FLOW_MONTHS = 6;
/** Named category slices before the rest is folded into "Ostatní". */
export const MAX_CATEGORY_SLICES = 5;
/** Merchants shown in "Top obchodníci". */
export const MAX_TOP_MERCHANTS = 5;
/** Budgets shown on the dashboard. */
export const MAX_BUDGETS = 5;
/** Budgets without a limit offered "Nastavit limit" on the dashboard. */
export const MAX_UNLIMITED_BUDGETS = 3;
/** Days ahead for "Nadcházející platby" and back for the balance sparkline. */
export const UPCOMING_DAYS = 30;
export const TREND_DAYS = 30;
/** Recent transactions shown on the dashboard. */
export const RECENT_TRANSACTIONS = 6;
/** Upcoming payments listed before "a N další platby". */
export const MAX_UPCOMING_SHOWN = 5;

// ---------------------------------------------------------------------------------------------------------------
// Models

/** Values of summary/basic for the current month, already picked for the primary currency. */
export interface SummaryData {
  /** Net worth per currency, the primary currency first; empty when nothing is known. */
  netWorth: Money[];
  /** Earned this month (positive), or null when the server sent nothing and no currency is known. */
  earned: Money | null;
  /** Spent this month as a positive amount, or null as for earned. */
  spent: Money | null;
  /** Budgeted minus spent (negative when overspent); null hides the tile (no budget limits). */
  leftToSpend: Money | null;
  /** Expected but unpaid subscriptions this month as a positive amount; null hides the tile. */
  unpaidBills: Money | null;
}

/** Sum of the active asset accounts' end-of-day balances, one value per day (oldest first). */
export interface BalanceTrend {
  values: Big[];
  currency: Currency;
}

export const trendLatest = (t: BalanceTrend): Big => t.values[t.values.length - 1] ?? ZERO;
/** Last minus first value (0 with fewer than two points). */
export const trendChange = (t: BalanceTrend): Big => (t.values.length < 2 ? ZERO : t.values[t.values.length - 1].minus(t.values[0]));

/** Income and expense per month, oldest month first; amounts positive. */
export interface CashFlowData {
  months: YearMonth[];
  earned: Big[];
  spent: Big[];
  currency: Currency;
}

/** Earned minus spent in the last (current) month. */
export const cashFlowCurrentNet = (d: CashFlowData): Big => (d.earned[d.earned.length - 1] ?? ZERO).minus(d.spent[d.spent.length - 1] ?? ZERO);

/** One slice of the category donut. isOther = the folded "Ostatní" bucket (no id). */
export interface CategorySlice {
  id: string | null;
  name: string;
  amount: Big;
  isOther: boolean;
}

/** Expenses of this month by category in one currency, largest first (the "other" bucket last). */
export interface CategoryBreakdown {
  slices: CategorySlice[];
  total: Big;
  currency: Currency;
  omittedCurrencies: string[];
}

/** "Top obchodníci": the largest expense accounts of this month in one currency. */
export interface TopMerchants {
  rows: InsightRow[];
  currency: Currency;
  more: number;
  omittedCurrencies: string[];
}

/** Spending of one budget against its limit(s) this month, in one currency. */
export interface BudgetProgress {
  budgetId: string;
  name: string;
  /** Positive. */
  spent: Big;
  /** Positive (or zero). */
  limit: Big;
  currency: Currency;
}

/** spent / limit; infinite when spending against a zero limit. */
export function budgetRatio(b: BudgetProgress): number {
  if (b.limit.gt(0)) return toChartNumber(b.spent) / toChartNumber(b.limit);
  if (b.spent.gt(0)) return Number.POSITIVE_INFINITY;
  return 0;
}
export const budgetOverspent = (b: BudgetProgress): boolean => b.spent.gt(b.limit);
/** Limit minus spent; negative when overspent. */
export const budgetRemaining = (b: BudgetProgress): Big => b.limit.minus(b.spent);

/** An active budget without a limit this month and what was spent in it (null = nothing). */
export interface UnlimitedBudget {
  budgetId: string;
  name: string;
  spent: Money | null;
}

/** The "Rozpočty" section. */
export interface DashboardBudgets {
  limited: BudgetProgress[];
  unlimited: UnlimitedBudget[];
  moreUnlimited: number;
  byId: Map<string, Budget>;
}

export const dashboardBudgetsEmpty = (b: DashboardBudgets): boolean => b.limited.length === 0 && b.unlimited.length === 0;

/** One expected, not yet paid payment of a subscription; amount is the average of its min and max (positive). */
export interface UpcomingPayment {
  subscriptionId: string;
  name: string;
  date: LocalDate;
  amount: Big;
  currency: Currency;
}

// ---------------------------------------------------------------------------------------------------------------
// Mappers

/** The entry in [primary] currency, else the first entry (or null for an empty list). */
export function pickPrimary(list: Money[], primary: Currency | null): Money | null {
  return list.find((m) => sameCurrency(m.currency, primary)) ?? list[0] ?? null;
}

/** The primary currency, or the currency of the first entry of the first non-empty list. */
function resolveCurrency(primary: Currency | null, ...lists: Money[][]): Currency | null {
  if (primary) return primary;
  for (const list of lists) if (list.length > 0) return list[0].currency;
  return null;
}

const absMoney = (m: Money): Money => ({ amount: m.amount.abs(), currency: m.currency });

/**
 * Summary of the current month for the hero and KPI tiles. Firefly III sends "left to spend" even without budget
 * limits: it then falls back to the (negative) spent amount. That case is recognised by leftToSpend == spent <= 0 and
 * hidden, because "Zbývá utratit −5 000 Kč" would be misleading.
 */
export function summaryData(summary: Summary, primary: Currency | null): SummaryData {
  const currency = resolveCurrency(primary, summary.netWorth, summary.earned, summary.spent);
  const zero = (): Money | null => (currency ? { amount: ZERO, currency } : null);

  const netWorthPrimary = currency ? summary.netWorth.find((m) => sameCurrency(m.currency, currency)) ?? null : null;
  const netWorthOthers = summary.netWorth
    .filter((m) => m !== netWorthPrimary)
    .sort((a, b) => (a.currency.code < b.currency.code ? -1 : a.currency.code > b.currency.code ? 1 : 0));
  const head = netWorthPrimary ?? zero();
  const netWorth = [...(head ? [head] : []), ...netWorthOthers];

  const spentRaw = pickPrimary(summary.spent, currency);
  let left = pickPrimary(summary.leftToSpend, currency);
  if (left) {
    const l = left;
    const spentAmount = spentRaw && sameCurrency(spentRaw.currency, l.currency) ? spentRaw.amount : ZERO;
    if (l.amount.lte(0) && l.amount.eq(spentAmount)) left = null;
  }
  const unpaidRaw = pickPrimary(summary.billsUnpaid, currency);
  const unpaid = unpaidRaw && !unpaidRaw.amount.eq(0) ? absMoney(unpaidRaw) : null;
  const earned = pickPrimary(summary.earned, currency);

  return {
    netWorth,
    earned: earned ? absMoney(earned) : zero(),
    spent: spentRaw ? absMoney(spentRaw) : zero(),
    leftToSpend: left,
    unpaidBills: unpaid,
  };
}

/**
 * Sums the per-account balance series per date. Only series in the primary currency are summed; without a
 * primary-currency series the currency of the first series is used. Null when there is nothing to show.
 */
export function balanceTrend(series: ChartSeries[], primary: Currency | null): BalanceTrend | null {
  const currency = series.find((s) => sameCurrency(s.currency, primary))?.currency ?? series[0]?.currency;
  if (!currency) return null;
  const totals = new Map<LocalDate, Big>();
  for (const s of series) {
    if (!sameCurrency(s.currency, currency)) continue;
    for (const p of s.points) totals.set(p.date, (totals.get(p.date) ?? ZERO).plus(p.value));
  }
  if (totals.size === 0) return null;
  const days = [...totals.keys()].sort();
  return { values: days.map((d) => totals.get(d)!), currency };
}

/** Active accounts ordered like Firefly III does: by the user's order, then by name (UI language's collation). */
export function dashboardAccounts(accounts: Account[]): Account[] {
  const collator = nameCollator();
  return accounts
    .filter((a) => a.active)
    .sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || collator.compare(a.name, b.name));
}

/**
 * Income and expense of the last CASH_FLOW_MONTHS months ending with [currentMonth] (labels "earned" and "spent",
 * positive values; missing months count as zero). Leading months without any income or expense are left out; gaps
 * after the first month with data stay, and [currentMonth] is always kept.
 */
export function cashFlowData(series: ChartSeries[], currentMonth: YearMonth): CashFlowData | null {
  const earnedSeries = series.find((s) => s.label.toLowerCase() === 'earned') ?? series[0] ?? null;
  const spentSeries = series.find((s) => s.label.toLowerCase() === 'spent') ?? (series[1] && series[1] !== earnedSeries ? series[1] : null);
  const currency = earnedSeries?.currency ?? spentSeries?.currency;
  if (!currency) return null;
  const window = Array.from({ length: CASH_FLOW_MONTHS }, (_, i) => addMonthsTo(currentMonth, i - (CASH_FLOW_MONTHS - 1)));

  const perMonth = (s: ChartSeries | null): Big[] => {
    const sums = new Map<YearMonth, Big>();
    for (const p of s?.points ?? []) {
      const m = monthOfDate(p.date);
      sums.set(m, (sums.get(m) ?? ZERO).plus(p.value.abs()));
    }
    return window.map((m) => sums.get(m) ?? ZERO);
  };

  const earned = perMonth(earnedSeries);
  const spent = perMonth(spentSeries);
  let first = window.findIndex((_, i) => !earned[i].eq(0) || !spent[i].eq(0));
  if (first < 0) first = window.length - 1;
  return { months: window.slice(first), earned: earned.slice(first), spent: spent.slice(first), currency };
}

/**
 * Category expenses in ONE currency: the primary one; only when nothing was spent in it, the currency of the largest
 * entry. Others are left out and listed in omittedCurrencies. Shows the MAX_CATEGORY_SLICES largest plus an "other"
 * bucket for the rest; a single leftover category is shown as itself instead of a one-item bucket.
 */
export function categoryBreakdown(items: NamedAmount[], primary: Currency | null): CategoryBreakdown | null {
  const positive = items.filter((it) => it.amount.gt(0));
  let currency = positive.find((it) => sameCurrency(it.currency, primary))?.currency ?? null;
  if (!currency) {
    let largest: NamedAmount | null = null;
    for (const it of positive) if (!largest || it.amount.gt(largest.amount)) largest = it;
    currency = largest?.currency ?? null;
  }
  if (!currency) return null;
  const shown = currency;
  const inCurrency = positive.filter((it) => sameCurrency(it.currency, shown)).sort((a, b) => b.amount.cmp(a.amount));
  if (inCurrency.length === 0) return null;
  const omitted = [...new Set(positive.filter((it) => !sameCurrency(it.currency, shown)).map((it) => currencyLabel(it.currency)))].sort();
  const total = inCurrency.reduce((acc, it) => acc.plus(it.amount), ZERO);
  const slice = (it: NamedAmount): CategorySlice => ({ id: it.id, name: it.name, amount: it.amount, isOther: false });
  let slices: CategorySlice[];
  if (inCurrency.length <= MAX_CATEGORY_SLICES + 1) {
    slices = inCurrency.map(slice);
  } else {
    const rest = inCurrency.slice(MAX_CATEGORY_SLICES).reduce((acc, it) => acc.plus(it.amount), ZERO);
    slices = [...inCurrency.slice(0, MAX_CATEGORY_SLICES).map(slice), { id: null, name: '', amount: rest, isOther: true }];
  }
  return { slices, total, currency: shown, omittedCurrencies: omitted };
}

/** The MAX_TOP_MERCHANTS largest expense accounts of this month, ranked like the statistics screen. */
export function topMerchants(items: NamedAmount[], primary: Currency | null): TopMerchants | null {
  const breakdown = insightsBreakdown('MERCHANTS', items, primary);
  const currency = breakdown.currency;
  if (!currency || breakdown.rows.length === 0) return null;
  return {
    rows: breakdown.rows.slice(0, MAX_TOP_MERCHANTS),
    currency,
    more: Math.max(0, breakdown.rows.length - MAX_TOP_MERCHANTS),
    omittedCurrencies: breakdown.omittedCurrencies,
  };
}

/**
 * Active budgets with a limit this month, the most consumed first, at most [max]. Per budget one currency (primary if
 * it has a limit in it, else the first limit's); several overlapping limits are added up. Spent is the limits' own
 * spent amount when the server reported it for all of them, else the budget's spent in the period.
 */
export function budgetProgress(budgets: Budget[], primary: Currency | null, max = MAX_BUDGETS): BudgetProgress[] {
  return budgets
    .filter((b) => b.active && b.limits.length > 0)
    .map((budget): BudgetProgress => {
      const currency = budget.limits.find((l) => sameCurrency(l.currency, primary))?.currency ?? budget.limits[0].currency;
      const limits = budget.limits.filter((l) => sameCurrency(l.currency, currency));
      const limit = limits.reduce((acc, l) => acc.plus(l.amount), ZERO);
      const spent = limits.every((l) => l.spent !== null)
        ? limits.reduce((acc, l) => acc.plus((l.spent ?? ZERO).abs()), ZERO)
        : budget.spent.filter((m) => sameCurrency(m.currency, currency)).reduce((acc, m) => acc.plus(m.amount.abs()), ZERO);
      return { budgetId: budget.id, name: budget.name, spent, limit, currency };
    })
    .sort((a, b) => {
      const ra = budgetRatio(a);
      const rb = budgetRatio(b);
      if (ra !== rb) return rb > ra ? 1 : -1;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    })
    .slice(0, max);
}

/**
 * The dashboard's budget section: budgetProgress for the budgets with a limit, plus up to MAX_UNLIMITED_BUDGETS active
 * budgets without a limit this month (the most spent first, then by name), so the user can set one there.
 */
export function dashboardBudgets(budgets: Budget[], primary: Currency | null): DashboardBudgets {
  const collator = nameCollator();
  const unlimited = budgets
    .filter((b) => b.active && b.limits.length === 0)
    .map((budget): UnlimitedBudget => {
      const spent = budget.spent.filter((m) => !m.amount.eq(0));
      const currency = spent.find((m) => sameCurrency(m.currency, primary))?.currency ?? spent[0]?.currency ?? null;
      return {
        budgetId: budget.id,
        name: budget.name,
        spent: currency
          ? { amount: spent.filter((m) => sameCurrency(m.currency, currency)).reduce((acc, m) => acc.plus(m.amount.abs()), ZERO), currency }
          : null,
      };
    })
    .sort((a, b) => (b.spent?.amount ?? ZERO).cmp(a.spent?.amount ?? ZERO) || collator.compare(a.name, b.name));
  return {
    limited: budgetProgress(budgets, primary),
    unlimited: unlimited.slice(0, MAX_UNLIMITED_BUDGETS),
    moreUnlimited: Math.max(0, unlimited.length - MAX_UNLIMITED_BUDGETS),
    byId: new Map(budgets.map((b) => [b.id, b])),
  };
}

/**
 * Start of the period after the one that begins on [date] for a subscription repeating every [skip] + 1 [frequency]
 * units (daily, weekly, monthly, quarterly, half-year, yearly; unknown = monthly).
 */
export function nextPeriodStart(date: LocalDate, frequency: string, skip: number): LocalDate {
  const step = Math.max(0, skip) + 1;
  switch (frequency.trim().toLowerCase()) {
    case 'daily':
      return addDays(date, step);
    case 'weekly':
      return addDays(date, 7 * step);
    case 'quarterly':
      return addMonths(date, 3 * step);
    case 'half-year':
    case 'half_year':
    case 'halfyear':
      return addMonths(date, 6 * step);
    case 'yearly':
      return addYears(date, step);
    default:
      return addMonths(date, step);
  }
}

/**
 * Expected payments in [start]..[end] that are not paid yet, soonest first. A pay date counts as paid when a paid date
 * falls into its period (from the pay date up to the next expected date), as Firefly III matches them.
 */
export function upcomingPayments(subscriptions: Subscription[], start: LocalDate, end: LocalDate): UpcomingPayment[] {
  return subscriptions
    .filter((s) => s.active)
    .flatMap((s) => {
      const decimals = Math.min(8, Math.max(0, s.currency.decimals));
      const average = s.amountMin.plus(s.amountMax).div(2).round(decimals, Big.roundHalfUp).abs();
      return [...new Set(s.payDates)]
        .filter((d) => d >= start && d <= end)
        .filter((payDate) => {
          const periodEnd = nextPeriodStart(payDate, s.repeatFrequency, s.skip);
          return !s.paidDates.some((paid) => paid.date >= payDate && paid.date < periodEnd);
        })
        .map((payDate): UpcomingPayment => ({ subscriptionId: s.id, name: s.name, date: payDate, amount: average, currency: s.currency }));
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The newest groups of the first page; a group can repeat across pages, so dedupe by id. */
export function recentTransactions(items: TransactionGroup[]): TransactionGroup[] {
  const seen = new Set<string>();
  return items.filter((g) => (seen.has(g.id) ? false : (seen.add(g.id), true))).slice(0, RECENT_TRANSACTIONS);
}

/** The same money rounded to whole units (e.g. "12 346 Kč"), for tight tiles. */
export function wholeUnits(money: Money): Money {
  return money.currency.decimals === 0 ? money : { amount: money.amount, currency: { ...money.currency, decimals: 0 } };
}

/**
 * Short form of the account's IBAN or number for a subtitle: "CZ65 … 5399" for an IBAN, "…6789/0800" for a Czech
 * account number with a bank code, else the last four characters. Short values are returned as they are.
 */
export function shortAccountNumber(account: Account): string | null {
  const iban = account.iban?.replace(/\s/g, '') || null;
  if (iban) return iban.length > 10 ? `${iban.slice(0, 4)} … ${iban.slice(-4)}` : iban;
  const number = account.accountNumber?.trim() || null;
  if (!number) return null;
  const slash = number.lastIndexOf('/');
  if (slash > 0) {
    const main = number.slice(0, slash).trim();
    const bank = number.slice(slash).trim();
    return main.length > 6 ? `…${main.slice(-4)}${bank}` : number;
  }
  return number.length > 10 ? `…${number.slice(-4)}` : number;
}
