/*
 * Pure logic of the subscriptions screen (Android: ui/subscriptions/SubscriptionMath.kt).
 *
 * Firefly III semantics (docs/API_NOTES.md, section 6): `pay_dates` are the expected dates in the period that lie
 * strictly AFTER the last paid date in the period; `paid_dates` are the matched transactions in the period. The demo
 * data returns every expected date instead, so the code below first drops the dates on or before the last payment,
 * which makes both sources behave the same.
 */
import type { Currency, PaidDate, Subscription } from '@/domain/models';
import type { Period } from '@/domain/period';
import { periodContains } from '@/domain/period';
import { Big, ZERO } from '@/lib/decimal';
import { type LocalDate, addDays, addMonths, addYears, daysBetween, maxDate, parts } from '@/lib/dates';
import { language } from '@/i18n/i18n';

/** Payment state of a subscription in the selected period. */
export type SubscriptionStatus =
  /** Paid in the period and nothing else is expected in it. */
  | 'PAID'
  /** A payment is still expected in the period (today or later). */
  | 'EXPECTED'
  /** An expected payment date before today has no payment. */
  | 'OVERDUE'
  /** Nothing is expected or paid in the period. */
  | 'NOT_DUE'
  /** The subscription is switched off in Firefly III. */
  | 'INACTIVE';

/** A subscription prepared for one period. */
export interface SubscriptionItem {
  subscription: Subscription;
  /** (min + max) / 2, the amount used for the totals. */
  averageAmount: Big;
  status: SubscriptionStatus;
  /** Payments matched in the period, oldest first. */
  paidDates: PaidDate[];
  /** Expected payment dates in the period that are not paid yet, oldest first. */
  unpaidDates: LocalDate[];
  /** How many of unpaidDates lie before today. */
  overdueCount: number;
  /** The date shown in the row: the first unpaid date, else the next expected payment. */
  nextDate: LocalDate | null;
  /** Average amount normalised to one month; null for inactive, ended or unknown-frequency subscriptions. */
  monthlyCost: Big | null;
}

export const itemHasRange = (item: SubscriptionItem) => !item.subscription.amountMin.eq(item.subscription.amountMax);

/** Totals of the active subscriptions in one currency. */
export interface SubscriptionsSummary {
  currency: Currency;
  /** Paid plus still expected in the period (average amounts). */
  expected: Big;
  paid: Big;
  remaining: Big;
  /** Normalised monthly cost of all active subscriptions, independent of the period. */
  monthlyTotal: Big;
  overdueCount: number;
  activeCount: number;
}

/** Paid / expected in 0..1, or null when nothing is expected. */
export function paidFraction(summary: SubscriptionsSummary): number | null {
  if (!summary.expected.gt(0)) return null;
  const f = Number(summary.paid.toString()) / Number(summary.expected.toString());
  return Math.min(1, Math.max(0, f));
}

export interface SubscriptionsData {
  period: Period;
  today: LocalDate;
  /** Active subscriptions sorted by the next expected date (overdue first). */
  active: SubscriptionItem[];
  /** Inactive subscriptions sorted by name. */
  inactive: SubscriptionItem[];
  /** One entry per currency of the active subscriptions; the primary currency (if used) first. */
  summaries: SubscriptionsSummary[];
}

const MAX_STEPS = 10_000;

/** (min + max) / 2 with two extra decimals (rounded only when displayed). */
export function averageAmount(s: Subscription): Big {
  const scale = Math.min(8, Math.max(0, s.currency.decimals)) + 2;
  return s.amountMin.plus(s.amountMax).div(2).round(scale, Big.roundHalfUp);
}

export type StepUnit = 'DAYS' | 'WEEKS' | 'MONTHS' | 'YEARS';

/** Calendar unit and its multiple for one step of [frequency] without skip; null for an unknown frequency. */
export function frequencyStep(frequency: string): { unit: StepUnit; multiple: number } | null {
  switch (frequency.trim().toLowerCase()) {
    case 'daily':
      return { unit: 'DAYS', multiple: 1 };
    case 'weekly':
      return { unit: 'WEEKS', multiple: 1 };
    case 'monthly':
      return { unit: 'MONTHS', multiple: 1 };
    case 'quarterly':
      return { unit: 'MONTHS', multiple: 3 };
    case 'half-year':
    case 'half_year':
    case 'halfyear':
      return { unit: 'MONTHS', multiple: 6 };
    case 'yearly':
      return { unit: 'YEARS', multiple: 1 };
    default:
      return null;
  }
}

