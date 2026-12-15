/*
 * Form model, validation and draft building of the recurrence editor (Android: ui/recurrences/RecurrenceEditorModels.kt).
 */
import type { Account, AccountSuggestion, AccountType, Currency, Recurrence, RecurrenceDraft, RepetitionType, TransactionType, WeekendHandling } from '@/domain/models';
import { evaluateAmount, isAmountExpression } from '@/format/amountExpression';
import { formatAmountPlain } from '@/format/money';
import { addYears, dayOfWeek, parts, type LocalDate } from '@/lib/dates';
import {
  MAX_REPETITIONS, MAX_SKIP, MAX_TEXT_LENGTH, apiMoment, repetitionRule, weekOfMonth, type MonthDay, type RecurrenceField, type RepetitionRule,
} from './recurrenceLogic';
import { CASH_ACCOUNT_NAME } from './recurrenceTexts';

/** How the recurrence ends: never, on a date, or after a number of created transactions. */
export type RecurrenceEndMode = 'FOREVER' | 'UNTIL_DATE' | 'COUNT';
export const END_MODES: RecurrenceEndMode[] = ['FOREVER', 'UNTIL_DATE', 'COUNT'];

/** Kind of an account as far as the editor cares (source/destination rules of Firefly III). */
export type AccountKind = 'ASSET' | 'LIABILITY' | 'EXPENSE' | 'REVENUE' | 'CASH' | 'OTHER';

export const API_ASSET_ACCOUNT = 'Asset account';
export const API_EXPENSE_ACCOUNT = 'Expense account';
export const API_REVENUE_ACCOUNT = 'Revenue account';
export const API_CASH_ACCOUNT = 'Cash account';
export const API_LIABILITY_TYPES = ['Loan', 'Debt', 'Mortgage'];
export const API_OWN_ACCOUNT_TYPES = [API_ASSET_ACCOUNT, ...API_LIABILITY_TYPES];

export function accountKindOfApiType(apiType: string | null | undefined): AccountKind {
  switch (apiType?.trim().toLowerCase()) {
    case 'asset account':
    case 'default account':
      return 'ASSET';
    case 'loan':
    case 'debt':
    case 'mortgage':
    case 'credit card':
      return 'LIABILITY';
    case 'expense account':
    case 'beneficiary account':
      return 'EXPENSE';
    case 'revenue account':
      return 'REVENUE';
    case 'cash account':
      return 'CASH';
    default:
      return 'OTHER';
  }
}

export function kindOfAccountType(type: AccountType): AccountKind {
  switch (type) {
    case 'ASSET':
    case 'LIABILITY':
    case 'EXPENSE':
    case 'REVENUE':
    case 'CASH':
      return type;
    default:
      return 'OTHER';
  }
}

export const accountTypeOfKind = (kind: AccountKind): AccountType => kind;

/** An existing account picked in the editor (recurrences need account ids; names are ignored by the server). */
export interface AccountChoice {
  id: string;
  name: string;
  kind: AccountKind;
  currency: Currency | null;
  /** loan, debt or mortgage for liabilities (icon only). */
  liabilityType: string | null;
}

/** An existing category or budget picked in the editor. */
export interface NamedChoice {
  id: string;
  name: string;
}

export const accountToChoice = (a: Account): AccountChoice => ({ id: a.id, name: a.name, kind: kindOfAccountType(a.type), currency: a.currency, liabilityType: a.liabilityType });

export function suggestionToChoice(s: AccountSuggestion): AccountChoice {
  const kind = accountKindOfApiType(s.type);
  return { id: s.id, name: s.name, kind, currency: s.currency, liabilityType: kind === 'LIABILITY' ? s.type.trim().toLowerCase() : null };
}

/** The account named without an id lookup (when loading it failed). */
export function fallbackChoice(id: string, name: string | null): AccountChoice {
  return { id, name: name ?? id, kind: name?.trim() === CASH_ACCOUNT_NAME ? 'CASH' : 'OTHER', currency: null, liabilityType: null };
}

/** Balance part of the server's "Name (balance)" text, or null. */
export function balanceLabel(s: AccountSuggestion): string | null {
  const full = s.nameWithBalance?.trim();
  if (!full) return null;
  const prefix = `${s.name} (`;
  if (!full.startsWith(prefix) || !full.endsWith(')')) return null;
  return full.slice(prefix.length, full.length - 1).trim() || null;
}

