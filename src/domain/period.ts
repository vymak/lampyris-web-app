/*
 * An inclusive range of days used to filter lists, summaries and charts (Android: ui/common/Period.kt).
 */
import {
  type LocalDate, addDays, addMonths, daysBetween, firstOfMonth, lastOfMonth, localDate, parts, today as todayDate,
} from '@/lib/dates';
import { formatMonthYear, formatPeriod } from '@/format/date';

export interface Period {
  start: LocalDate;
  end: LocalDate;
}

export function period(start: LocalDate, end: LocalDate): Period {
  if (end < start) throw new Error(`Period end ${end} is before start ${start}`);
  return { start, end };
}

export const isWholeMonth = (p: Period) => parts(p.start).day === 1 && p.end === lastOfMonth(p.start);
export const isMonthAligned = (p: Period) => parts(p.start).day === 1 && p.end === lastOfMonth(p.end);
export const isWholeYear = (p: Period) =>
  p.start.endsWith('-01-01') && p.end === localDate(parts(p.start).year, 12, 31);
export const lengthInDays = (p: Period) => daysBetween(p.start, p.end) + 1;

/** Calendar months touched by the period (1 for a single month). */
export function monthCount(p: Period): number {
  const s = parts(p.start);
  const e = parts(p.end);
  return (e.year - s.year) * 12 + (e.month - s.month) + 1;
}

/** "prosinec 2026" for a month, "2026" for a year, else a range like "1.–15. 12. 2026". */
export function periodLabel(p: Period): string {
  if (isWholeMonth(p)) return formatMonthYear(p.start);
  if (isWholeYear(p)) return String(parts(p.start).year);
  return formatPeriod(p.start, p.end);
}

export const periodContains = (p: Period, date: LocalDate) => date >= p.start && date <= p.end;
export const samePeriod = (a: Period, b: Period) => a.start === b.start && a.end === b.end;

/** Moves by n months; month-aligned periods stay aligned. */
export function shiftMonths(p: Period, n: number): Period {
  if (isMonthAligned(p)) return period(addMonths(p.start, n), lastOfMonth(addMonths(firstOfMonth(p.end), n)));
  return period(addMonths(p.start, n), addMonths(p.end, n));
}

/** The neighbouring period [steps] periods away: month-aligned by months, other ranges by their length. */
export function shiftPeriod(p: Period, steps: number): Period {
  if (isMonthAligned(p)) return shiftMonths(p, steps * monthCount(p));
  const days = steps * lengthInDays(p);
  return period(addDays(p.start, days), addDays(p.end, days));
}

export const monthPeriod = (date: LocalDate): Period => period(firstOfMonth(date), lastOfMonth(date));
export const thisMonth = (today: LocalDate = todayDate()) => monthPeriod(today);
export const lastMonth = (today: LocalDate = todayDate()) => monthPeriod(addMonths(firstOfMonth(today), -1));
export const last30Days = (today: LocalDate = todayDate()) => period(addDays(today, -29), today);
export function last12Months(today: LocalDate = todayDate()): Period {
  return period(addMonths(firstOfMonth(today), -11), lastOfMonth(today));
}
export const yearPeriod = (year: number) => period(localDate(year, 1, 1), localDate(year, 12, 31));
export const thisYear = (today: LocalDate = todayDate()) => yearPeriod(parts(today).year);

/** "2026-12-01_2026-12-31" for URLs; parsePeriodParam reads it back. */
export const periodParam = (p: Period) => `${p.start}_${p.end}`;
export function parsePeriodParam(value: string | null | undefined): Period | null {
  const m = value?.match(/^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/);
  if (!m || m[2] < m[1]) return null;
  return { start: m[1], end: m[2] };
}
