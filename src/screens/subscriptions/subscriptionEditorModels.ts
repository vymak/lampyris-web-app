/*
 * State, validation and pure helpers of the subscription editor (Android: SubscriptionEditorModels.kt). Server
 * rules: docs/API_MANAGEMENT_NOTES.md of the Android app, section 5 (subscriptions) and the rules chapter.
 */
import type { Currency, RepeatFrequency, RuleDraft, Subscription, SubscriptionDraft } from '@/domain/models';
import { Big, scaleOf } from '@/lib/decimal';
import { type LocalDate, isValidLocalDate } from '@/lib/dates';
import { evaluateAmount } from '@/format/amountExpression';
import { formatAmountPlain } from '@/format/money';
import { t, tp } from '@/i18n/i18n';

/** Fields of the form, also the targets of server validation errors. */
export type SubscriptionField =
  | 'name' | 'amountMin' | 'amountMax' | 'currency' | 'date' | 'frequency' | 'skip' | 'endDate' | 'extensionDate' | 'notes' | 'group' | 'ruleText';

/** A problem with one field: a local check or the server's own message. */
export type SubscriptionFieldError =
  | { kind: 'local'; key: string; args?: unknown[] }
  | { kind: 'plural'; key: string; count: number }
  | { kind: 'server'; message: string };

export function fieldErrorText(error: SubscriptionFieldError | null | undefined): string | null {
  if (!error) return null;
  switch (error.kind) {
    case 'local':
      return t(error.key, ...(error.args ?? []));
    case 'plural':
      return tp(error.key, error.count);
    case 'server':
      return error.message;
  }
}

/** Everything the user can type or pick. Amounts are the raw texts of the fields. */
export interface SubscriptionForm {
  name: string;
  /** "Pevná částka": the maximum follows the minimum and only one field is shown. */
  fixedAmount: boolean;
  amountMin: string;
  amountMax: string;
  currencyCode: string | null;
  /** First expected payment ("" while the date field is empty). */
  date: LocalDate;
  /** Null when the stored frequency cannot be sent back through the API (e.g. "daily"): the user must pick one. */
  frequency: RepeatFrequency | null;
  /** "Každé N": the API's skip + 1, in 1..MAX_EVERY. */
  every: number;
  endDate: LocalDate | null;
  extensionDate: LocalDate | null;
  active: boolean;
  notes: string;
  group: string;
  /** New subscriptions only: also create a rule that links matching transactions. */
  createRule: boolean;
  ruleText: string;
  /** The user typed the rule text; until then it follows the name. */
  ruleTextEdited: boolean;
}

export function defaultForm(date: LocalDate, currencyCode: string | null = null): SubscriptionForm {
  return {
    name: '',
    fixedAmount: true,
    amountMin: '',
    amountMax: '',
    currencyCode,
    date,
    frequency: 'monthly',
    every: 1,
    endDate: null,
    extensionDate: null,
    active: true,
    notes: '',
    group: '',
    createRule: true,
    ruleText: '',
    ruleTextEdited: false,
  };
}

/** The maximum as sent: the minimum for a fixed amount. */
export const effectiveAmountMax = (form: SubscriptionForm) => (form.fixedAmount ? form.amountMin : form.amountMax);

export const sameForm = (a: SubscriptionForm, b: SubscriptionForm) => JSON.stringify(a) === JSON.stringify(b);

export const MAX_EVERY = 32; // skip 0..31
export const MAX_NAME_LENGTH = 255;
export const MAX_NOTES_LENGTH = 32_768;
export const MAX_RULE_VALUE_LENGTH = 255;
export const MAX_RULE_TITLE_LENGTH = 100;
export const MAX_RULE_GROUP_TITLE_LENGTH = 100;

/** Dates the API accepts: strictly after 1970-01-02 and strictly before 2038-01-17. */
export const MIN_API_DATE: LocalDate = '1970-01-03';
export const MAX_API_DATE: LocalDate = '2038-01-16';

/** Amounts must be below this (IsValidPositiveAmount). */
const MAX_AMOUNT = new Big('10019092020');

