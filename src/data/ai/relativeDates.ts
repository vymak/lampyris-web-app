/*
 * Relative dates for the sentence entry (Android: RelativeDates.kt; docs/PHASE4_NOTES.md F1.2), in Czech and English:
 * the labelled calendar put into the prompt, so the model only looks dates up, and a deterministic resolver for the
 * date words the model reports (date_phrase). When the resolver understands the words, its date wins over the model's.
 * The resolver reads both languages whatever the UI language is.
 *
 * Weeks run Monday to Sunday. Day and month names are hard-coded. Words are matched with letter-boundary lookarounds
 * (\p{L}), never \b, which is ASCII-only and fails after "í".
 *
 * Czech: "v pátek" = the most recent Friday including today, "minulý pátek" = Friday of last week. English: "on Friday"
 * / "Friday" = the most recent Friday including today, "last Friday" = the most recent Friday before today (1 to 7 days
 * back), "Friday last week" = Friday of last week.
 */
import { type LocalDate, addDays, dayOfWeek, startOfWeek } from '@/lib/dates';
import { type UiLanguage, language as uiLanguage } from '@/i18n/i18n';
import { validDate } from './receiptParser';

/** Days of the calendar in the prompt (today and the 13 days before). */
export const CALENDAR_DAYS = 14;

// ISO day of week 1 (Monday) .. 7 (Sunday) -> index 0..6.
const CS_NAMES = ['pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota', 'neděle'];
const CS_ON_DAY = ['v pondělí', 'v úterý', 've středu', 've čtvrtek', 'v pátek', 'v sobotu', 'v neděli'];
const CS_LAST_DAY = ['minulé pondělí', 'minulé úterý', 'minulou středu', 'minulý čtvrtek', 'minulý pátek', 'minulou sobotu', 'minulou neděli'];
const EN_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const NOT_LETTER_BEFORE = '(?<!\\p{L})';
const NOT_LETTER_AFTER = '(?!\\p{L})';
const re = (source: string) => new RegExp(source, 'u');

/** Weekday words of both languages (lower case), by ISO day 1..7. */
const WEEKDAY_WORDS: [number, RegExp][] = [
  [1, 'pondělí|monday'],
  [2, 'úterý|tuesday'],
  [3, 'středa|středu|středy|wednesday'],
  [4, 'čtvrtek|thursday'],
  [5, 'pátek|friday'],
  [6, 'sobota|sobotu|soboty|saturday'],
  [7, 'neděle|neděli|sunday'],
].map(([day, words]) => [day as number, re(`${NOT_LETTER_BEFORE}(?:${words})${NOT_LETTER_AFTER}`)]);

const CS_MONTHS = ['ledna', 'února', 'března', 'dubna', 'května', 'června', 'července', 'srpna', 'září', 'října', 'listopadu', 'prosince'];

/** English month names and abbreviations; the month is the index of the first three letters in EN_MONTH_KEYS. */
const EN_MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec';
const EN_MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ORDINAL = '(?:st|nd|rd|th)?';
/** Only years 1900–2099 after an English date, so "Dec 5 1250" (an amount) is not read as the year 1250. */
const EN_YEAR = '(?:,?\\s+((?:19|20)\\d{2})(?!\\d))?';

/** "5. 12.", "5.12.2026"; the dot after the month is required, so a time such as "10.30" is not a date. */
const NUMERIC_DATE = re('(?<!\\d)(\\d{1,2})\\.\\s*(\\d{1,2})\\.(?:\\s*(\\d{4}))?(?!\\d)');
const MONTH_DATE = re(`(?<!\\d)(\\d{1,2})\\.\\s*(${CS_MONTHS.join('|')})${NOT_LETTER_AFTER}(?:\\s+(\\d{4}))?(?!\\d)`);
/** "2026-12-05". */
const ISO_DATE = re('(?<!\\d)(\\d{4})-(\\d{1,2})-(\\d{1,2})(?!\\d)');
/** "5 Dec", "5th of December 2026" (lower case). */
const EN_DAY_MONTH = re(`(?<!\\d)(\\d{1,2})${ORDINAL}\\s*(?:of\\s+)?(${EN_MONTHS})\\.?${NOT_LETTER_AFTER}${EN_YEAR}`);
/** "Dec 5", "December 5th, 2026" (lower case). */
const EN_MONTH_DAY = re(`${NOT_LETTER_BEFORE}(${EN_MONTHS})\\.?\\s*(\\d{1,2})${ORDINAL}(?![\\d\\p{L}])${EN_YEAR}`);

