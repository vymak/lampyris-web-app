/*
 * Pure logic of "Navrhnout pravidla pomocí AI" (Android: ui/rules/RuleSuggestionsLogic.kt): which transactions are
 * sent (minimised and masked), how a proposal matches the loaded transactions locally (Firefly III v6.7.15 trigger
 * semantics), validation of the values the user edits, duplicates and conflicts, and the RuleDraft that is finally
 * created. Every rule gets a guard ("has no category" / "has no budget"), so it never replaces what the user chose.
 */
import type { RuleCandidate, RuleSuggestion } from '@/domain/ai';
import { TRANSACTION_TYPE_API, type Rule, type RuleAction, type RuleDraft, type RuleTrigger, type TransactionGroup, type TransactionSplit } from '@/domain/models';
import { period, type Period } from '@/domain/period';
import { displayTitle } from '@/domain/transactions';
import { pick, t, tp } from '@/i18n/i18n';
import { decimalOrNull } from '@/lib/decimal';
import { addDays, epochMillis, type LocalDate } from '@/lib/dates';
import { MAX_TITLE_LENGTH } from './ruleCatalog';
import { isExpression, normalizeAction, normalizeTrigger, validateAction, validateTrigger, valueErrorKey } from './ruleValues';

// ---- Periods ----

/** The period choices of the suggestions screen: the last 30 / 90 / 180 days up to today (inclusive). */
export type SuggestionPeriod = 30 | 90 | 180;

export const SUGGESTION_PERIODS: SuggestionPeriod[] = [30, 90, 180];

export const suggestionPeriodOf = (days: SuggestionPeriod, today: LocalDate): Period => period(addDays(today, -(days - 1)), today);

// ---- Batch ----

/** One uncategorised transaction of the batch: the local id sent to the AI, its group and the split it stands for. */
export interface SuggestionEntry {
  localId: string;
  group: TransactionGroup;
  split: TransactionSplit;
}

/** What is sent to the AI ([candidates]) and what stays in the browser to point back to the transactions ([entries]). */
export interface SuggestionBatch {
  entries: SuggestionEntry[];
  candidates: RuleCandidate[];
  byLocalId: Map<string, SuggestionEntry>;
}

export function suggestionBatch(entries: SuggestionEntry[], candidates: RuleCandidate[]): SuggestionBatch {
  return { entries, candidates, byLocalId: new Map(entries.map((e) => [e.localId, e])) };
}

export const EMPTY_BATCH: SuggestionBatch = suggestionBatch([], []);

// ---- Proposals ----

export const SET_CATEGORY = 'set_category';
export const SET_BUDGET = 'set_budget';
export const ADD_TAG = 'add_tag';
export const SET_DESCRIPTION = 'set_description';
export const TRANSACTION_TYPE = 'transaction_type';
export const HAS_NO_CATEGORY = 'has_no_category';
export const HAS_NO_BUDGET = 'has_no_budget';

/** Where a suggestion is in the creation. */
export type SuggestionStatus =
  | { kind: 'idle' }
  | { kind: 'creating' }
  | { kind: 'created'; ruleId: string; title: string }
  | { kind: 'failed'; error: unknown };

export const IDLE: SuggestionStatus = { kind: 'idle' };

/**
 * One AI proposal as the user reviews it. [triggerValue] and [actionValue] are what the user sees and edits (not
 * normalized yet); the errors are text keys, recomputed after every edit.
 */
export interface SuggestionItem {
  key: number;
  aiTitle: string;
  triggerType: string;
  triggerValue: string;
  actionType: string;
  actionValue: string;
  /** 0..1. */
  confidence: number;
  /** Local ids of the batch entries the AI gave as examples. */
  exampleIds: string[];
  /** Group ids of the loaded transactions the (edited) rule matches, newest first. */
  matchGroupIds: string[];
  selected: boolean;
  expanded: boolean;
  /** The user changed the trigger or the action value: the title follows the values. */
  edited: boolean;
  triggerError: string | null;
  actionError: string | null;
  /** Title of an existing rule with the same condition and action. */
  duplicateOf: string | null;
  /** A selected suggestion setting a different category matches some of the same transactions. */
  conflict: boolean;
  status: SuggestionStatus;
}

