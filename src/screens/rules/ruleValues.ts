/*
 * Pure helpers for rule values (Android: ui/rules/RuleValues.kt): what is sent (normalization), what the server
 * would reject or silently ignore (validation), and how values read in the UI language (summaries).
 */
import type { Rule, RuleAction, RuleTrigger, RuleTriggerMoment } from '@/domain/models';
import { decimalOrNull } from '@/lib/decimal';
import { isValidLocalDate, type LocalDate } from '@/lib/dates';
import { formatDate } from '@/format/date';
import { decimalSeparator } from '@/format/money';
import { t } from '@/i18n/i18n';
import {
  DELETE_TRANSACTION, MAX_VALUE_LENGTH, NO_VALUE_ACTION, NO_VALUE_TRIGGER, SINGLE_ID_TRIGGERS, TRANSACTION_TYPE_VALUES,
  actionLabel, actionLabelKey, actionSpec, actionSummaryKey, triggerLabel, triggerSpec, type RuleValueKind,
} from './ruleCatalog';

/** Why a trigger or action value is not acceptable. */
export type RuleValueError =
  | 'REQUIRED'
  | 'TOO_LONG'
  | 'QUOTE'
  | 'AMOUNT'
  | 'AMOUNT_ZERO'
  | 'DATE'
  | 'TRIGGER_DATE'
  | 'ID'
  | 'ID_LIST'
  | 'TRANSACTION_TYPE';

const VALUE_ERROR_KEYS: Record<RuleValueError, string> = {
  REQUIRED: 'rules_error_value_required',
  TOO_LONG: 'rules_error_value_too_long',
  QUOTE: 'rules_error_value_quote',
  AMOUNT: 'rules_error_amount',
  AMOUNT_ZERO: 'rules_error_amount_zero',
  DATE: 'rules_error_date',
  TRIGGER_DATE: 'rules_error_trigger_date',
  ID: 'rules_error_id',
  ID_LIST: 'rules_error_id_list',
  TRANSACTION_TYPE: 'rules_error_transaction_type',
};

/** The text key of a value error. */
export const valueErrorKey = (e: RuleValueError) => VALUE_ERROR_KEYS[e];

const AMOUNT = /^\d+([.,]\d+)?$/;
const ISO_DATE = /^(19|20)\d{2}-\d{2}-\d{2}$/;
const PARTIAL_DATE = /^(\d{4}|xxxx)-(\d{2}|xx)-(\d{2}|xx)$/i;
const YEAR = /^(19|20)\d{2}$/;
const RELATIVE_DATE = /^[+-]\d+[dwmqy](\s+[+-]\d+[dwmqy])*$/i;
const DATE_KEYWORDS = new Set([
  'today', 'yesterday', 'tomorrow',
  'start of this week', 'end of this week',
  'start of this month', 'end of this month',
  'start of this quarter', 'end of this quarter',
  'start of this year', 'end of this year',
]);
const SINGLE_ID = /^[1-9]\d*$/;
const ID_LIST = /^[1-9]\d*(,[1-9]\d*)*$/;
// \s covers the no-break and narrow no-break spaces too.
const SPACES = /\s/g;

/** An action value the server treats as an expression (when its expression engine is enabled). */
export const isExpression = (value: string) => value.length > 1 && value.startsWith('=');

function normalize(kind: RuleValueKind, value: string, isTrigger: boolean): string {
  switch (kind) {
    case 'NONE':
      return isTrigger ? NO_VALUE_TRIGGER : NO_VALUE_ACTION;
    case 'AMOUNT':
      return value.replace(SPACES, '').replace(/,/g, '.');
    case 'ID':
      return value.replace(SPACES, '');
    case 'TRANSACTION_TYPE':
      return value.trim().toLowerCase();
    default:
      return value.trim();
  }
}

/**
 * The trigger value as it is sent: "true" for triggers without a value, amounts with a dot and no spaces, ids
 * without spaces, everything else trimmed. Values of unknown keys are kept exactly as they are.
 */
export function normalizeTrigger(type: string, value: string): string {
  const spec = triggerSpec(type);
  return spec ? normalize(spec.kind, value, true) : value;
}