/** Frequencies in the order of the chips. */
export const EDITABLE_FREQUENCIES: RepeatFrequency[] = ['weekly', 'monthly', 'quarterly', 'half-year', 'yearly'];

/** The frequency the API accepts back for a stored value, or null ("daily", unknown). */
export function repeatFrequencyFromApi(value: string | null | undefined): RepeatFrequency | null {
  switch (value?.trim().toLowerCase()) {
    case 'weekly':
      return 'weekly';
    case 'monthly':
      return 'monthly';
    case 'quarterly':
      return 'quarterly';
    case 'half-year':
    case 'half_year':
    case 'halfyear':
      return 'half-year';
    case 'yearly':
      return 'yearly';
    default:
      return null;
  }
}

/** A local problem; eager ones are shown while typing, the others only after a save attempt. */
export interface SubscriptionProblem {
  error: SubscriptionFieldError;
  eager: boolean;
}

export type AmountCheck = { kind: 'empty' } | { kind: 'invalid'; error: SubscriptionFieldError } | { kind: 'valid'; amount: Big };

const local = (key: string, ...args: unknown[]): SubscriptionFieldError => ({ kind: 'local', key, args });

/** Parses one amount field (a plain number or a calculation of the shared amount field). */
export function checkAmount(text: string, decimals: number): AmountCheck {
  if (!text.trim()) return { kind: 'empty' };
  const places = Math.min(12, Math.max(0, decimals));
  const amount = evaluateAmount(text, places);
  if (amount === null) return { kind: 'invalid', error: local('subs_editor_error_amount_invalid') };
  if (!amount.gt(0)) return { kind: 'invalid', error: local('subs_editor_error_amount_positive') };
  if (scaleOf(amount) > places) {
    return { kind: 'invalid', error: places === 0 ? local('subs_editor_error_amount_whole') : { kind: 'plural', key: 'subs_editor_error_amount_decimals', count: places } };
  }
  if (amount.gte(MAX_AMOUNT)) return { kind: 'invalid', error: local('subs_editor_error_amount_too_large') };
  return { kind: 'valid', amount };
}

const dateInApiRange = (date: LocalDate) => isValidLocalDate(date) && date >= MIN_API_DATE && date <= MAX_API_DATE;

/**
 * Local checks of [form]. [decimals] are the decimals of the chosen currency; [isNew] enables the rule checks.
 * Mirrors the server: name 1..255, amounts > 0 with min <= max, end and extension dates strictly after the first
 * date, skip 0..31, rule trigger values non-empty, <= 255 characters and without double quotes.
 */
export function validateSubscription(form: SubscriptionForm, decimals: number, isNew: boolean): Map<SubscriptionField, SubscriptionProblem> {
  const problems = new Map<SubscriptionField, SubscriptionProblem>();
  const add = (field: SubscriptionField, key: string, eager: boolean, ...args: unknown[]) => {
    if (!problems.has(field)) problems.set(field, { error: local(key, ...args), eager });
  };

  const name = form.name.trim();
  if (!name) add('name', 'subs_editor_error_name_required', false);
  else if ([...name].length > MAX_NAME_LENGTH) add('name', 'subs_editor_error_name_too_long', true, MAX_NAME_LENGTH);

  const min = checkAmount(form.amountMin, decimals);
  const max = checkAmount(effectiveAmountMax(form), decimals);
  if (min.kind === 'empty') add('amountMin', 'subs_editor_error_amount_required', false);
  else if (min.kind === 'invalid') problems.set('amountMin', { error: min.error, eager: true });
  if (!form.fixedAmount) {
    if (max.kind === 'empty') add('amountMax', 'subs_editor_error_amount_required', false);
    else if (max.kind === 'invalid') problems.set('amountMax', { error: max.error, eager: true });
    else if (min.kind === 'valid' && min.amount.gt(max.amount)) add('amountMax', 'subs_editor_error_amount_range', true);
  }

  if (!form.currencyCode?.trim()) add('currency', 'subs_editor_error_currency', false);
  if (!dateInApiRange(form.date)) add('date', 'subs_editor_error_date_range', true);
  if (form.frequency === null) add('frequency', 'subs_editor_error_frequency', false);
  if (form.every < 1 || form.every > MAX_EVERY) add('skip', 'subs_editor_error_every', true, MAX_EVERY);

  if (form.endDate !== null) {
    if (!(form.endDate > form.date)) add('endDate', 'subs_editor_error_end_after_start', true);
    else if (!dateInApiRange(form.endDate)) add('endDate', 'subs_editor_error_date_range', true);
  }
  if (form.extensionDate !== null) {
    if (!(form.extensionDate > form.date)) add('extensionDate', 'subs_editor_error_extension_after_start', true);
    else if (!dateInApiRange(form.extensionDate)) add('extensionDate', 'subs_editor_error_date_range', true);
  }
  if (form.notes.length > MAX_NOTES_LENGTH) add('notes', 'subs_editor_error_notes_too_long', true);

  if (isNew && form.createRule) {
    const text = form.ruleText.trim();
    if (!text) add('ruleText', 'subs_editor_error_rule_text_required', false);
    else if (text.includes('"')) add('ruleText', 'subs_editor_error_rule_text_quotes', true);
    else if ([...text].length > MAX_RULE_VALUE_LENGTH) add('ruleText', 'subs_editor_error_rule_text_too_long', true, MAX_RULE_VALUE_LENGTH);
  }
  return problems;
}