/**
 * Explicit dates in the English forms (ISO, day–month and month–day with month names), for the amount cross-check of
 * the sentence: their numbers are not amounts. Match against lower-case text (use with a global copy to replace all).
 */
export const ENGLISH_DATES: readonly RegExp[] = [ISO_DATE, EN_DAY_MONTH, EN_MONTH_DAY];

const TODAY = re(`${NOT_LETTER_BEFORE}(?:dne[sš]|(?:today|tonight|this\\s+(?:morning|afternoon|evening))${NOT_LETTER_AFTER})`);
const DAY_BEFORE_YESTERDAY = re(`${NOT_LETTER_BEFORE}(?:předevčír|předvčír|předvčer|předevčer|day\\s+before\\s+yesterday${NOT_LETTER_AFTER})`);
const YESTERDAY = re(`${NOT_LETTER_BEFORE}(?:včer|(?:yesterday|last\\s+night)${NOT_LETTER_AFTER})`);
/** Czech "minulý/minulé/minulou" and English "last week" / "previous week": the day of last week. */
const DAY_OF_LAST_WEEK = re(`${NOT_LETTER_BEFORE}(?:minul|(?:last|previous)\\s+week${NOT_LETTER_AFTER})`);
/** English "last Friday" / "previous Friday": the most recent such day before today. */
const LAST_BEFORE_TODAY = re(`${NOT_LETTER_BEFORE}(?:last|previous)${NOT_LETTER_AFTER}`);
/** Words that make a weekday ambiguous or point elsewhere ("příští pátek", "this Friday", "the Friday before last"). */
const WEEKDAY_BLOCKERS = re(
  `${NOT_LETTER_BEFORE}(?:předminul|příští|přístí|budoucí|(?:tento|tenhle|tuto|tuhle|tohle|za|next|this|coming|upcoming|following|before\\s+last)${NOT_LETTER_AFTER})`,
);

const EXPLICIT_DATES = [NUMERIC_DATE, MONTH_DATE, ISO_DATE, EN_DAY_MONTH, EN_MONTH_DAY];

/** Name of the ISO [day] (1..7) in [lang], e.g. "čtvrtek" or "Thursday". */
export function dayName(day: number, lang: UiLanguage = uiLanguage()): string {
  return (lang === 'cs' ? CS_NAMES : EN_NAMES)[day - 1];
}

/** Monday and Sunday of the week before the week of [today]. */
export function lastWeek(today: LocalDate): { start: LocalDate; end: LocalDate } {
  const thisMonday = startOfWeek(today);
  return { start: addDays(thisMonday, -7), end: addDays(thisMonday, -1) };
}

/**
 * Today and the 13 days before, each with the words of [lang] that mean it. Czech: "dnes", "včera", "předevčírem",
 * "v pátek" (most recent including today), "minulý pátek" (day of last week). English: "today", "yesterday", "the day
 * before yesterday", "on Friday", "last Friday" (most recent before today), "Friday last week".
 */
