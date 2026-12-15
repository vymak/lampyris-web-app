/*
 * Mapping of the management answers to the domain model (Android: ManagementMappers.kt), defensive like mappers.ts:
 * a missing optional value becomes null/empty/default instead of failing the response.
 */
import { ZERO, type Big } from '@/lib/decimal';
import { nextOccurrence } from '@/domain/models';
import {
  transactionTypeFromApi,
  type AccountDraft, type AccountRole, type AutoBudgetType, type Budget, type BudgetDraft, type BudgetPeriod, type Currency,
  type InterestPeriod, type LiabilityDirection, type LiabilityType, type ObjectGroup, type PiggyBankDraft, type Recurrence,
  type RecurrenceRepetition, type RecurrenceTransaction, type RepeatFrequency, type RepetitionType, type Rule,
  type RuleGroup, type RuleTriggerMoment, type SubscriptionDraft, type WeekendHandling,
} from '@/domain/models';
import { epochMillis, type LocalDate } from '@/lib/dates';
import { bool, int, longOrNull, objects, str, strings, text, type Resource } from './dto';
import { parseDateTime, parseLocalDate } from './apiDates';
import { DEFAULT_DECIMALS, MAX_DECIMALS, accountTypeOf, amountOf, budgetsOf, currencyFields, scaledTo, toCurrency } from './mappers';

const clampDecimals = (d: number) => Math.min(MAX_DECIMALS, Math.max(0, d));
const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// ---- API values of the domain enums ----

const ACCOUNT_ROLES: AccountRole[] = ['defaultAsset', 'sharedAsset', 'savingAsset', 'ccAsset', 'cashWalletAsset'];
const REPEAT_FREQUENCIES: RepeatFrequency[] = ['weekly', 'monthly', 'quarterly', 'half-year', 'yearly'];
const REPETITION_TYPES: RepetitionType[] = ['daily', 'weekly', 'ndom', 'monthly', 'yearly'];

export const accountRoleFromApi = (v: unknown): AccountRole | null => ACCOUNT_ROLES.find((r) => r === str(v)) ?? null;

export function liabilityTypeFromApi(v: unknown): LiabilityType | null {
  const s = str(v)?.toLowerCase();
  return s === 'loan' || s === 'debt' || s === 'mortgage' ? s : null;
}

export function liabilityDirectionFromApi(v: unknown): LiabilityDirection | null {
  const s = str(v)?.toLowerCase();
  return s === 'credit' || s === 'debit' ? s : null;
}

/** Only these three are accepted by PUT; older values (weekly, quarterly, half-year) stay null. */
export function interestPeriodFromApi(v: unknown): InterestPeriod | null {
  const s = str(v);
  return s === 'daily' || s === 'monthly' || s === 'yearly' ? s : null;
}

/** The server reports "no auto-budget" as null (never "none"). */
export function autoBudgetTypeFromApi(v: unknown): AutoBudgetType {
  const s = str(v);
  return s === 'reset' || s === 'rollover' || s === 'adjusted' || s === 'none' ? s : 'none';
}

/** Budgets write half_year with an underscore; half-year is read too. */
export function budgetPeriodFromApi(v: unknown): BudgetPeriod | null {
  const s = str(v);
  if (s === 'half-year') return 'half_year';
  return s === 'daily' || s === 'weekly' || s === 'monthly' || s === 'quarterly' || s === 'half_year' || s === 'yearly' ? s : null;
}

export const repeatFrequencyFromApi = (v: unknown): RepeatFrequency | null => REPEAT_FREQUENCIES.find((f) => f === str(v)) ?? null;

export function ruleTriggerMomentFromApi(v: unknown): RuleTriggerMoment {
  const s = str(v);
  return s === 'update-journal' || s === 'manual-activation' ? s : 'store-journal';
}

export const repetitionTypeFromApi = (v: unknown): RepetitionType | null => REPETITION_TYPES.find((x) => x === str(v)) ?? null;

export function weekendFromApi(v: unknown): WeekendHandling {
  const n = int(v);
  return n === 1 || n === 2 || n === 3 || n === 4 ? n : 1;
}

// ------------------------------------------------------------------------------------------------------ Accounts

/** Amount of the stored opening balance, or null without one ("0" and a missing date both mean none). */
export function openingBalanceAmount(detail: Record<string, unknown>): Big | null {
  if (!text(detail.opening_balance_date)) return null;
  const amount = amountOf(detail.opening_balance);
  return amount && !amount.eq(0) ? amount : null;
}

/**
 * Prefilled editor input of an existing account (GET accounts/{id}). Liability opening balances are POSITIVE (the
 * direction gives the sign, as the API expects on write). groupTitle is the current group title or "" (not grouped).
 * Values the editor cannot represent stay null (e.g. an interest period PUT no longer accepts).
 */
