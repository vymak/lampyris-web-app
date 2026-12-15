/*
 * Catalogue of Firefly III v6.7.15 rule triggers and actions (Android: ui/rules/RuleCatalog.kt).
 *
 * Only the 144 canonical trigger keys (the list the web UI offers, without the internal `user_action`) and the 23
 * action keys are offered for new conditions and actions. Keys coming from the server that are not in the catalogue
 * (aliases such as `amount_exactly`, or keys of a newer server) are never dropped: the editor shows them with their
 * raw key as the label and sends them back unchanged.
 *
 * Labels are the Android string resources rules_trigger_<key>, rules_action_<key> and rules_action_summary_<key>.
 */
import type { IconName } from '@/ui/Icon';
import { t } from '@/i18n/i18n';

/** What kind of value a trigger or an action takes; picks the input (text, autocomplete, date, type menu). */
export type RuleValueKind =
  | 'NONE' // no value: triggers send "true", actions send ""
  | 'TEXT'
  | 'AMOUNT' // positive decimal number, sent with a dot ("125.50")
  | 'DATE' // YYYY-MM-DD; triggers also accept the server's keywords and relative dates
  | 'ACCOUNT' // account name, suggested through the account autocomplete
  | 'CATEGORY'
  | 'BUDGET'
  | 'TAG'
  | 'SUBSCRIPTION' // subscription (formerly bill) name
  | 'CURRENCY' // currency code (CZK) or name
  | 'TRANSACTION_TYPE' // withdrawal, deposit, transfer, ... (lowercase English)
  | 'PIGGY_BANK'
  | 'ID'; // numeric id; some triggers accept a comma separated list

/** Group of the picker; shared by triggers and actions. The order is the picker order. */
export type RuleCategory =
  | 'DESCRIPTION'
  | 'AMOUNT'
  | 'ACCOUNTS'
  | 'DATE'
  | 'CATEGORY_BUDGET'
  | 'TAGS'
  | 'NOTES'
  | 'SUBSCRIPTION'
  | 'ATTACHMENTS'
  | 'TYPE'
  | 'PIGGY_BANK'
  | 'OTHER';

export const RULE_CATEGORIES: RuleCategory[] = [
  'DESCRIPTION', 'AMOUNT', 'ACCOUNTS', 'DATE', 'CATEGORY_BUDGET', 'TAGS', 'NOTES', 'SUBSCRIPTION', 'ATTACHMENTS', 'TYPE',
  'PIGGY_BANK', 'OTHER',
];

const CATEGORY_INFO: Record<RuleCategory, { labelKey: string; icon: IconName }> = {
  DESCRIPTION: { labelKey: 'rules_category_description', icon: 'ShortText' },
  AMOUNT: { labelKey: 'rules_category_amount', icon: 'Payments' },
  ACCOUNTS: { labelKey: 'rules_category_accounts', icon: 'AccountBalance' },
  DATE: { labelKey: 'rules_category_date', icon: 'Event' },
  CATEGORY_BUDGET: { labelKey: 'rules_category_category_budget', icon: 'Category' },
  TAGS: { labelKey: 'rules_category_tags', icon: 'Sell' },
  NOTES: { labelKey: 'rules_category_notes', icon: 'Notes' },
  SUBSCRIPTION: { labelKey: 'rules_category_subscription', icon: 'EventRepeat' },
  ATTACHMENTS: { labelKey: 'rules_category_attachments', icon: 'AttachFile' },
  TYPE: { labelKey: 'rules_category_type', icon: 'SwapHoriz' },
  PIGGY_BANK: { labelKey: 'rules_category_piggy_bank', icon: 'Savings' },
  OTHER: { labelKey: 'rules_category_other', icon: 'MoreHoriz' },
};

export const categoryLabelKey = (c: RuleCategory) => CATEGORY_INFO[c].labelKey;
export const categoryLabel = (c: RuleCategory) => t(CATEGORY_INFO[c].labelKey);
export const categoryIcon = (c: RuleCategory): IconName => CATEGORY_INFO[c].icon;

/** A condition type ("description_contains"). */
export interface RuleTriggerSpec {
  key: string;
  category: RuleCategory;
  kind: RuleValueKind;
}