export function calendar(today: LocalDate, lang: UiLanguage = uiLanguage()): [LocalDate, string[]][] {
  const week = lastWeek(today);
  const result: [LocalDate, string[]][] = [];
  for (let offset = 0; offset < CALENDAR_DAYS; offset++) {
    const day = addDays(today, -offset);
    const dow = dayOfWeek(day);
    const inLastWeek = day >= week.start && day <= week.end;
    const labels: string[] = [];
    if (lang === 'cs') {
      if (offset === 0) labels.push('dnes');
      if (offset === 1) labels.push('včera');
      if (offset === 2) labels.push('předevčírem');
      if (offset <= 6) labels.push(CS_ON_DAY[dow - 1]);
      if (inLastWeek) labels.push(CS_LAST_DAY[dow - 1]);
    } else {
      const name = EN_NAMES[dow - 1];
      if (offset === 0) labels.push('today');
      if (offset === 1) labels.push('yesterday');
      if (offset === 2) labels.push('the day before yesterday');
      if (offset <= 6) labels.push(`on ${name}`);
      if (offset >= 1 && offset <= 7) labels.push(`last ${name}`);
      if (inLastWeek) labels.push(`${name} last week`);
    }
    result.push([day, labels]);
  }
  return result;
}

/**
 * The date [phrase] (Czech or English) means relative to [today], or null when it is not one of the understood forms:
 * an explicit date ("5. 12.", "5. 12. 2026", "24. prosince", "2026-12-05", "Dec 5", "5th of December 2026"; without a
 * year the current year, or the previous one when the date would lie in the future), today, yesterday, the day before
 * yesterday, and a weekday. Ambiguous forms ("příští pátek", "před týdnem", "next Friday", "12/5") are left to the model.
 */
export function resolveDate(phrase: string | null | undefined, today: LocalDate): LocalDate | null {
  const text = phrase?.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const explicit = explicitDate(text, today);
  if (explicit) return explicit;
  if (EXPLICIT_DATES.some((r) => r.test(text))) return null; // invalid explicit date
  if (DAY_BEFORE_YESTERDAY.test(text)) return addDays(today, -2);
  if (YESTERDAY.test(text)) return addDays(today, -1);
  if (TODAY.test(text)) return today;
  const days = WEEKDAY_WORDS.filter(([, regex]) => regex.test(text)).map(([day]) => day);
  if (days.length !== 1 || WEEKDAY_BLOCKERS.test(text)) return null;
  const day = days[0];
  if (DAY_OF_LAST_WEEK.test(text)) return addDays(lastWeek(today).start, day - 1);
  if (LAST_BEFORE_TODAY.test(text)) return recent(today, day, 1, 7);
  return recent(today, day, 0, 6);
}

function recent(today: LocalDate, day: number, from: number, to: number): LocalDate {
  for (let back = from; back <= to; back++) {
    const date = addDays(today, -back);
    if (dayOfWeek(date) === day) return date;
  }
  return today; // unreachable: every weekday occurs within 7 consecutive days
}

function explicitDate(text: string, today: LocalDate): LocalDate | null {
  let m = ISO_DATE.exec(text);
  if (m) return dateOf(Number(m[3]), Number(m[2]), Number(m[1]), today);
  m = NUMERIC_DATE.exec(text);
  if (m) return dateOf(Number(m[1]), Number(m[2]), m[3] ? Number(m[3]) : null, today);
  m = MONTH_DATE.exec(text);
  if (m) return dateOf(Number(m[1]), CS_MONTHS.indexOf(m[2]) + 1, m[3] ? Number(m[3]) : null, today);
  m = EN_DAY_MONTH.exec(text);
  if (m) return dateOf(Number(m[1]), englishMonth(m[2]), m[3] ? Number(m[3]) : null, today);
  m = EN_MONTH_DAY.exec(text);
  if (m) return dateOf(Number(m[2]), englishMonth(m[1]), m[3] ? Number(m[3]) : null, today);
  return null;
}

const englishMonth = (name: string) => EN_MONTH_KEYS.indexOf(name.slice(0, 3)) + 1;

function dateOf(day: number, month: number, year: number | null, today: LocalDate): LocalDate | null {
  if (year !== null) return validDate(year, month, day);
  const thisYear = Number(today.slice(0, 4));
  const current = validDate(thisYear, month, day);
  if (current !== null && current <= today) return current;
  return validDate(thisYear - 1, month, day);
}