export function toAccountDraft(r: Resource): AccountDraft {
  const a = r.attributes;
  const type = accountTypeOf(a.type);
  const decimals = clampDecimals(int(a.currency_decimal_places) ?? DEFAULT_DECIMALS);
  const isAsset = type === 'ASSET';
  const isLiability = type === 'LIABILITY';
  const rawOpening = openingBalanceAmount(a);
  const opening = rawOpening ? scaledTo(isLiability ? rawOpening.abs() : rawOpening, decimals) : null;
  const role = isAsset ? accountRoleFromApi(a.account_role) : null;
  const virtual = amountOf(a.virtual_balance);
  return {
    name: str(a.name) ?? '',
    type,
    role,
    currencyCode: isAsset || isLiability ? text(a.currency_code) : null,
    iban: text(a.iban),
    bic: text(a.bic),
    accountNumber: text(a.account_number),
    openingBalance: isAsset || isLiability ? opening : null,
    openingBalanceDate: (isAsset || isLiability) && opening ? parseLocalDate(a.opening_balance_date) : null,
    virtualBalance: isAsset && virtual && !virtual.eq(0) ? scaledTo(virtual, decimals) : null,
    active: bool(a.active) ?? true,
    includeInNetWorth: bool(a.include_net_worth) ?? true,
    notes: text(a.notes),
    monthlyPaymentDate: role === 'ccAsset' ? parseLocalDate(a.monthly_payment_date) : null,
    liabilityType: isLiability ? liabilityTypeFromApi(a.liability_type) : null,
    liabilityDirection: isLiability ? liabilityDirectionFromApi(a.liability_direction) : null,
    interest: isLiability ? amountOf(a.interest) : null,
    interestPeriod: isLiability ? interestPeriodFromApi(a.interest_period) : null,
    groupTitle: text(a.object_group_title) ?? '',
  };
}

// ---------------------------------------------------------------------------------------------------- Currencies

/** Currencies with a code; enabled ones (used by the user's administration) first, then by code. */
export function currenciesOf(resources: Resource[]): Currency[] {
  const seen = new Set<string>();
  return resources
    .flatMap((r) => {
      const c = toCurrency(r);
      return c ? [{ c, enabled: bool(r.attributes.enabled) === true }] : [];
    })
    .filter(({ c }) => (seen.has(c.code) ? false : (seen.add(c.code), true)))
    .sort((x, y) => Number(y.enabled) - Number(x.enabled) || cmpStr(x.c.code, y.c.code))
    .map(({ c }) => c);
}

export function toObjectGroup(r: Resource): ObjectGroup {
  return { id: r.id, title: str(r.attributes.title) ?? '', order: int(r.attributes.order) ?? 0 };
}

// ------------------------------------------------------------------------------------------------------- Budgets

/** A single budget without a period: spent and limits are empty. */
export function toBudget(r: Resource): Budget {
  return budgetsOf([r], [])[0];
}

export function toBudgetDraft(r: Resource): BudgetDraft {
  const a = r.attributes;
  const autoType = autoBudgetTypeFromApi(a.auto_budget_type);
  const decimals = clampDecimals(int(a.currency_decimal_places) ?? int(a.primary_currency_decimal_places) ?? DEFAULT_DECIMALS);
  const hasAuto = autoType !== 'none';
  const amount = amountOf(a.auto_budget_amount);
  return {
    name: str(a.name) ?? '',
    active: bool(a.active) ?? true,
    notes: text(a.notes),
    autoBudgetType: autoType,
    autoBudgetAmount: hasAuto && amount ? scaledTo(amount, decimals) : null,
    autoBudgetPeriod: budgetPeriodFromApi(a.auto_budget_period) ?? 'monthly',
    autoBudgetCurrencyCode: hasAuto ? text(a.currency_code) : null,
  };
}

// ------------------------------------------------------------------------------------------------- Subscriptions

/**
 * Placeholder frequency of a subscription whose stored repeat_freq the API cannot write (only "daily");
 * unsupportedFrequency then holds the stored value and the editor asks for a new frequency.
 */
export const UNSUPPORTED_FREQUENCY_PLACEHOLDER: RepeatFrequency = 'weekly';