export const isCreated = (item: SuggestionItem) => item.status.kind === 'created';
export const hasErrors = (item: SuggestionItem) => item.triggerError !== null || item.actionError !== null;

/** The rule title: the AI's one, or "value → action value" after an edit; made unique only when created. */
export const suggestionTitle = (item: SuggestionItem) => (item.edited || !item.aiTitle.trim() ? autoTitle(item.triggerValue, item.actionValue) : item.aiTitle);

/**
 * "has_no_category" for a category rule, "has_no_budget" for a budget rule, null otherwise. The proposals are made
 * from uncategorised transactions only, so their rules must never replace a category or budget the user already chose,
 * neither when they are applied to existing transactions nor when a new transaction with a chosen category is saved
 * (Firefly III's set_category and set_budget overwrite).
 */
export function guardTrigger(item: Pick<SuggestionItem, 'actionType'>): string | null {
  switch (item.actionType) {
    case SET_CATEGORY:
      return HAS_NO_CATEGORY;
    case SET_BUDGET:
      return HAS_NO_BUDGET;
    default:
      return null;
  }
}

/** Budgets apply to withdrawals only, so a budget rule gets the qualifier "transaction type is withdrawal". */
export const needsWithdrawalQualifier = (item: Pick<SuggestionItem, 'actionType' | 'triggerType'>) => item.actionType === SET_BUDGET && item.triggerType !== TRANSACTION_TYPE;

const trigger = (type: string, value: string): RuleTrigger => ({ type, value, prohibited: false, active: true, stopProcessing: false });

/**
 * The conditions that are created: the proposal's one, "type is withdrawal" for a budget (withdrawals only), and the
 * [guardTrigger] "has no category" / "has no budget".
 */
export function suggestionTriggers(item: Pick<SuggestionItem, 'actionType' | 'triggerType' | 'triggerValue'>): RuleTrigger[] {
  const triggers = [trigger(item.triggerType, normalizeTrigger(item.triggerType, item.triggerValue))];
  if (needsWithdrawalQualifier(item)) triggers.push(trigger(TRANSACTION_TYPE, TRANSACTION_TYPE_API.WITHDRAWAL));
  const guard = guardTrigger(item);
  if (guard) triggers.push(trigger(guard, normalizeTrigger(guard, '')));
  return triggers;
}

export function suggestionActions(item: Pick<SuggestionItem, 'actionType' | 'actionValue'>): RuleAction[] {
  return [{ type: item.actionType, value: normalizeAction(item.actionType, item.actionValue), active: true, stopProcessing: false }];
}

/** A rule object for the summary ("Když popis obsahuje „ROHLIK“ → kategorie Potraviny"). */
export function previewRule(item: SuggestionItem): Rule {
  return {
    id: '',
    groupId: '',
    groupTitle: null,
    title: suggestionTitle(item),
    description: null,
    order: 0,
    active: true,
    strict: true,
    stopProcessing: false,
    moment: 'store-journal',
    triggers: suggestionTriggers(item),
    actions: suggestionActions(item),
  };
}

/** The rule that is created: active, strict, runs when a transaction is stored. */
export function suggestionDraft(item: SuggestionItem, groupId: string, title: string): RuleDraft {
  return {
    groupId,
    title,
    description: null,
    active: true,
    strict: true,
    stopProcessing: false,
    moment: 'store-journal',
    triggers: suggestionTriggers(item),
    actions: suggestionActions(item),
  };
}

// ---- Overwrites when applying ----

/** The field of a matched transaction a rule action would replace. */
export type OverwriteField = 'CATEGORY' | 'BUDGET';

/** A transaction the created rules match whose [field] is already set to [currentValue] and would become [newValue]. */
export interface ApplyOverwrite {
  groupId: string;
  description: string;
  field: OverwriteField;
  currentValue: string;
  newValue: string;
}

/** Reference data the review needs: allowed names, existing rules (titles, duplicates). */
export interface SuggestionReference {
  categories: string[];
  budgets: string[];
  existingRules: Rule[];
}

export const EMPTY_REFERENCE: SuggestionReference = { categories: [], budgets: [], existingRules: [] };

// ---- Constants ----

