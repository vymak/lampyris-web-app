/*
 * Internal records of the demo data (Android: data/demo/DemoModels.kt and DemoManagementModels.kt). The ledger maps
 * them to the domain model on every read, so derived values (balances, spent amounts, pay dates) are always computed
 * from the current transaction list. Records hold ids, never copies of names, so renames show up everywhere.
 */
import { Big, ZERO } from '@/lib/decimal';
import {
  type LocalDate, addDays, addMonths, addYears, dayOfWeek, lengthOfMonth, localDate, parts, startOfWeek,
} from '@/lib/dates';
import { isCzech, pick } from '@/i18n/i18n';
import type {
  AccountType, AutoBudgetType, BudgetPeriod, ChartPeriod, Currency, RepetitionType, RuleAction, RuleTrigger,
  RuleTriggerMoment, TransactionType, WeekendHandling,
} from '@/domain/models';

export const DEMO_PAGE_SIZE = 50;
export const DEMO_AUTOCOMPLETE_LIMIT = 20;

/** Name of the cash account used when a withdrawal has no destination or a deposit has no source (UI language). */
export const demoCashAccountName = () => pick('(hotovost)', '(cash)');

/** Name of the uncategorised entry of expensesByCategory (UI language). */
export const demoNoCategory = () => pick('Bez kategorie', 'No category');

const MAX_OCCURRENCES = 20_000;

/** Rounded to 2 decimals, half up (BigDecimal.setScale(2, HALF_UP)). */
export function money(value: Big): Big {
  return value.round(2, Big.roundHalfUp);
}

/** Sorting by the rules of the UI language (the ledger's collator). */
export function demoCollator(): Intl.Collator {
  return new Intl.Collator(isCzech() ? 'cs-CZ' : 'en-GB');
}

const NBSP = ' ';

