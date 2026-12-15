/*
 * Rules and rule groups of the demo (Android: DemoRules.kt): CRUD with the server's validation, and a small rule engine
 * for "test" (which transactions would change) and "apply" (change them).
 */
import { Big } from '@/lib/decimal';
import { type LocalDate, addDays, isValidLocalDate } from '@/lib/dates';
import { FireflyError } from '@/domain/errors';
import { t } from '@/i18n/i18n';
import {
  type Currency, type Rule, type RuleAction, type RuleDraft, type RuleGroup, type RuleGroupDraft, type RuleTrigger,
  TRANSACTION_TYPE_API, type TransactionGroup, type TransactionSplit,
} from '@/domain/models';
import type { DemoSplitRef } from './demoIndex';
import { type DemoLedger, Errors, KIND, sameSplit } from './ledger';
import { type DemoRule, type DemoRuleGroup, clean, demoCashAccountName, displayType, idNumber, money } from './models';

const eqIgnoreCase = (a: string | null | undefined, b: string | null | undefined) =>
  a != null && b != null && a.toLowerCase() === b.toLowerCase();

/** Trigger and action keys accepted by Firefly III v6.7.15 (canonical keys only). */
export const DemoRuleCatalog = (() => {
  const noValueTriggers = new Set([
    'reconciled', 'has_attachments', 'has_no_attachments', 'has_any_category', 'has_no_category',
    'has_any_budget', 'has_no_budget', 'has_any_bill', 'has_no_bill', 'has_any_tag', 'has_no_tag',
    'any_notes', 'no_notes', 'any_external_url', 'no_external_url', 'any_external_id', 'no_external_id',
    'source_is_cash', 'destination_is_cash', 'account_is_cash', 'has_foreign_amount', 'exists',
  ]);
  const textFamilies = [
    'description', 'notes', 'source_account', 'destination_account', 'account', 'source_account_nr',
    'destination_account_nr', 'account_nr', 'category', 'budget', 'bill', 'tag', 'external_id',
    'internal_reference', 'external_url', 'attachment_name',
  ];
  const textSuffixes = ['_is', '_contains', '_starts', '_ends'];
  const valueTriggers = new Set<string>();
  for (const family of textFamilies) for (const suffix of textSuffixes) valueTriggers.add(family + suffix);
  for (const key of [
    'attachment_notes_are', 'attachment_notes_contains', 'attachment_notes_starts', 'attachment_notes_ends',
    'tag_is_not', 'account_id', 'source_account_id', 'destination_account_id', 'id', 'journal_id', 'recurrence_id',
    'transaction_type', 'currency_is', 'foreign_currency_is', 'sepa_ct_is',
    'amount_is', 'amount_less', 'amount_more', 'foreign_amount_is', 'foreign_amount_less', 'foreign_amount_more',
  ]) valueTriggers.add(key);
  for (const prefix of ['date', 'interest_date', 'book_date', 'process_date', 'due_date', 'payment_date', 'invoice_date', 'created_at', 'updated_at']) {
    for (const suffix of ['_on', '_before', '_after']) valueTriggers.add(prefix + suffix);
  }
  for (const prefix of ['source_balance', 'destination_balance']) {
    for (const suffix of ['_gte', '_gt', '_lte', '_lt', '_is']) valueTriggers.add(prefix + suffix);
  }
  return {
    noValueTriggers,
    textSuffixes,
    valueTriggers,
    actions: new Set([
      'set_category', 'clear_category', 'set_budget', 'clear_budget', 'add_tag', 'remove_tag', 'remove_all_tags',
      'set_description', 'set_source_account', 'set_destination_account', 'set_notes', 'clear_notes', 'link_to_bill',
      'convert_withdrawal', 'convert_deposit', 'convert_transfer', 'switch_accounts', 'update_piggy',
      'delete_transaction', 'set_source_to_cash', 'set_destination_to_cash', 'set_amount', 'set_transaction_date',
    ]),
    valueActions: new Set([
      'set_category', 'set_budget', 'add_tag', 'remove_tag', 'set_description', 'set_source_account',
      'set_destination_account', 'set_notes', 'link_to_bill', 'convert_transfer',
    ]),
    noValueActions: new Set([
      'clear_category', 'clear_budget', 'remove_all_tags', 'clear_notes', 'switch_accounts', 'delete_transaction',
      'set_source_to_cash', 'set_destination_to_cash',
    ]),
    transactionTypes: new Set(['withdrawal', 'deposit', 'transfer', 'opening balance', 'reconciliation', 'liability credit']),
  };
})();

