/*
 * Date formatting in the style of the UI language, as the Android app does (core/ui/format/DateFormatters.kt).
 * Czech: "10. 12. 2026", "9. prosince 2026", "Středa 9. prosince", "Dnes".
 * English (US order): "Dec 10, 2026", "December 9, 2026", "Wednesday, December 9", "Today". 24-hour time in both.
 */
import { language, pick } from '@/i18n/i18n';
import { NBSP } from './money';
import { type DateTime, type LocalDate, dateOf, dayOfWeek, daysBetween, parts, timeOf, today as todayDate } from '@/lib/dates';

const MONTHS_NOMINATIVE = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];
const MONTHS_GENITIVE = ['ledna', 'února', 'března', 'dubna', 'května', 'června', 'července', 'srpna', 'září', 'října', 'listopadu', 'prosince'];
const MONTHS_SHORT = ['led', 'úno', 'bře', 'dub', 'kvě', 'čvn', 'čvc', 'srp', 'zář', 'říj', 'lis', 'pro'];
const WEEKDAYS = ['pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota', 'neděle'];
const WEEKDAYS_SHORT = ['po', 'út', 'st', 'čt', 'pá', 'so', 'ne'];
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS_EN = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const WEEKDAYS_SHORT_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const english = () => language() === 'en';
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Nominative month name (1..12): "prosinec" / "December". */
export const monthName = (month: number) => (english() ? MONTHS_EN : MONTHS_NOMINATIVE)[month - 1];
/** After a day number: "prosince" / "December". */
export const monthNameGenitive = (month: number) => (english() ? MONTHS_EN : MONTHS_GENITIVE)[month - 1];
/** "led" / "Jan". */
export const monthNameShort = (month: number) => (english() ? MONTHS_SHORT_EN : MONTHS_SHORT)[month - 1];
/** ISO day 1..7: "středa" / "Wednesday". */
export const weekdayName = (day: number) => (english() ? WEEKDAYS_EN : WEEKDAYS)[day - 1];
/** "st" / "Wed". */
export const weekdayNameShort = (day: number) => (english() ? WEEKDAYS_SHORT_EN : WEEKDAYS_SHORT)[day - 1];

/** Without the year: "10. 12." / "Dec 10". */
export function formatDateShort(date: LocalDate): string {
  const { month, day } = parts(date);
  return english() ? `${monthNameShort(month)}${NBSP}${day}` : `${day}.${NBSP}${month}.`;
}

/** "10. 12. 2026" / "Dec 10, 2026". */
export function formatDate(date: LocalDate): string {
  const { year, month, day } = parts(date);
  return english() ? `${formatDateShort(date)}, ${year}` : `${day}.${NBSP}${month}.${NBSP}${year}`;
}

/** "9. prosince 2026" / "December 9, 2026". */
export function formatDateLong(date: LocalDate): string {
  const { year, month, day } = parts(date);
  return english() ? `${monthName(month)}${NBSP}${day}, ${year}` : `${day}.${NBSP}${monthNameGenitive(month)} ${year}`;
}

/** "Středa 9. prosince 2026" / "Wednesday, December 9, 2026". */
export function formatDateLongWithWeekday(date: LocalDate): string {
  const weekday = capitalize(weekdayName(dayOfWeek(date)));
  return english() ? `${weekday}, ${formatDateLong(date)}` : `${weekday} ${formatDateLong(date)}`;
}

/** Day header of a transaction list: "Dnes", "Včera", "Zítra", else "Středa 9. prosince" (+ year if not this year). */
export function formatDayHeader(date: LocalDate, today: LocalDate = todayDate()): string {
  const diff = daysBetween(today, date);
  if (diff === 0) return pick('Dnes', 'Today');
  if (diff === -1) return pick('Včera', 'Yesterday');
  if (diff === 1) return pick('Zítra', 'Tomorrow');
  const { year, month, day } = parts(date);
  const otherYear = year !== parts(today).year;
  if (english()) {
    const base = `${weekdayName(dayOfWeek(date))}, ${monthName(month)}${NBSP}${day}`;
    return otherYear ? `${base}, ${year}` : base;
  }
  const base = `${weekdayName(dayOfWeek(date))} ${day}.${NBSP}${monthNameGenitive(month)}`;
  return capitalize(otherYear ? `${base} ${year}` : base);
}

/** "prosinec 2026"; capitalized "Prosinec 2026". English is always capitalized. [ym] is "YYYY-MM" or a date. */
export function formatMonthYear(ym: string, capitalized = false): string {
  const [y, m] = ym.split('-').map(Number);
  const text = `${monthName(m)} ${y}`;
  return capitalized ? capitalize(text) : text;
}

/** "pro" / "Dec", or "pro 2026" with the year. */
export function formatMonthShort(ym: string, withYear = false): string {
  const [y, m] = ym.split('-').map(Number);
  return withYear ? `${monthNameShort(m)} ${y}` : monthNameShort(m);
}

/** Czech plural form: one for 1, few for 2–4, other for the rest. */
export function czechPlural(count: number, one: string, few: string, other: string): string {
  const n = Math.abs(count);
  return n === 1 ? one : n >= 2 && n <= 4 ? few : other;
}

/** "dnes", "zítra", "za 3 dny", "před 2 dny" / "today", "in 3 days", "2 days ago". */
export function formatRelativeDays(target: LocalDate, today: LocalDate = todayDate()): string {
  const days = daysBetween(today, target);
  if (english()) {
    if (days === 0) return 'today';
    if (days === 1) return 'tomorrow';
    if (days === -1) return 'yesterday';
    return days > 0 ? `in ${days} days` : `${-days} days ago`;
  }
  if (days === 0) return 'dnes';
  if (days === 1) return 'zítra';
  if (days === -1) return 'včera';
  return days > 0 ? `za ${days} ${czechPlural(days, 'den', 'dny', 'dní')}` : `před ${-days} dny`;
}

/** An inclusive range, compactly: "1.–31. 12. 2026", "1. 11. – 15. 12. 2026" / "Dec 1–31, 2026". */
export function formatPeriod(start: LocalDate, end: LocalDate): string {
  if (start === end) return formatDate(start);
  const s = parts(start);
  const e = parts(end);
  const sameMonth = s.year === e.year && s.month === e.month;
  if (english() && sameMonth) return `${formatDateShort(start)}–${e.day}, ${e.year}`;
  if (s.year === e.year && !sameMonth) return `${formatDateShort(start)}${NBSP}– ${formatDate(end)}`;
  if (sameMonth) return `${s.day}.–${formatDate(end)}`;
  return `${formatDate(start)}${NBSP}– ${formatDate(end)}`;
}

/** "14:05". */
export function formatClock(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** Time of a timestamp in its own offset, or null at exactly midnight (dates without a time). */
export function formatTime(dateTime: DateTime): string | null {
  const { hour, minute } = timeOf(dateTime);
  return hour === 0 && minute === 0 ? null : formatClock(hour, minute);
}

/** "10. 12. 2026 14:05", or just the date at midnight. */
export function formatDateTime(dateTime: DateTime): string {
  const date = formatDate(dateOf(dateTime));
  const time = formatTime(dateTime);
  return time ? `${date} ${time}` : date;
}