/** Errors to show: eager problems always, the others after a save attempt; server errors win. */
export function visibleErrors(
  problems: Map<SubscriptionField, SubscriptionProblem>,
  serverErrors: Partial<Record<SubscriptionField, SubscriptionFieldError>>,
  showAll: boolean,
): Partial<Record<SubscriptionField, SubscriptionFieldError>> {
  const result: Partial<Record<SubscriptionField, SubscriptionFieldError>> = {};
  problems.forEach((problem, field) => {
    if (showAll || problem.eager) result[field] = problem.error;
  });
  return { ...result, ...serverErrors };
}

/**
 * Builds the draft for the API. [initial] is the loaded form when editing (null for a new subscription); the group is
 * only sent when it changed ("" removes it). Call only after validateSubscription returned no problems.
 */
export function formToDraft(form: SubscriptionForm, decimals: number, initial: SubscriptionForm | null): SubscriptionDraft {
  const min = checkAmount(form.amountMin, decimals);
  const max = checkAmount(effectiveAmountMax(form), decimals);
  if (min.kind !== 'valid' || max.kind !== 'valid' || form.frequency === null) throw new Error('Invalid subscription form');
  const group = form.group.trim();
  const notes = form.notes.trim();
  return {
    name: form.name.trim(),
    amountMin: min.amount,
    amountMax: max.amount,
    date: form.date,
    repeatFrequency: form.frequency,
    skip: Math.min(MAX_EVERY - 1, Math.max(0, form.every - 1)),
    endDate: form.endDate,
    extensionDate: form.extensionDate,
    active: form.active,
    currencyCode: form.currencyCode,
    notes: initial === null ? notes || null : notes,
    groupTitle: initial === null ? group || null : group === initial.group.trim() ? null : group,
  };
}

/** The form of a stored subscription. */
export function draftToForm(draft: SubscriptionDraft, currencyCode: string | null, decimals: number, frequencyKnown: boolean): SubscriptionForm {
  return {
    name: draft.name,
    fixedAmount: draft.amountMin.eq(draft.amountMax),
    amountMin: formatAmountPlain(draft.amountMin, decimals),
    amountMax: formatAmountPlain(draft.amountMax, decimals),
    currencyCode,
    date: draft.date,
    frequency: frequencyKnown ? draft.repeatFrequency : null,
    every: Math.min(MAX_EVERY, Math.max(1, (draft.skip ?? 0) + 1)),
    endDate: draft.endDate ?? null,
    extensionDate: draft.extensionDate ?? null,
    active: draft.active ?? true,
    notes: draft.notes ?? '',
    group: draft.groupTitle ?? '',
    createRule: false,
    ruleText: '',
    ruleTextEdited: false,
  };
}