/** An action type ("set_category"). */
export interface RuleActionSpec {
  key: string;
  category: RuleCategory;
  kind: RuleValueKind;
  /** The value may be left empty (convert_withdrawal / convert_deposit: named after the original account). */
  valueOptional: boolean;
  /** API display types offered by the account autocomplete for ACCOUNT values. */
  accountTypes: string[];
  /** The action deletes data (delete_transaction): the UI warns before applying it. */
  destructive: boolean;
}

export const triggerLabelKey = (key: string) => `rules_trigger_${key}`;
export const actionLabelKey = (key: string) => `rules_action_${key}`;
export const actionSummaryKey = (key: string) => `rules_action_summary_${key}`;

/** Value of a trigger without a value (also when negated). */
export const NO_VALUE_TRIGGER = 'true';
/** Value of an action without a value; the key must still be sent. */
export const NO_VALUE_ACTION = '';
/** Trigger and action values are varchar(255) in the database. */
export const MAX_VALUE_LENGTH = 255;
/** Rule and rule group titles (server validation max:100). */
export const MAX_TITLE_LENGTH = 100;
export const MAX_DESCRIPTION_LENGTH = 32768;
/** The action key that deletes transactions. */
export const DELETE_TRANSACTION = 'delete_transaction';

/** Account autocomplete types for account-name triggers (any account). */
export const ALL_ACCOUNT_TYPES = ['Asset account', 'Expense account', 'Revenue account', 'Loan', 'Debt', 'Mortgage'];

/** Values of the transaction_type trigger (ucfirst(value) must be a Firefly III transaction type). */
export const TRANSACTION_TYPE_VALUES = ['withdrawal', 'deposit', 'transfer', 'opening balance', 'reconciliation', 'liability credit'];

/** Id triggers that accept exactly one id (the others accept a comma separated list). */
export const SINGLE_ID_TRIGGERS = new Set(['source_account_id', 'destination_account_id', 'recurrence_id']);

const tr = (key: string, category: RuleCategory, kind: RuleValueKind): RuleTriggerSpec => ({ key, category, kind });

