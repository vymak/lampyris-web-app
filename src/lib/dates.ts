/*
 * Calendar dates and timestamps without time-zone surprises.
 *
 * LocalDate is an ISO string "YYYY-MM-DD" (a period bound, a budget limit date, a pay date). DateTime is the ISO-8601
 * string the API returns, with its own offset ("2026-12-10T14:05:00+01:00"); its date and time are read in that
 * offset, as the Android app does with OffsetDateTime.toLocalDate(), never converted to the browser's zone.
 * All arithmetic runs in UTC on purpose, so DST never shifts a day.
 */

export type LocalDate = string;
export type DateTime = string;

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function localDate(year: number, month: number, day: number): LocalDate {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

function toUtc(date: LocalDate): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function fromUtc(d: Date): LocalDate {
  return localDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** Today in the browser's time zone. */
export function today(): LocalDate {
  const now = new Date();
  return localDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export function parts(date: LocalDate): { year: number; month: number; day: number } {
  const [year, month, day] = date.split('-').map(Number);
  return { year, month, day };
}

export const yearOf = (date: LocalDate) => parts(date).year;
export const monthOf = (date: LocalDate) => parts(date).month;
export const dayOf = (date: LocalDate) => parts(date).day;

/** ISO day of week: 1 = Monday ... 7 = Sunday. */
export function dayOfWeek(date: LocalDate): number {
  const d = toUtc(date).getUTCDay();
  return d === 0 ? 7 : d;
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return fromUtc(d);
}

export function lengthOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Calendar month arithmetic; the day is clamped to the target month's length (Jan 31 + 1 month = Feb 28). */
export function addMonths(date: LocalDate, months: number): LocalDate {
  const { year, month, day } = parts(date);
  const total = year * 12 + (month - 1) + months;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return localDate(y, m, Math.min(day, lengthOfMonth(y, m)));
}

export function addYears(date: LocalDate, years: number): LocalDate {
  return addMonths(date, years * 12);
}

export function firstOfMonth(date: LocalDate): LocalDate {
  const { year, month } = parts(date);
  return localDate(year, month, 1);
}

export function lastOfMonth(date: LocalDate): LocalDate {
  const { year, month } = parts(date);
  return localDate(year, month, lengthOfMonth(year, month));
}

/** Monday of the date's week. */
export function startOfWeek(date: LocalDate): LocalDate {
  return addDays(date, 1 - dayOfWeek(date));
}

/** Days from [a] to [b] (b - a). */
export function daysBetween(a: LocalDate, b: LocalDate): number {
  return Math.round((toUtc(b).getTime() - toUtc(a).getTime()) / 86_400_000);
}

export function compareDates(a: LocalDate, b: LocalDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export const minDate = (a: LocalDate, b: LocalDate) => (a <= b ? a : b);
export const maxDate = (a: LocalDate, b: LocalDate) => (a >= b ? a : b);

export function isValidLocalDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const { year, month, day } = parts(value);
  return month >= 1 && month <= 12 && day >= 1 && day <= lengthOfMonth(year, month);
}

/** "YYYY-MM" of a date. */
export function yearMonthOf(date: LocalDate): string {
  return date.slice(0, 7);
}

// ---- DateTime (API timestamps with their own offset) ----

/** The calendar date of a timestamp in its own offset. */
export function dateOf(dateTime: DateTime): LocalDate {
  return dateTime.slice(0, 10);
}

/** Hours and minutes of a timestamp in its own offset. */
export function timeOf(dateTime: DateTime): { hour: number; minute: number } {
  const m = dateTime.match(/T(\d{2}):(\d{2})/);
  return m ? { hour: Number(m[1]), minute: Number(m[2]) } : { hour: 0, minute: 0 };
}

/** Milliseconds since the epoch, for sorting. */
export function epochMillis(dateTime: DateTime): number {
  const t = Date.parse(dateTime);
  return Number.isNaN(t) ? 0 : t;
}

/** The browser's offset for a date and time, as "+01:00". */
function browserOffset(date: LocalDate, hour: number, minute: number): string {
  const { year, month, day } = parts(date);
  const local = new Date(year, month - 1, day, hour, minute);
  const minutes = -local.getTimezoneOffset();
  const sign = minutes >= 0 ? '+' : '-';
  const abs = Math.abs(minutes);
  return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** A timestamp for a date and time in the browser's time zone ("2026-12-10T14:05:00+01:00"). */
export function makeDateTime(date: LocalDate, hour: number, minute: number): DateTime {
  return `${date}T${pad(hour)}:${pad(minute)}:00${browserOffset(date, hour, minute)}`;
}

/** Now in the browser's time zone, to the minute. */
export function nowDateTime(): DateTime {
  const now = new Date();
  return makeDateTime(today(), now.getHours(), now.getMinutes());
}