const msgInvalidTriggerValue = () => t('demo_rule_trigger_value_invalid');

const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)$/;

function parseAmount(value: string): Big | null {
  const text = value.trim().replaceAll(',', '.');
  return DECIMAL.test(text) ? new Big(text).abs() : null;
}

/** YYYY-MM-DD or the keywords today, yesterday, tomorrow. */
function parseRuleDate(value: string, today: LocalDate): LocalDate | null {
  switch (value.trim().toLowerCase()) {
    case 'today':
      return today;
    case 'yesterday':
      return addDays(today, -1);
    case 'tomorrow':
      return addDays(today, 1);
    default:
      return isValidLocalDate(value.trim()) ? value.trim() : null;
  }
}

// =================================================================================================================
// Rule groups

export function requireRuleGroup(l: DemoLedger, id: string): DemoRuleGroup {
  const group = l.ruleGroups.find((g) => g.id === id);
  if (!group) throw FireflyError.notFound(t('demo_rule_group_not_found', id));
  return group;
}

const ruleGroupToDomain = (g: DemoRuleGroup): RuleGroup => ({ id: g.id, title: g.title, description: g.description, order: g.order, active: g.active });

export function ruleGroupList(l: DemoLedger): RuleGroup[] {
  return [...l.ruleGroups].sort((a, b) => a.order - b.order).map(ruleGroupToDomain);
}

function checkRuleGroup(l: DemoLedger, draft: RuleGroupDraft, existingId: string | null): [string, string | null] {
  const errors = new Errors();
  const title = draft.title.replace(/[\r\n\t]/g, ' ').trim();
  if (title === '') errors.add('title', t('demo_group_title_missing'));
  else if (title.length > 100) errors.add('title', t('demo_name_too_long', 100));
  else if (l.ruleGroups.some((g) => g.id !== existingId && eqIgnoreCase(g.title, title))) errors.add('title', t('demo_name_taken'));
  const description = clean(draft.description);
  if (description != null && description.length > 32768) errors.add('description', t('demo_description_too_long', 32768));
  errors.throwIfAny();
  return [title, description];
}

export function createRuleGroup(l: DemoLedger, draft: RuleGroupDraft): RuleGroup {
  const [title, description] = checkRuleGroup(l, draft, null);
  const group: DemoRuleGroup = {
    id: l.nextId(KIND.RULE_GROUP),
    title,
    description,
    order: Math.max(0, ...l.ruleGroups.map((g) => g.order)) + 1,
    active: draft.active ?? true,
  };
  l.ruleGroups.push(group);
  l.invalidate();
  return ruleGroupToDomain(group);
}

export function updateRuleGroup(l: DemoLedger, id: string, draft: RuleGroupDraft): RuleGroup {
  const existing = requireRuleGroup(l, id);
  const [title, description] = checkRuleGroup(l, draft, id);
  const updated = { ...existing, title, description, active: draft.active ?? true };
  l.ruleGroups[l.ruleGroups.findIndex((g) => g.id === id)] = updated;
  l.invalidate();
  return ruleGroupToDomain(updated);
}

/** Deletes the group with all its rules; the other groups are renumbered 1..n. */
export function deleteRuleGroup(l: DemoLedger, id: string): void {
  requireRuleGroup(l, id);
  l.rules = l.rules.filter((r) => r.groupId !== id);
  l.ruleGroups = l.ruleGroups
    .filter((g) => g.id !== id)
    .sort((a, b) => a.order - b.order)
    .map((g, i) => ({ ...g, order: i + 1 }));
  l.invalidate();
}

// =================================================================================================================
// Rules

export function requireRule(l: DemoLedger, id: string): DemoRule {
  const rule = l.rules.find((r) => r.id === id);
  if (!rule) throw FireflyError.notFound(t('demo_rule_not_found', id));
  return rule;
}

export function ruleToDomain(l: DemoLedger, rule: DemoRule): Rule {
  return {
    id: rule.id,
    groupId: rule.groupId,
    groupTitle: l.ruleGroups.find((g) => g.id === rule.groupId)?.title ?? null,
    title: rule.title,
    description: rule.description,
    order: rule.order,
    active: rule.active,
    strict: rule.strict,
    stopProcessing: rule.stopProcessing,
    moment: rule.moment,
    triggers: rule.triggers.map((x) => ({ ...x })),
    actions: rule.actions.map((x) => ({ ...x })),
  };
}