/** Most transactions sent in one request. */
export const MAX_CANDIDATES = 100;
/** Deposits always get at least this share of [MAX_CANDIDATES] when there are enough of them. */
export const MIN_DEPOSITS = 20;
/** Longest description sent (after masking). */
export const MAX_SENT_TEXT = 200;
/** Suggestions below this confidence are not preselected. */
export const PRESELECT_CONFIDENCE = 0.5;

/** Firefly III's account type names in transactions (types, never localised). */
const EXPENSE_ACCOUNT_TYPE = 'expense account';
const REVENUE_ACCOUNT_TYPE = 'revenue account';

const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){10,30}\b/g;
const CZ_ACCOUNT = /(?<!\d)(?:\d{1,6}-)?\d{2,10}\/\d{4}(?!\d)/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/g;
const DIGIT_RUN = /\d[\d *\-/.]*\d/g;
const WHITESPACE = /\s+/g;

// ---- Masking (Android: data/ai PrivacyMask placeholders) ----

export const IBAN_TOKEN = '[IBAN]';
const accountToken = () => pick('[účet]', '[account]');
const emailToken = () => pick('[e-mail]', '[email]');
const numberToken = () => pick('[číslo]', '[number]');
/** The placeholders of both languages. */
export const ALL_MASK_TOKENS = [IBAN_TOKEN, '[účet]', '[e-mail]', '[číslo]', '[account]', '[email]', '[number]'];

/**
 * Hides account numbers, IBANs, e-mails and long digit runs (cards, variable symbols, phone numbers, dates) before text
 * leaves the browser; collapses whitespace. Short numbers ("ALBERT 0123") stay. The placeholders are in the UI language.
 */
export function mask(text: string): string {
  const number = numberToken();
  return text
    .replace(IBAN, IBAN_TOKEN)
    .replace(CZ_ACCOUNT, accountToken())
    .replace(EMAIL, emailToken())
    .replace(DIGIT_RUN, (m) => ((m.match(/\d/g)?.length ?? 0) >= 6 ? number : m))
    .replace(WHITESPACE, ' ')
    .trim();
}

/** True when [value] contains one of the placeholders of [mask] in any UI language (it would never match a real text). */
export const containsMaskToken = (value: string) => ALL_MASK_TOKENS.some((token) => value.toLowerCase().includes(token.toLowerCase()));

// ---- Loading ----

/** The search for uncategorised transactions of one type in [p] (all terms ANDed, dates inclusive). */
export function searchQuery(type: 'WITHDRAWAL' | 'DEPOSIT', p: Period): string {
  return `type:${TRANSACTION_TYPE_API[type]} has_no_category:true date_after:${p.start} date_before:${p.end}`;
}

/**
 * The split of [group] the suggestions use: its first withdrawal or deposit split without a category, or null. Search
 * and list pages hold only some splits of a split group; the merged copy is enough here.
 */
export function candidateSplit(group: TransactionGroup): TransactionSplit | null {
  return (
    [...group.splits]
      .sort((a, b) => a.order - b.order)
      .find((s) => !s.categoryName?.trim() && (s.type === 'WITHDRAWAL' || s.type === 'DEPOSIT')) ?? null
  );
}

/**
 * The other party: the expense account of a withdrawal, the revenue account of a deposit. Null for cash, transfers and
 * the user's own accounts (a withdrawal to a loan, debt or mortgage names the user's liability).
 */
export function counterpartyOf(split: TransactionSplit): string | null {
  let name: string | null;
  let type: string | null;
  let expected: string;
  if (split.type === 'WITHDRAWAL') [name, type, expected] = [split.destinationName, split.destinationType, EXPENSE_ACCOUNT_TYPE];
  else if (split.type === 'DEPOSIT') [name, type, expected] = [split.sourceName, split.sourceType, REVENUE_ACCOUNT_TYPE];
  else return null;
  if (type?.toLowerCase() !== expected) return null;
  return name?.trim() || null;
}

const groupTime = (g: TransactionGroup) => epochMillis(g.splits[0]?.date ?? '');
const numericId = (id: string) => (/^\d+$/.test(id) ? Number(id) : 0);

/**
 * At most [limit] groups, newest first: withdrawals and deposits each already newest first; deposits keep at least
 * [minDeposits] places when there are that many.
 */
