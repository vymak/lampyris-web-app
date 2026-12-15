/*
 * Request bodies of the management writes (Android: ManagementWriteRequests.kt; server rules in
 * docs/API_MANAGEMENT_NOTES.md, whose "Reviewer corrections" win). Input problems the server would reject, or that
 * would silently lose data, are reported as FireflyError 'validation' with the API field key BEFORE anything is sent.
 *
 * Draft semantics: a draft is the COMPLETE desired state (null/blank = none), except where the domain says "null =
 * unchanged" (group titles, currency codes on update). In the bodies an omitted key means unchanged and an explicit
 * JSON null clears: values the API cannot clear are never sent as null, and PUT bodies never contain `type` or other
 * keys whose explicit null would wipe data.
 */
import { FireflyError } from '@/domain/errors';
import type {
  AccountDraft, BudgetDraft, CategoryDraft, LiabilityDirection, PiggyBankDraft, RecurrenceDraft, RuleDraft,
  RuleGroupDraft, SubscriptionDraft, TagDraft, TransactionType,
} from '@/domain/models';
import { t } from '@/i18n/i18n';
import { Big, ZERO } from '@/lib/decimal';
import type { LocalDate } from '@/lib/dates';
import { transactionTypeFromApi } from '@/domain/models';
import { objects, str, text, type Obj } from './dto';
import { parseLocalDate } from './apiDates';
import { accountTypeOf, amountOf } from './mappers';
import { accountRoleFromApi, liabilityDirectionFromApi, openingBalanceAmount, USER_ACTION_TRIGGER } from './managementMappers';

export type JsonBody = Record<string, unknown>;

/** DB column size of rule trigger and action values (validation allows more, the DB does not). */
export const MAX_RULE_VALUE_LENGTH = 255;
/** Upper bound the server accepts for amounts (IsValidPositiveAmount). */
const MAX_AMOUNT = new Big('10019092020');
const DEFAULT_ZOOM_LEVEL = 6;

export function validation(field: string, message: string): FireflyError {
  return FireflyError.validation(message, { [field]: [message] });
}

/** Trimmed, null when blank. */
const txt = (value: string | null | undefined): string | null => {
  const s = value?.trim();
  return s ? s : null;
};

/** Plain decimal string with a dot, never an exponent; amounts beyond the server limit are rejected. */
function plain(amount: Big, field: string): string {
  if (amount.abs().gte(MAX_AMOUNT)) throw validation(field, t('data_amount_too_high'));
  return amount.toFixed();
}

function requireLength(value: string, field: string, maxLength: number): string {
  if (value.length > maxLength) throw validation(field, t('data_text_too_long', maxLength));
  return value;
}

function requireText(value: string, field: string, maxLength: number, emptyMessage?: string): string {
  const s = value.trim();
  if (!s) throw validation(field, emptyMessage ?? t('data_name_required'));
  return requireLength(s, field, maxLength);
}

/** Numeric ids as JSON numbers (several request fields are integers), anything else as a string. */
export function idElement(id: string): number | string {
  const s = id.trim();
  if (/^[+-]?\d+$/.test(s)) {
    const n = Number(s);
    if (Number.isSafeInteger(n)) return n;
  }
  return s;
}

const compactIban = (iban: string) => iban.replace(/\s/g, '');

function sameAmount(a: Big | null, b: Big | null): boolean {
  return a === null || b === null ? a === null && b === null : a.eq(b);
}

function nonZero(value: Big | null | undefined): Big | null {
  return value && !value.eq(0) ? value : null;
}

// ------------------------------------------------------------------------------------------------------ Accounts

const CREATABLE_ACCOUNT_TYPES: Partial<Record<string, string>> = { ASSET: 'asset', EXPENSE: 'expense', REVENUE: 'revenue', LIABILITY: 'liabilities' };