/** [fallbackDate] is used only when the server sends no first date (never observed). */
export function toSubscriptionDraft(r: Resource, fallbackDate: LocalDate): SubscriptionDraft {
  const a = r.attributes;
  const decimals = clampDecimals(int(a.currency_decimal_places) ?? DEFAULT_DECIMALS);
  const min = scaledTo(amountOf(a.amount_min) ?? ZERO, decimals);
  const max = amountOf(a.amount_max);
  const stored = text(a.repeat_freq);
  return {
    name: str(a.name) ?? '',
    amountMin: min,
    amountMax: max ? scaledTo(max, decimals) : min,
    date: parseLocalDate(a.date) ?? fallbackDate,
    repeatFrequency: repeatFrequencyFromApi(a.repeat_freq) ?? UNSUPPORTED_FREQUENCY_PLACEHOLDER,
    skip: int(a.skip) ?? 0,
    endDate: parseLocalDate(a.end_date),
    extensionDate: parseLocalDate(a.extension_date),
    active: bool(a.active) ?? true,
    currencyCode: text(a.currency_code),
    notes: text(a.notes),
    groupTitle: text(a.object_group_title) ?? '',
    unsupportedFrequency: stored && repeatFrequencyFromApi(stored) === null ? stored : null,
  };
}

// --------------------------------------------------------------------------------------------------- Piggy banks

/** targetAmount is null without a target (the server stores 0 and returns null). */
export function toPiggyBankDraft(r: Resource): PiggyBankDraft {
  const a = r.attributes;
  const decimals = clampDecimals(int(a.currency_decimal_places) ?? DEFAULT_DECIMALS);
  const target = amountOf(a.target_amount);
  return {
    name: str(a.name) ?? '',
    accountIds: [...new Set(objects(a.accounts).map((x) => text(x.account_id)).filter((id): id is string => id !== null))],
    targetAmount: target && target.gt(0) ? scaledTo(target, decimals) : null,
    currencyId: text(a.currency_id),
    startDate: parseLocalDate(a.start_date),
    targetDate: parseLocalDate(a.target_date),
    notes: text(a.notes),
    groupTitle: text(a.object_group_title) ?? '',
  };
}

// --------------------------------------------------------------------------------------------------------- Rules

const HTML_ENTITY = /&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|amp|lt|gt|quot|apos);/g;

/**
 * Undoes the server's HTML escaping of rule descriptions (Laravel `e()`: `&amp; &lt; &gt; &quot; &#039;`) in ONE pass,
 * so "&amp;lt;" becomes "&lt;" (the text the user typed), never "<".
 */
export function htmlUnescape(value: string): string {
  return value.replace(HTML_ENTITY, (match, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
        return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
    }
  });
}

/** Titles and descriptions of rule groups are NOT HTML-escaped. */
export function toRuleGroup(r: Resource): RuleGroup {
  const a = r.attributes;
  return { id: r.id, title: str(a.title) ?? '', description: text(a.description), order: int(a.order) ?? 0, active: bool(a.active) ?? true };
}

/** Trigger key the server keeps internally for the rule moment; never shown nor sent. */
export const USER_ACTION_TRIGGER = 'user_action';

function byStoredOrder<T extends Record<string, unknown>>(items: T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((x, y) => (int(x.item.order) ?? Number.MAX_SAFE_INTEGER) - (int(y.item.order) ?? Number.MAX_SAFE_INTEGER) || x.index - y.index)
    .map(({ item }) => item);
}

/**
 * Triggers and actions in their stored order; the description (HTML-escaped by the server) is unescaped. `trigger`
 * is the moment; order is 1-based within the group and may have gaps.
 */
export function toRule(r: Resource): Rule {
  const a = r.attributes;
  const description = str(a.description);
  return {
    id: r.id,
    groupId: text(a.rule_group_id) ?? '',
    groupTitle: text(a.rule_group_title),
    title: str(a.title) ?? '',
    description: description !== null ? text(htmlUnescape(description)) : null,
    order: int(a.order) ?? 0,
    active: bool(a.active) ?? true,
    strict: bool(a.strict) ?? false,
    stopProcessing: bool(a.stop_processing) ?? false,
    moment: ruleTriggerMomentFromApi(a.trigger),
    triggers: byStoredOrder(objects(a.triggers))
      .filter((x) => str(x.type)?.trim() && str(x.type) !== USER_ACTION_TRIGGER)
      .map((x) => ({
        type: str(x.type)!.trim(),
        value: str(x.value) ?? '',
        prohibited: bool(x.prohibited) ?? false,
        active: bool(x.active) ?? true,
        stopProcessing: bool(x.stop_processing) ?? false,
      })),
    actions: byStoredOrder(objects(a.actions))
      .filter((x) => str(x.type)?.trim())
      .map((x) => ({
        type: str(x.type)!.trim(),
        value: str(x.value) ?? '',
        active: bool(x.active) ?? true,
        stopProcessing: bool(x.stop_processing) ?? false,
      })),
  };
}

/**
 * The server's order of the rules of ONE group (RuleGroupRepository::resetRuleOrder: order ASC, title DESC,
 * updated_at DESC). PUT rules/{id} renumbers the group in exactly this order before it moves the rule.
 */