export function combine(withdrawals: TransactionGroup[], deposits: TransactionGroup[], limit = MAX_CANDIDATES, minDeposits = MIN_DEPOSITS): TransactionGroup[] {
  const depositQuota = Math.min(deposits.length, Math.max(limit - withdrawals.length, Math.min(minDeposits, limit)));
  const takenDeposits = deposits.slice(0, depositQuota);
  const takenWithdrawals = withdrawals.slice(0, Math.max(0, limit - takenDeposits.length));
  const seen = new Set<string>();
  return [...takenWithdrawals, ...takenDeposits]
    .filter((g) => !seen.has(g.id) && (seen.add(g.id), true))
    .sort((a, b) => groupTime(b) - groupTime(a) || numericId(b.id) - numericId(a.id));
}

/**
 * The batch for the AI: one candidate per group (its [candidateSplit]) with a local id "1".."N" (never the Firefly id),
 * the masked description, the masked counterparty, the amount and the type. Nothing else is sent.
 */
export function buildBatch(groups: TransactionGroup[], limit = MAX_CANDIDATES): SuggestionBatch {
  const entries: SuggestionEntry[] = [];
  const candidates: RuleCandidate[] = [];
  for (const group of groups) {
    if (entries.length >= limit) break;
    const split = candidateSplit(group);
    if (!split) continue;
    const localId = String(entries.length + 1);
    entries.push({ localId, group, split });
    const counterparty = counterpartyOf(split);
    const maskedCounterparty = counterparty !== null ? mask(counterparty).slice(0, MAX_SENT_TEXT) : '';
    candidates.push({
      id: localId,
      description: mask(split.description).slice(0, MAX_SENT_TEXT),
      counterparty: maskedCounterparty || null,
      amount: split.amount.abs(),
      type: TRANSACTION_TYPE_API[split.type],
    });
  }
  return suggestionBatch(entries, candidates);
}

// ---- Local matching (Firefly III v6.7.15 semantics) ----

/** Like PHP strtolower since 8.2: folds ASCII letters only, so "ČEZ" becomes "Čez", never "čez". */
export const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

const lower = (s: string) => s.toLowerCase();

/**
 * Whether a trigger matches [entry] as the server would: description contains/starts/ends are case-insensitive on the
 * description or the group title; description_is is exact; account names compare with PHP strtolower (ASCII only);
 * amount_less/amount_more are inclusive. Null for trigger types not evaluated here.
 */
export function matches(triggerType: string, rawValue: string, entry: Pick<SuggestionEntry, 'group' | 'split'>): boolean | null {
  const value = normalizeTrigger(triggerType, rawValue);
  if (!value) return false;
  const split = entry.split;
  const title = entry.group.title?.trim() ? entry.group.title : null;
  const v = lower(value);
  const amountValue = () => decimalOrNull(value);
  switch (triggerType) {
    case 'description_contains':
      return lower(split.description).includes(v) || (title !== null && lower(title).includes(v));
    case 'description_starts':
      return lower(split.description).startsWith(v) || (title !== null && lower(title).startsWith(v));
    case 'description_ends':
      return lower(split.description).endsWith(v) || (title !== null && lower(title).endsWith(v));
    case 'description_is':
      return split.description === value || title === value;
    case 'destination_account_is':
      return split.destinationName !== null && asciiLower(split.destinationName) === asciiLower(value);
    case 'destination_account_contains':
      return split.destinationName !== null && asciiLower(split.destinationName).includes(asciiLower(value));
    case 'destination_account_starts':
      return split.destinationName !== null && asciiLower(split.destinationName).startsWith(asciiLower(value));
    case 'source_account_is':
      return split.sourceName !== null && asciiLower(split.sourceName) === asciiLower(value);
    case 'source_account_contains':
      return split.sourceName !== null && asciiLower(split.sourceName).includes(asciiLower(value));
    case 'source_account_starts':
      return split.sourceName !== null && asciiLower(split.sourceName).startsWith(asciiLower(value));
    case 'amount_less': {
      const amount = amountValue();
      return amount !== null && split.amount.abs().lte(amount);
    }
    case 'amount_more': {
      const amount = amountValue();
      return amount !== null && split.amount.abs().gte(amount);
    }
    case 'amount_is': {
      const amount = amountValue();
      return amount !== null && split.amount.abs().eq(amount);
    }
    case TRANSACTION_TYPE:
      return TRANSACTION_TYPE_API[split.type] === v;
    case HAS_NO_CATEGORY:
      return !split.categoryName?.trim();
    case HAS_NO_BUDGET:
      return !split.budgetId?.trim() && !split.budgetName?.trim();
    default:
      return null;
  }
}