/** POST accounts. Only asset, expense, revenue and liability (loan/debt/mortgage) accounts can be created. */
export function createAccountBody(draft: AccountDraft): JsonBody {
  const apiType = CREATABLE_ACCOUNT_TYPES[draft.type];
  if (!apiType) throw validation('type', t('data_account_type_not_creatable'));
  const body: JsonBody = {
    name: requireText(draft.name, 'name', 1024),
    type: apiType,
    active: draft.active ?? true,
    include_net_worth: draft.includeInNetWorth ?? true,
  };
  const iban = txt(draft.iban);
  if (iban) body.iban = compactIban(iban);
  if (txt(draft.bic)) body.bic = txt(draft.bic);
  if (txt(draft.accountNumber)) body.account_number = txt(draft.accountNumber);
  if (txt(draft.notes)) body.notes = txt(draft.notes);
  const group = txt(draft.groupTitle);
  if (group) body.object_group_title = requireLength(group, 'object_group_title', 255);
  if (draft.type === 'ASSET') {
    const role = draft.role;
    if (!role) throw validation('account_role', t('data_account_role_required'));
    body.account_role = role;
    if (role === 'ccAsset') putCreditCard(body, draft);
    if (txt(draft.currencyCode)) body.currency_code = txt(draft.currencyCode);
    putOpeningBalance(body, draft, null);
    const virtual = nonZero(draft.virtualBalance);
    if (virtual) body.virtual_balance = positiveVirtualBalance(virtual);
  } else if (draft.type === 'LIABILITY') {
    if (!draft.liabilityType) throw validation('liability_type', t('data_liability_type_required'));
    if (!draft.liabilityDirection) throw validation('liability_direction', t('data_liability_direction_required'));
    body.liability_type = draft.liabilityType;
    body.liability_direction = draft.liabilityDirection;
    if (txt(draft.currencyCode)) body.currency_code = txt(draft.currencyCode);
    putOpeningBalance(body, draft, draft.liabilityDirection);
    if (draft.interest != null) body.interest = interest(draft.interest);
    if (draft.interestPeriod) body.interest_period = draft.interestPeriod;
  }
  return body;
}

/**
 * PUT accounts/{id}, built against the [current] stored account (GET accounts/{id} attributes) so that only real
 * changes of optional values are sent: an unchanged opening balance is not rewritten, a cleared one is deleted
 * (`opening_balance: null`), a cleared virtual balance is reset (`null`), cleared IBAN/BIC/number/notes are removed,
 * the role (with the credit card fields) only when it changes. Never sends `type` (it triggers required_if rules and
 * changes the uniqueness scope; the family comes from [current]), `order`, location or `object_group_id`. For
 * liabilities `liability_direction` is always sent, because the server needs it next to an opening balance.
 */
export function updateAccountBody(draft: AccountDraft, current: Obj): JsonBody {
  const family = accountTypeOf(current.type);
  const isAsset = family === 'ASSET';
  const isLiability = family === 'LIABILITY';
  const body: JsonBody = {
    name: requireText(draft.name, 'name', 1024),
    active: draft.active ?? true,
    include_net_worth: draft.includeInNetWorth ?? true,
  };
  const ibanOf = (v: unknown) => {
    const s = text(v);
    return s ? compactIban(s) : null;
  };
  putIfChanged(body, 'iban', ibanOf(draft.iban), ibanOf(current.iban), true);
  putIfChanged(body, 'bic', txt(draft.bic), text(current.bic), true);
  putIfChanged(body, 'account_number', txt(draft.accountNumber), text(current.account_number));
  if (txt(draft.notes) !== text(current.notes)) body.notes = txt(draft.notes) ?? '';
  if (draft.groupTitle != null) {
    const title = draft.groupTitle.trim();
    if (title !== (text(current.object_group_title) ?? '')) body.object_group_title = requireLength(title, 'object_group_title', 255);
  }
  if (isAsset || isLiability) {
    const code = txt(draft.currencyCode);
    if (code && code.toLowerCase() !== (text(current.currency_code) ?? '').toLowerCase()) body.currency_code = code;
  }
  if (isAsset) {
    const storedRole = accountRoleFromApi(current.account_role);
    const role = draft.role ?? null;
    if (role !== null && role !== storedRole) {
      // A new role ccAsset needs the card fields in the same body.
      body.account_role = role;
      if (role === 'ccAsset') putCreditCard(body, draft);
    } else if (role === 'ccAsset') {
      const stored = parseLocalDate(current.monthly_payment_date);
      if (draft.monthlyPaymentDate && draft.monthlyPaymentDate !== stored) body.monthly_payment_date = draft.monthlyPaymentDate;
    }
    putOpeningBalanceUpdate(body, draft, current, null);
    const wanted = nonZero(draft.virtualBalance);
    const stored = nonZero(amountOf(current.virtual_balance));
    // null resets it to 0 ("0" itself is rejected by the server).
    if (!sameAmount(wanted, stored)) body.virtual_balance = wanted ? positiveVirtualBalance(wanted) : null;
  }
  if (isLiability) {
    const direction = draft.liabilityDirection ?? liabilityDirectionFromApi(current.liability_direction);
    if (!direction) throw validation('liability_direction', t('data_liability_direction_required'));
    if (draft.liabilityType) body.liability_type = draft.liabilityType;
    body.liability_direction = direction;
    putOpeningBalanceUpdate(body, draft, current, direction);
    // interest and interest_period cannot be null on PUT: a missing value keeps the stored one.
    if (draft.interest != null) body.interest = interest(draft.interest);
    if (draft.interestPeriod) body.interest_period = draft.interestPeriod;
  }
  return body;
}

