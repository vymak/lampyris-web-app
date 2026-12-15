/*
 * Recurring transactions of the demo (Android: DemoRecurrences.kt and DemoRecurrenceTrigger.kt): schedule maths (like
 * Firefly III's occurrences list), descriptions of repetitions in the UI language, CRUD with the server's validation
 * and "Create now" (triggerRecurrence). The demo creates transactions from recurrences only when the user asks for it,
 * never on a schedule; the seeded ones are linked to matching sample transactions so their history is not empty.
 */
import {
  type DateTime, type LocalDate, addDays, addMonths, dateOf, dayOfWeek, isValidLocalDate, lengthOfMonth, localDate,
  parts,
} from '@/lib/dates';
import { FireflyError } from '@/domain/errors';
import { isCzech, t } from '@/i18n/i18n';
import type {
  AccountType, Page, Recurrence, RecurrenceDraft, RepetitionType, TransactionDraft, TransactionGroup, TransactionType,
  WeekendHandling,
} from '@/domain/models';
import { type DemoLedger, Errors, KIND, validation } from './ledger';
import { DemoCurrencies, type DemoRecurrence, type DemoRepetition, clean, money } from './models';

const MAX_STEPS = 100_000;

const eqIgnoreCase = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function toInt(value: string): number | null {
  return /^[+-]?\d+$/.test(value) ? Number(value) : null;
}

const clampInt = (value: number | null, lo: number, hi: number, fallback: number) =>
  value == null ? fallback : Math.min(hi, Math.max(lo, value));

function parseNdom(moment: string): [number, number] | null {
  const items = moment.split(',').map((x) => toInt(x.trim()));
  if (items.length !== 2 || items[0] == null || items[1] == null) return null;
  const [week, day] = items as [number, number];
  if (week < 1 || week > 5 || day < 1 || day > 7) return null;
  return [week, day];
}

/** Month and day of a yearly moment ("YYYY-MM-DD"). */
function parseYearly(moment: string): [number, number] | null {
  const text = moment.trim();
  if (!isValidLocalDate(text)) return null;
  const { month, day } = parts(text);
  return [month, day];
}

/** The month-day in [year]; 29 February becomes 28 February in other years (MonthDay.atYear). */
function monthDayAt(year: number, [month, day]: [number, number]): LocalDate {
  return localDate(year, month, Math.min(day, lengthOfMonth(year, month)));
}

/** The [week]-th ISO [day] of the month, or null when the month has no such day (e.g. a fifth Monday). */
function nthWeekday(year: number, month: number, week: number, day: number): LocalDate | null {
  const first = localDate(year, month, 1);
  const offset = (day - dayOfWeek(first) + 7) % 7;
  const dayOfMonth = 1 + offset + (week - 1) * 7;
  return dayOfMonth <= lengthOfMonth(year, month) ? localDate(year, month, dayOfMonth) : null;
}