/**
 * Group ids of the batch transactions the suggestion matches (with the withdrawal qualifier of budget rules and the
 * guard against an existing category or budget), newest first. When the proposal's own trigger type is not evaluated
 * locally, the AI's examples stand in for it.
 */
export function localMatches(item: SuggestionItem, batch: SuggestionBatch): string[] {
  const evaluated = batch.entries.map((entry) => [entry, matches(item.triggerType, item.triggerValue, entry)] as const);
  const matched = evaluated.some(([, r]) => r === null)
    ? item.exampleIds.map((id) => batch.byLocalId.get(id)).filter((e): e is SuggestionEntry => e !== undefined)
    : evaluated.filter(([, r]) => r === true).map(([e]) => e);
  const extra = suggestionTriggers(item).slice(1);
  const ids = matched.filter((entry) => extra.every((x) => matches(x.type, x.value, entry) !== false)).map((e) => e.group.id);
  return [...new Set(ids)];
}

/**
 * Whether [rule] matches the split of [entry] as far as it can be told here (strict = all active conditions, else any;
 * "prohibited" negates). A condition that is not evaluated locally counts as matching.
 */
export function ruleMatches(rule: Rule, entry: Pick<SuggestionEntry, 'group' | 'split'>): boolean {
  const results = rule.triggers
    .filter((x) => x.active)
    .map((x) => {
      const r = matches(x.type, x.value, entry);
      return r === null ? null : r !== x.prohibited;
    });
  if (results.length === 0) return true;
  return rule.strict ? results.every((r) => r !== false) : results.some((r) => r !== false);
}

const fixedValue = (action: RuleAction | undefined): string | null => {
  const value = action?.value.trim();
  return value && !isExpression(value) ? value : null;
};

/**
 * The transactions of [groups] (the dry run of [rule]) whose category or budget the rule would replace with a different
 * one: an active set_category / set_budget with a fixed value (expressions cannot be known here), budgets on
 * withdrawals only. Only the splits the rule matches count. One entry per transaction and field.
 */
export function overwrites(rule: Rule, groups: TransactionGroup[]): ApplyOverwrite[] {
  const actions = rule.actions.filter((a) => a.active);
  const last = (type: string) => actions.filter((a) => a.type === type).pop();
  const category = fixedValue(last(SET_CATEGORY));
  const budget = fixedValue(last(SET_BUDGET));
  if (category === null && budget === null) return [];
  const result: ApplyOverwrite[] = [];
  for (const group of groups) {
    for (const split of group.splits) {
      if (!ruleMatches(rule, { group, split })) continue;
      const description = split.description.trim() ? split.description : displayTitle(group);
      const currentCategory = split.categoryName?.trim() ?? '';
      if (category !== null && currentCategory && lower(currentCategory) !== lower(category)) {
        result.push({ groupId: group.id, description, field: 'CATEGORY', currentValue: currentCategory, newValue: category });
      }
      const currentBudget = split.budgetName?.trim() ?? '';
      if (budget !== null && split.type === 'WITHDRAWAL' && currentBudget && lower(currentBudget) !== lower(budget)) {
        result.push({ groupId: group.id, description, field: 'BUDGET', currentValue: currentBudget, newValue: budget });
      }
    }
  }
  return distinctOverwrites(result);
}