export interface RecurrenceForm {
  type: TransactionType;
  title: string;
  amount: string;
  transactionDescription: string;
  /** The transaction description copies the title until the user edits it. */
  descriptionFollowsTitle: boolean;
  source: AccountChoice | null;
  destination: AccountChoice | null;
  category: NamedChoice | null;
  budget: NamedChoice | null;
  tags: string[];
  tagInput: string;
  firstDate: LocalDate;
  repetitionType: RepetitionType;
  weekday: number;
  dayOfMonth: number;
  nthWeek: number;
  nthWeekday: number;
  yearlyDate: MonthDay;
  /** The moments follow the first date until the user picks one. */
  momentFollowsFirstDate: boolean;
  skip: number;
  weekend: WeekendHandling;
  endMode: RecurrenceEndMode;
  repeatUntil: LocalDate | null;
  repetitionCount: string;
  applyRules: boolean;
  active: boolean;
  notes: string;
}

export function newRecurrenceForm(firstDate: LocalDate, overrides: Partial<RecurrenceForm> = {}): RecurrenceForm {
  return withMomentsFrom(
    {
      type: 'WITHDRAWAL',
      title: '',
      amount: '',
      transactionDescription: '',
      descriptionFollowsTitle: true,
      source: null,
      destination: null,
      category: null,
      budget: null,
      tags: [],
      tagInput: '',
      firstDate,
      repetitionType: 'monthly',
      weekday: 1,
      dayOfMonth: 1,
      nthWeek: 1,
      nthWeekday: 1,
      yearlyDate: { month: 1, day: 1 },
      momentFollowsFirstDate: true,
      skip: 0,
      weekend: 1,
      endMode: 'FOREVER',
      repeatUntil: null,
      repetitionCount: '',
      applyRules: true,
      active: true,
      notes: '',
    },
    firstDate,
    overrides,
  );
}

function withMomentsFrom(form: RecurrenceForm, date: LocalDate, overrides: Partial<RecurrenceForm> = {}): RecurrenceForm {
  const p = parts(date);
  return {
    ...form,
    weekday: dayOfWeek(date),
    dayOfMonth: p.day,
    nthWeek: weekOfMonth(date),
    nthWeekday: dayOfWeek(date),
    yearlyDate: { month: p.month, day: p.day },
    ...overrides,
  };
}

/** The moment fields follow [date]. */
export const formWithMomentsFrom = (form: RecurrenceForm, date: LocalDate) => withMomentsFrom(form, date);

/** The schedule of the selected repetition type. */
export function formRule(form: RecurrenceForm): RepetitionRule {
  switch (form.repetitionType) {
    case 'daily':
      return { type: 'daily' };
    case 'weekly':
      return { type: 'weekly', dayOfWeek: form.weekday };
    case 'monthly':
      return { type: 'monthly', dayOfMonth: form.dayOfMonth };
    case 'ndom':
      return { type: 'ndom', week: form.nthWeek, dayOfWeek: form.nthWeekday };
    case 'yearly':
      return { type: 'yearly', monthDay: form.yearlyDate };
  }
}

/** The user's own account: source of a withdrawal or transfer, destination of a deposit. */
export const ownAccount = (form: RecurrenceForm) => (form.type === 'DEPOSIT' ? form.destination : form.source);

/** The parsed repetition count (1..255) or null. */
export function parsedCount(form: RecurrenceForm): number | null {
  const s = form.repetitionCount.trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= MAX_REPETITIONS ? n : null;
}

/** Comparable form without the helper flags (for detecting unsaved changes). */
export function normalizedForm(form: RecurrenceForm): string {
  return JSON.stringify({ ...form, descriptionFollowsTitle: false, momentFollowsFirstDate: false });
}

/** Sets the moment fields from a parsed server rule. */
export function formWithRule(form: RecurrenceForm, rule: RepetitionRule): RecurrenceForm {
  switch (rule.type) {
    case 'daily':
      return { ...form, repetitionType: 'daily' };
    case 'weekly':
      return { ...form, repetitionType: 'weekly', weekday: rule.dayOfWeek };
    case 'monthly':
      return { ...form, repetitionType: 'monthly', dayOfMonth: rule.dayOfMonth };
    case 'ndom':
      return { ...form, repetitionType: 'ndom', nthWeek: rule.week, nthWeekday: rule.dayOfWeek };
    case 'yearly':
      return { ...form, repetitionType: 'yearly', yearlyDate: rule.monthDay };
  }
}

/**
 * Switches the type of a NEW recurrence: the own asset/liability account moves to the new own side, the counterparty
 * is cleared (it does not fit the new direction), the budget is kept only for withdrawals.
 */
export function formWithType(form: RecurrenceForm, newType: TransactionType): RecurrenceForm {
  if (newType === form.type) return form;
  const own = ownAccount(form);
  const keep = own && (own.kind === 'ASSET' || own.kind === 'LIABILITY') ? own : null;
  return {
    ...form,
    type: newType,
    source: newType === 'DEPOSIT' ? null : keep,
    destination: newType === 'DEPOSIT' ? keep : null,
    budget: newType === 'WITHDRAWAL' ? form.budget : null,
  };
}