/** Schedules of repetitions. */
export const DemoSchedule = {
  /** Whether [moment] is valid for [type]: daily "", weekly 1..7, monthly 1..31, ndom "W,D", yearly a date. */
  isValidMoment(type: RepetitionType, moment: string): boolean {
    const c = moment.trim();
    switch (type) {
      case 'daily':
        return c === '';
      case 'weekly': {
        const n = toInt(c);
        return n != null && n >= 1 && n <= 7;
      }
      case 'monthly': {
        const n = toInt(c);
        return n != null && n >= 1 && n <= 31;
      }
      case 'ndom':
        return parseNdom(c) != null;
      case 'yearly':
        return parseYearly(c) != null;
    }
  },

  /**
   * Raw occurrences (before weekend handling), ascending, from the first one on or after [firstDate]; every
   * (skip + 1)-th period counted from that first one.
   */
  *rawOccurrences(type: RepetitionType, moment: string, skip: number, firstDate: LocalDate): Generator<LocalDate> {
    const step = Math.max(1, skip + 1);
    switch (type) {
      case 'daily': {
        let date = firstDate;
        for (let i = 0; i < MAX_STEPS; i++) {
          yield date;
          date = addDays(date, step);
        }
        return;
      }
      case 'weekly': {
        const day = clampInt(toInt(moment.trim()), 1, 7, 1);
        let date = addDays(firstDate, (day - dayOfWeek(firstDate) + 7) % 7);
        for (let i = 0; i < MAX_STEPS; i++) {
          yield date;
          date = addDays(date, 7 * step);
        }
        return;
      }
      case 'monthly': {
        const dayOfMonth = clampInt(toInt(moment.trim()), 1, 31, 1);
        const inMonth = (month: LocalDate) => {
          const { year, month: m } = parts(month);
          return localDate(year, m, Math.min(dayOfMonth, lengthOfMonth(year, m)));
        };
        let month = localDate(parts(firstDate).year, parts(firstDate).month, 1);
        if (inMonth(month) < firstDate) month = addMonths(month, 1);
        for (let i = 0; i < MAX_STEPS; i++) {
          yield inMonth(month);
          month = addMonths(month, step);
        }
        return;
      }
      case 'ndom': {
        const ndom = parseNdom(moment.trim());
        if (!ndom) return;
        const [week, day] = ndom;
        let month = localDate(parts(firstDate).year, parts(firstDate).month, 1);
        const firstInMonth = nthWeekday(parts(month).year, parts(month).month, week, day);
        if (firstInMonth == null || firstInMonth < firstDate) month = addMonths(month, 1);
        for (let i = 0; i < MAX_STEPS; i++) {
          const date = nthWeekday(parts(month).year, parts(month).month, week, day);
          if (date) yield date;
          month = addMonths(month, step);
        }
        return;
      }
      case 'yearly': {
        const monthDay = parseYearly(moment);
        if (!monthDay) return;
        let year = parts(firstDate).year;
        if (monthDayAt(year, monthDay) < firstDate) year++;
        for (let i = 0; i < MAX_STEPS / 100; i++) {
          yield monthDayAt(year, monthDay);
          year += step;
        }
        return;
      }
    }
  },

  /** [date] after weekend handling, or null when the occurrence is skipped. */
  adjustForWeekend(date: LocalDate, weekend: WeekendHandling): LocalDate | null {
    const dow = dayOfWeek(date);
    if (dow < 6) return date;
    switch (weekend) {
      case 2:
        return null;
      case 3:
        return addDays(date, 5 - dow); // previous Friday
      case 4:
        return addDays(date, 8 - dow); // next Monday
      default:
        return date;
    }
  },

  /**
   * Up to [count] future occurrences (strictly after [today]) after weekend handling, without duplicates, not after
   * [repeatUntil] and at most [remaining] of them.
   */
  nextOccurrences(repetition: DemoRepetition, firstDate: LocalDate, today: LocalDate, repeatUntil: LocalDate | null, remaining: number): LocalDate[] {
    const count = Math.min(repetition.type === 'daily' ? 9 : 5, remaining);
    if (count <= 0) return [];
    const result: LocalDate[] = [];
    for (const raw of this.rawOccurrences(repetition.type, repetition.moment, repetition.skip, firstDate)) {
      const date = this.adjustForWeekend(raw, repetition.weekend);
      if (date == null) continue;
      if (repeatUntil != null && date > repeatUntil) break;
      if (!(date > today) || result[result.length - 1] === date) continue;
      result.push(date);
      if (result.length >= count) break;
    }
    return result;
  },

  /** Occurrences (after weekend handling) in [firstDate]..[until], used to link the seeded transactions. */
  occurrencesUntil(repetition: DemoRepetition, firstDate: LocalDate, until: LocalDate): LocalDate[] {
    const result: LocalDate[] = [];
    const limit = addDays(until, 3);
    for (const raw of this.rawOccurrences(repetition.type, repetition.moment, repetition.skip, firstDate)) {
      if (raw > limit) break;
      const date = this.adjustForWeekend(raw, repetition.weekend);
      if (date == null) continue;
      if (date <= until && result[result.length - 1] !== date) result.push(date);
    }
    return result;
  },

  /** Description like the server's in the UI language ("Každý měsíc, 15. den", "Every month on day 15"). */
  describe(repetition: DemoRepetition): string {
    return isCzech() ? describeCzech(repetition) : describeEnglish(repetition);
  },
};

