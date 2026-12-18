/*
 * The pure part of the app's date picker (DateField.tsx): reading a typed date and the calendar's month grid.
 * Web only; Android uses the Material 3 DatePicker, whose look the calendar follows.
 */
import { type LocalDate, addDays, dayOfWeek, isValidLocalDate, lengthOfMonth, localDate, parts } from '@/lib/dates';

const MONTH_PREFIXES_EN = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function valid(year: number, month: number, day: number): LocalDate | null {
  if (!Number.isInteger(year) || year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1) return null;
  if (day > lengthOfMonth(year, month)) return null;
  return localDate(year, month, day);
}

/** A two-digit year as typed ("26") is this century; four digits as they are. */
function fullYear(text: string): number {
  const n = Number(text);
  return text.length <= 2 ? 2000 + n : n;
}

/**
 * The date in [text] as the user types it, or null when it is not (yet) a whole valid date.
 * Always: ISO "2026-12-18". Czech: "18. 12. 2026", "18.12.2026", "18. 12. 26", "18. 12." (this year), "18/12/2026".
 * English (US order, like the formatted dates): "12/18/2026", "12/18" (this year), "Dec 18, 2026", "18 Dec 2026".
 */
export function parseTypedDate(text: string, english: boolean, currentYear: number): LocalDate | null {
  const s = text.replace(/[  ]/g, ' ').trim().toLowerCase();
  if (s === '') return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return valid(Number(m[1]), Number(m[2]), Number(m[3]));
  if (english) {
    m = /^(\d{1,2})\s*[/.-]\s*(\d{1,2})(?:\s*[/.-]\s*(\d{2}|\d{4}))?$/.exec(s);
    if (m) return valid(m[3] ? fullYear(m[3]) : currentYear, Number(m[1]), Number(m[2]));
    m = /^([a-z]{3,})\.?\s+(\d{1,2}),?(?:\s+(\d{4}))?$/.exec(s);
    if (m) {
      const month = MONTH_PREFIXES_EN.findIndex((p) => m![1].startsWith(p)) + 1;
      return month > 0 ? valid(m[3] ? Number(m[3]) : currentYear, month, Number(m[2])) : null;
    }
    m = /^(\d{1,2})\s+([a-z]{3,})\.?,?(?:\s+(\d{4}))?$/.exec(s);
    if (m) {
      const month = MONTH_PREFIXES_EN.findIndex((p) => m![2].startsWith(p)) + 1;
      return month > 0 ? valid(m[3] ? Number(m[3]) : currentYear, month, Number(m[1])) : null;
    }
    return null;
  }
  m = /^(\d{1,2})\s*[./-]\s*(\d{1,2})\s*(?:[./-]\s*(\d{2}|\d{4})?)?$/.exec(s);
  if (m) return valid(m[3] ? fullYear(m[3]) : currentYear, Number(m[2]), Number(m[1]));
  return null;
}

/**
 * Whether [text] is a date the user has finished typing: with a four-digit year. Without a year or with a two-digit one
 * the text is read only when the field is left (or Enter is pressed): "5. 3. 20" on the way to "5. 3. 2026" must not
 * reach the form as the year 2020, nor "5. 3." as this year before the year is typed.
 */
export function isFinishedDate(text: string): boolean {
  return /\d{4}/.test(text);
}

/** Whether [date] lies within the optional [min] and [max] (ISO strings compare as dates). */
export function inRange(date: LocalDate, min?: string | null, max?: string | null): boolean {
  if (min && isValidLocalDate(min) && date < min) return false;
  if (max && isValidLocalDate(max) && date > max) return false;
  return true;
}

/** [date] moved into [min]..[max]. */
export function clampDate(date: LocalDate, min?: string | null, max?: string | null): LocalDate {
  if (min && isValidLocalDate(min) && date < min) return min;
  if (max && isValidLocalDate(max) && date > max) return max;
  return date;
}

/**
 * The days of the month of [anyDay] in weeks of seven, each week starting on Monday (or Sunday with
 * [sundayFirst], the US calendar of the English texts); null for the cells before the first and after the last day.
 */
export function monthGrid(anyDay: LocalDate, sundayFirst: boolean): (LocalDate | null)[][] {
  const { year, month } = parts(anyDay);
  const first = localDate(year, month, 1);
  const lead = sundayFirst ? dayOfWeek(first) % 7 : dayOfWeek(first) - 1;
  const days = lengthOfMonth(year, month);
  const cells: (LocalDate | null)[] = [...Array<null>(lead).fill(null)];
  for (let d = 1; d <= days; d++) cells.push(localDate(year, month, d));
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (LocalDate | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

/** ISO weekdays (1 = Monday) in the order of the grid's columns. */
export function weekdayOrder(sundayFirst: boolean): number[] {
  return sundayFirst ? [7, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6, 7];
}

/**
 * The day the calendar's focus moves to for [key] (arrows by a day or a week, Home/End to the start or end of the
 * week, PageUp/PageDown by a month, with Shift by a year), or null for any other key.
 */
export function moveFocus(focus: LocalDate, key: string, shift: boolean, sundayFirst: boolean): LocalDate | null {
  const shiftMonths = (months: number): LocalDate => {
    const { year, month, day } = parts(focus);
    const total = year * 12 + (month - 1) + months;
    const y = Math.floor(total / 12);
    const m = (total % 12) + 1;
    return localDate(y, m, Math.min(day, lengthOfMonth(y, m)));
  };
  const column = sundayFirst ? dayOfWeek(focus) % 7 : dayOfWeek(focus) - 1;
  switch (key) {
    case 'ArrowLeft':
      return addDays(focus, -1);
    case 'ArrowRight':
      return addDays(focus, 1);
    case 'ArrowUp':
      return addDays(focus, -7);
    case 'ArrowDown':
      return addDays(focus, 7);
    case 'Home':
      return addDays(focus, -column);
    case 'End':
      return addDays(focus, 6 - column);
    case 'PageUp':
      return shiftMonths(shift ? -12 : -1);
    case 'PageDown':
      return shiftMonths(shift ? 12 : 1);
    default:
      return null;
  }
}

/** The years offered in the year list: [min]..[max] when set, else 100 years back and 20 ahead of [current]. */
export function yearRange(current: number, min?: string | null, max?: string | null): number[] {
  const from = min && isValidLocalDate(min) ? parts(min).year : current - 100;
  const to = max && isValidLocalDate(max) ? parts(max).year : current + 20;
  const years: number[] = [];
  for (let y = from; y <= to; y++) years.push(y);
  return years;
}