/** Which field a picker fills. */
export type PickerTarget = 'SOURCE' | 'DESTINATION' | 'CATEGORY' | 'BUDGET';

/**
 * Account types offered for a field (Firefly III source/destination rules): withdrawal asset/liability -> expense (or
 * cash); deposit revenue (or cash) -> asset/liability; transfer asset -> asset or liability -> liability.
 */
export function accountTypesFor(type: TransactionType, target: PickerTarget, source: AccountChoice | null): string[] {
  if (target === 'SOURCE') return type === 'DEPOSIT' ? [API_REVENUE_ACCOUNT, API_CASH_ACCOUNT] : API_OWN_ACCOUNT_TYPES;
  if (target === 'DESTINATION') {
    if (type === 'WITHDRAWAL') return [API_EXPENSE_ACCOUNT, API_CASH_ACCOUNT];
    if (type === 'DEPOSIT') return API_OWN_ACCOUNT_TYPES;
    if (source?.kind === 'ASSET') return [API_ASSET_ACCOUNT];
    if (source?.kind === 'LIABILITY') return API_LIABILITY_TYPES;
    return API_OWN_ACCOUNT_TYPES;
  }
  return [];
}

/** Whether a transfer from [source] to [destination] is allowed (asset -> asset or liability -> liability). */
export function isTransferCompatible(source: AccountChoice, destination: AccountChoice): boolean {
  const known = (k: AccountKind) => k === 'ASSET' || k === 'LIABILITY';
  if (!known(source.kind) || !known(destination.kind)) return true;
  return source.kind === destination.kind;
}

/** A local validation problem (text key); [eager] ones show before the first save attempt. */
export interface LocalError {
  key: string;
  eager: boolean;
}

/**
 * Local validation. [isNew]: a new recurrence must start in the future. [accountsChanged]: a transfer between
 * accounts in different currencies needs a foreign amount, which this editor does not support, so it is rejected when
 * the accounts are new or were changed.
 */
export function validateRecurrenceForm(
  form: RecurrenceForm,
  options: { isNew: boolean; today: LocalDate; amountDecimals: number; accountsChanged: boolean },
): Partial<Record<RecurrenceField, LocalError>> {
  const errors: Partial<Record<RecurrenceField, LocalError>> = {};
  if (!form.title.trim()) errors.TITLE = { key: 'recur_error_title_required', eager: false };
  else if (form.title.trim().length > MAX_TEXT_LENGTH) errors.TITLE = { key: 'recur_error_too_long', eager: true };

  const parsed = evaluateAmount(form.amount, Math.max(options.amountDecimals, 2));
  if (!form.amount.trim()) errors.AMOUNT = { key: 'recur_error_amount_required', eager: false };
  else if (parsed === null) errors.AMOUNT = { key: 'recur_error_amount_invalid', eager: !isAmountExpression(form.amount) };
  else if (parsed.lte(0)) errors.AMOUNT = { key: 'recur_error_amount_positive', eager: !isAmountExpression(form.amount) };

  if (!form.transactionDescription.trim()) errors.TX_DESCRIPTION = { key: 'recur_error_description_required', eager: false };
  else if (form.transactionDescription.trim().length > MAX_TEXT_LENGTH) errors.TX_DESCRIPTION = { key: 'recur_error_too_long', eager: true };

  const src = form.source;
  const dst = form.destination;
  if (!src) errors.SOURCE = { key: 'recur_error_account_required', eager: false };
  if (!dst) errors.DESTINATION = { key: 'recur_error_account_required', eager: false };
  else if (src && src.id === dst.id) errors.DESTINATION = { key: 'recur_error_same_account', eager: true };
  else if (src && form.type === 'TRANSFER' && !isTransferCompatible(src, dst)) errors.DESTINATION = { key: 'recur_error_transfer_mismatch', eager: true };
  else if (src && form.type === 'TRANSFER' && options.accountsChanged && src.currency && dst.currency && src.currency.code !== dst.currency.code) {
    errors.DESTINATION = { key: 'recur_error_currency_mismatch', eager: true };
  }

  if (options.isNew && !(form.firstDate > options.today)) errors.FIRST_DATE = { key: 'recur_error_first_date_future', eager: true };

  if (form.endMode === 'UNTIL_DATE') {
    if (!form.repeatUntil) errors.END_DATE = { key: 'recur_error_until_required', eager: false };
    else if (form.repeatUntil < form.firstDate) errors.END_DATE = { key: 'recur_error_until_before_first', eager: true };
  } else if (form.endMode === 'COUNT' && parsedCount(form) === null) {
    errors.END_COUNT = { key: 'recur_error_count_invalid', eager: form.repetitionCount.trim() !== '' };
  }
  return errors;
}