const byOrderThenId = (a: DemoRule, b: DemoRule) => a.order - b.order || idNumber(a.id) - idNumber(b.id);

/** Sorted by group order, then rule order. */
export function ruleList(l: DemoLedger): Rule[] {
  const groupOrder = new Map(l.ruleGroups.map((g) => [g.id, g.order]));
  return [...l.rules]
    .sort(
      (a, b) =>
        (groupOrder.get(a.groupId) ?? Number.MAX_SAFE_INTEGER) - (groupOrder.get(b.groupId) ?? Number.MAX_SAFE_INTEGER) ||
        byOrderThenId(a, b),
    )
    .map((r) => ruleToDomain(l, r));
}

function isValidTriggerValue(type: string, value: string, today: LocalDate): boolean {
  switch (type) {
    case 'amount_less':
    case 'amount_more':
      return DECIMAL.test(value);
    case 'transaction_type':
      return DemoRuleCatalog.transactionTypes.has(value.toLowerCase());
    case 'source_account_id':
    case 'destination_account_id':
      return /^[+-]?\d+$/.test(value) && Number(value) > 0;
    case 'date_before':
    case 'date_after':
      return parseRuleDate(value, today) != null;
    default:
      return true;
  }
}

/** The server checks that the named budget, subscription, account or piggy bank exists. */
function actionValueError(l: DemoLedger, type: string, value: string): string | null {
  switch (type) {
    case 'set_budget':
      return l.budgets.some((b) => eqIgnoreCase(b.name, value)) ? null : t('demo_rule_budget_not_found', value);
    case 'link_to_bill':
      return l.subscriptions.some((s) => eqIgnoreCase(s.name, value)) ? null : t('demo_rule_subscription_not_found', value);
    case 'convert_transfer':
      return l.accounts.some((a) => (a.type === 'ASSET' || a.type === 'LIABILITY') && eqIgnoreCase(a.name, value))
        ? null
        : t('demo_account_name_not_found', value);
    case 'update_piggy':
      return l.piggyBanks.some((p) => eqIgnoreCase(p.name, value)) ? null : t('demo_rule_piggy_bank_not_found', value);
    default:
      return null;
  }
}

/** Validates like POST/PUT /api/v1/rules and returns the normalised triggers and actions. */
function checkRule(l: DemoLedger, draft: RuleDraft, existingId: string | null, today: LocalDate): [RuleTrigger[], RuleAction[]] {
  const errors = new Errors();
  const title = draft.title.trim();
  if (title === '') errors.add('title', t('demo_rule_title_missing'));
  else if (title.length > 100) errors.add('title', t('demo_name_too_long', 100));
  else if (l.rules.some((r) => r.id !== existingId && eqIgnoreCase(r.title, title))) errors.add('title', t('demo_rule_title_taken'));
  if (!l.ruleGroups.some((g) => g.id === draft.groupId)) errors.add('rule_group_id', t('demo_rule_group_unknown'));
  const description = clean(draft.description);
  if (description != null && description.length > 32768) errors.add('description', t('demo_description_too_long', 32768));

  if (draft.triggers.length === 0) errors.add('title', t('demo_rule_no_triggers'));
  else if (!draft.triggers.some((x) => x.active)) errors.add('triggers.0.active', t('demo_rule_no_active_trigger'));
  if (draft.actions.length === 0) errors.add('title', t('demo_rule_no_actions'));
  else if (!draft.actions.some((x) => x.active)) errors.add('actions.0.active', t('demo_rule_no_active_action'));

  const triggers = draft.triggers.map((trigger, i) => {
    const type = trigger.type.trim().toLowerCase();
    const value = trigger.value.trim();
    const noValue = DemoRuleCatalog.noValueTriggers.has(type);
    if (type.startsWith('-') || type === 'user_action' || (!DemoRuleCatalog.valueTriggers.has(type) && !noValue)) {
      errors.add(`triggers.${i}.type`, t('demo_rule_trigger_unknown'));
    } else if (noValue) {
      // The server requires exactly "true" (has_foreign_amount is not checked).
      if (value !== 'true' && type !== 'has_foreign_amount') errors.add(`triggers.${i}.value`, msgInvalidTriggerValue());
    } else if (value === '') {
      errors.add(`triggers.${i}.value`, t('demo_rule_trigger_value_missing'));
    } else if (value.length > 255) {
      errors.add(`triggers.${i}.value`, t('demo_rule_value_too_long'));
    } else if (!isValidTriggerValue(type, value, today)) {
      errors.add(`triggers.${i}.value`, msgInvalidTriggerValue());
    }
    return { ...trigger, type, value: noValue ? 'true' : value };
  });
  const actions = draft.actions.map((action, i) => {
    const type = action.type.trim().toLowerCase();
    const value = action.value.trim();
    if (!DemoRuleCatalog.actions.has(type)) errors.add(`actions.${i}.type`, t('demo_rule_action_unknown'));
    else if (DemoRuleCatalog.valueActions.has(type) && value === '') errors.add(`actions.${i}.value`, t('demo_rule_action_value_missing'));
    else if (value.length > 255) errors.add(`actions.${i}.value`, t('demo_rule_value_too_long'));
    else {
      const error = actionValueError(l, type, value);
      if (error) errors.add(`actions.${i}.value`, error);
    }
    return { ...action, type, value: DemoRuleCatalog.noValueActions.has(type) ? '' : value };
  });
  errors.throwIfAny();
  return [triggers, actions];
}