/** [date] plus [n] units (months clamp the day to the target month, as java.time does). */
export function plusUnit(date: LocalDate, n: number, unit: StepUnit): LocalDate {
  switch (unit) {
    case 'DAYS':
      return addDays(date, n);
    case 'WEEKS':
      return addDays(date, 7 * n);
    case 'MONTHS':
      return addMonths(date, n);
    case 'YEARS':
      return addYears(date, n);
  }
}

/** Whole units from [a] to [b] (java.time ChronoUnit.between, truncated toward zero). */
export function unitsBetween(a: LocalDate, b: LocalDate, unit: StepUnit): number {
  switch (unit) {
    case 'DAYS':
      return daysBetween(a, b);
    case 'WEEKS':
      return Math.trunc(daysBetween(a, b) / 7);
    case 'MONTHS':
    case 'YEARS': {
      const pa = parts(a);
      const pb = parts(b);
      let months = pb.year * 12 + pb.month - (pa.year * 12 + pa.month);
      const days = pb.day - pa.day;
      if (months > 0 && days < 0) months--;
      else if (months < 0 && days > 0) months++;
      return unit === 'MONTHS' ? months : Math.trunc(months / 12);
    }
  }
}

/**
 * Expected payment dates from the anchor (Subscription.date): anchor + n × (skip + 1) periods (each counted from the
 * anchor, so the 31st stays at the end of shorter months), first on or after [from] and not after [until] or the end
 * date. Null when the anchor or the frequency is unknown.
 */
export function occurrences(s: Subscription, from: LocalDate, until: LocalDate, limit = MAX_STEPS): LocalDate[] | null {
  const anchor = s.date;
  if (!anchor) return null;
  const freq = frequencyStep(s.repeatFrequency);
  if (!freq) return null;
  const step = freq.multiple * (Math.max(0, s.skip) + 1);
  const last = s.endDate && s.endDate < until ? s.endDate : until;
  const result: LocalDate[] = [];
  if (last < from || last < anchor) return result;
  // Jump close to [from] instead of walking from the anchor (daily subscriptions started years ago).
  let index = from > anchor ? Math.max(0, Math.trunc(unitsBetween(anchor, from, freq.unit) / step) - 1) : 0;
  let guard = 0;
  while (guard++ < MAX_STEPS && result.length < limit) {
    const occurrence = plusUnit(anchor, index * step, freq.unit);
    if (occurrence > last) break;
    if (occurrence >= from) result.push(occurrence);
    index++;
  }
  return result;
}

/**
 * The expected dates in [period] that the payments on [paidDates] belong to: each payment settles the expected date
 * nearest to it. Null when the dates cannot be computed (unknown anchor or frequency).
 */
export function settledOccurrences(s: Subscription, period: Period, paidDates: LocalDate[]): Set<LocalDate> | null {
  if (!s.date) return null;
  const freq = frequencyStep(s.repeatFrequency);
  if (!freq) return null;
  if (paidDates.length === 0) return new Set();
  const step = freq.multiple * (Math.max(0, s.skip) + 1);
  const around = occurrences(s, plusUnit(period.start, -step, freq.unit), plusUnit(period.end, step, freq.unit));
  if (!around) return null;
  const result = new Set<LocalDate>();
  for (const paid of paidDates) {
    let best: LocalDate | null = null;
    let bestDistance = Infinity;
    for (const o of around) {
      const d = Math.abs(daysBetween(o, paid));
      if (d < bestDistance) {
        bestDistance = d;
        best = o;
      }
    }
    if (best !== null && periodContains(period, best)) result.add(best);
  }
  return result;
}

/** The first expected payment on or after [from] (respecting the end date), or null. */
export function nextOccurrence(s: Subscription, from: LocalDate): LocalDate | null {
  return occurrences(s, from, addYears(from, 40), 1)?.[0] ?? null;
}