/** One entry per transaction and field (the first one). */
export function distinctOverwrites(list: ApplyOverwrite[]): ApplyOverwrite[] {
  const seen = new Set<string>();
  return list.filter((o) => {
    const key = `${o.groupId}\u0000${o.field}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Most replaced values named in the apply confirmation; the rest is counted. */
export const MAX_SHOWN_OVERWRITES = 5;

/**
 * "Akce vytvořených pravidel (2) se teď provedou… Odpovídajících transakcí: 20." plus either that no category or budget
 * already set is replaced, or how many transactions lose theirs with up to [MAX_SHOWN_OVERWRITES] examples
 * ("„ROHLIK.CZ“: kategorie Domácnost → Potraviny"), then the irreversibility note.
 */
export function applyConfirmText(ruleCount: number, count: number, overwrites: ApplyOverwrite[], periodLabel: string): string {
  const lines = [t('rules_ai_apply_text', ruleCount, periodLabel, count), ''];
  if (overwrites.length === 0) {
    lines.push(t('rules_ai_apply_no_overwrite'));
  } else {
    const affected = new Set(overwrites.map((o) => o.groupId)).size;
    lines.push(tp('rules_ai_apply_overwrites', affected, affected));
    for (const o of overwrites.slice(0, MAX_SHOWN_OVERWRITES)) {
      const description = o.description.length > 60 ? `${o.description.slice(0, 59).trimEnd()}…` : o.description;
      lines.push(t(o.field === 'CATEGORY' ? 'rules_ai_apply_overwrite_category' : 'rules_ai_apply_overwrite_budget', description, o.currentValue, o.newValue));
    }
    const more = overwrites.length - MAX_SHOWN_OVERWRITES;
    if (more > 0) lines.push(t('rules_ai_apply_overwrites_more', more));
  }
  lines.push('', t('rules_apply_irreversible'));
  return lines.join('\n');
}

/**
 * A created suggestion checked against the current [rules]: back to an unselected proposal when its rule was deleted
 * meanwhile (e.g. through "Otevřít pravidlo"), with the server's title when the rule was renamed.
 */
export function syncCreated(item: SuggestionItem, rules: Rule[]): SuggestionItem {
  const status = item.status;
  if (status.kind !== 'created') return item;
  const rule = rules.find((r) => r.id === status.ruleId);
  if (!rule) return { ...item, status: IDLE, selected: false };
  return rule.title === status.title ? item : { ...item, status: { ...status, title: rule.title } };
}

// ---- Titles ----

/** "ROHLIK → Potraviny" (max 100 characters). */
export function autoTitle(triggerValue: string, actionValue: string): string {
  const triggerText = triggerValue.trim().replace(WHITESPACE, ' ');
  const actionText = actionValue.trim().replace(WHITESPACE, ' ');
  const title = !triggerText ? actionText : !actionText ? triggerText : `${triggerText} → ${actionText}`;
  return title.slice(0, MAX_TITLE_LENGTH).trim();
}

/**
 * [title] trimmed to 100 characters and made unique against [taken] (case-insensitive; rule titles are unique per
 * user): "Albert → Jídlo", "Albert → Jídlo (2)", ...
 */
export function uniqueTitle(title: string, taken: Iterable<string>): string {
  const takenKeys = new Set([...taken].map((x) => lower(x.trim())));
  const base = (title.trim().replace(WHITESPACE, ' ') || '?').slice(0, MAX_TITLE_LENGTH).trim();
  if (!takenKeys.has(lower(base))) return base;
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`;
    const candidate = base.slice(0, MAX_TITLE_LENGTH - suffix.length).trimEnd() + suffix;
    if (!takenKeys.has(lower(candidate))) return candidate;
  }
}

// ---- Validation ----

/** Problem with the (raw, edited) trigger value, as a text key; null when it can be created. */
export function triggerError(triggerType: string, rawValue: string): string | null {
  const value = normalizeTrigger(triggerType, rawValue);
  if (containsMaskToken(value)) return 'rules_ai_error_masked';
  const error = validateTrigger(triggerType, value);
  return error ? valueErrorKey(error) : null;
}

/** Problem with the action value; categories and budgets must be one of the existing names. */
export function actionError(actionType: string, rawValue: string, reference: SuggestionReference): string | null {
  const value = normalizeAction(actionType, rawValue);
  const error = validateAction(actionType, value);
  if (error) return valueErrorKey(error);
  if (containsMaskToken(value)) return 'rules_ai_error_masked';
  if (actionType === SET_CATEGORY && canonicalName(value, reference.categories) === null) return 'rules_ai_error_unknown_category';
  if (actionType === SET_BUDGET && canonicalName(value, reference.budgets) === null) return 'rules_ai_error_unknown_budget';
  return null;
}

/** The existing name equal to [value] (exactly, else ignoring case), or null. */
export function canonicalName(value: string, names: string[]): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return names.find((n) => n === trimmed) ?? names.find((n) => lower(n) === lower(trimmed)) ?? null;
}