const nextOrderIn = (l: DemoLedger, groupId: string) =>
  Math.max(0, ...l.rules.filter((r) => r.groupId === groupId).map((r) => r.order)) + 1;

export function createRule(l: DemoLedger, draft: RuleDraft, today: LocalDate): Rule {
  const [triggers, actions] = checkRule(l, draft, null, today);
  const rule: DemoRule = {
    id: l.nextId(KIND.RULE),
    groupId: draft.groupId,
    title: draft.title.trim(),
    description: clean(draft.description),
    order: nextOrderIn(l, draft.groupId),
    active: draft.active ?? true,
    strict: draft.strict ?? true,
    stopProcessing: draft.stopProcessing ?? false,
    moment: draft.moment ?? 'store-journal',
    triggers,
    actions,
  };
  l.rules.push(rule);
  l.invalidate();
  return ruleToDomain(l, rule);
}

/** Replaces all fields, triggers and actions; moving to another group puts the rule at its end. */
export function updateRule(l: DemoLedger, id: string, draft: RuleDraft, today: LocalDate): Rule {
  const existing = requireRule(l, id);
  const [triggers, actions] = checkRule(l, draft, id, today);
  const moved = draft.groupId !== existing.groupId;
  const updated: DemoRule = {
    ...existing,
    groupId: draft.groupId,
    title: draft.title.trim(),
    description: clean(draft.description),
    order: moved ? nextOrderIn(l, draft.groupId) : existing.order,
    active: draft.active ?? true,
    strict: draft.strict ?? true,
    stopProcessing: draft.stopProcessing ?? false,
    moment: draft.moment ?? 'store-journal',
    triggers,
    actions,
  };
  l.rules[l.rules.findIndex((r) => r.id === id)] = updated;
  if (moved) renumberRules(l, existing.groupId);
  l.invalidate();
  return ruleToDomain(l, updated);
}

export function setRuleActive(l: DemoLedger, id: string, active: boolean): Rule {
  const updated = { ...requireRule(l, id), active };
  l.rules[l.rules.findIndex((r) => r.id === id)] = updated;
  l.invalidate();
  return ruleToDomain(l, updated);
}

export function deleteRule(l: DemoLedger, id: string): void {
  const rule = requireRule(l, id);
  l.rules = l.rules.filter((r) => r.id !== id);
  renumberRules(l, rule.groupId);
  l.invalidate();
}

/** Moves the rule [delta] positions inside its group (clamped at both ends). */
export function moveRule(l: DemoLedger, id: string, delta: number): void {
  const rule = requireRule(l, id);
  const siblings = l.rules.filter((r) => r.groupId === rule.groupId).sort(byOrderThenId);
  const from = siblings.findIndex((r) => r.id === id);
  const to = Math.min(Math.max(from + delta, 0), siblings.length - 1);
  const [moved] = siblings.splice(from, 1);
  siblings.splice(to, 0, moved);
  siblings.forEach((sibling, i) => {
    l.rules[l.rules.findIndex((r) => r.id === sibling.id)] = { ...sibling, order: i + 1 };
  });
  l.invalidate();
}