/**
 * [average] normalised to one month: weekly × 52 / 12, quarterly / 3, half-year / 6, yearly / 12, daily × 365 / 12,
 * each divided by (skip + 1). Null for an unknown frequency.
 */
export function monthlyCost(s: Subscription, average: Big = averageAmount(s)): Big | null {
  const steps = Math.max(0, s.skip) + 1;
  let numerator: number;
  let denominator: number;
  switch (s.repeatFrequency.trim().toLowerCase()) {
    case 'daily':
      [numerator, denominator] = [365, 12];
      break;
    case 'weekly':
      [numerator, denominator] = [52, 12];
      break;
    case 'monthly':
      [numerator, denominator] = [1, 1];
      break;
    case 'quarterly':
      [numerator, denominator] = [1, 3];
      break;
    case 'half-year':
    case 'half_year':
    case 'halfyear':
      [numerator, denominator] = [1, 6];
      break;
    case 'yearly':
      [numerator, denominator] = [1, 12];
      break;
    default:
      return null;
  }
  return average.times(numerator).div(denominator * steps).round(8, Big.roundHalfUp);
}

/** Builds the row model of [subscription] for [period]. */
export function buildSubscriptionItem(subscription: Subscription, period: Period, today: LocalDate): SubscriptionItem {
  const average = averageAmount(subscription);
  const paid = subscription.paidDates.filter((p) => periodContains(period, p.date)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const lastPaid = paid.length ? paid[paid.length - 1].date : null;
  const active = subscription.active;
  let unpaid: LocalDate[] = [];
  if (active) {
    const serverUnpaid = [...new Set(subscription.payDates.filter((d) => periodContains(period, d) && (lastPaid === null || d > lastPaid)))].sort();
    // A payment made a few days before its due date leaves that due date in pay_dates, so expected dates that a
    // payment belongs to are removed. A late payment for the PREVIOUS due date does not settle this period's one.
    const settled = settledOccurrences(subscription, period, paid.map((p) => p.date));
    unpaid = settled === null ? serverUnpaid : serverUnpaid.filter((d) => !settled.has(d));
  }
  const overdue = unpaid.filter((d) => d < today).length;
  const status: SubscriptionStatus = !active ? 'INACTIVE' : overdue > 0 ? 'OVERDUE' : unpaid.length ? 'EXPECTED' : paid.length ? 'PAID' : 'NOT_DUE';
  let nextDate: LocalDate | null;
  if (!active) nextDate = null;
  else if (unpaid.length) nextDate = unpaid[0];
  else {
    // Paid: the next payment comes after the period. Otherwise simply the next one from today.
    const from = status === 'PAID' ? maxDate(today, addDays(period.end, 1)) : today;
    const match = subscription.nextExpectedMatch;
    nextDate = match && match >= from ? match : nextOccurrence(subscription, from);
  }
  const ended = subscription.endDate !== null && subscription.endDate < today;
  return {
    subscription,
    averageAmount: average,
    status,
    paidDates: paid,
    unpaidDates: unpaid,
    overdueCount: overdue,
    nextDate,
    monthlyCost: active && !ended ? monthlyCost(subscription, average) : null,
  };
}

/** Compares names like the Android name collator (secondary strength: case ignored, accents count). */
export function nameComparator(): (a: string, b: string) => number {
  const collator = new Intl.Collator(language(), { sensitivity: 'accent' });
  return (a, b) => collator.compare(a, b);
}

/** Builds the whole screen model: sorted active and inactive rows and per-currency totals. */
export function buildSubscriptionsData(subscriptions: Subscription[], period: Period, today: LocalDate, primaryCurrency: Currency | null): SubscriptionsData {
  const compare = nameComparator();
  const items = subscriptions.map((s) => buildSubscriptionItem(s, period, today));
  const active = items
    .filter((i) => i.status !== 'INACTIVE')
    .sort((a, b) => {
      const da = a.nextDate ?? '9999-12-31';
      const db = b.nextDate ?? '9999-12-31';
      return da < db ? -1 : da > db ? 1 : compare(a.subscription.name, b.subscription.name);
    });
  const inactive = items.filter((i) => i.status === 'INACTIVE').sort((a, b) => compare(a.subscription.name, b.subscription.name));
  return { period, today, active, inactive, summaries: buildSummaries(active, primaryCurrency) };
}

function buildSummaries(active: SubscriptionItem[], primaryCurrency: Currency | null): SubscriptionsSummary[] {
  const byCurrency = new Map<string, SubscriptionsSummary>();
  for (const item of active) {
    const currency = item.subscription.currency;
    let acc = byCurrency.get(currency.code);
    if (!acc) {
      acc = { currency, expected: ZERO, paid: ZERO, remaining: ZERO, monthlyTotal: ZERO, overdueCount: 0, activeCount: 0 };
      byCurrency.set(currency.code, acc);
    }
    const paidCount = item.paidDates.length;
    const unpaidCount = item.unpaidDates.length;
    acc.paid = acc.paid.plus(item.averageAmount.times(paidCount));
    acc.remaining = acc.remaining.plus(item.averageAmount.times(unpaidCount));
    acc.expected = acc.expected.plus(item.averageAmount.times(paidCount + unpaidCount));
    acc.monthlyTotal = acc.monthlyTotal.plus(item.monthlyCost ?? ZERO);
    acc.overdueCount += item.overdueCount;
    acc.activeCount++;
  }
  const isPrimary = (s: SubscriptionsSummary) => (s.currency.code === primaryCurrency?.code ? 1 : 0);
  return [...byCurrency.values()].sort((a, b) => isPrimary(b) - isPrimary(a) || b.activeCount - a.activeCount);
}

/** Days ahead within which an expected payment gets the warning (amber) chip. */
const DUE_SOON_DAYS = 3;

/** An expected payment due today or within DUE_SOON_DAYS days. */
export function isDueSoon(item: SubscriptionItem, today: LocalDate): boolean {
  if (item.status !== 'EXPECTED' || !item.nextDate) return false;
  const days = daysBetween(today, item.nextDate);
  return days >= 0 && days <= DUE_SOON_DAYS;
}

/** A frequency in natural units: a plain frequency or "every n units". */
export type FrequencyText =
  | { kind: 'plain'; frequency: 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'half-year' | 'yearly' }
  | { kind: 'days' | 'weeks' | 'months' | 'years'; count: number }
  | { kind: 'raw'; value: string };

/**
 * Describes [frequency] with [skip] in natural units: monthly with skip 1 is "every 2 months", quarterly with skip 3
 * "yearly", half-year with skip 1 "yearly", yearly with skip 2 "every 3 years".
 */
export function frequencyText(frequency: string, skip: number): FrequencyText {
  const n = Math.max(0, skip) + 1;
  const step = frequencyStep(frequency);
  if (!step) return { kind: 'raw', value: frequency };
  switch (step.unit) {
    case 'DAYS':
      return n === 1 ? { kind: 'plain', frequency: 'daily' } : { kind: 'days', count: n };
    case 'WEEKS':
      return n === 1 ? { kind: 'plain', frequency: 'weekly' } : { kind: 'weeks', count: n };
    case 'YEARS':
      return n === 1 ? { kind: 'plain', frequency: 'yearly' } : { kind: 'years', count: n };
    case 'MONTHS': {
      const months = step.multiple * n;
      if (months === 1) return { kind: 'plain', frequency: 'monthly' };
      if (months === 3) return { kind: 'plain', frequency: 'quarterly' };
      if (months === 6) return { kind: 'plain', frequency: 'half-year' };
      if (months === 12) return { kind: 'plain', frequency: 'yearly' };
      if (months % 12 === 0) return { kind: 'years', count: months / 12 };
      return { kind: 'months', count: months };
    }
  }
}

/** Whether the frequency text is plain "monthly". */
export const isPlainMonthly = (f: FrequencyText) => f.kind === 'plain' && f.frequency === 'monthly';

/** Deterministic index in 0..size-1 for [key] (FNV-1a of the trimmed, lower-cased key), as Android stableColorIndex. */
export function stableColorIndex(key: string, size: number): number {
  if (size <= 0) throw new Error('size must be positive');
  let hash = 0x811c9dc5 | 0;
  const text = key.trim().toLowerCase();
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % size;
}