const ENGLISH_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const ENGLISH_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December',
];
const CZECH_DAY_AT = ['v pondělí', 'v úterý', 've středu', 've čtvrtek', 'v pátek', 'v sobotu', 'v neděli'];
const CZECH_DAY = ['pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota', 'neděle'];
const CZECH_MONTH_GENITIVE = [
  'ledna', 'února', 'března', 'dubna', 'května', 'června', 'července', 'srpna', 'září', 'října', 'listopadu', 'prosince',
];

function englishOrdinal(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
  if (n % 10 === 1) return `${n}st`;
  if (n % 10 === 2) return `${n}nd`;
  if (n % 10 === 3) return `${n}rd`;
  return `${n}th`;
}

function describeEnglish(repetition: DemoRepetition): string {
  const every = repetition.skip + 1;
  const moment = repetition.moment.trim();
  const prefix = (unit: string) => (every === 1 ? `Every ${unit}` : `Every ${every} ${unit}s`);
  switch (repetition.type) {
    case 'daily':
      return prefix('day');
    case 'weekly':
      return `${prefix('week')} on ${ENGLISH_DAYS[clampInt(toInt(moment), 1, 7, 1) - 1]}`;
    case 'monthly':
      return `${prefix('month')} on day ${toInt(moment) ?? 1}`;
    case 'ndom': {
      const ndom = parseNdom(moment);
      if (!ndom) return prefix('month');
      return `${prefix('month')} on the ${englishOrdinal(ndom[0])} ${ENGLISH_DAYS[ndom[1] - 1]}`;
    }
    case 'yearly': {
      const md = parseYearly(moment);
      if (!md) return prefix('year');
      return `${prefix('year')} on ${md[1]} ${ENGLISH_MONTHS[md[0] - 1]}`;
    }
  }
}

function describeCzech(repetition: DemoRepetition): string {
  const every = repetition.skip + 1;
  const moment = repetition.moment.trim();
  switch (repetition.type) {
    case 'daily':
      return every === 1 ? 'Každý den' : `Každý ${every}. den`;
    case 'weekly': {
      const day = CZECH_DAY_AT[clampInt(toInt(moment), 1, 7, 1) - 1];
      return every === 1 ? `Každý týden ${day}` : `Každý ${every}. týden ${day}`;
    }
    case 'monthly': {
      const prefix = every === 1 ? 'Každý měsíc' : `Každý ${every}. měsíc`;
      return `${prefix}, ${toInt(moment) ?? 1}. den`;
    }
    case 'ndom': {
      const prefix = every === 1 ? 'Každý měsíc' : `Každý ${every}. měsíc`;
      const ndom = parseNdom(moment);
      if (!ndom) return prefix;
      return `${prefix}, ${ndom[0]}. ${CZECH_DAY[ndom[1] - 1]}`;
    }
    case 'yearly': {
      const prefix = every === 1 ? 'Každý rok' : `Každý ${every}. rok`;
      const md = parseYearly(moment);
      if (!md) return prefix;
      return `${prefix} ${md[1]}. ${CZECH_MONTH_GENITIVE[md[0] - 1]}`;
    }
  }
}

// =================================================================================================================
// Read model

export function requireRecurrence(l: DemoLedger, id: string): DemoRecurrence {
  const recurrence = l.recurrences.find((r) => r.id === id);
  if (!recurrence) throw FireflyError.notFound(t('demo_recurrence_not_found', id));
  return recurrence;
}