function renumberRules(l: DemoLedger, groupId: string): void {
  l.rules
    .filter((r) => r.groupId === groupId)
    .sort(byOrderThenId)
    .forEach((sibling, i) => {
      l.rules[l.rules.findIndex((r) => r.id === sibling.id)] = { ...sibling, order: i + 1 };
    });
}

// =================================================================================================================
// Test and apply

/**
 * The splits in [start]..[end] the rule matches: with strict all active triggers must match the same split, otherwise
 * any of them (a trigger with stop_processing ends the search once it found something). Active flags of the rule and
 * its group are not checked, like the server's test endpoint.
 */
export function matchingSplits(l: DemoLedger, rule: DemoRule, start: LocalDate, end: LocalDate, today: LocalDate): DemoSplitRef[] {
  const candidates = l.index.splitsIn(start, end);
  const triggers = rule.triggers.filter((x) => x.active);
  if (rule.strict) return candidates.filter((ref) => triggers.every((x) => evaluate(l, x, ref, today)));
  const found = new Set<DemoSplitRef>();
  for (const trigger of triggers) {
    const matches = candidates.filter((ref) => evaluate(l, trigger, ref, today));
    for (const m of matches) found.add(m);
    if (trigger.stopProcessing && matches.length > 0) break;
  }
  return candidates.filter((ref) => found.has(ref));
}

/** Groups containing [splits], newest first. */
function groupsOf(l: DemoLedger, splits: Iterable<DemoSplitRef>): TransactionGroup[] {
  const ids = new Set<string>();
  for (const ref of splits) ids.add(ref.group.id);
  return l.index.newestFirst.filter((g) => ids.has(g.id));
}

export function testRule(l: DemoLedger, id: string, start: LocalDate, end: LocalDate, today: LocalDate): TransactionGroup[] {
  return groupsOf(l, matchingSplits(l, requireRule(l, id), start, end, today));
}

const activeRulesOf = (l: DemoLedger, groupId: string) => l.rules.filter((r) => r.groupId === groupId && r.active).sort(byOrderThenId);

/** Union of the matches of the group's active rules (empty when it has none). */
export function testRuleGroup(l: DemoLedger, id: string, start: LocalDate, end: LocalDate, today: LocalDate): TransactionGroup[] {
  requireRuleGroup(l, id);
  const found = new Set<DemoSplitRef>();
  for (const rule of activeRulesOf(l, id)) for (const ref of matchingSplits(l, rule, start, end, today)) found.add(ref);
  return groupsOf(l, found);
}

/** Runs the rule's active actions on its matches. An inactive rule does nothing (like the server). */
export function applyRule(l: DemoLedger, id: string, start: LocalDate, end: LocalDate, today: LocalDate): void {
  const rule = requireRule(l, id);
  if (!rule.active) return;
  applyActions(l, rule, matchingSplits(l, rule, start, end, today), today);
}

/** Runs the group's active rules one after another (stop_processing is ignored, as by the server's trigger). */
export function applyRuleGroup(l: DemoLedger, id: string, start: LocalDate, end: LocalDate, today: LocalDate): void {
  requireRuleGroup(l, id);
  for (const rule of activeRulesOf(l, id)) applyActions(l, rule, matchingSplits(l, rule, start, end, today), today);
}

// ---- Triggers

function evaluateText(operator: string, actual: string | null | undefined, value: string): boolean {
  if (actual == null) return false;
  const a = actual.toLowerCase();
  const v = value.toLowerCase();
  switch (operator) {
    case '_is':
      return a === v;
    case '_contains':
      return a.includes(v);
    case '_starts':
      return a.startsWith(v);
    case '_ends':
      return a.endsWith(v);
    default:
      return false;
  }
}

/** Whether [trigger] matches the split, honouring "prohibited". Unsupported triggers never match. */
export function evaluate(l: DemoLedger, trigger: RuleTrigger, ref: DemoSplitRef, today: LocalDate): boolean {
  const result = triggerMatches(l, trigger.type, trigger.value, ref, today);
  if (result == null) return false;
  return trigger.prohibited ? !result : result;
}

const CASH_TYPE = 'Cash account';

const idList = (value: string) => new Set(value.split(',').map((x) => x.trim()).filter(Boolean));

function currencyMatches(currency: Currency, value: string): boolean {
  const c = value.trim();
  return eqIgnoreCase(currency.code, c) || eqIgnoreCase(currency.name, c) || eqIgnoreCase(`${currency.name} (${currency.code})`, c);
}

