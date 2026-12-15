import { beforeAll, describe, expect, it } from 'vitest';
import type { Currency, Recurrence, TransactionGroup, TransactionType, WeekendHandling } from '@/domain/models';
import { Big } from '@/lib/decimal';
import { setLanguageForTests } from '@/i18n/i18n';
import {
  apiMoment, buildRecurrencesData, createdTransactionDates, defaultTriggerDate, isEditableInApp, isFinished, isScheduledOn,
  lastOccurrence, occurrencesPerMonth, parseRepetitionRule, previewOccurrences, recurrenceFieldFor, recurrenceToDraft, ruleFromDate,
  triggerDateIssue, triggerablePastOccurrences, upcomingOccurrences, weekOfMonth, type RepetitionRule,
} from './recurrenceLogic';
import {
  accountTypesFor, formWithType, newRecurrenceForm, recurrenceFormToDraft, validateRecurrenceForm, type AccountChoice, type RecurrenceForm,
} from './recurrenceForm';
import { endConditionText, intervalLabel, repetitionText } from './recurrenceTexts';

beforeAll(() => setLanguageForTests('cs'));

const today = '2026-12-10';
const keep: WeekendHandling = 1;
const czk: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Česká koruna' };
const eur: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };

const monthly = (day: number): RepetitionRule => ({ type: 'monthly', dayOfMonth: day });
const weekly = (dow: number): RepetitionRule => ({ type: 'weekly', dayOfWeek: dow });
const preview = (rule: RepetitionRule, skip: number, weekend: WeekendHandling, first: string, options = {}) => previewOccurrences(rule, skip, weekend, first, today, options);

