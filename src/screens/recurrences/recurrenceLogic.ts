/*
 * Pure logic of the recurring transaction screens (Android: ui/recurrences/RecurrenceLogic.kt and the logic part of
 * RecurrenceTrigger.kt).
 *
 * Server semantics (Android docs/API_MANAGEMENT_NOTES.md, "Recurring transactions", gotchas G17 and G23):
 * - `occurrences` of a repetition are up to 5 (daily 9) dates strictly after today, computed by the server; they are
 *   NOT filtered by `active` and are computed from `latest_date` when set, so the client hides them for inactive
 *   recurrences and drops dates before `first_date`.
 * - `first_date` only starts the schedule; it is not necessarily an occurrence itself.
 * - skip n = every (n + 1)-th period, counted from the first date.
 */
import type {
  Currency, Recurrence, RecurrenceDraft, RecurrenceRepetition, RepetitionType, TransactionGroup, TransactionType, WeekendHandling,
} from '@/domain/models';
import { Big, ZERO } from '@/lib/decimal';
import {
  type LocalDate, addDays, addMonths, dateOf, dayOfWeek, firstOfMonth, isValidLocalDate, lastOfMonth, lengthOfMonth, localDate, parts,
} from '@/lib/dates';
import { language } from '@/i18n/i18n';

/** Transaction types the app creates and edits as recurrences, in the order of the type selector. */
export const RECURRENCE_TYPES: TransactionType[] = ['WITHDRAWAL', 'DEPOSIT', 'TRANSFER'];
/** The server accepts skip 0..31. */
export const MAX_SKIP = 31;
/** The server accepts 1..255 repetitions. */
export const MAX_REPETITIONS = 255;
/** Title and transaction description: 1..255 characters. */
export const MAX_TEXT_LENGTH = 255;
/** Upper bound of generated raw dates when computing a preview (daily since 1970 is about 20 000). */
const MAX_PREVIEW_STEPS = 25_000;
const RATE_SCALE = 10;

export const REPETITION_TYPES: RepetitionType[] = ['daily', 'weekly', 'monthly', 'ndom', 'yearly'];
export const WEEKEND_HANDLINGS: WeekendHandling[] = [1, 2, 3, 4];

/** Month and day without a year (Java MonthDay). */
export interface MonthDay {
  month: number;
  day: number;
}

/** Repetition type with its parsed moment. Days of the week are ISO numbers 1 (Monday) .. 7 (Sunday). */
export type RepetitionRule =
  | { type: 'daily' }
  | { type: 'weekly'; dayOfWeek: number }
  /** [dayOfMonth] 1..31; shorter months use their last day. */
  | { type: 'monthly'; dayOfMonth: number }
  /** The [week]-th (1..5) [dayOfWeek] of the month. */
  | { type: 'ndom'; week: number; dayOfWeek: number }
  | { type: 'yearly'; monthDay: MonthDay };