export function recurrenceToDomain(l: DemoLedger, recurrence: DemoRecurrence, today: LocalDate, generatedCount: number): Recurrence {
  const remaining = recurrence.nrOfRepetitions != null ? recurrence.nrOfRepetitions - generatedCount : Number.MAX_SAFE_INTEGER;
  return {
    id: recurrence.id,
    type: recurrence.type,
    title: recurrence.title,
    description: recurrence.description,
    firstDate: recurrence.firstDate,
    latestDate: recurrence.latestDate,
    repeatUntil: recurrence.repeatUntil,
    nrOfRepetitions: recurrence.nrOfRepetitions,
    applyRules: recurrence.applyRules,
    active: recurrence.active,
    notes: recurrence.notes,
    repetitions: recurrence.repetitions.map((repetition) => ({
      id: repetition.id,
      type: repetition.type,
      moment: repetition.moment,
      skip: repetition.skip,
      weekend: repetition.weekend,
      description: DemoSchedule.describe(repetition),
      // Like the server: not filtered by "active"; the UI hides them for inactive recurrences.
      occurrences: DemoSchedule.nextOccurrences(repetition, recurrence.firstDate, today, recurrence.repeatUntil, remaining),
    })),
    transactions: recurrence.transactions.map((x) => ({
      id: x.id,
      amount: x.amount,
      currency: x.currency,
      foreignAmount: x.foreignAmount,
      foreignCurrencyCode: x.foreignCurrency?.code ?? null,
      description: x.description,
      sourceId: x.sourceId,
      sourceName: l.findAccount(x.sourceId)?.name ?? null,
      destinationId: x.destinationId,
      destinationName: l.findAccount(x.destinationId)?.name ?? null,
      categoryId: x.categoryId,
      categoryName: l.findCategory(x.categoryId)?.name ?? null,
      budgetId: x.budgetId,
      budgetName: l.findBudget(x.budgetId)?.name ?? null,
      subscriptionId: x.subscriptionId,
      subscriptionName: l.findSubscription(x.subscriptionId)?.name ?? null,
      piggyBankId: x.piggyBankId,
      tags: [...x.tags],
    })),
  };
}

function generatedCounts(l: DemoLedger): Map<string, number> {
  const counts = new Map<string, number>();
  for (const recurrenceId of l.recurrenceOfGroup.values()) counts.set(recurrenceId, (counts.get(recurrenceId) ?? 0) + 1);
  return counts;
}

export function recurrence(l: DemoLedger, id: string, today: LocalDate): Recurrence {
  return recurrenceToDomain(l, requireRecurrence(l, id), today, generatedCounts(l).get(id) ?? 0);
}

/** All recurrences sorted by next occurrence (none last), then title. */
export function recurrenceList(l: DemoLedger, today: LocalDate): Recurrence[] {
  const counts = generatedCounts(l);
  const next = (r: Recurrence) => r.repetitions.flatMap((x) => x.occurrences).sort()[0] ?? null;
  return l.recurrences
    .map((r) => recurrenceToDomain(l, r, today, counts.get(r.id) ?? 0))
    .map((r) => ({ r, next: next(r) }))
    .sort((a, b) => {
      if (a.next !== b.next) {
        if (a.next == null) return 1;
        if (b.next == null) return -1;
        return a.next < b.next ? -1 : 1;
      }
      return l.collator.compare(a.r.title, b.r.title);
    })
    .map((x) => x.r);
}

export function recurrenceTransactions(l: DemoLedger, id: string, page: number): Page<TransactionGroup> {
  requireRecurrence(l, id);
  return l.paginate(l.index.newestFirst.filter((g) => l.recurrenceOfGroup.get(g.id) === id), page);
}

// =================================================================================================================
// Writes

const ACCOUNT_TYPES: AccountType[] = ['ASSET', 'EXPENSE', 'REVENUE', 'LIABILITY', 'CASH', 'INITIAL_BALANCE', 'RECONCILIATION', 'OTHER'];