function putIfChanged(body: JsonBody, key: string, wanted: string | null, stored: string | null, ignoreCase = false) {
  const same = wanted === null || stored === null ? wanted === stored : ignoreCase ? wanted.toLowerCase() === stored.toLowerCase() : wanted === stored;
  if (!same) body[key] = wanted;
}

function putCreditCard(body: JsonBody, draft: AccountDraft) {
  if (!draft.monthlyPaymentDate) throw validation('monthly_payment_date', t('data_credit_card_payment_date_required'));
  body.credit_card_type = 'monthlyFull';
  body.monthly_payment_date = draft.monthlyPaymentDate;
}

/** POST: asset amounts keep their sign; liability amounts must be positive (the direction gives the sign). */
function putOpeningBalance(body: JsonBody, draft: AccountDraft, direction: LiabilityDirection | null) {
  const amount = nonZero(draft.openingBalance);
  if (!amount) return;
  if (direction !== null && amount.lt(0)) throw validation('opening_balance', t('data_opening_balance_positive'));
  if (!draft.openingBalanceDate) throw validation('opening_balance_date', t('data_opening_balance_date_required'));
  body.opening_balance = plain(amount, 'opening_balance');
  body.opening_balance_date = draft.openingBalanceDate;
}

/**
 * PUT: sends the opening balance only when it (or, for liabilities, the direction that signs it) changed. "0"/null
 * removes it with `opening_balance: null` (a "0" would be ignored by the server).
 */
function putOpeningBalanceUpdate(body: JsonBody, draft: AccountDraft, current: Obj, direction: LiabilityDirection | null) {
  const isLiability = direction !== null;
  const wanted = nonZero(draft.openingBalance);
  const rawStored = openingBalanceAmount(current);
  const stored = rawStored && isLiability ? rawStored.abs() : rawStored;
  const storedDate = stored ? parseLocalDate(current.opening_balance_date) : null;
  const directionChanged = direction !== null && direction !== text(current.liability_direction)?.toLowerCase();
  const changed = !sameAmount(wanted, stored) || (wanted !== null && (draft.openingBalanceDate ?? null) !== storedDate);
  if (!changed && !(directionChanged && wanted !== null)) return;
  if (!wanted) {
    if (stored) body.opening_balance = null;
    return;
  }
  if (isLiability && wanted.lt(0)) throw validation('opening_balance', t('data_opening_balance_positive'));
  if (!draft.openingBalanceDate) throw validation('opening_balance_date', t('data_opening_balance_date_required'));
  body.opening_balance = plain(wanted, 'opening_balance');
  body.opening_balance_date = draft.openingBalanceDate;
}

function positiveVirtualBalance(amount: Big): string {
  if (amount.lt(0)) throw validation('virtual_balance', t('data_virtual_balance_positive'));
  return plain(amount, 'virtual_balance');
}

function interest(value: Big): string {
  if (value.lt(0) || value.gt(100)) throw validation('interest', t('data_interest_range', 0, 100));
  return value.toFixed();
}

// ---------------------------------------------------------------------------------------------------- Categories

/** POST categories (never `object_group_id`; a new title creates the group). */
export function createCategoryBody(draft: CategoryDraft): JsonBody {
  const body: JsonBody = { name: requireText(draft.name, 'name', 100) };
  if (txt(draft.notes)) body.notes = txt(draft.notes);
  const group = txt(draft.groupTitle);
  if (group) body.object_group_title = requireLength(group, 'object_group_title', 255);
  return body;
}

/** PUT categories/{id}: blank notes clear them; group title "" detaches, null keeps the group. */
export function updateCategoryBody(draft: CategoryDraft): JsonBody {
  const body: JsonBody = { name: requireText(draft.name, 'name', 100), notes: txt(draft.notes) ?? '' };
  if (draft.groupTitle != null) body.object_group_title = requireLength(draft.groupTitle.trim(), 'object_group_title', 255);
  return body;
}

/** Detaches an account, category or subscription from its object group (PUT with only this key). */
export const detachFromGroupById = (): JsonBody => ({ object_group_id: 0 });

/** Detaches a piggy bank (`object_group_id: 0` does nothing for piggy banks; an empty title detaches). */
export const detachPiggyBankFromGroup = (): JsonBody => ({ object_group_title: '' });

// ---------------------------------------------------------------------------------------------------------- Tags

export function createTagBody(draft: TagDraft): JsonBody {
  const body: JsonBody = { tag: requireText(draft.name, 'tag', 1024) };
  if (draft.date) body.date = draft.date;
  if (txt(draft.description)) body.description = txt(draft.description);
  return body;
}