const intIn = (value: string | undefined, min: number, max: number): number | null => {
  const s = value?.trim() ?? '';
  if (!/^-?\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= min && n <= max ? n : null;
};

/** Parses a server moment; null when it does not match the type (the UI then shows the server's description). */
export function parseRepetitionRule(type: RepetitionType, moment: string): RepetitionRule | null {
  const value = moment.trim();
  switch (type) {
    case 'daily':
      return { type: 'daily' };
    case 'weekly': {
      const d = intIn(value, 1, 7);
      return d === null ? null : { type: 'weekly', dayOfWeek: d };
    }
    case 'monthly': {
      const d = intIn(value, 1, 31);
      return d === null ? null : { type: 'monthly', dayOfMonth: d };
    }
    case 'ndom': {
      const parts = value.split(',');
      const week = intIn(parts[0], 1, 5);
      const day = intIn(parts[1], 1, 7);
      return parts.length === 2 && week !== null && day !== null ? { type: 'ndom', week, dayOfWeek: day } : null;
    }
    case 'yearly': {
      const date = value.slice(0, 10);
      if (!isValidLocalDate(date)) return null;
      const p = parts(date);
      return { type: 'yearly', monthDay: { month: p.month, day: p.day } };
    }
  }
}

export const repetitionRule = (r: RecurrenceRepetition): RepetitionRule | null => parseRepetitionRule(r.type, r.moment);

const isLeap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
const monthDayValidIn = (md: MonthDay, year: number) => md.day <= (md.month === 2 && md.day === 29 ? (isLeap(year) ? 29 : 28) : lengthOfMonth(year, md.month));

/** The first year from [year] on in which [md] exists (29 February needs a leap year). */
export function yearWith(md: MonthDay, year: number): number {
  let y = year;
  while (!monthDayValidIn(md, y)) y++;
  return y;
}

/**
 * The moment string the API expects (always a string): "" daily, "1".."7" weekly, "1".."31" monthly, "W,D" for ndom
 * and "YYYY-MM-DD" yearly (only month and day are used; [referenceYear] or the next leap year for 29 February).
 */
export function apiMoment(rule: RepetitionRule, referenceYear: number): string {
  switch (rule.type) {
    case 'daily':
      return '';
    case 'weekly':
      return String(rule.dayOfWeek);
    case 'monthly':
      return String(rule.dayOfMonth);
    case 'ndom':
      return `${rule.week},${rule.dayOfWeek}`;
    case 'yearly':
      return localDate(yearWith(rule.monthDay, referenceYear), rule.monthDay.month, rule.monthDay.day);
  }
}

/** 1..5: which occurrence of its weekday the date is in its month. */
export const weekOfMonth = (date: LocalDate) => Math.floor((parts(date).day - 1) / 7) + 1;

/** The rule of [type] that matches [date] (e.g. monthly on its day), used as the default moment. */
export function ruleFromDate(type: RepetitionType, date: LocalDate): RepetitionRule {
  const p = parts(date);
  switch (type) {
    case 'daily':
      return { type: 'daily' };
    case 'weekly':
      return { type: 'weekly', dayOfWeek: dayOfWeek(date) };
    case 'monthly':
      return { type: 'monthly', dayOfMonth: p.day };
    case 'ndom':
      return { type: 'ndom', week: weekOfMonth(date), dayOfWeek: dayOfWeek(date) };
    case 'yearly':
      return { type: 'yearly', monthDay: { month: p.month, day: p.day } };
  }
}

const isWeekendDay = (dow: number) => dow === 6 || dow === 7;
const divide = (a: Big, b: Big | number) => a.div(b).round(RATE_SCALE, Big.roundHalfUp);

/**
 * Average number of occurrences per month: daily 365 / 12, weekly 52 / 12, monthly and n-th weekday 1, yearly 1 / 12,
 * each divided by (skip + 1). Weekend handling: a daily rule without skip that skips or moves weekend days creates
 * about 5 of 7 days; a weekly or n-th weekday rule on a weekend day with "skip" creates nothing.
 */
export function occurrencesPerMonth(rule: RepetitionRule, skip: number, weekend: WeekendHandling): Big {
  const every = Math.min(Math.max(skip, 0), MAX_SKIP) + 1;
  let base: Big;
  switch (rule.type) {
    case 'daily': {
      const days = divide(new Big(365), 12);
      base = weekend !== 1 && skip <= 0 ? divide(days.times(5), 7) : days;
      break;
    }
    case 'weekly':
      base = weekend === 2 && isWeekendDay(rule.dayOfWeek) ? ZERO : divide(new Big(52), 12);
      break;
    case 'ndom':
      base = weekend === 2 && isWeekendDay(rule.dayOfWeek) ? ZERO : new Big(1);
      break;
    case 'monthly':
      base = new Big(1);
      break;
    case 'yearly':
      base = divide(new Big(1), 12);
      break;
  }
  return divide(base, every);
}

// ---- Recurrence helpers ----

/** Amount of a recurrence: the sum of its transactions in the currency of the first one. */
export function recurrenceAmount(r: Recurrence): { amount: Big; currency: Currency | null } {
  const first = r.transactions[0];
  if (!first) return { amount: ZERO, currency: null };
  const code = first.currency?.code;
  const total = r.transactions.filter((x) => x.currency?.code === code).reduce((acc, x) => acc.plus(x.amount), ZERO);
  return { amount: total, currency: first.currency };
}

/**
 * Future occurrences to display (G17): none for an inactive recurrence; dates before the first date or after the end
 * date are dropped; sorted and distinct over all repetitions.
 */
export function upcomingOccurrences(r: Recurrence, today: LocalDate): LocalDate[] {
  if (!r.active) return [];
  const until = r.repeatUntil;
  const all = r.repetitions.flatMap((x) => x.occurrences).filter((d) => d >= r.firstDate && d > today && (until === null || d <= until));
  return [...new Set(all)].sort();
}

/**
 * True when the recurrence will not create anything any more: its end date has passed, or it is limited (by date or
 * count) and the server lists no further occurrence.
 */
export function isFinished(r: Recurrence, today: LocalDate): boolean {
  if (r.repeatUntil !== null && r.repeatUntil < today) return true;
  const limited = r.repeatUntil !== null || (r.nrOfRepetitions ?? 0) > 0;
  return limited && r.repetitions.every((x) => x.occurrences.length === 0);
}

/**
 * The app edits recurrences with exactly one repetition and one transaction of a supported type whose accounts are
 * known by id; everything else is read-only here (edit in the Firefly III web UI).
 */
export function isEditableInApp(r: Recurrence): boolean {
  return (
    r.repetitions.length === 1 &&
    r.transactions.length === 1 &&
    RECURRENCE_TYPES.includes(r.type) &&
    r.transactions[0].sourceId !== null &&
    r.transactions[0].destinationId !== null
  );
}

/**
 * The complete draft of an editable recurrence (everything as stored, [active] replaced). Null when the recurrence is
 * not editable. The recurrence's own description is sent only when it is not blank (the server rejects an empty one).
 */
export function recurrenceToDraft(r: Recurrence, active: boolean = r.active): RecurrenceDraft | null {
  if (!isEditableInApp(r)) return null;
  const repetition = r.repetitions[0];
  const tx = r.transactions[0];
  if (tx.sourceId === null || tx.destinationId === null) return null;
  const until = r.repeatUntil;
  return {
    type: r.type,
    title: r.title,
    description: r.description?.trim() ? r.description : null,
    firstDate: r.firstDate,
    repeatUntil: until,
    nrOfRepetitions: until === null && r.nrOfRepetitions !== null && r.nrOfRepetitions > 0 ? r.nrOfRepetitions : null,
    applyRules: r.applyRules,
    active,
    notes: r.notes,
    repetitionType: repetition.type,
    repetitionMoment: repetition.moment,
    repetitionSkip: repetition.skip,
    weekend: repetition.weekend,
    transactionId: tx.id,
    amount: tx.amount,
    currencyCode: tx.currency?.code ?? null,
    transactionDescription: tx.description,
    sourceId: tx.sourceId,
    destinationId: tx.destinationId,
    categoryId: tx.categoryId,
    budgetId: r.type === 'WITHDRAWAL' ? tx.budgetId : null,
    subscriptionId: tx.subscriptionId,
    tags: tx.tags,
  };
}

/** True when PUT would flatten the notes (the server removes line breaks on update, G6). */
export const hasLineBreaks = (s: string | null | undefined) => !!s && /[\r\n]/.test(s);

// ---- List model ----

/** One row of the recurrences list. */
export interface RecurrenceItem {
  recurrence: Recurrence;
  amount: Big;
  /** Currency of the amount (the primary currency when the server sent none). */
  currency: Currency;
  /** Next occurrence; null when paused, finished or unknown. */
  nextDate: LocalDate | null;
  finished: boolean;
  /** Amount normalised to one month; null for inactive or finished recurrences or an unknown schedule. */
  monthlyAmount: Big | null;
}

/** Monthly estimate of the active recurrences in one currency (withdrawals and deposits; transfers are neutral). */
export interface RecurrenceMonthlyTotals {
  currency: Currency;
  expenses: Big;
  income: Big;
}

export interface RecurrencesData {
  today: LocalDate;
  /** Active recurrences sorted by the next occurrence (finished ones last), then by title. */
  active: RecurrenceItem[];
  /** Paused recurrences sorted by title. */
  inactive: RecurrenceItem[];
  /** Per-currency monthly estimate; the primary currency first. */
  totals: RecurrenceMonthlyTotals[];
}

/** Last-resort currency when neither the recurrence nor the server's primary currency is known. */
const UNKNOWN_CURRENCY: Currency = { id: '', code: '', symbol: '', decimals: 2, name: '' };

export function monthlyAmount(r: Recurrence): Big | null {
  let perMonth = ZERO;
  for (const repetition of r.repetitions) {
    const rule = repetitionRule(repetition);
    if (!rule) return null;
    perMonth = perMonth.plus(occurrencesPerMonth(rule, repetition.skip, repetition.weekend));
  }
  return recurrenceAmount(r).amount.times(perMonth).round(8, Big.roundHalfUp);
}

export function buildRecurrenceItem(r: Recurrence, today: LocalDate, primaryCurrency: Currency | null): RecurrenceItem {
  const amount = recurrenceAmount(r);
  const finished = isFinished(r, today);
  return {
    recurrence: r,
    amount: amount.amount,
    currency: amount.currency ?? primaryCurrency ?? UNKNOWN_CURRENCY,
    nextDate: upcomingOccurrences(r, today)[0] ?? null,
    finished,
    monthlyAmount: r.active && !finished ? monthlyAmount(r) : null,
  };
}

export function buildRecurrencesData(recurrences: Recurrence[], today: LocalDate, primaryCurrency: Currency | null): RecurrencesData {
  const collator = new Intl.Collator(language(), { sensitivity: 'accent' });
  const byTitle = (a: RecurrenceItem, b: RecurrenceItem) => collator.compare(a.recurrence.title, b.recurrence.title);
  const items = recurrences.map((r) => buildRecurrenceItem(r, today, primaryCurrency));
  const active = items
    .filter((i) => i.recurrence.active)
    .sort((a, b) => Number(a.finished) - Number(b.finished) || cmpNullableDate(a.nextDate, b.nextDate) || byTitle(a, b));
  const inactive = items.filter((i) => !i.recurrence.active).sort(byTitle);
  return { today, active, inactive, totals: buildMonthlyTotals(active, primaryCurrency) };
}

function cmpNullableDate(a: LocalDate | null, b: LocalDate | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}

function buildMonthlyTotals(active: RecurrenceItem[], primaryCurrency: Currency | null): RecurrenceMonthlyTotals[] {
  const byCode = new Map<string, RecurrenceMonthlyTotals>();
  for (const item of active) {
    const monthly = item.monthlyAmount;
    if (monthly === null) continue;
    const type = item.recurrence.type;
    if (type !== 'WITHDRAWAL' && type !== 'DEPOSIT') continue;
    const current = byCode.get(item.currency.code) ?? { currency: item.currency, expenses: ZERO, income: ZERO };
    byCode.set(
      item.currency.code,
      type === 'WITHDRAWAL' ? { ...current, expenses: current.expenses.plus(monthly) } : { ...current, income: current.income.plus(monthly) },
    );
  }
  if (byCode.size === 0 && primaryCurrency) return [{ currency: primaryCurrency, expenses: ZERO, income: ZERO }];
  return [...byCode.values()].sort(
    (a, b) => Number(b.currency.code === primaryCurrency?.code) - Number(a.currency.code === primaryCurrency?.code) || (a.currency.code < b.currency.code ? -1 : a.currency.code > b.currency.code ? 1 : 0),
  );
}

// ---- Schedule preview (mirrors Firefly III's CalculateRangeOccurrences + FiltersWeekends, v6.7.15) ----

/** Carbon's addMonth() with overflow: 31 January + 1 month = 3 March (2027). */
const carbonPlusMonth = (d: LocalDate) => addDays(addMonths(firstOfMonth(d), 1), parts(d).day - 1);

/** Carbon's year setter / addYear() with overflow: 29 February in a common year becomes 1 March. */
const carbonDate = (year: number, month: number, day: number) => addDays(localDate(year, month, 1), day - 1);

const withDay = (d: LocalDate, day: number) => {
  const p = parts(d);
  return localDate(p.year, p.month, day);
};

/** The [week]-th [dow] of the month of [monthStart] (the fifth may spill into the next month). */
function nthWeekdayOf(monthStart: LocalDate, week: number, dow: number): LocalDate {
  const first = addDays(monthStart, (dow - dayOfWeek(monthStart) + 7) % 7);
  return addDays(first, (week - 1) * 7);
}

/** Raw dates of the rule from [start], every [skipMod]-th period counted from the first, before weekend handling. */
function* rawOccurrences(rule: RepetitionRule, skipMod: number, start: LocalDate): Generator<LocalDate> {
  switch (rule.type) {
    case 'daily': {
      let d = start;
      for (;;) {
        yield d;
        d = addDays(d, skipMod);
      }
    }
    case 'weekly': {
      let first = start;
      if (dayOfWeek(first) > rule.dayOfWeek) first = addDays(first, 7);
      first = addDays(first, rule.dayOfWeek - dayOfWeek(first));
      for (let d = first; ; d = addDays(d, 7 * skipMod)) yield d;
    }
    case 'monthly': {
      let cursor = parts(start).day > rule.dayOfMonth ? carbonPlusMonth(start) : start;
      for (let attempts = 0; ; attempts++) {
        const p = parts(cursor);
        cursor = withDay(cursor, Math.min(rule.dayOfMonth, lengthOfMonth(p.year, p.month)));
        if (attempts % skipMod === 0) yield cursor;
        cursor = addDays(lastOfMonth(cursor), 1);
      }
    }
    case 'ndom': {
      let month = firstOfMonth(start);
      for (let attempts = 0; ; attempts++) {
        if (attempts % skipMod === 0) yield nthWeekdayOf(month, rule.week, rule.dayOfWeek);
        month = addMonths(month, 1);
      }
    }
    case 'yearly': {
      let date = carbonDate(parts(start).year, rule.monthDay.month, rule.monthDay.day);
      const next = (d: LocalDate) => {
        const p = parts(d);
        return carbonDate(p.year + 1, p.month, p.day);
      };
      if (start > date) date = next(date);
      for (let attempts = 0; ; attempts++) {
        if (attempts % skipMod === 0) yield date;
        date = next(date);
      }
    }
  }
}

/** Weekend handling of one date; null when the occurrence is skipped. */
export function applyWeekend(date: LocalDate, weekend: WeekendHandling): LocalDate | null {
  const dow = dayOfWeek(date);
  if (dow < 6) return date;
  switch (weekend) {
    case 1:
      return date;
    case 2:
      return null;
    case 3:
      return addDays(date, 5 - dow);
    case 4:
      return addDays(date, 8 - dow);
  }
}

/** Every occurrence of the schedule from [firstDate] on, after weekend handling, ascending and distinct. */
export function* scheduleDates(rule: RepetitionRule, skip: number, weekend: WeekendHandling, firstDate: LocalDate): Generator<LocalDate> {
  const skipMod = Math.min(Math.max(skip, 0), MAX_SKIP) + 1;
  let last: LocalDate | null = null;
  let steps = 0;
  for (const raw of rawOccurrences(rule, skipMod, firstDate)) {
    if (++steps > MAX_PREVIEW_STEPS) return;
    const date = applyWeekend(raw, weekend);
    if (date === null || date < firstDate || (last !== null && date <= last)) continue;
    last = date;
    yield date;
  }
}

/**
 * The next [limit] occurrences after [today] of a schedule being edited, respecting the end date and (for a new
 * recurrence, where nothing was created yet) the number of repetitions. An approximation: the server computes the real
 * dates after saving.
 */
export function previewOccurrences(
  rule: RepetitionRule,
  skip: number,
  weekend: WeekendHandling,
  firstDate: LocalDate,
  today: LocalDate,
  options: { repeatUntil?: LocalDate | null; maxRepetitions?: number | null; limit?: number } = {},
): LocalDate[] {
  const limit = options.limit ?? 3;
  const result: LocalDate[] = [];
  let index = 0;
  for (const date of scheduleDates(rule, skip, weekend, firstDate)) {
    if (options.repeatUntil && date > options.repeatUntil) break;
    if (options.maxRepetitions != null && index >= Math.max(0, options.maxRepetitions)) break;
    index++;
    if (date > today) {
      result.push(date);
      if (result.length >= limit) break;
    }
  }
  return result;
}

/** Date of the last of [count] occurrences from the first date, or null when the schedule never fires. */
export function lastOccurrence(rule: RepetitionRule, skip: number, weekend: WeekendHandling, firstDate: LocalDate, count: number): LocalDate | null {
  let last: LocalDate | null = null;
  let index = 0;
  if (count <= 0) return null;
  for (const date of scheduleDates(rule, skip, weekend, firstDate)) {
    last = date;
    if (++index >= count) break;
  }
  return last;
}

// ---- Server field errors ----

/** Fields of the recurrence editor that can show an error. */
export type RecurrenceField =
  | 'TITLE' | 'AMOUNT' | 'TX_DESCRIPTION' | 'SOURCE' | 'DESTINATION' | 'CATEGORY' | 'BUDGET' | 'TAGS'
  | 'FIRST_DATE' | 'REPETITION' | 'MOMENT' | 'SKIP' | 'WEEKEND' | 'END_DATE' | 'END_COUNT' | 'NOTES';

/** Maps a 422 field key of /api/v1/recurrences (e.g. "transactions.0.source_id") to an editor field. */
export function recurrenceFieldFor(key: string): RecurrenceField | null {
  const k = key.trim();
  switch (k) {
    case 'title': return 'TITLE';
    case 'first_date': return 'FIRST_DATE';
    case 'repeat_until': return 'END_DATE';
    case 'nr_of_repetitions': return 'END_COUNT';
    case 'notes': return 'NOTES';
    case 'repetitions': return 'REPETITION';
  }
  if (k.startsWith('repetitions.')) {
    const last = k.slice(k.lastIndexOf('.') + 1);
    return last === 'moment' ? 'MOMENT' : last === 'skip' ? 'SKIP' : last === 'weekend' ? 'WEEKEND' : 'REPETITION';
  }
  if (k.startsWith('transactions.')) {
    const rest = k.slice('transactions.'.length);
    const dot = rest.indexOf('.');
    const field = dot >= 0 ? rest.slice(dot + 1) : '';
    if (field === 'amount' || field.startsWith('foreign') || field.startsWith('currency')) return 'AMOUNT';
    if (field === 'description') return 'TX_DESCRIPTION';
    if (field.startsWith('source')) return 'SOURCE';
    if (field.startsWith('destination')) return 'DESTINATION';
    if (field.startsWith('category')) return 'CATEGORY';
    if (field.startsWith('budget')) return 'BUDGET';
    if (field.startsWith('tags')) return 'TAGS';
    return null;
  }
  return null;
}

// ---- "Vytvořit teď" (POST recurrences/{id}/trigger) ----
/*
 * Server rules (Android docs/PHASE4_NOTES.md topic D): only the cron advances latest_date and it never catches up a
 * missed day; the server creates something only for a weekend-adjusted occurrence d with first_date <= d,
 * latest_date < d, d <= repeat_until, an active recurrence and nothing created for d yet; the created transaction is
 * dated NOW, a cron-created one is dated d. The API exposes no "already created" flag, so the app guesses it from the
 * created transactions and from the dates it triggered itself in this session.
 */

/** Why the server will most likely create nothing for a chosen date (a warning; the user may still send it). */
export type TriggerDateIssue = 'INACTIVE' | 'BEFORE_FIRST_DATE' | 'ALREADY_PROCESSED' | 'AFTER_END' | 'NOT_SCHEDULED' | 'ALREADY_CREATED';

/** Whether an occurrence of some repetition falls on [date]; null when it cannot be computed. */
export function isScheduledOn(r: Recurrence, date: LocalDate): boolean | null {
  let unknown = r.repetitions.length === 0;
  for (const repetition of r.repetitions) {
    const rule = repetitionRule(repetition);
    if (!rule) {
      unknown = true;
      continue;
    }
    let last: LocalDate | null = null;
    for (const d of scheduleDates(rule, repetition.skip, repetition.weekend, r.firstDate)) {
      if (d > date) break;
      last = d;
    }
    if (last === date) return true;
  }
  return unknown ? null : false;
}

/**
 * Occurrences the server would still create on a trigger and that are not in the future: every weekend-adjusted
 * occurrence d of each repetition with first date <= d, latest_date < d and d <= min(today, repeat_until), ascending.
 * Null when a repetition's schedule cannot be computed.
 */
export function triggerablePastOccurrences(r: Recurrence, today: LocalDate): LocalDate[] | null {
  if (r.repetitions.length === 0) return null;
  const end = r.repeatUntil !== null && r.repeatUntil < today ? r.repeatUntil : today;
  const latest = r.latestDate;
  const result = new Set<LocalDate>();
  for (const repetition of r.repetitions) {
    const rule = repetitionRule(repetition);
    if (!rule) return null;
    for (const d of scheduleDates(rule, repetition.skip, repetition.weekend, r.firstDate)) {
      if (d > end) break;
      if (latest === null || d > latest) result.add(d);
    }
  }
  return [...result].sort();
}

/** Server-calendar days on which the recurrence's created transactions are dated (cron-made ones: the occurrence). */
export function createdTransactionDates(groups: TransactionGroup[]): Set<LocalDate> {
  return new Set(groups.flatMap((g) => g.splits.map((s) => dateOf(s.date))));
}

/**
 * The date the "Vytvořit teď" dialog starts with: the most recent occurrence up to [today] the server would still
 * create and for which no transaction is known; else the next upcoming occurrence; else [today].
 */
export function defaultTriggerDate(r: Recurrence, today: LocalDate, createdDates: Set<LocalDate>, triggered: Set<LocalDate>): LocalDate {
  const past = triggerablePastOccurrences(r, today);
  if (past === null) return today;
  for (let i = past.length - 1; i >= 0; i--) {
    if (!createdDates.has(past[i]) && !triggered.has(past[i])) return past[i];
  }
  const latest = r.latestDate;
  return upcomingOccurrences(r, today).find((d) => (latest === null || d > latest) && !createdDates.has(d) && !triggered.has(d)) ?? today;
}

/** The first reason why the server will most likely create nothing for [date], or null when it should create it. */
export function triggerDateIssue(r: Recurrence, date: LocalDate, createdDates: Set<LocalDate>, triggered: Set<LocalDate>): TriggerDateIssue | null {
  if (!r.active) return 'INACTIVE';
  if (date < r.firstDate) return 'BEFORE_FIRST_DATE';
  if (r.latestDate !== null && date <= r.latestDate) return 'ALREADY_PROCESSED';
  if (r.repeatUntil !== null && date > r.repeatUntil) return 'AFTER_END';
  if (isScheduledOn(r, date) === false) return 'NOT_SCHEDULED';
  if (triggered.has(date) || createdDates.has(date)) return 'ALREADY_CREATED';
  return null;
}