/** Account types allowed as source -> destination, per transaction type (config source_dests). */
function allowedPair(type: TransactionType, source: AccountType, destination: AccountType): boolean {
  switch (type) {
    case 'WITHDRAWAL':
      if (source === 'ASSET') return destination === 'EXPENSE' || destination === 'LIABILITY' || destination === 'CASH';
      if (source === 'LIABILITY') return destination === 'EXPENSE' || destination === 'CASH';
      return false;
    case 'DEPOSIT':
      if (source === 'REVENUE' || source === 'CASH') return destination === 'ASSET' || destination === 'LIABILITY';
      if (source === 'LIABILITY') return destination === 'ASSET';
      return false;
    case 'TRANSFER':
      return (source === 'ASSET' && destination === 'ASSET') || (source === 'LIABILITY' && destination === 'LIABILITY');
    default:
      return false;
  }
}

const allowedSource = (type: TransactionType, source: AccountType) => ACCOUNT_TYPES.some((d) => allowedPair(type, source, d));

/** Validates [draft] like POST /api/v1/recurrences ([type] is the stored type when updating). */
function checkRecurrence(l: DemoLedger, draft: RecurrenceDraft, type: TransactionType, existing: DemoRecurrence | null): DemoRecurrence {
  const errors = new Errors();
  if (type !== 'WITHDRAWAL' && type !== 'DEPOSIT' && type !== 'TRANSFER') errors.add('type', t('demo_recurrence_type_unsupported'));
  const title = draft.title.trim();
  if (title === '') errors.add('title', t('demo_title_missing'));
  else if (title.length > 255) errors.add('title', t('demo_name_too_long', 255));
  else if (l.recurrences.some((r) => r.id !== existing?.id && eqIgnoreCase(r.title, title))) errors.add('title', t('demo_name_taken'));
  // The description cannot be cleared on the server: blank keeps the stored one.
  const description = clean(draft.description) ?? existing?.description ?? null;
  if (description != null && description.length > 32768) errors.add('description', t('demo_description_too_long', 32768));
  const repeatUntil = draft.repeatUntil ?? null;
  const count = draft.nrOfRepetitions ?? null;
  if (repeatUntil != null && count != null) {
    const message = t('demo_recurrence_end_both');
    errors.add('repeat_until', message);
    errors.add('nr_of_repetitions', message);
  }
  if (count != null && (count < 1 || count > 255)) errors.add('nr_of_repetitions', t('demo_recurrence_count_range'));
  if (repeatUntil != null && repeatUntil < draft.firstDate) errors.add('repeat_until', t('demo_recurrence_until_before_first'));
  if (!DemoSchedule.isValidMoment(draft.repetitionType, draft.repetitionMoment)) {
    errors.add('repetitions.0.moment', t('demo_recurrence_moment_invalid'));
  }
  const skip = draft.repetitionSkip ?? 0;
  if (skip < 0 || skip > 31) errors.add('repetitions.0.skip', t('demo_skip_range'));

  const transactionDescription = draft.transactionDescription.trim();
  if (transactionDescription === '') errors.add('transactions.0.description', t('demo_recurrence_transaction_description_missing'));
  else if (transactionDescription.length > 255) errors.add('transactions.0.description', t('demo_description_too_long', 255));
  const amount = money(draft.amount);
  if (amount.lte(0)) errors.add('transactions.0.amount', t('demo_amount_not_positive'));
  const source = l.findAccount(draft.sourceId.trim());
  const destination = l.findAccount(draft.destinationId.trim());
  if (source == null) errors.add('transactions.0.source_id', t('demo_source_missing'));
  else if (!allowedSource(type, source.type)) errors.add('transactions.0.source_id', t('demo_account_not_source', source.name));
  if (destination == null) errors.add('transactions.0.destination_id', t('demo_destination_missing'));
  else if (source != null && source.id === destination.id) errors.add('transactions.0.destination_id', t('demo_accounts_must_differ'));
  else if (source != null && allowedSource(type, source.type) && !allowedPair(type, source.type, destination.type)) {
    errors.add('transactions.0.destination_id', t('demo_account_not_destination', destination.name));
  }
  const own = type === 'DEPOSIT' ? destination : source;
  const code = clean(draft.currencyCode);
  const currency = code == null ? (own?.currency ?? l.primary) : DemoCurrencies.byCode(code);
  if (currency == null) errors.add('transactions.0.currency_code', t('demo_currency_unknown'));
  const isOwn = (a: typeof source) => a != null && (a.type === 'ASSET' || a.type === 'LIABILITY');
  if (isOwn(source) && isOwn(destination) && source!.currency.code !== destination!.currency.code) {
    errors.add('transactions.0.foreign_amount', t('demo_recurrence_transfer_currencies'));
  }
  const categoryId = clean(draft.categoryId);
  if (categoryId != null && !l.findCategory(categoryId)) errors.add('transactions.0.category_id', t('demo_category_unknown'));
  const budgetId = clean(draft.budgetId);
  if (budgetId != null && !l.findBudget(budgetId)) errors.add('transactions.0.budget_id', t('demo_budget_unknown'));
  errors.throwIfAny();

  const previousRepetition = existing?.repetitions.length === 1 ? existing.repetitions[0] : null;
  const previousTransaction = existing?.transactions.length === 1 ? existing.transactions[0] : null;
  const subscriptionId = clean(draft.subscriptionId);
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of draft.tags ?? []) {
    const tag = raw.trim();
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    tags.push(tag);
  }
  return {
    id: existing?.id ?? '',
    type,
    title,
    description,
    firstDate: draft.firstDate,
    latestDate: existing?.latestDate ?? null,
    repeatUntil,
    nrOfRepetitions: count,
    applyRules: draft.applyRules ?? true,
    active: draft.active ?? true,
    notes: clean(draft.notes),
    repetitions: [
      {
        id: previousRepetition?.id ?? l.nextId(KIND.REPETITION),
        type: draft.repetitionType,
        moment: draft.repetitionMoment.trim(),
        skip,
        weekend: draft.weekend ?? 1,
      },
    ],
    transactions: [
      {
        id: previousTransaction?.id ?? l.nextId(KIND.RECURRENCE_TRANSACTION),
        amount,
        currency: currency ?? l.primary,
        foreignAmount: previousTransaction?.foreignAmount ?? null,
        foreignCurrency: previousTransaction?.foreignCurrency ?? null,
        description: transactionDescription,
        sourceId: source!.id,
        destinationId: destination!.id,
        categoryId,
        budgetId,
        // The server silently ignores an unknown subscription.
        subscriptionId: subscriptionId != null && l.findSubscription(subscriptionId) ? subscriptionId : null,
        piggyBankId: previousTransaction?.piggyBankId ?? null,
        tags,
      },
    ],
  };
}