/** The 144 canonical trigger keys of Firefly III v6.7.15 (the web UI list). */
export const TRIGGERS: RuleTriggerSpec[] = [
  tr('reconciled', 'TYPE', 'NONE'),
  tr('has_attachments', 'ATTACHMENTS', 'NONE'),
  tr('has_no_attachments', 'ATTACHMENTS', 'NONE'),
  tr('has_any_category', 'CATEGORY_BUDGET', 'NONE'),
  tr('has_no_category', 'CATEGORY_BUDGET', 'NONE'),
  tr('has_any_budget', 'CATEGORY_BUDGET', 'NONE'),
  tr('has_no_budget', 'CATEGORY_BUDGET', 'NONE'),
  tr('has_any_bill', 'SUBSCRIPTION', 'NONE'),
  tr('has_no_bill', 'SUBSCRIPTION', 'NONE'),
  tr('has_any_tag', 'TAGS', 'NONE'),
  tr('has_no_tag', 'TAGS', 'NONE'),
  tr('any_notes', 'NOTES', 'NONE'),
  tr('no_notes', 'NOTES', 'NONE'),
  tr('any_external_url', 'OTHER', 'NONE'),
  tr('no_external_url', 'OTHER', 'NONE'),
  tr('any_external_id', 'OTHER', 'NONE'),
  tr('no_external_id', 'OTHER', 'NONE'),
  tr('source_is_cash', 'ACCOUNTS', 'NONE'),
  tr('destination_is_cash', 'ACCOUNTS', 'NONE'),
  tr('account_is_cash', 'ACCOUNTS', 'NONE'),
  tr('has_foreign_amount', 'AMOUNT', 'NONE'),
  tr('exists', 'TYPE', 'NONE'),
  tr('description_is', 'DESCRIPTION', 'TEXT'),
  tr('description_contains', 'DESCRIPTION', 'TEXT'),
  tr('description_starts', 'DESCRIPTION', 'TEXT'),
  tr('description_ends', 'DESCRIPTION', 'TEXT'),
  tr('notes_is', 'NOTES', 'TEXT'),
  tr('notes_contains', 'NOTES', 'TEXT'),
  tr('notes_starts', 'NOTES', 'TEXT'),
  tr('notes_ends', 'NOTES', 'TEXT'),
  tr('source_account_is', 'ACCOUNTS', 'ACCOUNT'),
  tr('source_account_contains', 'ACCOUNTS', 'TEXT'),
  tr('source_account_starts', 'ACCOUNTS', 'TEXT'),
  tr('source_account_ends', 'ACCOUNTS', 'TEXT'),
  tr('destination_account_is', 'ACCOUNTS', 'ACCOUNT'),
  tr('destination_account_contains', 'ACCOUNTS', 'TEXT'),
  tr('destination_account_starts', 'ACCOUNTS', 'TEXT'),
  tr('destination_account_ends', 'ACCOUNTS', 'TEXT'),
  tr('account_is', 'ACCOUNTS', 'ACCOUNT'),
  tr('account_contains', 'ACCOUNTS', 'TEXT'),
  tr('account_starts', 'ACCOUNTS', 'TEXT'),
  tr('account_ends', 'ACCOUNTS', 'TEXT'),
  tr('source_account_nr_is', 'ACCOUNTS', 'TEXT'),
  tr('source_account_nr_contains', 'ACCOUNTS', 'TEXT'),
  tr('source_account_nr_starts', 'ACCOUNTS', 'TEXT'),
  tr('source_account_nr_ends', 'ACCOUNTS', 'TEXT'),
  tr('destination_account_nr_is', 'ACCOUNTS', 'TEXT'),
  tr('destination_account_nr_contains', 'ACCOUNTS', 'TEXT'),
  tr('destination_account_nr_starts', 'ACCOUNTS', 'TEXT'),
  tr('destination_account_nr_ends', 'ACCOUNTS', 'TEXT'),
  tr('account_nr_is', 'ACCOUNTS', 'TEXT'),
  tr('account_nr_contains', 'ACCOUNTS', 'TEXT'),
  tr('account_nr_starts', 'ACCOUNTS', 'TEXT'),
  tr('account_nr_ends', 'ACCOUNTS', 'TEXT'),
  tr('category_is', 'CATEGORY_BUDGET', 'CATEGORY'),
  tr('category_contains', 'CATEGORY_BUDGET', 'TEXT'),
  tr('category_starts', 'CATEGORY_BUDGET', 'TEXT'),
  tr('category_ends', 'CATEGORY_BUDGET', 'TEXT'),
  tr('budget_is', 'CATEGORY_BUDGET', 'BUDGET'),
  tr('budget_contains', 'CATEGORY_BUDGET', 'TEXT'),
  tr('budget_starts', 'CATEGORY_BUDGET', 'TEXT'),
  tr('budget_ends', 'CATEGORY_BUDGET', 'TEXT'),
  tr('bill_is', 'SUBSCRIPTION', 'SUBSCRIPTION'),
  tr('bill_contains', 'SUBSCRIPTION', 'TEXT'),
  tr('bill_starts', 'SUBSCRIPTION', 'TEXT'),
  tr('bill_ends', 'SUBSCRIPTION', 'TEXT'),
  tr('tag_is', 'TAGS', 'TAG'),
  tr('tag_contains', 'TAGS', 'TEXT'),
  tr('tag_starts', 'TAGS', 'TEXT'),
  tr('tag_ends', 'TAGS', 'TEXT'),
  tr('external_id_is', 'OTHER', 'TEXT'),
  tr('external_id_contains', 'OTHER', 'TEXT'),
  tr('external_id_starts', 'OTHER', 'TEXT'),
  tr('external_id_ends', 'OTHER', 'TEXT'),
  tr('internal_reference_is', 'OTHER', 'TEXT'),
  tr('internal_reference_contains', 'OTHER', 'TEXT'),
  tr('internal_reference_starts', 'OTHER', 'TEXT'),
  tr('internal_reference_ends', 'OTHER', 'TEXT'),
  tr('external_url_is', 'OTHER', 'TEXT'),
  tr('external_url_contains', 'OTHER', 'TEXT'),
  tr('external_url_starts', 'OTHER', 'TEXT'),
  tr('external_url_ends', 'OTHER', 'TEXT'),
  tr('attachment_name_is', 'ATTACHMENTS', 'TEXT'),
  tr('attachment_name_contains', 'ATTACHMENTS', 'TEXT'),
  tr('attachment_name_starts', 'ATTACHMENTS', 'TEXT'),
  tr('attachment_name_ends', 'ATTACHMENTS', 'TEXT'),
  tr('attachment_notes_are', 'ATTACHMENTS', 'TEXT'),
  tr('attachment_notes_contains', 'ATTACHMENTS', 'TEXT'),
  tr('attachment_notes_starts', 'ATTACHMENTS', 'TEXT'),
  tr('attachment_notes_ends', 'ATTACHMENTS', 'TEXT'),
  tr('tag_is_not', 'TAGS', 'TAG'),
  tr('account_id', 'ACCOUNTS', 'ID'),
  tr('source_account_id', 'ACCOUNTS', 'ID'),
  tr('destination_account_id', 'ACCOUNTS', 'ID'),
  tr('id', 'OTHER', 'ID'),
  tr('journal_id', 'OTHER', 'ID'),
  tr('recurrence_id', 'OTHER', 'ID'),
  tr('transaction_type', 'TYPE', 'TRANSACTION_TYPE'),
  tr('currency_is', 'AMOUNT', 'CURRENCY'),
  tr('foreign_currency_is', 'AMOUNT', 'CURRENCY'),
  tr('sepa_ct_is', 'OTHER', 'TEXT'),
  tr('date_on', 'DATE', 'DATE'),
  tr('date_before', 'DATE', 'DATE'),
  tr('date_after', 'DATE', 'DATE'),
  tr('interest_date_on', 'DATE', 'DATE'),
  tr('interest_date_before', 'DATE', 'DATE'),
  tr('interest_date_after', 'DATE', 'DATE'),
  tr('book_date_on', 'DATE', 'DATE'),
  tr('book_date_before', 'DATE', 'DATE'),
  tr('book_date_after', 'DATE', 'DATE'),
  tr('process_date_on', 'DATE', 'DATE'),
  tr('process_date_before', 'DATE', 'DATE'),
  tr('process_date_after', 'DATE', 'DATE'),
  tr('due_date_on', 'DATE', 'DATE'),
  tr('due_date_before', 'DATE', 'DATE'),
  tr('due_date_after', 'DATE', 'DATE'),
  tr('payment_date_on', 'DATE', 'DATE'),
  tr('payment_date_before', 'DATE', 'DATE'),
  tr('payment_date_after', 'DATE', 'DATE'),
  tr('invoice_date_on', 'DATE', 'DATE'),
  tr('invoice_date_before', 'DATE', 'DATE'),
  tr('invoice_date_after', 'DATE', 'DATE'),
  tr('created_at_on', 'DATE', 'DATE'),
  tr('created_at_before', 'DATE', 'DATE'),
  tr('created_at_after', 'DATE', 'DATE'),
  tr('updated_at_on', 'DATE', 'DATE'),
  tr('updated_at_before', 'DATE', 'DATE'),
  tr('updated_at_after', 'DATE', 'DATE'),
  tr('amount_is', 'AMOUNT', 'AMOUNT'),
  tr('amount_less', 'AMOUNT', 'AMOUNT'),
  tr('amount_more', 'AMOUNT', 'AMOUNT'),
  tr('foreign_amount_is', 'AMOUNT', 'AMOUNT'),
  tr('foreign_amount_less', 'AMOUNT', 'AMOUNT'),
  tr('foreign_amount_more', 'AMOUNT', 'AMOUNT'),
  tr('source_balance_gte', 'AMOUNT', 'AMOUNT'),
  tr('source_balance_gt', 'AMOUNT', 'AMOUNT'),
  tr('source_balance_lte', 'AMOUNT', 'AMOUNT'),
  tr('source_balance_lt', 'AMOUNT', 'AMOUNT'),
  tr('source_balance_is', 'AMOUNT', 'AMOUNT'),
  tr('destination_balance_gte', 'AMOUNT', 'AMOUNT'),
  tr('destination_balance_gt', 'AMOUNT', 'AMOUNT'),
  tr('destination_balance_lte', 'AMOUNT', 'AMOUNT'),
  tr('destination_balance_lt', 'AMOUNT', 'AMOUNT'),
  tr('destination_balance_is', 'AMOUNT', 'AMOUNT'),
];