/** Maps a server field key ("amount_min", "repeat_freq", ...) to a field; null when it has no field of its own. */
export function subscriptionFieldForServerKey(key: string, fixedAmount: boolean): SubscriptionField | null {
  const base = key.split('.')[0];
  switch (base) {
    case 'name':
      return 'name';
    case 'amount_min':
      return 'amountMin';
    case 'amount_max':
      return fixedAmount ? 'amountMin' : 'amountMax';
    case 'currency_id':
    case 'currency_code':
      return 'currency';
    case 'date':
      return 'date';
    case 'repeat_freq':
      return 'frequency';
    case 'skip':
      return 'skip';
    case 'end_date':
      return 'endDate';
    case 'extension_date':
      return 'extensionDate';
    case 'notes':
      return 'notes';
    case 'object_group_title':
    case 'object_group_id':
      return 'group';
    default:
      return null;
  }
}

// ---- Matching rule ----

/**
 * Amount window of the matching rule: the minimum minus 1 % rounded down and the maximum plus 1 % rounded up, both to
 * 2 decimals (the rule engine compares absolute amounts).
 */
export function ruleAmountBounds(min: Big, max: Big): [Big, Big] {
  let lower = min.times('0.99').round(2, Big.roundDown);
  if (lower.lt(0)) lower = new Big(0);
  const upper = max.times('1.01').round(2, Big.roundUp);
  return [lower, upper];
}

/**
 * [base] cut to [maxLength], made unique against [existing] (compared trimmed and ignoring case, as a MariaDB
 * collation would) by appending " (2)", " (3)", ...
 */
export function uniqueTitle(base: string, existing: Iterable<string>, maxLength: number): string {
  const taken = new Set([...existing].map((e) => e.trim().toLowerCase()));
  const trimmed = base.trim().slice(0, maxLength).trim();
  if (!taken.has(trimmed.toLowerCase())) return trimmed;
  for (let n = 2; n <= 999; n++) {
    const suffix = ` (${n})`;
    const candidate = trimmed.slice(0, Math.max(1, maxLength - suffix.length)).trim() + suffix;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return trimmed;
}

/** What the matching rule is built from (captured when the subscription was created). */
export interface MatchingRuleRequest {
  subscriptionName: string;
  descriptionText: string;
  amountMin: Big;
  amountMax: Big;
}

/**
 * The rule that links new transactions to the subscription: runs when a transaction is stored, all triggers must
 * match (description contains the text, amount inside the ±1 % window), action link_to_bill = subscription name.
 */
export function buildMatchingRule(request: MatchingRuleRequest, groupId: string, title: string, description: string): RuleDraft {
  const [lower, upper] = ruleAmountBounds(request.amountMin, request.amountMax);
  const trigger = (type: string, value: string) => ({ type, value, prohibited: false, active: true, stopProcessing: false });
  return {
    groupId,
    title,
    description,
    active: true,
    strict: true,
    stopProcessing: false,
    moment: 'store-journal',
    triggers: [
      trigger('description_contains', request.descriptionText.trim().slice(0, MAX_RULE_VALUE_LENGTH)),
      trigger('amount_more', lower.toFixed(2)),
      trigger('amount_less', upper.toFixed(2)),
    ],
    actions: [{ type: 'link_to_bill', value: request.subscriptionName, active: true, stopProcessing: false }],
  };
}

/** A throwaway Subscription for the "next payments" preview of the editor (only the schedule fields matter). */
export function previewSubscription(form: SubscriptionForm, currency: Currency): Subscription | null {
  if (form.frequency === null || !isValidLocalDate(form.date)) return null;
  return {
    id: 'preview',
    name: form.name,
    currency,
    amountMin: new Big(1),
    amountMax: new Big(1),
    date: form.date,
    endDate: form.endDate,
    repeatFrequency: form.frequency,
    skip: Math.max(0, form.every - 1),
    active: true,
    payDates: [],
    paidDates: [],
    nextExpectedMatch: null,
    notes: null,
    groupTitle: null,
    groupId: null,
  };
}