/**
 * PUT tags/{tag}. The stored location of [current] (GET tags/{tag} attributes) is sent back unchanged: a PUT without
 * it DELETES the stored location; when the tag has no location the three keys are omitted. Blank description and
 * null date clear them.
 */
export function updateTagBody(draft: TagDraft, current: Obj): JsonBody {
  const body: JsonBody = {
    tag: requireText(draft.name, 'tag', 1024),
    date: draft.date ?? null,
    description: txt(draft.description) ?? '',
  };
  const latitude = current.latitude ?? null;
  const longitude = current.longitude ?? null;
  if (latitude !== null && longitude !== null) {
    body.latitude = latitude;
    body.longitude = longitude;
    body.zoom_level = current.zoom_level ?? DEFAULT_ZOOM_LEVEL;
  }
  return body;
}

// ------------------------------------------------------------------------------------------------------- Budgets

/** POST budgets. Without an auto-budget no auto_budget_* key is sent ("none" would need an amount). */
export function createBudgetBody(draft: BudgetDraft): JsonBody {
  const body: JsonBody = { name: requireText(draft.name, 'name', 100), active: draft.active ?? true };
  if (txt(draft.notes)) body.notes = txt(draft.notes);
  if ((draft.autoBudgetType ?? 'none') !== 'none') putAutoBudget(body, draft);
  return body;
}

/**
 * PUT budgets/{id}. auto_budget_type is ALWAYS sent with amount and period (the server ignores auto-budget changes
 * without the type); none removes an auto-budget and needs a dummy positive amount ("1").
 */
export function updateBudgetBody(draft: BudgetDraft): JsonBody {
  const body: JsonBody = { name: requireText(draft.name, 'name', 100), active: draft.active ?? true, notes: txt(draft.notes) ?? '' };
  if ((draft.autoBudgetType ?? 'none') === 'none') {
    body.auto_budget_type = 'none';
    body.auto_budget_amount = '1';
    body.auto_budget_period = draft.autoBudgetPeriod ?? 'monthly';
  } else {
    putAutoBudget(body, draft);
  }
  return body;
}

function putAutoBudget(body: JsonBody, draft: BudgetDraft) {
  const amount = draft.autoBudgetAmount;
  if (!amount || amount.lte(0)) throw validation('auto_budget_amount', t('data_auto_budget_amount_required'));
  body.auto_budget_type = draft.autoBudgetType;
  body.auto_budget_amount = plain(amount, 'auto_budget_amount');
  body.auto_budget_period = draft.autoBudgetPeriod ?? 'monthly';
  if (txt(draft.autoBudgetCurrencyCode)) body.auto_budget_currency_code = txt(draft.autoBudgetCurrencyCode);
}

/** Checks the input of setBudgetLimit; returns the amount to store, or null to delete the limit. */
export function budgetLimitAmount(start: LocalDate, end: LocalDate, amount: Big | null): string | null {
  // The API cannot store one-day limits: start must be strictly before end.
  if (!(start < end)) throw validation('start', t('data_period_start_before_end'));
  if (!amount || amount.lte(0)) return null;
  return plain(amount, 'amount');
}

// ------------------------------------------------------------------------------------------------- Subscriptions

function checkSubscription(draft: SubscriptionDraft) {
  requireText(draft.name, 'name', 255);
  if (draft.amountMin.lte(0)) throw validation('amount_min', t('data_amount_positive'));
  if (draft.amountMax.lte(0)) throw validation('amount_max', t('data_amount_positive'));
  if (draft.amountMin.gt(draft.amountMax)) throw validation('amount_min', t('data_subscription_amount_min_above_max'));
  const skip = draft.skip ?? 0;
  if (!Number.isInteger(skip) || skip < 0 || skip > 31) throw validation('skip', t('data_skip_range'));
  if (draft.endDate && !(draft.endDate > draft.date)) throw validation('end_date', t('data_subscription_end_date_after_first'));
  if (draft.extensionDate && !(draft.extensionDate > draft.date)) {
    throw validation('extension_date', t('data_subscription_extension_date_after_first'));
  }
}

/** The currency is sent only when it differs from [storedCurrencyCode] (create: whenever it is set). */
function putSubscriptionFields(body: JsonBody, draft: SubscriptionDraft, storedCurrencyCode: string | null = null) {
  body.name = draft.name.trim();
  body.amount_min = plain(draft.amountMin, 'amount_min');
  body.amount_max = plain(draft.amountMax, 'amount_max');
  body.date = draft.date;
  body.repeat_freq = draft.repeatFrequency;
  body.skip = draft.skip ?? 0;
  body.active = draft.active ?? true;
  const code = txt(draft.currencyCode);
  if (code && code.toLowerCase() !== (txt(storedCurrencyCode) ?? '').toLowerCase()) body.currency_code = code;
}