/** The action value as it is sent ("" for actions without a value); expressions are only trimmed. */
export function normalizeAction(type: string, value: string): string {
  const spec = actionSpec(type);
  if (!spec) return value;
  if (isExpression(value.trim())) return value.trim();
  return normalize(spec.kind, value, false);
}

export function parseIsoDate(value: string): LocalDate | null {
  const v = value.trim();
  return ISO_DATE.test(v) && isValidLocalDate(v) ? v : null;
}

/** Date formats of the server's date parser (ParseDateString): ISO date, keyword, relative or partial date. */
export function isTriggerDate(value: string): boolean {
  const v = value.trim();
  if (ISO_DATE.test(v)) return parseIsoDate(v) !== null;
  return DATE_KEYWORDS.has(v.toLowerCase()) || RELATIVE_DATE.test(v) || PARTIAL_DATE.test(v) || YEAR.test(v);
}

/** Problem with a NORMALIZED trigger value, or null when the server will accept and use it. */
export function validateTrigger(type: string, value: string): RuleValueError | null {
  const spec = triggerSpec(type);
  if (!spec) return value.length > MAX_VALUE_LENGTH ? 'TOO_LONG' : null;
  if (spec.kind === 'NONE') return null;
  if (!value.trim()) return 'REQUIRED';
  if (value.length > MAX_VALUE_LENGTH) return 'TOO_LONG';
  // The rule engine wraps the value in "..." when it builds the search query.
  if (value.includes('"')) return 'QUOTE';
  switch (spec.kind) {
    case 'AMOUNT':
      return AMOUNT.test(value) ? null : 'AMOUNT';
    case 'DATE':
      return isTriggerDate(value) ? null : 'TRIGGER_DATE';
    case 'ID':
      if (SINGLE_ID_TRIGGERS.has(type)) return SINGLE_ID.test(value) ? null : 'ID';
      return ID_LIST.test(value) ? null : 'ID_LIST';
    case 'TRANSACTION_TYPE':
      return TRANSACTION_TYPE_VALUES.includes(value) ? null : 'TRANSACTION_TYPE';
    default:
      return null;
  }
}

/** Problem with a NORMALIZED action value, or null when it can be sent. */
export function validateAction(type: string, value: string): RuleValueError | null {
  const spec = actionSpec(type);
  if (!spec) return value.length > MAX_VALUE_LENGTH ? 'TOO_LONG' : null;
  if (spec.kind === 'NONE') return null;
  if (!value.trim()) return spec.valueOptional ? null : 'REQUIRED';
  if (value.length > MAX_VALUE_LENGTH) return 'TOO_LONG';
  if (isExpression(value)) return null;
  switch (spec.kind) {
    case 'AMOUNT':
      if (!AMOUNT.test(value)) return 'AMOUNT';
      return decimalOrNull(value)?.eq(0) ? 'AMOUNT_ZERO' : null;
    case 'DATE':
      return parseIsoDate(value) !== null ? null : 'DATE';
    default:
      return null;
  }
}

/** Label key of a transaction_type trigger value, or null for a value the app does not know. */
export function transactionTypeValueLabelKey(value: string): string | null {
  switch (value.trim().toLowerCase()) {
    case 'withdrawal': return 'common_type_withdrawal';
    case 'deposit': return 'common_type_deposit';
    case 'transfer': return 'common_type_transfer';
    case 'opening balance': return 'common_type_opening_balance';
    case 'reconciliation': return 'common_type_reconciliation';
    case 'liability credit': return 'common_type_liability_credit';
    default: return null;
  }
}

export function transactionTypeValueLabel(value: string): string {
  const key = transactionTypeValueLabelKey(value);
  return key ? t(key) : value;
}

/** How a stored value reads in the UI language: dates and amounts formatted, transaction types translated. */
export function displayValue(kind: RuleValueKind | undefined, value: string): string {
  switch (kind) {
    case 'DATE': {
      const date = parseIsoDate(value);
      return date ? formatDate(date) : value;
    }
    case 'AMOUNT':
      return isExpression(value) ? value : value.replace(/\./g, decimalSeparator());
    case 'TRANSACTION_TYPE':
      return transactionTypeValueLabel(value);
    default:
      return value;
  }
}