describe('schedule preview (mirrors Firefly III 6.7.15)', () => {
  it('uses the day and the last day of shorter months', () => {
    expect(preview(monthly(15), 0, keep, '2027-01-15')).toEqual(['2027-01-15', '2027-02-15', '2027-03-15']);
    expect(preview(monthly(31), 0, keep, '2027-01-10')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
  });

  it('uses the Carbon month overflow after the passed day', () => {
    expect(preview(monthly(30), 0, keep, '2027-01-31')).toEqual(['2027-03-30', '2027-04-30', '2027-05-30']);
  });

  it('counts skipped periods from the first date', () => {
    expect(preview(monthly(15), 1, keep, '2027-01-15')).toEqual(['2027-01-15', '2027-03-15', '2027-05-15']);
    expect(preview(weekly(1), 1, keep, '2027-01-13')).toEqual(['2027-01-18', '2027-02-01', '2027-02-15']);
  });

  it('starts weekly on the next matching day', () => {
    expect(preview(weekly(1), 0, keep, '2027-01-13')).toEqual(['2027-01-18', '2027-01-25', '2027-02-01']);
    expect(preview(weekly(5), 0, keep, '2027-01-08')).toEqual(['2027-01-08', '2027-01-15', '2027-01-22']);
  });

  it('drops the n-th weekday before the first date', () => {
    expect(preview({ type: 'ndom', week: 2, dayOfWeek: 4 }, 0, keep, '2027-01-01')).toEqual(['2027-01-14', '2027-02-11', '2027-03-11']);
    expect(preview({ type: 'ndom', week: 1, dayOfWeek: 1 }, 0, keep, '2027-01-20')).toEqual(['2027-02-01', '2027-03-01', '2027-04-05']);
  });

  it('moves yearly to the next year when the date has passed', () => {
    expect(preview({ type: 'yearly', monthDay: { month: 5, day: 3 } }, 0, keep, '2027-01-01')).toEqual(['2027-05-03', '2028-05-03', '2029-05-03']);
    expect(preview({ type: 'yearly', monthDay: { month: 1, day: 3 } }, 0, keep, '2027-01-10')).toEqual(['2028-01-03', '2029-01-03', '2030-01-03']);
  });

  it('moves, skips and deduplicates weekends', () => {
    expect(preview({ type: 'daily' }, 0, 4, '2027-01-08')).toEqual(['2027-01-08', '2027-01-11', '2027-01-12']);
    expect(preview({ type: 'daily' }, 0, 3, '2027-01-07')).toEqual(['2027-01-07', '2027-01-08', '2027-01-11']);
    expect(preview(monthly(16), 0, 4, '2027-01-01')).toEqual(['2027-01-18', '2027-02-16', '2027-03-16']);
    expect(preview(weekly(6), 0, 2, '2027-01-01')).toEqual([]);
  });

  it('limits the preview by the end conditions', () => {
    expect(preview(monthly(15), 0, keep, '2027-01-15', { maxRepetitions: 2 })).toEqual(['2027-01-15', '2027-02-15']);
    expect(preview(monthly(15), 0, keep, '2027-01-15', { repeatUntil: '2027-02-20' })).toEqual(['2027-01-15', '2027-02-15']);
    expect(lastOccurrence(monthly(15), 0, keep, '2027-01-15', 3)).toBe('2027-03-15');
  });

  it('starts the preview of an old schedule after today', () => {
    expect(preview({ type: 'daily' }, 0, keep, '1975-01-01')[0]).toBe('2026-12-11');
  });
});

describe('moments', () => {
  it('parses server moments', () => {
    expect(parseRepetitionRule('ndom', '2,3')).toEqual({ type: 'ndom', week: 2, dayOfWeek: 3 });
    expect(parseRepetitionRule('yearly', '2026-10-01')).toEqual({ type: 'yearly', monthDay: { month: 10, day: 1 } });
    expect(parseRepetitionRule('monthly', '24')).toEqual(monthly(24));
    expect(parseRepetitionRule('daily', '')).toEqual({ type: 'daily' });
    expect(parseRepetitionRule('weekly', '8')).toBeNull();
    expect(parseRepetitionRule('ndom', '6,1')).toBeNull();
    expect(parseRepetitionRule('yearly', '2027-02-30')).toBeNull();
  });

  it('builds API moments', () => {
    expect(apiMoment({ type: 'daily' }, 2027)).toBe('');
    expect(apiMoment(weekly(1), 2027)).toBe('1');
    expect(apiMoment(monthly(31), 2027)).toBe('31');
    expect(apiMoment({ type: 'ndom', week: 2, dayOfWeek: 4 }, 2027)).toBe('2,4');
    expect(apiMoment({ type: 'yearly', monthDay: { month: 5, day: 3 } }, 2027)).toBe('2027-05-03');
    // 29 February needs a leap year to be a valid date for the server.
    expect(apiMoment({ type: 'yearly', monthDay: { month: 2, day: 29 } }, 2027)).toBe('2028-02-29');
  });

  it('derives moments from a date', () => {
    expect(ruleFromDate('ndom', '2027-01-14')).toEqual({ type: 'ndom', week: 2, dayOfWeek: 4 });
    expect(ruleFromDate('monthly', '2027-01-14')).toEqual(monthly(14));
    expect(weekOfMonth('2027-01-29')).toBe(5);
  });

  it('normalises occurrences per month', () => {
    const per = (rule: RepetitionRule, skip: number, weekend: WeekendHandling = keep) => occurrencesPerMonth(rule, skip, weekend).toFixed(4);
    expect(per(weekly(1), 0)).toBe('4.3333');
    expect(per(monthly(1), 1)).toBe('0.5000');
    expect(per({ type: 'yearly', monthDay: { month: 1, day: 1 } }, 0)).toBe('0.0833');
    expect(per({ type: 'daily' }, 0)).toBe('30.4167');
    expect(per({ type: 'daily' }, 0, 2)).toBe('21.7262');
    expect(per(weekly(7), 0, 2)).toBe('0.0000');
  });
});

function recurrence(
  id: string,
  title: string,
  type: TransactionType,
  amount: string,
  occurrences: string[],
  options: { active?: boolean; moment?: string; firstDate?: string; repeatUntil?: string | null; nrOfRepetitions?: number | null; currency?: Currency } = {},
): Recurrence {
  return {
    id,
    type,
    title,
    description: '',
    firstDate: options.firstDate ?? '2025-01-01',
    latestDate: null,
    repeatUntil: options.repeatUntil ?? null,
    nrOfRepetitions: options.nrOfRepetitions ?? null,
    applyRules: true,
    active: options.active ?? true,
    notes: null,
    repetitions: [{ id: `r${id}`, type: 'monthly', moment: options.moment ?? '15', skip: 0, weekend: keep, description: null, occurrences }],
    transactions: [
      {
        id: `t${id}`, amount: new Big(amount), currency: options.currency ?? czk, foreignAmount: null, foreignCurrencyCode: null, description: title,
        sourceId: '1', sourceName: 'Běžný účet', destinationId: '2', destinationName: 'Pronajímatel', categoryId: null, categoryName: null,
        budgetId: null, budgetName: null, subscriptionId: null, subscriptionName: null, piggyBankId: null, tags: [],
      },
    ],
  };
}

describe('list model', () => {
  it('hides inactive and dates before the first date', () => {
    const moved = recurrence('1', 'Nájem', 'WITHDRAWAL', '100', ['2026-12-15', '2027-01-15', '2027-02-15'], { firstDate: '2027-01-01' });
    expect(upcomingOccurrences(moved, today)).toEqual(['2027-01-15', '2027-02-15']);
    expect(upcomingOccurrences({ ...moved, active: false }, today)).toEqual([]);
  });

  it('detects finished recurrences', () => {
    expect(isFinished(recurrence('1', 'A', 'WITHDRAWAL', '1', [], { repeatUntil: '2026-12-01' }), today)).toBe(true);
    expect(isFinished(recurrence('2', 'B', 'WITHDRAWAL', '1', [], { nrOfRepetitions: 3 }), today)).toBe(true);
    expect(isFinished(recurrence('3', 'C', 'WITHDRAWAL', '1', []), today)).toBe(false);
    expect(isFinished(recurrence('4', 'D', 'WITHDRAWAL', '1', ['2027-01-15'], { nrOfRepetitions: 3 }), today)).toBe(false);
  });

  it('sorts the list and sums the monthly totals', () => {
    const data = buildRecurrencesData(
      [
        recurrence('1', 'Nájem', 'WITHDRAWAL', '14500', ['2026-12-15']),
        recurrence('2', 'Výplata', 'DEPOSIT', '42000', ['2026-12-11']),
        recurrence('3', 'Spoření', 'TRANSFER', '5000', ['2027-01-07']),
        recurrence('4', 'Archiv', 'WITHDRAWAL', '999', ['2026-12-12'], { active: false }),
        recurrence('5', 'Předplatné', 'WITHDRAWAL', '10', ['2026-12-20'], { currency: eur }),
      ],
      today,
      czk,
    );
    expect(data.active.map((i) => i.recurrence.id)).toEqual(['2', '1', '5', '3']);
    expect(data.inactive.map((i) => i.recurrence.id)).toEqual(['4']);
    expect(data.inactive[0].nextDate).toBeNull();
    expect(data.totals[0].currency.code).toBe('CZK');
    expect(data.totals[0].expenses.eq(14500)).toBe(true);
    expect(data.totals[0].income.eq(42000)).toBe(true);
    expect(data.totals[1].currency.code).toBe('EUR');
    expect(data.totals[1].expenses.eq(10)).toBe(true);
  });

  it('edits only simple recurrences', () => {
    const simple = recurrence('1', 'Nájem', 'WITHDRAWAL', '100', ['2027-01-15']);
    expect(isEditableInApp(simple)).toBe(true);
    const draft = recurrenceToDraft(simple, false)!;
    expect(draft.active).toBe(false);
    expect(draft.transactionId).toBe('t1');
    expect(draft.description).toBeNull();
    expect(draft.repetitionMoment).toBe('15');
    const split = { ...simple, transactions: [...simple.transactions, ...simple.transactions] };
    expect(isEditableInApp(split)).toBe(false);
    expect(recurrenceToDraft(split)).toBeNull();
  });

  it('maps server field keys', () => {
    expect(recurrenceFieldFor('transactions.0.source_id')).toBe('SOURCE');
    expect(recurrenceFieldFor('transactions.0.destination_id')).toBe('DESTINATION');
    expect(recurrenceFieldFor('repetitions.0.moment')).toBe('MOMENT');
    expect(recurrenceFieldFor('transactions.0.tags.1')).toBe('TAGS');
    expect(recurrenceFieldFor('transactions.0.foreign_amount')).toBe('AMOUNT');
    expect(recurrenceFieldFor('nr_of_repetitions')).toBe('END_COUNT');
    expect(recurrenceFieldFor('repeat_until')).toBe('END_DATE');
    expect(recurrenceFieldFor('transactions')).toBeNull();
    expect(recurrenceFieldFor('description')).toBeNull();
  });
});

describe('editor form', () => {
  const checking: AccountChoice = { id: '1', name: 'Běžný účet', kind: 'ASSET', currency: czk, liabilityType: null };
  const landlord: AccountChoice = { id: '7', name: 'Pronajímatel', kind: 'EXPENSE', currency: null, liabilityType: null };
  const validForm = (): RecurrenceForm =>
    newRecurrenceForm('2027-01-15', {
      title: ' Nájem ',
      amount: '14 500,50',
      transactionDescription: 'Nájem',
      source: checking,
      destination: landlord,
      budget: { id: '4', name: 'Domácnost' },
      endMode: 'COUNT',
      repetitionCount: '12',
    });
  const validate = (form: RecurrenceForm, isNew: boolean, accountsChanged: boolean) =>
    validateRecurrenceForm(form, { isNew, today, amountDecimals: 2, accountsChanged });

  it('builds the draft of a new recurrence', () => {
    const form = validForm();
    expect(validate(form, true, true)).toEqual({});
    const draft = recurrenceFormToDraft(form, null, 2)!;
    expect(draft.amount.toFixed(2)).toBe('14500.50');
    expect(draft.title).toBe('Nájem');
    expect(draft.repetitionType).toBe('monthly');
    expect(draft.repetitionMoment).toBe('15');
    expect(draft.nrOfRepetitions).toBe(12);
    expect(draft.repeatUntil).toBeNull();
    expect(draft.currencyCode).toBe('CZK');
    expect(draft.budgetId).toBe('4');
    expect(draft.notes).toBeNull();
    expect(draft.transactionId).toBeNull();
  });

  it('keeps stored values and clears notes on update', () => {
    const original = { transactionId: '18', description: '', subscriptionId: '5', currencyCode: 'CZK', sourceId: '1', destinationId: '7' };
    const draft = recurrenceFormToDraft({ ...validForm(), notes: '', endMode: 'FOREVER' }, original, 2)!;
    expect(draft.transactionId).toBe('18');
    expect(draft.subscriptionId).toBe('5');
    expect(draft.description).toBeNull();
    expect(draft.notes).toBe('');
    expect(draft.repeatUntil).toBeNull();
    expect(draft.nrOfRepetitions).toBeNull();
  });

  it('validates the form', () => {
    const bad = { ...validForm(), firstDate: today, amount: '0', endMode: 'UNTIL_DATE' as const, repeatUntil: '2026-01-01' };
    expect(Object.keys(validate(bad, true, true)).sort()).toEqual(['AMOUNT', 'END_DATE', 'FIRST_DATE']);
    // An edited recurrence may keep a first date in the past.
    expect('FIRST_DATE' in validate({ ...validForm(), firstDate: '2020-01-01' }, false, false)).toBe(false);
  });

  it('rejects transfers between incompatible accounts', () => {
    const transfer = { ...validForm(), type: 'TRANSFER' as const, budget: null, destination: { id: '9', name: 'Eurový účet', kind: 'ASSET' as const, currency: eur, liabilityType: null } };
    expect('DESTINATION' in validate(transfer, true, true)).toBe(true);
    expect(validate(transfer, false, false)).toEqual({});
    const toLiability = { ...transfer, destination: { id: '10', name: 'Hypotéka', kind: 'LIABILITY' as const, currency: czk, liabilityType: 'mortgage' } };
    expect('DESTINATION' in validate(toLiability, true, true)).toBe(true);
  });

  it('moves the own account when the type changes', () => {
    const deposit = formWithType(validForm(), 'DEPOSIT');
    expect(deposit.destination?.id).toBe('1');
    expect(deposit.source).toBeNull();
    expect(deposit.budget).toBeNull();
    const transfer = formWithType(deposit, 'TRANSFER');
    expect(transfer.source?.id).toBe('1');
    expect(transfer.destination).toBeNull();
  });

  it('offers account types by direction', () => {
    expect(accountTypesFor('WITHDRAWAL', 'DESTINATION', checking)).toEqual(['Expense account', 'Cash account']);
    expect(accountTypesFor('DEPOSIT', 'SOURCE', null)).toEqual(['Revenue account', 'Cash account']);
    expect(accountTypesFor('TRANSFER', 'DESTINATION', checking)).toEqual(['Asset account']);
    expect(accountTypesFor('TRANSFER', 'DESTINATION', { id: '3', name: 'Půjčka', kind: 'LIABILITY', currency: czk, liabilityType: 'loan' })).toEqual(['Loan', 'Debt', 'Mortgage']);
  });
});

describe('texts', () => {
  it('describes schedules in Czech', () => {
    expect(repetitionText(monthly(15), 0)).toBe('Každý měsíc 15.');
    expect(repetitionText(monthly(15), 1)).toBe('Každé 2 měsíce 15.');
    expect(repetitionText({ type: 'ndom', week: 2, dayOfWeek: 4 }, 0)).toBe('Každý 2. čtvrtek v měsíci');
    expect(repetitionText(null, 0, 'server text')).toBe('server text');
    expect(intervalLabel('monthly', 0)).toBe('Každý měsíc');
    expect(endConditionText(null, 12)).toContain('12');
  });
});

/** "Vytvořit teď" (Android RecurrenceTriggerLogicTest). */
describe('trigger date', () => {
  function rec(options: { moment?: string; type?: 'monthly' | 'weekly'; latest?: string | null; occurrences?: string[]; weekend?: WeekendHandling; skip?: number; active?: boolean; firstDate?: string; repeatUntil?: string | null } = {}): Recurrence {
    const base = recurrence('12', 'Časopis', 'WITHDRAWAL', '750', [], { firstDate: options.firstDate ?? '2026-10-01', repeatUntil: options.repeatUntil ?? null, active: options.active ?? true });
    return {
      ...base,
      description: null,
      latestDate: options.latest === undefined ? '2026-11-05' : options.latest,
      repetitions: [
        {
          id: '1',
          type: options.type ?? 'monthly',
          moment: options.moment ?? '5',
          skip: options.skip ?? 0,
          weekend: options.weekend ?? keep,
          description: null,
          occurrences: options.occurrences ?? ['2027-01-05', '2027-02-05'],
        },
      ],
    };
  }
  const none = new Set<string>();
  const group = (id: string, date: string): TransactionGroup => ({
    id,
    title: null,
    splits: [
      {
        journalId: `j${id}`, type: 'WITHDRAWAL', date, amount: new Big(750), currency: czk, foreignAmount: null, foreignCurrency: null,
        description: 'Předplatné', sourceId: '1', sourceName: 'Běžný účet', sourceType: 'Asset account', destinationId: '2',
        destinationName: 'Vydavatel', destinationType: 'Expense account', categoryId: null, categoryName: null, budgetId: null,
        budgetName: null, subscriptionId: null, subscriptionName: null, tags: [], notes: null, reconciled: false, hasAttachments: false, order: 0,
      },
    ],
  });

  it('defaults to the most recent missed occurrence', () => {
    expect(defaultTriggerDate(rec(), today, none, none)).toBe('2026-12-05');
    expect(defaultTriggerDate(rec({ latest: null }), today, none, none)).toBe('2026-12-05');
    expect(defaultTriggerDate(rec({ moment: '10' }), today, none, none)).toBe(today);
  });

  it('skips occurrences with a known transaction', () => {
    const missed = rec({ latest: '2026-10-05' });
    const created = createdTransactionDates([group('1', '2026-12-05T00:00:00+01:00')]);
    expect([...created]).toEqual(['2026-12-05']);
    expect(defaultTriggerDate(missed, today, created, none)).toBe('2026-11-05');
    expect(defaultTriggerDate(missed, today, created, new Set(['2026-11-05']))).toBe('2027-01-05');
  });

  it('falls back to the next occurrence, then to today', () => {
    const upToDate = rec({ latest: '2026-12-05' });
    expect(defaultTriggerDate(upToDate, today, none, none)).toBe('2027-01-05');
    expect(defaultTriggerDate(rec({ latest: '2026-12-05', occurrences: [] }), today, none, none)).toBe(today);
    expect(defaultTriggerDate(rec({ moment: 'x' }), today, none, none)).toBe(today);
  });

  it('honours weekend handling, skip and the end date', () => {
    expect(defaultTriggerDate(rec({ moment: '6', weekend: 3 }), today, none, none)).toBe('2026-12-04');
    expect(defaultTriggerDate(rec({ moment: '6', weekend: 2, latest: null }), today, none, none)).toBe('2026-11-06');
    expect(defaultTriggerDate(rec({ skip: 1, latest: null }), today, none, none)).toBe('2026-12-05');
    expect(defaultTriggerDate(rec({ latest: null, repeatUntil: '2026-11-30' }), today, none, none)).toBe('2026-11-05');
  });

  it('explains why the server would create nothing', () => {
    const r = rec();
    expect(triggerDateIssue(r, '2026-12-05', none, none)).toBeNull();
    expect(triggerDateIssue(r, '2027-01-05', none, none)).toBeNull();
    expect(triggerDateIssue(r, '2026-12-04', none, none)).toBe('NOT_SCHEDULED');
    expect(triggerDateIssue(r, '2026-11-05', none, none)).toBe('ALREADY_PROCESSED');
    expect(triggerDateIssue(r, '2026-09-05', none, none)).toBe('BEFORE_FIRST_DATE');
    expect(triggerDateIssue({ ...r, repeatUntil: '2026-12-31' }, '2027-01-05', none, none)).toBe('AFTER_END');
    expect(triggerDateIssue(r, '2026-12-05', none, new Set(['2026-12-05']))).toBe('ALREADY_CREATED');
    expect(triggerDateIssue(rec({ active: false }), '2026-12-05', none, none)).toBe('INACTIVE');
    expect(triggerDateIssue(rec({ moment: 'x' }), '2026-12-04', none, none)).toBeNull();
  });

  it('follows the server calendar', () => {
    const w = rec({ type: 'weekly', moment: '1', skip: 1, latest: null, firstDate: '2026-11-30' });
    expect(isScheduledOn(w, '2026-11-30')).toBe(true);
    expect(isScheduledOn(w, '2026-12-07')).toBe(false);
    expect(isScheduledOn(w, '2026-12-14')).toBe(true);
    expect(triggerablePastOccurrences(w, today)).toEqual(['2026-11-30']);
    expect(isScheduledOn(rec({ moment: 'x' }), '2026-12-05')).toBeNull();
  });
});