function accountNumberMatches(l: DemoLedger, accountId: string | null, suffix: string, value: string): boolean {
  const account = l.findAccount(accountId);
  if (!account) return false;
  return evaluateText(suffix, account.accountNumber, value) || evaluateText(suffix, account.iban, value);
}

/** Null for triggers the demo does not support (or does not have data for). */
function triggerMatches(l: DemoLedger, type: string, value: string, ref: DemoSplitRef, today: LocalDate): boolean | null {
  const split = ref.split;
  const group = ref.group;
  const blank = (s: string | null) => s == null || s.trim() === '';
  const withAmount = (test: (limit: Big) => boolean): boolean | null => {
    const limit = parseAmount(value);
    return limit == null ? null : test(limit);
  };
  const withDate = (test: (date: LocalDate) => boolean): boolean | null => {
    const date = parseRuleDate(value, today);
    return date == null ? null : test(date);
  };
  switch (type) {
    case 'exists':
      return true;
    case 'has_no_category':
      return split.categoryId == null;
    case 'has_any_category':
      return split.categoryId != null;
    case 'has_no_budget':
      return split.budgetId == null;
    case 'has_any_budget':
      return split.budgetId != null;
    case 'has_no_bill':
      return split.subscriptionId == null;
    case 'has_any_bill':
      return split.subscriptionId != null;
    case 'has_no_tag':
      return split.tags.length === 0;
    case 'has_any_tag':
      return split.tags.length > 0;
    case 'any_notes':
      return !blank(split.notes);
    case 'no_notes':
      return blank(split.notes);
    case 'reconciled':
      return split.reconciled;
    case 'has_attachments':
      return split.hasAttachments;
    case 'has_no_attachments':
      return !split.hasAttachments;
    case 'source_is_cash':
      return split.sourceType === CASH_TYPE;
    case 'destination_is_cash':
      return split.destinationType === CASH_TYPE;
    case 'account_is_cash':
      return split.sourceType === CASH_TYPE || split.destinationType === CASH_TYPE;
    case 'has_foreign_amount':
      return split.foreignAmount != null && !split.foreignAmount.eq(0);
    case 'any_external_url':
    case 'any_external_id':
      return false;
    case 'no_external_url':
    case 'no_external_id':
      return true;
    case 'tag_is_not':
      return !split.tags.some((x) => eqIgnoreCase(x, value));
    case 'transaction_type':
      return eqIgnoreCase(TRANSACTION_TYPE_API[split.type], value.trim());
    case 'currency_is':
      return currencyMatches(split.currency, value);
    case 'foreign_currency_is':
      return split.foreignCurrency != null && currencyMatches(split.foreignCurrency, value);
    case 'amount_is':
      return withAmount((x) => split.amount.eq(x));
    case 'amount_less':
      return withAmount((x) => split.amount.lte(x));
    case 'amount_more':
      return withAmount((x) => split.amount.gte(x));
    case 'foreign_amount_is':
      return withAmount((x) => split.foreignAmount != null && split.foreignAmount.eq(x));
    case 'foreign_amount_less':
      return withAmount((x) => split.foreignAmount != null && split.foreignAmount.lte(x));
    case 'foreign_amount_more':
      return withAmount((x) => split.foreignAmount != null && split.foreignAmount.gte(x));
    case 'date_on':
      return withDate((d) => ref.day === d);
    case 'date_before':
      return withDate((d) => ref.day <= d);
    case 'date_after':
      return withDate((d) => ref.day >= d);
    case 'account_id': {
      const ids = idList(value);
      return (split.sourceId != null && ids.has(split.sourceId)) || (split.destinationId != null && ids.has(split.destinationId));
    }
    case 'source_account_id':
      return split.sourceId === value.trim();
    case 'destination_account_id':
      return split.destinationId === value.trim();
    case 'id':
      return idList(value).has(group.id);
    case 'journal_id':
      return idList(value).has(split.journalId);
    case 'recurrence_id':
      return l.recurrenceOfGroup.get(group.id) === value.trim();
  }
  const suffix = DemoRuleCatalog.textSuffixes.find((s) => type.endsWith(s));
  if (!suffix) return null;
  switch (type.slice(0, -suffix.length)) {
    case 'description':
      return evaluateText(suffix, split.description, value);
    case 'notes':
      return evaluateText(suffix, split.notes, value);
    case 'source_account':
      return evaluateText(suffix, split.sourceName, value);
    case 'destination_account':
      return evaluateText(suffix, split.destinationName, value);
    case 'account':
      return evaluateText(suffix, split.sourceName, value) || evaluateText(suffix, split.destinationName, value);
    case 'source_account_nr':
      return accountNumberMatches(l, split.sourceId, suffix, value);
    case 'destination_account_nr':
      return accountNumberMatches(l, split.destinationId, suffix, value);
    case 'account_nr':
      return accountNumberMatches(l, split.sourceId, suffix, value) || accountNumberMatches(l, split.destinationId, suffix, value);
    case 'category':
      return evaluateText(suffix, split.categoryName, value);
    case 'budget':
      return evaluateText(suffix, split.budgetName, value);
    case 'bill':
      return evaluateText(suffix, split.subscriptionName, value);
    case 'tag':
      return split.tags.some((x) => evaluateText(suffix, x, value));
    // External ids, references, URLs and attachments are not part of the demo data.
    case 'external_id':
    case 'internal_reference':
    case 'external_url':
    case 'attachment_name':
      return false;
    default:
      return null;
  }
}