const ac = (
  key: string,
  category: RuleCategory,
  kind: RuleValueKind,
  options: { valueOptional?: boolean; accountTypes?: string[]; destructive?: boolean } = {},
): RuleActionSpec => ({
  key,
  category,
  kind,
  valueOptional: options.valueOptional ?? false,
  accountTypes: options.accountTypes ?? [],
  destructive: options.destructive ?? false,
});

/** The 23 action keys of Firefly III v6.7.15 (config/firefly.php rule-actions). */
export const ACTIONS: RuleActionSpec[] = [
  ac('set_category', 'CATEGORY_BUDGET', 'CATEGORY'),
  ac('clear_category', 'CATEGORY_BUDGET', 'NONE'),
  ac('set_budget', 'CATEGORY_BUDGET', 'BUDGET'),
  ac('clear_budget', 'CATEGORY_BUDGET', 'NONE'),
  ac('add_tag', 'TAGS', 'TAG'),
  ac('remove_tag', 'TAGS', 'TAG'),
  ac('remove_all_tags', 'TAGS', 'NONE'),
  ac('set_description', 'DESCRIPTION', 'TEXT'),
  ac('set_source_account', 'ACCOUNTS', 'ACCOUNT', { accountTypes: ['Asset account', 'Revenue account', 'Loan', 'Debt', 'Mortgage'] }),
  ac('set_destination_account', 'ACCOUNTS', 'ACCOUNT', { accountTypes: ['Asset account', 'Expense account', 'Loan', 'Debt', 'Mortgage'] }),
  ac('set_source_to_cash', 'ACCOUNTS', 'NONE'),
  ac('set_destination_to_cash', 'ACCOUNTS', 'NONE'),
  ac('switch_accounts', 'ACCOUNTS', 'NONE'),
  ac('set_notes', 'NOTES', 'TEXT'),
  ac('clear_notes', 'NOTES', 'NONE'),
  ac('link_to_bill', 'SUBSCRIPTION', 'SUBSCRIPTION'),
  ac('convert_withdrawal', 'TYPE', 'ACCOUNT', { valueOptional: true, accountTypes: ['Expense account'] }),
  ac('convert_deposit', 'TYPE', 'ACCOUNT', { valueOptional: true, accountTypes: ['Revenue account'] }),
  ac('convert_transfer', 'TYPE', 'ACCOUNT', { accountTypes: ['Asset account', 'Loan', 'Debt', 'Mortgage'] }),
  ac('set_amount', 'AMOUNT', 'AMOUNT'),
  ac('set_transaction_date', 'DATE', 'DATE'),
  ac('update_piggy', 'PIGGY_BANK', 'PIGGY_BANK'),
  ac(DELETE_TRANSACTION, 'OTHER', 'NONE', { destructive: true }),
];