export function createRecurrence(l: DemoLedger, draft: RecurrenceDraft, today: LocalDate): Recurrence {
  const r = { ...checkRecurrence(l, draft, draft.type, null), id: l.nextId(KIND.RECURRENCE) };
  l.recurrences.push(r);
  l.invalidate();
  return recurrenceToDomain(l, r, today, 0);
}

/** Only for recurrences with exactly one repetition and one transaction; the type never changes (like PUT). */
export function updateRecurrence(l: DemoLedger, id: string, draft: RecurrenceDraft, today: LocalDate): Recurrence {
  const existing = requireRecurrence(l, id);
  if (existing.repetitions.length !== 1 || existing.transactions.length !== 1) {
    throw validation('repetitions', t('demo_recurrence_complex'));
  }
  const updated = checkRecurrence(l, draft, existing.type, existing);
  l.recurrences[l.recurrences.findIndex((r) => r.id === id)] = updated;
  l.invalidate();
  return recurrenceToDomain(l, updated, today, generatedCounts(l).get(id) ?? 0);
}

export function setRecurrenceActive(l: DemoLedger, id: string, active: boolean, today: LocalDate): Recurrence {
  const updated = { ...requireRecurrence(l, id), active };
  l.recurrences[l.recurrences.findIndex((r) => r.id === id)] = updated;
  l.invalidate();
  return recurrenceToDomain(l, updated, today, generatedCounts(l).get(id) ?? 0);
}