/** Values of the edited recurrence that the form does not show but the update must keep. */
export interface RecurrenceOriginal {
  transactionId: string | null;
  /** The recurrence's own description; sent only when not blank (the server rejects an empty one). */
  description: string | null;
  subscriptionId: string | null;
  currencyCode: string | null;
  sourceId: string | null;
  destinationId: string | null;
}

/**
 * Builds the draft of a valid form (validate first): one repetition and one transaction. The currency is the own
 * account's when it was picked anew, else the stored one. For an update, cleared notes are sent as "" so the server
 * deletes them, and null category/budget remove those links.
 */
export function recurrenceFormToDraft(form: RecurrenceForm, original: RecurrenceOriginal | null, amountDecimals: number): RecurrenceDraft | null {
  const src = form.source;
  const dst = form.destination;
  if (!src || !dst) return null;
  const amount = evaluateAmount(form.amount, Math.max(amountDecimals, 2));
  if (amount === null) return null;
  const ownId = form.type === 'DEPOSIT' ? dst.id : src.id;
  const originalOwnId = form.type === 'DEPOSIT' ? original?.destinationId : original?.sourceId;
  const own = ownAccount(form);
  const currencyCode = original && ownId === originalOwnId ? (original.currencyCode ?? own?.currency?.code ?? null) : (own?.currency?.code ?? null);
  const notes = form.notes.trim();
  const count = parsedCount(form);
  return {
    type: form.type,
    title: form.title.trim(),
    description: original?.description?.trim() ? original.description : null,
    firstDate: form.firstDate,
    repeatUntil: form.endMode === 'UNTIL_DATE' ? form.repeatUntil : null,
    nrOfRepetitions: form.endMode === 'COUNT' ? count : null,
    applyRules: form.applyRules,
    active: form.active,
    notes: original === null ? notes || null : notes,
    repetitionType: form.repetitionType,
    repetitionMoment: apiMoment(formRule(form), parts(form.firstDate).year),
    repetitionSkip: Math.min(Math.max(form.skip, 0), MAX_SKIP),
    weekend: form.weekend,
    transactionId: original?.transactionId ?? null,
    amount,
    currencyCode,
    transactionDescription: form.transactionDescription.trim(),
    sourceId: src.id,
    destinationId: dst.id,
    categoryId: form.category?.id ?? null,
    budgetId: form.type === 'WITHDRAWAL' ? (form.budget?.id ?? null) : null,
    subscriptionId: original?.subscriptionId ?? null,
    tags: form.tags,
  };
}

/** The form of a stored, editable recurrence with its resolved accounts. */
export function recurrenceToForm(r: Recurrence, source: AccountChoice | null, destination: AccountChoice | null): RecurrenceForm {
  const repetition = r.repetitions[0];
  const tx = r.transactions[0];
  const decimals = tx.currency?.decimals ?? 2;
  const count = r.nrOfRepetitions !== null && r.nrOfRepetitions > 0 ? r.nrOfRepetitions : null;
  const base = newRecurrenceForm(r.firstDate, {
    type: r.type,
    title: r.title,
    amount: formatAmountPlain(tx.amount, decimals),
    transactionDescription: tx.description,
    descriptionFollowsTitle: false,
    source,
    destination,
    category: tx.categoryId ? { id: tx.categoryId, name: tx.categoryName ?? tx.categoryId } : null,
    budget: r.type === 'WITHDRAWAL' && tx.budgetId ? { id: tx.budgetId, name: tx.budgetName ?? tx.budgetId } : null,
    tags: tx.tags.filter((x) => x.trim()),
    repetitionType: repetition.type,
    momentFollowsFirstDate: false,
    skip: Math.min(Math.max(repetition.skip, 0), MAX_SKIP),
    weekend: repetition.weekend,
    endMode: r.repeatUntil ? 'UNTIL_DATE' : count !== null ? 'COUNT' : 'FOREVER',
    repeatUntil: r.repeatUntil,
    repetitionCount: count !== null ? String(count) : '',
    applyRules: r.applyRules,
    active: r.active,
    notes: r.notes ?? '',
  });
  const rule = repetitionRule(repetition);
  return rule ? formWithRule(base, rule) : base;
}

/** The end date a newly chosen "until" mode starts with. */
export const defaultRepeatUntil = (form: RecurrenceForm) => form.repeatUntil ?? addYears(form.firstDate, 1);