/** POST subscriptions; `active` is always sent (the server default is inactive). */
export function createSubscriptionBody(draft: SubscriptionDraft): JsonBody {
  checkSubscription(draft);
  const body: JsonBody = {};
  putSubscriptionFields(body, draft);
  if (txt(draft.notes)) body.notes = txt(draft.notes);
  if (draft.endDate) body.end_date = draft.endDate;
  if (draft.extensionDate) body.extension_date = draft.extensionDate;
  const group = txt(draft.groupTitle);
  if (group) body.object_group_title = requireLength(group, 'object_group_title', 255);
  return body;
}

/**
 * PUT subscriptions/{id} WITHOUT the object group (see subscriptionGroupBody: a group change in the same PUT would skip
 * the rename of rules). end_date and extension_date cannot be removed through the API, so clearing a stored one is
 * rejected here instead of being silently ignored. repeat_freq is always sent: for a stored frequency the API cannot
 * write (daily) the editor makes the user choose one, and every choice (weekly too) must be stored.
 */
export function updateSubscriptionBody(draft: SubscriptionDraft, current: Obj): JsonBody {
  checkSubscription(draft);
  if (!draft.endDate && parseLocalDate(current.end_date)) {
    throw validation('end_date', t('data_subscription_end_date_not_removable'));
  }
  if (!draft.extensionDate && parseLocalDate(current.extension_date)) {
    throw validation('extension_date', t('data_subscription_extension_date_not_removable'));
  }
  const body: JsonBody = {};
  putSubscriptionFields(body, draft, str(current.currency_code));
  body.notes = txt(draft.notes) ?? '';
  if (draft.endDate) body.end_date = draft.endDate;
  if (draft.extensionDate) body.extension_date = draft.extensionDate;
  return body;
}

/** Second PUT for the subscription's object group, or null when [storedTitle] already matches. "" detaches. */
export function subscriptionGroupBody(draft: SubscriptionDraft, storedTitle: string | null): JsonBody | null {
  if (draft.groupTitle == null) return null;
  const wanted = draft.groupTitle.trim();
  if (wanted === (txt(storedTitle) ?? '')) return null;
  return { object_group_title: requireLength(wanted, 'object_group_title', 255) };
}

// --------------------------------------------------------------------------------------------------- Piggy banks

function checkPiggyAccounts(draft: PiggyBankDraft): string[] {
  const accounts = [...new Set(draft.accountIds.map((id) => txt(id)).filter((id): id is string => id !== null))];
  if (accounts.length === 0) throw validation('accounts', t('data_piggy_account_required'));
  return accounts;
}

function checkPiggyDates(start: LocalDate, target: LocalDate | null | undefined) {
  if (target && !(target > start)) throw validation('target_date', t('data_piggy_target_date_after_start'));
}

function piggyTarget(target: Big | null): string {
  const value = nonZero(target);
  if (!value) return '0';
  if (value.lt(0)) throw validation('target_amount', t('data_piggy_target_negative'));
  return plain(value, 'target_amount');
}

/**
 * POST piggy-banks. Every account starts with "0" saved (a higher amount than is free on the account would make the
 * server silently skip the account); "0" target = no target. [currencyId] is the piggy bank currency id (the server
 * would fall back to the primary currency with a code only).
 */
export function createPiggyBankBody(draft: PiggyBankDraft, currencyId: string, today: LocalDate): JsonBody {
  const name = requireText(draft.name, 'name', 255);
  const accounts = checkPiggyAccounts(draft);
  const start = draft.startDate ?? today;
  checkPiggyDates(start, draft.targetDate);
  const body: JsonBody = {
    name,
    accounts: accounts.map((id) => ({ account_id: idElement(id), current_amount: '0' })),
    target_amount: piggyTarget(draft.targetAmount),
    start_date: start,
  };
  if (draft.targetDate) body.target_date = draft.targetDate;
  body.transaction_currency_id = idElement(currencyId);
  if (txt(draft.notes)) body.notes = txt(draft.notes);
  const group = txt(draft.groupTitle);
  if (group) body.object_group_title = requireLength(group, 'object_group_title', 255);
  return body;
}

/**
 * PUT piggy-banks/{id}. The `accounts` list REPLACES the linked set, so it lists every account of the draft: already
 * linked ones with their CURRENT saved amount exactly as read from [current], new ones with "0". Unlinking an account
 * that holds money, or a target below the saved total, is rejected here: the server would silently drop that money
 * from the piggy bank. start_date is never null (null would clear it).
 */