/** Transactions it already created stay. */
export function deleteRecurrence(l: DemoLedger, id: string): void {
  requireRecurrence(l, id);
  l.recurrences = l.recurrences.filter((r) => r.id !== id);
  for (const [groupId, recurrenceId] of [...l.recurrenceOfGroup]) if (recurrenceId === id) l.recurrenceOfGroup.delete(groupId);
  l.invalidate();
}

// =================================================================================================================
// "Create now" with the server's rules of Firefly III v6.7.15: the transaction of the occurrence on a date is created
// only when the recurrence is active, its repetition count is not reached, the date is not after repeat_until, not
// before the first date, strictly after latest_date, it is a (weekend-adjusted) occurrence of a repetition and nothing
// was created for it yet. Otherwise nothing happens (the server answers 200 with an empty list). Like the server, the
// transaction is dated now, latest_date is left as it was, and the occurrence it was created for is remembered per
// group, so a second trigger of the same date creates nothing. No rules run on it and a piggy bank is not changed.

/** The server's `date` rule is `after:1970-01-02|before:2038-01-17`. */
const TRIGGER_MIN_DATE = '1970-01-03';
const TRIGGER_MAX_DATE = '2038-01-16';

/** True when triggering recurrence [id] for [date] would create a transaction. Throws for an unknown id or bad date. */
export function canTriggerRecurrence(l: DemoLedger, id: string, date: LocalDate): boolean {
  if (!isValidLocalDate(date) || date < TRIGGER_MIN_DATE || date > TRIGGER_MAX_DATE) {
    throw validation('date', t('demo_trigger_date_range'));
  }
  const r = requireRecurrence(l, id);
  if (!r.active) return false;
  const generated = l.groups.filter((g) => l.recurrenceOfGroup.get(g.id) === id);
  if (r.nrOfRepetitions != null && r.nrOfRepetitions > 0 && generated.length >= r.nrOfRepetitions) return false;
  if (r.repeatUntil != null && r.repeatUntil < date) return false;
  const latest = r.latestDate;
  const start = latest != null && latest >= r.firstDate ? latest : r.firstDate;
  if (start > date || latest === date) return false;
  const isOccurrence = r.repetitions.some((rep) => DemoSchedule.occurrencesUntil(rep, r.firstDate, date).includes(date));
  if (!isOccurrence) return false;
  // A seeded (cron-like) group counts for the day it is dated.
  return !generated.some((g) => (l.triggeredOccurrences.get(g.id) ?? dateOf(g.splits[0].date)) === date);
}

/**
 * Creates the transaction of recurrence [id]'s occurrence on [date], dated [now], when canTriggerRecurrence allows it;
 * returns the created group, or an empty list. One split per recurrence transaction; the group title is the
 * recurrence title only for split recurrences (like the server).
 */
export function triggerRecurrence(l: DemoLedger, id: string, date: LocalDate, now: DateTime): TransactionGroup[] {
  if (!canTriggerRecurrence(l, id, date)) return [];
  const r = requireRecurrence(l, id);
  const notes = t('demo_recurrence_created_notes', r.title, r.id);
  const draft: TransactionDraft = {
    type: r.type,
    groupTitle: r.transactions.length > 1 ? r.title : null,
    splits: r.transactions.map((x) => ({
      date: now,
      amount: x.amount,
      description: x.description,
      sourceId: x.sourceId,
      destinationId: x.destinationId,
      categoryName: l.findCategory(x.categoryId)?.name ?? null,
      budgetId: x.budgetId,
      tags: x.tags,
      notes,
      foreignAmount: x.foreignAmount,
      foreignCurrencyCode: x.foreignCurrency?.code ?? null,
      subscriptionId: x.subscriptionId,
    })),
  };
  const group = l.createGroup(draft);
  l.recurrenceOfGroup.set(group.id, id);
  l.triggeredOccurrences.set(group.id, date);
  l.invalidate();
  return [group];
}