/** An existing rule with an active trigger of the same type and value and an active action of the same type and value. */
export function duplicateOf(item: SuggestionItem, rules: Rule[]): Rule | null {
  const triggerValue = lower(normalizeTrigger(item.triggerType, item.triggerValue));
  const actionValue = lower(normalizeAction(item.actionType, item.actionValue));
  return (
    rules.find(
      (rule) =>
        rule.triggers.some((x) => x.active && !x.prohibited && x.type === item.triggerType && lower(x.value) === triggerValue) &&
        rule.actions.some((x) => x.active && x.type === item.actionType && lower(x.value) === actionValue),
    ) ?? null
  );
}

/** Recomputes the errors, matches and duplicate of [item] after an edit or new reference data. */
export function revalidate(item: SuggestionItem, batch: SuggestionBatch, reference: SuggestionReference): SuggestionItem {
  if (isCreated(item)) return item;
  return {
    ...item,
    triggerError: triggerError(item.triggerType, item.triggerValue),
    actionError: actionError(item.actionType, item.actionValue, reference),
    matchGroupIds: localMatches(item, batch),
    duplicateOf: duplicateOf(item, reference.existingRules)?.title ?? null,
  };
}

/** Marks selected category suggestions that share a transaction with a selected one setting another category. */
export function withConflicts(items: SuggestionItem[]): SuggestionItem[] {
  const categoryItems = items.filter((x) => x.selected && x.actionType === SET_CATEGORY);
  return items.map((item) => {
    const conflict =
      item.selected &&
      item.actionType === SET_CATEGORY &&
      categoryItems.some(
        (other) =>
          other.key !== item.key &&
          lower(other.actionValue.trim()) !== lower(item.actionValue.trim()) &&
          other.matchGroupIds.some((id) => item.matchGroupIds.includes(id)),
      );
    return conflict === item.conflict ? item : { ...item, conflict };
  });
}

/**
 * Turns the AI's proposals into review items: values trimmed, category/budget names canonicalised, validated, matched
 * locally; preselected when confident, valid, matching something and not a duplicate. A description rewrite is never
 * preselected (it changes the bank text other rules match on).
 */
export function buildItems(suggestions: RuleSuggestion[], batch: SuggestionBatch, reference: SuggestionReference): SuggestionItem[] {
  const items = suggestions.map((suggestion, index) => {
    const canonical =
      suggestion.actionType === SET_CATEGORY
        ? canonicalName(suggestion.actionValue, reference.categories)
        : suggestion.actionType === SET_BUDGET
          ? canonicalName(suggestion.actionValue, reference.budgets)
          : null;
    const confidence = Number.isFinite(suggestion.confidence) ? Math.min(1, Math.max(0, suggestion.confidence)) : 0;
    const draft: SuggestionItem = {
      key: index,
      aiTitle: suggestion.title.trim().replace(WHITESPACE, ' ').slice(0, MAX_TITLE_LENGTH),
      triggerType: suggestion.triggerType,
      triggerValue: suggestion.triggerValue.trim(),
      actionType: suggestion.actionType,
      actionValue: canonical ?? suggestion.actionValue.trim(),
      confidence,
      exampleIds: [...new Set(suggestion.exampleIds.filter((id) => batch.byLocalId.has(id)))],
      matchGroupIds: [],
      selected: false,
      expanded: false,
      edited: false,
      triggerError: null,
      actionError: null,
      duplicateOf: null,
      conflict: false,
      status: IDLE,
    };
    const checked = revalidate(draft, batch, reference);
    return {
      ...checked,
      selected:
        checked.confidence >= PRESELECT_CONFIDENCE &&
        !hasErrors(checked) &&
        checked.duplicateOf === null &&
        checked.matchGroupIds.length > 0 &&
        checked.actionType !== SET_DESCRIPTION,
    };
  });
  return withConflicts(items);
}