export function updatePiggyBankBody(draft: PiggyBankDraft, current: Obj): JsonBody {
  const name = requireText(draft.name, 'name', 255);
  const accounts = checkPiggyAccounts(draft);
  const storedAccounts = objects(current.accounts);
  const stored = new Map<string, string>();
  for (const account of storedAccounts) {
    const id = text(account.account_id);
    if (id) stored.set(id, text(account.current_amount) ?? '0');
  }
  for (const [accountId, amount] of stored) {
    const saved = amountOf(amount);
    if (!accounts.includes(accountId) && saved && saved.gt(0)) {
      const accountName = text(storedAccounts.find((a) => text(a.account_id) === accountId)?.name) ?? accountId;
      throw validation('accounts', t('data_piggy_account_holds_money', accountName, saved.toFixed()));
    }
  }
  const savedTotal = [...stored].filter(([id]) => accounts.includes(id)).reduce((acc, [, amount]) => acc.plus(amountOf(amount) ?? ZERO), ZERO);
  const target = draft.targetAmount && draft.targetAmount.gt(0) ? draft.targetAmount : null;
  if (target && savedTotal.gt(target)) {
    throw validation('target_amount', t('data_piggy_target_below_saved', savedTotal.toFixed()));
  }
  const start = draft.startDate ?? parseLocalDate(current.start_date);
  if (start) checkPiggyDates(start, draft.targetDate);
  const body: JsonBody = { name, target_amount: piggyTarget(draft.targetAmount) };
  if (start) body.start_date = start;
  body.target_date = draft.targetDate ?? null;
  body.notes = txt(draft.notes) ?? '';
  body.accounts = accounts.map((id) => ({ account_id: idElement(id), current_amount: stored.get(id) ?? '0' }));
  const currencyId = txt(draft.currencyId);
  if (currencyId && currencyId !== text(current.currency_id)) body.transaction_currency_id = idElement(currencyId);
  if (draft.groupTitle != null) {
    const title = draft.groupTitle.trim();
    if (title !== (text(current.object_group_title) ?? '')) body.object_group_title = requireLength(title, 'object_group_title', 255);
  }
  return body;
}

// --------------------------------------------------------------------------------------------------------- Rules

/** POST rule-groups (description omitted when blank). Never send nulls here. */
export function createRuleGroupBody(draft: RuleGroupDraft): JsonBody {
  const body: JsonBody = { title: requireText(draft.title, 'title', 100) };
  if (txt(draft.description)) body.description = txt(draft.description);
  body.active = draft.active ?? true;
  return body;
}

/** PUT rule-groups/{id}: never null (a null order would move the group to the top); "" clears the description. */
export function updateRuleGroupBody(draft: RuleGroupDraft): JsonBody {
  return { title: requireText(draft.title, 'title', 100), description: txt(draft.description) ?? '', active: draft.active ?? true };
}

/** The 22 canonical trigger keys without a value (v6.7.15); their value is always "true". */
export const NO_VALUE_TRIGGERS: ReadonlySet<string> = new Set([
  'reconciled', 'has_attachments', 'has_no_attachments', 'has_any_category', 'has_no_category', 'has_any_budget',
  'has_no_budget', 'has_any_bill', 'has_no_bill', 'has_any_tag', 'has_no_tag', 'any_notes', 'no_notes',
  'any_external_url', 'no_external_url', 'any_external_id', 'no_external_id', 'source_is_cash', 'destination_is_cash',
  'account_is_cash', 'has_foreign_amount', 'exists',
]);

function ruleValue(value: string, field: string): string {
  if (value.length > MAX_RULE_VALUE_LENGTH) throw validation(field, t('data_rule_value_too_long', MAX_RULE_VALUE_LENGTH));
  return value;
}

/**
 * POST/PUT rules: the complete rule with EVERY trigger and action item (type, value, prohibited, active,
 * stop_processing, order), `strict` explicit (the server default is false), no nulls: on PUT `triggers` and `actions`
 * REPLACE the stored lists and a null would wipe them; a missing `value` key makes the server fail with 500. Needs at
 * least one active trigger with a value and one active action; values are limited to MAX_RULE_VALUE_LENGTH characters
 * (rejected, never truncated). The description is the plain text the user typed (the server escapes it on save).
 */
