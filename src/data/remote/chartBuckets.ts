/*
 * Calendar-aligned buckets for income/expense charts built from insight totals (Android: ChartBuckets.kt), because
 * chart/balance/balance includes transfers and its 3M/6M buckets are broken in Firefly III 6.7.15.
 */
import { addDays, addMonths, firstOfMonth, localDate, maxDate, minDate, parts, startOfWeek, type LocalDate } from '@/lib/dates';
import type { ChartPeriod } from '@/domain/models';

/** An inclusive date range start..end. */
export interface DateBucket {
  start: LocalDate;
  end: LocalDate;
}

export const MAX_BUCKETS = 24;

const COARSER: Record<ChartPeriod, ChartPeriod | null> = { '1D': '1W', '1W': '1M', '1M': '3M', '3M': '6M', '6M': '1Y', '1Y': null };

/** First day of the calendar bucket that contains [date] (weeks start on Monday). */
export function alignedStart(date: LocalDate, period: ChartPeriod): LocalDate {
  const { year, month } = parts(date);
  switch (period) {
    case '1D':
      return date;
    case '1W':
      return startOfWeek(date);
    case '1M':
      return firstOfMonth(date);
    case '3M':
      return localDate(year, Math.floor((month - 1) / 3) * 3 + 1, 1);
    case '6M':
      return localDate(year, month <= 6 ? 1 : 7, 1);
    case '1Y':
      return localDate(year, 1, 1);
  }
}

function nextStart(aligned: LocalDate, period: ChartPeriod): LocalDate {
  switch (period) {
    case '1D':
      return addDays(aligned, 1);
    case '1W':
      return addDays(aligned, 7);
    case '1M':
      return addMonths(aligned, 1);
    case '3M':
      return addMonths(aligned, 3);
    case '6M':
      return addMonths(aligned, 6);
    case '1Y':
      return addMonths(aligned, 12);
  }
}

/** All buckets of [period] in [from]..[to], clipped to the range (stops after [limit] buckets). */
export function buckets(from: LocalDate, to: LocalDate, period: ChartPeriod, limit = Number.POSITIVE_INFINITY): DateBucket[] {
  const result: DateBucket[] = [];
  let cursor = alignedStart(from, period);
  while (cursor <= to && result.length < limit) {
    const next = nextStart(cursor, period);
    result.push({ start: maxDate(cursor, from), end: minDate(addDays(next, -1), to) });
    cursor = next;
  }
  return result;
}

/**
 * Buckets for [start]..[end] (swapped when reversed). When [period] would give more than [maxBuckets] buckets it is
 * coarsened (1D -> 1W -> 1M -> 3M -> 6M -> 1Y); if even years are too many, only the latest [maxBuckets] years are kept.
 */
export function planBuckets(start: LocalDate, end: LocalDate, period: ChartPeriod, maxBuckets = MAX_BUCKETS): DateBucket[] {
  const from = minDate(start, end);
  const to = maxDate(start, end);
  let current = period;
  for (;;) {
    const candidate = buckets(from, to, current, maxBuckets + 1);
    if (candidate.length <= maxBuckets) return candidate;
    const coarser = COARSER[current];
    if (!coarser) break;
    current = coarser;
  }
  return buckets(from, to, current).slice(-maxBuckets);
}