// ---- Actions

type ActionResult = { kind: 'unchanged' } | { kind: 'changed'; split: TransactionSplit } | { kind: 'deleted' };

const UNCHANGED: ActionResult = { kind: 'unchanged' };
const changedIf = (original: TransactionSplit, updated: TransactionSplit): ActionResult =>
  sameSplit(original, updated) ? UNCHANGED : { kind: 'changed', split: updated };

/** Applies the active actions of [rule] to each matched split, group by group. */
function applyActions(l: DemoLedger, rule: DemoRule, matches: DemoSplitRef[], today: LocalDate): void {
  const actions = rule.actions.filter((x) => x.active);
  const journalsByGroup = new Map<string, Set<string>>();
  for (const ref of matches) {
    const set = journalsByGroup.get(ref.group.id);
    if (set) set.add(ref.split.journalId);
    else journalsByGroup.set(ref.group.id, new Set([ref.split.journalId]));
  }
  for (const [groupId, journalIds] of journalsByGroup) {
    const group = l.groups.find((g) => g.id === groupId);
    if (!group) continue;
    const isSplitGroup = group.splits.length > 1;
    const splits = [...group.splits];
    for (const journalId of journalIds) {
      const position = splits.findIndex((s) => s.journalId === journalId);
      if (position < 0) continue;
      let split: TransactionSplit | null = splits[position];
      for (const action of actions) {
        if (split == null) break;
        const result = applyAction(l, action, split, isSplitGroup, today);
        if (result.kind === 'deleted') split = null;
        else if (result.kind === 'changed') {
          split = result.split;
          if (action.stopProcessing) break;
        }
      }
      if (split == null) splits.splice(position, 1);
      else splits[position] = split;
    }
    l.replaceGroup({ ...group, splits: splits.map((s, i) => (s.order === i ? s : { ...s, order: i })) });
  }
}