export function ruleBody(draft: RuleDraft): JsonBody {
  const title = requireText(draft.title, 'title', 100);
  const groupId = txt(draft.groupId);
  if (!groupId) throw validation('rule_group_id', t('data_rule_group_required'));
  const triggers = draft.triggers.filter((x) => x.type.trim() !== '' && x.type.trim() !== USER_ACTION_TRIGGER);
  if (triggers.length === 0) throw validation('triggers', t('data_rule_trigger_required'));
  if (!triggers.some((x) => x.active)) throw validation('triggers', t('data_rule_trigger_active_required'));
  const actions = draft.actions.filter((x) => x.type.trim() !== '');
  if (actions.length === 0) throw validation('actions', t('data_rule_action_required'));
  if (!actions.some((x) => x.active)) throw validation('actions', t('data_rule_action_active_required'));
  return {
    title,
    description: txt(draft.description) ?? '',
    rule_group_id: groupId,
    trigger: draft.moment ?? 'store-journal',
    active: draft.active ?? true,
    strict: draft.strict ?? true,
    stop_processing: draft.stopProcessing ?? false,
    triggers: triggers.map((trigger, index) => {
      const field = `triggers.${index}.value`;
      const raw = trigger.type.trim();
      const type = raw.startsWith('-') ? raw.slice(1) : raw;
      // Triggers without a value need exactly "true"; every other trigger needs a non-empty value (the server does not
      // check that, and an empty "contains" would match everything).
      const value = NO_VALUE_TRIGGERS.has(type) ? 'true' : trigger.value.trim();
      if (!value) throw validation(field, t('data_rule_trigger_value_required'));
      return {
        type,
        value: ruleValue(value, field),
        prohibited: trigger.prohibited || raw.startsWith('-'),
        active: trigger.active,
        stop_processing: trigger.stopProcessing,
        order: index + 1,
      };
    }),
    actions: actions.map((action, index) => ({
      type: action.type.trim(),
      value: ruleValue(action.value.trim(), `actions.${index}.value`),
      active: action.active,
      stop_processing: action.stopProcessing,
      order: index + 1,
    })),
  };
}

// --------------------------------------------------------------------------------------------------- Recurrences

function recurrenceType(type: TransactionType): string {
  switch (type) {
    case 'WITHDRAWAL':
      return 'withdrawal';
    case 'DEPOSIT':
      return 'deposit';
    case 'TRANSFER':
      return 'transfer';
    default:
      throw validation('type', t('data_recurrence_type_invalid'));
  }
}

function checkRecurrence(draft: RecurrenceDraft) {
  requireText(draft.title, 'title', 255);
  if (draft.repeatUntil && draft.nrOfRepetitions != null) throw validation('repeat_until', t('data_recurrence_end_both'));
  if (draft.nrOfRepetitions != null && !(Number.isInteger(draft.nrOfRepetitions) && draft.nrOfRepetitions >= 1 && draft.nrOfRepetitions <= 255)) {
    throw validation('nr_of_repetitions', t('data_recurrence_repetitions_range'));
  }
  if (draft.repeatUntil && draft.repeatUntil < draft.firstDate) throw validation('repeat_until', t('data_recurrence_end_after_first'));
  const skip = draft.repetitionSkip ?? 0;
  if (!Number.isInteger(skip) || skip < 0 || skip > 31) throw validation('repetitions.0.skip', t('data_skip_range'));
  if (draft.amount.lte(0)) throw validation('transactions.0.amount', t('data_amount_positive'));
  requireText(draft.transactionDescription, 'transactions.0.description', 255, t('data_description_required'));
  if (!txt(draft.sourceId)) throw validation('transactions.0.source_id', t('data_source_account_required'));
  if (!txt(draft.destinationId)) throw validation('transactions.0.destination_id', t('data_destination_account_required'));
}

/**
 * Same keys on POST and PUT. N times: only nr_of_repetitions (an explicit repeat_until null would count as "now" on
 * create; on PUT a non-zero count clears repeat_until). Until a date: repeat_until (on PUT it also resets the count).
 * Forever: an explicit `repeat_until: null` (on PUT it also resets the count).
 */
function putEndCondition(body: JsonBody, draft: RecurrenceDraft) {
  if (draft.nrOfRepetitions != null) body.nr_of_repetitions = draft.nrOfRepetitions;
  else if (draft.repeatUntil) body.repeat_until = draft.repeatUntil;
  else body.repeat_until = null;
}

function putRepetitions(body: JsonBody, draft: RecurrenceDraft) {
  body.repetitions = [{
    type: draft.repetitionType,
    moment: draft.repetitionType === 'daily' ? '' : draft.repetitionMoment.trim(), // always a JSON string
    skip: draft.repetitionSkip ?? 0,
    weekend: draft.weekend ?? 1, // 1..4, never null
  }];
}