const TRIGGER_BY_KEY = new Map(TRIGGERS.map((s) => [s.key, s]));
const ACTION_BY_KEY = new Map(ACTIONS.map((s) => [s.key, s]));
const categoryOrder = (c: RuleCategory) => RULE_CATEGORIES.indexOf(c);

/** Triggers in picker order: by category, valued ones before the ones without a value (stable). */
export const TRIGGERS_FOR_PICKER: RuleTriggerSpec[] = TRIGGERS.map((s, i) => [s, i] as const)
  .sort(([a, ai], [b, bi]) => categoryOrder(a.category) - categoryOrder(b.category) || Number(a.kind === 'NONE') - Number(b.kind === 'NONE') || ai - bi)
  .map(([s]) => s);

/** Actions in picker order: by category, then catalogue order. */
export const ACTIONS_FOR_PICKER: RuleActionSpec[] = ACTIONS.map((s, i) => [s, i] as const)
  .sort(([a, ai], [b, bi]) => categoryOrder(a.category) - categoryOrder(b.category) || ai - bi)
  .map(([s]) => s);

/** The catalogue entry of a canonical trigger key, or undefined for an alias or an unknown key. */
export const triggerSpec = (key: string): RuleTriggerSpec | undefined => TRIGGER_BY_KEY.get(key);
export const actionSpec = (key: string): RuleActionSpec | undefined => ACTION_BY_KEY.get(key);

/** The value a newly added trigger starts with. */
export const initialTriggerValue = (spec: RuleTriggerSpec): string => (spec.kind === 'NONE' ? NO_VALUE_TRIGGER : '');

/** Label of a trigger key in the UI language; the raw key for keys the app does not know. */
export const triggerLabel = (key: string): string => (triggerSpec(key) ? t(triggerLabelKey(key)) : key);

/** Label of an action key in the UI language; the raw key for keys the app does not know. */
export const actionLabel = (key: string): string => (actionSpec(key) ? t(actionLabelKey(key)) : key);