/** "1 234,50 Kč" in Czech (grouping and decimal comma), "1,234.50 Kč" in English. */
export function formatDemoMoney(amount: Big, currency: Currency): string {
  const fixed = money(amount).toFixed(2);
  const negative = fixed.startsWith('-');
  const [whole, fraction] = (negative ? fixed.slice(1) : fixed).split('.');
  const group = isCzech() ? NBSP : ',';
  const decimal = isCzech() ? ',' : '.';
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, group);
  return `${negative ? '-' : ''}${grouped}${decimal}${fraction} ${currency.symbol}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Currencies

function currencies(czk: string, usd: string, gbp: string): Currency[] {
  return [
    { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: czk },
    { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' },
    { id: '3', code: 'USD', symbol: '$', decimals: 2, name: usd },
    { id: '4', code: 'GBP', symbol: '£', decimals: 2, name: gbp },
  ];
}

const CZECH_CURRENCIES = currencies('Česká koruna', 'Americký dolar', 'Britská libra');
const ENGLISH_CURRENCIES = currencies('Czech koruna', 'US dollar', 'British pound');

/** Fixed demo exchange rates: how many CZK one unit of the currency is worth. */
const RATES_TO_CZK: Record<string, Big> = {
  CZK: new Big(1),
  EUR: new Big('24.35'),
  USD: new Big('22.85'),
  GBP: new Big('29.40'),
};

export const DemoCurrencies = {
  /** Enabled currencies first (the ones the sample data uses), named in the UI language. */
  get all(): Currency[] {
    return isCzech() ? CZECH_CURRENCIES : ENGLISH_CURRENCIES;
  },
  get CZK(): Currency {
    return this.all[0];
  },
  get EUR(): Currency {
    return this.all[1];
  },
  byCode(code: string | null | undefined): Currency | null {
    const clean = code?.trim();
    if (!clean) return null;
    return this.all.find((c) => c.code.toLowerCase() === clean.toLowerCase()) ?? null;
  },
  byId(id: string | null | undefined): Currency | null {
    const clean = id?.trim();
    if (!clean) return null;
    return this.all.find((c) => c.id === clean) ?? null;
  },
  convert(amount: Big, from: Currency, to: Currency): Big {
    if (from.code === to.code) return money(amount);
    const fromRate = RATES_TO_CZK[from.code] ?? new Big(1);
    const toRate = RATES_TO_CZK[to.code] ?? new Big(1);
    return money(amount.times(fromRate).div(toRate));
  },
};

// ---------------------------------------------------------------------------------------------------------------
// Records

export interface DemoAccount {
  id: string;
  name: string;
  type: AccountType;
  role: string | null;
  currency: Currency;
  /** Signed opening balance (a liability I owe is negative). */
  openingBalance: Big;
  /** Day the opening balance applies from; null = before all history (the seeded accounts). */
  openingBalanceDate: LocalDate | null;
  active: boolean;
  includeInNetWorth: boolean;
  accountNumber: string | null;
  iban: string | null;
  bic: string | null;
  liabilityType: string | null;
  liabilityDirection: string | null;
  /** Liability interest in percent. */
  interest: Big | null;
  interestPeriod: string | null;
  /** Asset accounts only; stored, not added to the balance. */
  virtualBalance: Big | null;
  /** Credit card (ccAsset) payment day. */
  monthlyPaymentDate: LocalDate | null;
  notes: string | null;
  order: number | null;
  /** Object group id. */
  groupId: string | null;
}

/** The API's display type ("Asset account", "Mortgage", ...), as in transaction splits and autocomplete. */
export function displayType(account: DemoAccount): string {
  switch (account.type) {
    case 'ASSET':
      return 'Asset account';
    case 'EXPENSE':
      return 'Expense account';
    case 'REVENUE':
      return 'Revenue account';
    case 'LIABILITY':
      return account.liabilityType === 'mortgage' ? 'Mortgage' : account.liabilityType === 'debt' ? 'Debt' : 'Loan';
    case 'CASH':
      return 'Cash account';
    case 'INITIAL_BALANCE':
      return 'Initial balance account';
    case 'RECONCILIATION':
      return 'Reconciliation account';
    default:
      return 'Default account';
  }
}

export interface DemoCategory {
  id: string;
  name: string;
  notes: string | null;
  groupId: string | null;
}

/**
 * A budget. With an auto-budget (autoType not none) the ledger generates one limit per autoPeriod from autoFrom on
 * (like the server's cron), unless an explicit limit with the same dates exists or the generated one was deleted.
 */
export interface DemoBudget {
  id: string;
  name: string;
  active: boolean;
  notes: string | null;
  order: number;
  autoType: AutoBudgetType;
  autoAmount: Big | null;
  autoPeriod: BudgetPeriod;
  autoCurrency: Currency;
  /** Start of the first period that gets a generated limit; null = none. */
  autoFrom: LocalDate | null;
}

/** An explicitly stored budget limit (set by the user, or a generated one frozen when the auto-budget changed). */
export interface DemoBudgetLimit {
  id: string;
  budgetId: string;
  start: LocalDate;
  end: LocalDate;
  amount: Big;
  currency: Currency;
}

export interface DemoPiggyBank {
  id: string;
  name: string;
  currency: Currency;
  targetAmount: Big | null;
  startDate: LocalDate | null;
  targetDate: LocalDate | null;
  /** Saved amount per linked account id, in link order. */
  savedByAccount: Map<string, Big>;
  notes: string | null;
  order: number;
  groupId: string | null;
}

export interface DemoSubscription {
  id: string;
  name: string;
  currency: Currency;
  amountMin: Big;
  amountMax: Big;
  /** First expected payment. */
  date: LocalDate;
  endDate: LocalDate | null;
  extensionDate: LocalDate | null;
  /** weekly, monthly, quarterly, half-year, yearly (daily only for old data). */
  repeatFrequency: string;
  skip: number;
  notes: string | null;
  active: boolean;
  order: number;
  groupId: string | null;
}

/** Object group ("Skupina") of accounts, categories, piggy banks and subscriptions. */
export interface DemoObjectGroup {
  id: string;
  title: string;
  order: number;
}

export interface DemoRuleGroup {
  id: string;
  title: string;
  description: string | null;
  /** 1-based, global. */
  order: number;
  active: boolean;
}

export interface DemoRule {
  id: string;
  groupId: string;
  title: string;
  description: string | null;
  /** 1-based inside the group. */
  order: number;
  active: boolean;
  strict: boolean;
  stopProcessing: boolean;
  moment: RuleTriggerMoment;
  triggers: RuleTrigger[];
  actions: RuleAction[];
}

export interface DemoRepetition {
  id: string;
  type: RepetitionType;
  moment: string;
  skip: number;
  weekend: WeekendHandling;
}

export interface DemoRecurrenceTransaction {
  id: string;
  amount: Big;
  currency: Currency;
  foreignAmount: Big | null;
  foreignCurrency: Currency | null;
  description: string;
  sourceId: string;
  destinationId: string;
  categoryId: string | null;
  budgetId: string | null;
  subscriptionId: string | null;
  piggyBankId: string | null;
  tags: string[];
}

export interface DemoRecurrence {
  id: string;
  type: TransactionType;
  title: string;
  description: string | null;
  firstDate: LocalDate;
  /** Date of the last occurrence that created a transaction, null if none did. */
  latestDate: LocalDate | null;
  repeatUntil: LocalDate | null;
  nrOfRepetitions: number | null;
  applyRules: boolean;
  active: boolean;
  notes: string | null;
  repetitions: DemoRepetition[];
  transactions: DemoRecurrenceTransaction[];
}

// ---------------------------------------------------------------------------------------------------------------
// Subscription schedule

/** The [index]-th expected payment (0 = subscription.date). */
export function subscriptionOccurrence(s: DemoSubscription, index: number): LocalDate {
  const steps = index * Math.max(1, s.skip + 1);
  switch (s.repeatFrequency) {
    case 'daily':
      return addDays(s.date, steps);
    case 'weekly':
      return addDays(s.date, 7 * steps);
    case 'quarterly':
      return addMonths(s.date, 3 * steps);
    case 'half-year':
      return addMonths(s.date, 6 * steps);
    case 'yearly':
      return addYears(s.date, steps);
    default:
      return addMonths(s.date, steps);
  }
}

/** Expected payments from the first one up to [until] (inclusive), respecting the end date. */
export function subscriptionOccurrencesUntil(s: DemoSubscription, until: LocalDate): LocalDate[] {
  const result: LocalDate[] = [];
  for (let index = 0; index < MAX_OCCURRENCES; index++) {
    const occurrence = subscriptionOccurrence(s, index);
    if (occurrence > until || (s.endDate != null && occurrence > s.endDate)) break;
    result.push(occurrence);
  }
  return result;
}

/** Expected payments inside [start]..[end] (inclusive). */
export function subscriptionPayDates(s: DemoSubscription, start: LocalDate, end: LocalDate): LocalDate[] {
  if (end < start) return [];
  return subscriptionOccurrencesUntil(s, end).filter((d) => d >= start);
}

/**
 * The next payment to expect on [today]: the latest due payment if no transaction was matched since it was due,
 * otherwise the first payment after today. Null for inactive or ended subscriptions.
 */
export function subscriptionNextExpectedMatch(s: DemoSubscription, today: LocalDate, matchedDates: LocalDate[]): LocalDate | null {
  if (!s.active) return null;
  let latestDue: LocalDate | null = null;
  let upcoming: LocalDate | null = null;
  for (let index = 0; index < MAX_OCCURRENCES; index++) {
    const occurrence = subscriptionOccurrence(s, index);
    if (s.endDate != null && occurrence > s.endDate) break;
    if (occurrence > today) {
      upcoming = occurrence;
      break;
    }
    latestDue = occurrence;
  }
  const due = latestDue;
  if (due != null && !matchedDates.some((d) => d >= due && d <= today)) return due;
  return upcoming;
}

// ---------------------------------------------------------------------------------------------------------------
// Chart buckets and budget periods

/** One chart bucket, inclusive dates. */
export interface DemoBucket {
  start: LocalDate;
  end: LocalDate;
}

/** First day of the chart period after the one containing [date]. */
export function nextPeriodStart(date: LocalDate, period: ChartPeriod): LocalDate {
  const { year, month } = parts(date);
  switch (period) {
    case '1D':
      return addDays(date, 1);
    case '1W':
      return addDays(startOfWeek(date), 7);
    case '1M':
      return addMonths(localDate(year, month, 1), 1);
    case '3M':
      return addMonths(localDate(year, Math.floor((month - 1) / 3) * 3 + 1, 1), 3);
    case '6M':
      return addMonths(localDate(year, month <= 6 ? 1 : 7, 1), 6);
    case '1Y':
      return localDate(year + 1, 1, 1);
  }
}

/**
 * Splits [start]..[end] (inclusive) into calendar buckets of [period]: days, ISO weeks (Monday to Sunday), months,
 * quarters, half-years or years. The first and the last bucket are cut to the range.
 */
export function demoBuckets(start: LocalDate, end: LocalDate, period: ChartPeriod): DemoBucket[] {
  const buckets: DemoBucket[] = [];
  let current = start;
  while (current <= end) {
    const next = nextPeriodStart(current, period);
    const last = addDays(next, -1);
    buckets.push({ start: current, end: last > end ? end : last });
    current = next;
  }
  return buckets;
}

/** Index of the bucket containing [date], or -1. [buckets] must be sorted and non-overlapping. */
export function bucketIndexOf(buckets: DemoBucket[], date: LocalDate): number {
  let low = 0;
  let high = buckets.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const bucket = buckets[mid];
    if (bucket.end < date) low = mid + 1;
    else if (bucket.start > date) high = mid - 1;
    else return mid;
  }
  return -1;
}

export const BUDGET_PERIODS: BudgetPeriod[] = ['daily', 'weekly', 'monthly', 'quarterly', 'half_year', 'yearly'];

/** First day of the budget period containing [date] (weeks start on Monday; half-years on 1 Jan and 1 Jul). */
export function periodStartOf(period: BudgetPeriod, date: LocalDate): LocalDate {
  const { year, month } = parts(date);
  switch (period) {
    case 'daily':
      return date;
    case 'weekly':
      return startOfWeek(date);
    case 'monthly':
      return localDate(year, month, 1);
    case 'quarterly':
      return localDate(year, Math.floor((month - 1) / 3) * 3 + 1, 1);
    case 'half_year':
      return localDate(year, month <= 6 ? 1 : 7, 1);
    case 'yearly':
      return localDate(year, 1, 1);
  }
}

/** First day of the period after the one starting at [periodStart]. */
export function periodNext(period: BudgetPeriod, periodStart: LocalDate): LocalDate {
  switch (period) {
    case 'daily':
      return addDays(periodStart, 1);
    case 'weekly':
      return addDays(periodStart, 7);
    case 'monthly':
      return addMonths(periodStart, 1);
    case 'quarterly':
      return addMonths(periodStart, 3);
    case 'half_year':
      return addMonths(periodStart, 6);
    case 'yearly':
      return addYears(periodStart, 1);
  }
}

/** Last day of the month of [date]. */
export function monthEndOf(date: LocalDate): LocalDate {
  const { year, month } = parts(date);
  return localDate(year, month, lengthOfMonth(year, month));
}

export const isWeekend = (date: LocalDate) => dayOfWeek(date) >= 6;

/** Sum of Big values. */
export function sumOf(values: Iterable<Big>): Big {
  let total = ZERO;
  for (const v of values) total = total.plus(v);
  return total;
}

/** Trimmed text or null when blank. */
export function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Numeric id for sorting ("12" -> 12, else 0). */
export function idNumber(id: string): number {
  const n = Number(id);
  return Number.isFinite(n) ? n : 0;
}