export function serverRuleOrder(x: Resource, y: Resource): number {
  const order = (r: Resource) => int(r.attributes.order) ?? Number.MAX_SAFE_INTEGER;
  const updated = (r: Resource) => {
    const d = parseDateTime(r.attributes.updated_at);
    return d ? epochMillis(d) : null;
  };
  const ux = updated(x);
  const uy = updated(y);
  return (
    order(x) - order(y) ||
    cmpStr(str(y.attributes.title) ?? '', str(x.attributes.title) ?? '') ||
    // Descending with nulls last (Kotlin compareValues puts null first, reversed).
    (ux === uy ? 0 : ux === null ? 1 : uy === null ? -1 : uy - ux)
  );
}

const MAX = Number.MAX_SAFE_INTEGER;

/** All rules by group order (groups unknown to [groupOrder] last), then rule order, title (as the server), id. */
export function sortRules(rules: Rule[], groupOrder: Map<string, number>): Rule[] {
  return [...rules].sort(
    (x, y) =>
      (groupOrder.get(x.groupId) ?? MAX) - (groupOrder.get(y.groupId) ?? MAX) ||
      (longOrNull(x.groupId) ?? MAX) - (longOrNull(y.groupId) ?? MAX) ||
      x.order - y.order ||
      cmpStr(y.title, x.title) ||
      (longOrNull(x.id) ?? MAX) - (longOrNull(y.id) ?? MAX),
  );
}

// --------------------------------------------------------------------------------------------------- Recurrences

/**
 * Null when the first date is unreadable. Occurrences are cleaned: none for an INACTIVE recurrence (the cron would not
 * create them), none before the first date or after repeat_until, sorted. An empty or "" foreign amount means none.
 */
export function toRecurrence(r: Resource): Recurrence | null {
  const a = r.attributes;
  const firstDate = parseLocalDate(a.first_date);
  if (!firstDate) return null;
  const active = bool(a.active) ?? true;
  const repeatUntil = parseLocalDate(a.repeat_until);
  const repetitions: RecurrenceRepetition[] = objects(a.repetitions).flatMap((rep) => {
    const type = repetitionTypeFromApi(str(rep.type)?.trim());
    if (!type) return [];
    const occurrences = active
      ? [...new Set(strings(rep.occurrences).map(parseLocalDate).filter((d): d is string => d !== null))]
          .filter((d) => d >= firstDate && (repeatUntil === null || d <= repeatUntil))
          .sort(cmpStr)
      : [];
    return [{
      id: text(rep.id),
      type,
      moment: str(rep.moment)?.trim() ?? '',
      skip: int(rep.skip) ?? 0,
      weekend: weekendFromApi(rep.weekend),
      description: text(rep.description),
      occurrences,
    }];
  });
  const transactions: RecurrenceTransaction[] = objects(a.transactions).map((x) => {
    const currency = currencyFields(x);
    const amount = amountOf(x.amount)?.abs() ?? ZERO;
    const foreign = amountOf(x.foreign_amount)?.abs() ?? null;
    return {
      id: text(x.id),
      amount: scaledTo(amount, currency?.decimals ?? DEFAULT_DECIMALS),
      currency,
      foreignAmount: foreign && !foreign.eq(0) ? foreign : null,
      foreignCurrencyCode: text(x.foreign_currency_code),
      description: str(x.description) ?? '',
      sourceId: text(x.source_id),
      sourceName: text(x.source_name),
      destinationId: text(x.destination_id),
      destinationName: text(x.destination_name),
      categoryId: text(x.category_id),
      categoryName: text(x.category_name),
      budgetId: text(x.budget_id),
      budgetName: text(x.budget_name),
      subscriptionId: text(x.subscription_id),
      subscriptionName: text(x.subscription_name),
      piggyBankId: text(x.piggy_bank_id),
      tags: strings(x.tags).map((tag) => text(tag)).filter((tag): tag is string => tag !== null),
    };
  });
  const count = int(a.nr_of_repetitions);
  return {
    id: r.id,
    type: transactionTypeFromApi(str(a.type)),
    title: str(a.title) ?? '',
    description: text(a.description),
    firstDate,
    latestDate: parseLocalDate(a.latest_date),
    repeatUntil,
    nrOfRepetitions: count !== null && count > 0 ? count : null,
    applyRules: bool(a.apply_rules) ?? true,
    active,
    notes: text(a.notes),
    repetitions,
    transactions,
  };
}

/** By next occurrence (recurrences without one last), then title. */
export function sortRecurrences(recurrences: Recurrence[]): Recurrence[] {
  return [...recurrences].sort((x, y) => {
    const nx = nextOccurrence(x);
    const ny = nextOccurrence(y);
    return (
      Number(nx === null) - Number(ny === null) ||
      cmpStr(nx ?? '', ny ?? '') ||
      cmpStr(x.title.toLowerCase(), y.title.toLowerCase()) ||
      cmpStr(x.id, y.id)
    );
  });
}