function applyAction(l: DemoLedger, action: RuleAction, split: TransactionSplit, isSplitGroup: boolean, today: LocalDate): ActionResult {
  const value = action.value.trim();
  switch (action.type) {
    case 'set_category': {
      if (value === '') return UNCHANGED;
      const category = l.categoryNamed(value);
      return changedIf(split, { ...split, categoryId: category.id, categoryName: category.name });
    }
    case 'clear_category':
      return changedIf(split, { ...split, categoryId: null, categoryName: null });
    case 'set_budget': {
      const budget = l.budgets.find((b) => eqIgnoreCase(b.name, value));
      if (!budget || split.type !== 'WITHDRAWAL') return UNCHANGED;
      return changedIf(split, { ...split, budgetId: budget.id, budgetName: budget.name });
    }
    case 'clear_budget':
      return changedIf(split, { ...split, budgetId: null, budgetName: null });
    case 'add_tag':
      if (value === '' || split.tags.some((x) => eqIgnoreCase(x, value))) return UNCHANGED;
      return { kind: 'changed', split: { ...split, tags: [...split.tags, l.tagNamed(value).name] } };
    case 'remove_tag':
      return changedIf(split, { ...split, tags: split.tags.filter((x) => !eqIgnoreCase(x, value)) });
    case 'remove_all_tags':
      return changedIf(split, { ...split, tags: [] });
    case 'set_description':
      return value === '' ? UNCHANGED : changedIf(split, { ...split, description: value });
    // Not in the v6.7.15 catalogue (validation refuses them); kept for completeness.
    case 'append_description':
      return changedIf(split, { ...split, description: split.description + value });
    case 'prepend_description':
      return changedIf(split, { ...split, description: value + split.description });
    case 'set_notes':
      return changedIf(split, { ...split, notes: value === '' ? null : value });
    case 'clear_notes':
      return changedIf(split, { ...split, notes: null });
    case 'link_to_bill': {
      const subscription = l.subscriptions.find((s) => eqIgnoreCase(s.name, value));
      if (!subscription || split.type !== 'WITHDRAWAL') return UNCHANGED;
      return changedIf(split, { ...split, subscriptionId: subscription.id, subscriptionName: subscription.name });
    }
    case 'set_destination_account':
      return setDestination(l, split, value);
    case 'set_source_account':
      return setSource(l, split, value);
    case 'set_source_to_cash': {
      if (split.type !== 'DEPOSIT') return UNCHANGED;
      const cash = l.accountNamed(demoCashAccountName(), 'CASH');
      return changedIf(split, { ...split, sourceId: cash.id, sourceName: cash.name, sourceType: displayType(cash) });
    }
    case 'set_destination_to_cash': {
      if (split.type !== 'WITHDRAWAL') return UNCHANGED;
      const cash = l.accountNamed(demoCashAccountName(), 'CASH');
      return changedIf(split, { ...split, destinationId: cash.id, destinationName: cash.name, destinationType: displayType(cash) });
    }
    case 'switch_accounts':
      if (split.type !== 'TRANSFER' || isSplitGroup || split.foreignAmount != null) return UNCHANGED;
      return changedIf(split, {
        ...split,
        sourceId: split.destinationId,
        sourceName: split.destinationName,
        sourceType: split.destinationType,
        destinationId: split.sourceId,
        destinationName: split.sourceName,
        destinationType: split.sourceType,
      });
    case 'set_amount': {
      const parsed = parseAmount(value);
      const amount = parsed != null ? money(parsed) : null;
      if (amount == null || amount.eq(0) || isSplitGroup || split.foreignAmount != null) return UNCHANGED;
      return changedIf(split, { ...split, amount });
    }
    case 'set_transaction_date': {
      const date = parseRuleDate(value, today);
      if (date == null) return UNCHANGED;
      // Keep the time and the offset of the original timestamp.
      return changedIf(split, { ...split, date: date + split.date.slice(10) });
    }
    case 'delete_transaction':
      return { kind: 'deleted' };
    // convert_withdrawal, convert_deposit, convert_transfer and update_piggy are not simulated in the demo.
    default:
      return UNCHANGED;
  }
}

/** Withdrawals get an expense account (created when missing); deposits and transfers need an existing asset account. */
function setDestination(l: DemoLedger, split: TransactionSplit, name: string): ActionResult {
  if (name === '') return UNCHANGED;
  let target = null;
  if (split.type === 'WITHDRAWAL') target = l.accountNamed(name, 'EXPENSE');
  else if (split.type === 'DEPOSIT' || split.type === 'TRANSFER') {
    target = l.accounts.find((a) => a.type === 'ASSET' && eqIgnoreCase(a.name, name)) ?? null;
  }
  if (!target || target.id === split.sourceId) return UNCHANGED;
  const ownSide = split.type === 'DEPOSIT' || split.type === 'TRANSFER';
  if (ownSide && target.currency.code !== split.currency.code && split.foreignAmount == null) return UNCHANGED;
  return changedIf(split, { ...split, destinationId: target.id, destinationName: target.name, destinationType: displayType(target) });
}

/** Withdrawals and transfers need an existing asset account in the same currency; deposits get a revenue account. */
function setSource(l: DemoLedger, split: TransactionSplit, name: string): ActionResult {
  if (name === '') return UNCHANGED;
  let target = null;
  if (split.type === 'DEPOSIT') target = l.accountNamed(name, 'REVENUE');
  else if (split.type === 'WITHDRAWAL' || split.type === 'TRANSFER') {
    const found = l.accounts.find((a) => a.type === 'ASSET' && eqIgnoreCase(a.name, name));
    target = found && found.currency.code === split.currency.code ? found : null;
  }
  if (!target || target.id === split.destinationId) return UNCHANGED;
  return changedIf(split, { ...split, sourceId: target.id, sourceName: target.name, sourceType: displayType(target) });
}