/** Lower-cases the first letter of a label for use inside a sentence, but keeps acronyms ("ID", "SEPA"). */
export function decapitalizeLabel(s: string): string {
  if (!s) return s;
  const first = s.charAt(0);
  const isUpper = (c: string) => c !== c.toLowerCase() && c === c.toUpperCase();
  if (!isUpper(first)) return s;
  if (s.length > 1 && isUpper(s.charAt(1))) return s;
  return first.toLowerCase() + s.slice(1);
}

/** "popis obsahuje „Rohlik“", "neplatí, že má štítky"; unknown keys read as "key „value“". */
export function triggerPhrase(trigger: RuleTrigger): string {
  const spec = triggerSpec(trigger.type);
  const raw = triggerLabel(trigger.type);
  const label = spec ? decapitalizeLabel(raw) : raw;
  const noValue = spec?.kind === 'NONE' || (!spec && trigger.value === NO_VALUE_TRIGGER);
  const withValue = noValue ? label : t('rules_summary_value', label, displayValue(spec?.kind, trigger.value));
  return trigger.prohibited ? t('rules_summary_not', withValue) : withValue;
}

/** "kategorie Potraviny", "bez rozpočtu"; unknown keys read as "key: value". */
export function actionPhrase(action: RuleAction): string {
  const spec = actionSpec(action.type);
  if (!spec) return action.value === '' ? action.type : `${action.type}: ${action.value}`;
  if (spec.kind === 'NONE') return t(actionSummaryKey(spec.key));
  if (!action.value.trim()) return decapitalizeLabel(t(actionLabelKey(spec.key)));
  return t(actionSummaryKey(spec.key), displayValue(spec.kind, action.value));
}

const withMore = (text: string, more: number) => (more > 0 ? t('rules_summary_more', text, more) : text);

/**
 * Short human summary of a rule: "Když popis obsahuje „Rohlik“ → kategorie Potraviny". Only active conditions and
 * actions are listed; at most two of each, the rest as "(+n)".
 */
export function buildRuleSummary(rule: Rule): string {
  const conditions = rule.triggers.filter((x) => x.active).map(triggerPhrase);
  let conditionPart: string;
  if (conditions.length === 0) {
    conditionPart = t('rules_summary_no_conditions');
  } else {
    const joinKey = rule.strict ? 'rules_summary_join_and' : 'rules_summary_join_or';
    const shown = conditions.slice(0, 2).reduce((acc, next) => t(joinKey, acc, next));
    conditionPart = t('rules_summary_when', withMore(shown, conditions.length - 2));
  }
  const actions = rule.actions.filter((x) => x.active).map(actionPhrase);
  const actionPart = actions.length === 0 ? t('rules_summary_no_actions') : withMore(actions.slice(0, 2).join(', '), actions.length - 2);
  return t('rules_summary', conditionPart, actionPart);
}

export const RULE_MOMENTS: RuleTriggerMoment[] = ['store-journal', 'update-journal', 'manual-activation'];

export function momentLabel(moment: RuleTriggerMoment): string {
  return t(moment === 'store-journal' ? 'rules_moment_store' : moment === 'update-journal' ? 'rules_moment_update' : 'rules_moment_manual');
}

export function momentShortLabel(moment: RuleTriggerMoment): string {
  return t(moment === 'store-journal' ? 'rules_moment_short_store' : moment === 'update-journal' ? 'rules_moment_short_update' : 'rules_moment_short_manual');
}

export function momentHint(moment: RuleTriggerMoment): string {
  return t(moment === 'store-journal' ? 'rules_moment_store_hint' : moment === 'update-journal' ? 'rules_moment_update_hint' : 'rules_moment_manual_hint');
}

/** Lower case without diacritics, for matching search queries ("rohlik" finds "Rohlík"). */
export function searchKey(s: string): string {
  return s.normalize('NFD').replace(/\p{Mn}+/gu, '').toLowerCase();
}

/** True when the rule deletes transactions (an active delete_transaction action). */
export const deletesTransactions = (rule: Rule) => rule.actions.some((a) => a.active && a.type === DELETE_TRANSACTION);

/** Re-exported for callers that only need the label of a row. */
export { actionLabel, triggerLabel };