/** Budget and subscription only for withdrawals; on PUT a missing link is sent as null (removes it). */
function recurrenceTransaction(draft: RecurrenceDraft, transactionId: string | null, update: boolean): JsonBody {
  const body: JsonBody = {};
  if (transactionId !== null) body.id = transactionId;
  body.description = draft.transactionDescription.trim();
  body.amount = plain(draft.amount, 'transactions.0.amount');
  if (txt(draft.currencyCode)) body.currency_code = txt(draft.currencyCode);
  body.source_id = idElement(draft.sourceId);
  body.destination_id = idElement(draft.destinationId);
  const isWithdrawal = draft.type === 'WITHDRAWAL';
  // Create: omitted when null. Update: null removes the link ("0" would be rejected for categories).
  const putLink = (key: string, id: string | null) => {
    if (id !== null) body[key] = idElement(id);
    else if (update) body[key] = null;
  };
  putLink('category_id', txt(draft.categoryId));
  putLink('budget_id', isWithdrawal ? txt(draft.budgetId) : null);
  putLink('bill_id', isWithdrawal ? txt(draft.subscriptionId) : null);
  const tags = [...new Set((draft.tags ?? []).map((tag) => txt(tag)).filter((tag): tag is string => tag !== null))];
  // Create: [] gives 422, so the key is omitted. Update: [] removes every tag.
  if (tags.length > 0 || update) body.tags = tags;
  return body;
}

/**
 * POST recurrences: one repetition and one transaction. Empty description, notes and tags are omitted (they would give
 * 422). Accounts, category, budget and subscription (`bill_id`) are sent as ids.
 */
export function createRecurrenceBody(draft: RecurrenceDraft): JsonBody {
  const type = recurrenceType(draft.type);
  checkRecurrence(draft);
  const body: JsonBody = { type, title: draft.title.trim() };
  if (txt(draft.description)) body.description = txt(draft.description);
  body.first_date = draft.firstDate;
  putEndCondition(body, draft);
  body.apply_rules = draft.applyRules ?? true;
  body.active = draft.active ?? true;
  if (txt(draft.notes)) body.notes = txt(draft.notes);
  putRepetitions(body, draft);
  body.transactions = [recurrenceTransaction(draft, null, false)];
  return body;
}

/** Notes as compared for "changed": trimmed, line endings unified, null when empty. */
const normalizedNotes = (value: unknown) => text(value)?.replace(/\r\n/g, '\n').replace(/\r/g, '\n') ?? null;

/**
 * PUT recurrences/{id} for a recurrence with exactly one repetition and one transaction ([current] attributes): never
 * sends `type` (it cannot change), always sends `transactions: [{id, ...}]` with the stored transaction id and the full
 * repetition. The description cannot be cleared (omitted when blank). Notes are sent only when they changed: the
 * server removes line breaks from notes on PUT, so re-sending unchanged multi-line notes would flatten them.
 */
export function updateRecurrenceBody(draft: RecurrenceDraft, current: Obj): JsonBody {
  const repetitions = objects(current.repetitions);
  const transactions = objects(current.transactions);
  if (repetitions.length !== 1 || transactions.length !== 1) throw validation('repetitions', t('data_recurrence_web_only'));
  if (transactionTypeFromApi(str(current.type)) !== draft.type) throw validation('type', t('data_recurrence_type_not_changeable'));
  const storedTransactionId = text(transactions[0].id);
  if (!storedTransactionId) throw new FireflyError('server', 'The recurrence transaction has no id', 0);
  const draftTransactionId = txt(draft.transactionId);
  if (draftTransactionId && draftTransactionId !== storedTransactionId) {
    throw validation('transactions.0.id', t('data_recurrence_changed'));
  }
  checkRecurrence(draft);
  const body: JsonBody = { title: draft.title.trim() };
  if (txt(draft.description)) body.description = txt(draft.description);
  body.first_date = draft.firstDate;
  putEndCondition(body, draft);
  body.apply_rules = draft.applyRules ?? true;
  body.active = draft.active ?? true;
  if (normalizedNotes(draft.notes) !== normalizedNotes(current.notes)) body.notes = txt(draft.notes) ?? '';
  putRepetitions(body, draft);
  body.transactions = [recurrenceTransaction(draft, storedTransactionId, true)];
  return body;
}

/**
 * PUT recurrences/{id} that only pauses or resumes. `transactions` is required on every PUT; it lists every stored
 * transaction by id only (an unlisted one would be deleted, an id-only item stays unchanged), and without
 * `repetitions` and `notes` nothing else is touched (notes keep their line breaks).
 */
export function recurrenceActiveBody(active: boolean, current: Obj): JsonBody {
  const ids = objects(current.transactions).map((x) => {
    const id = text(x.id);
    if (!id) throw new FireflyError('server', 'The recurrence transaction has no id', 0);
    return id;
  });
  if (ids.length === 0) throw new FireflyError('server', 'The recurrence has no transaction', 0);
  return { active, transactions: ids.map((id) => ({ id })) };
}
