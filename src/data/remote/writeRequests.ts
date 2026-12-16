/*
 * Request bodies of the transaction and piggy bank writes (Android: WriteRequests.kt). Simple input problems are
 * reported as FireflyError 'validation' (with API-style field keys, so the UI labels them) before anything is sent.
 */
import { FireflyError } from '@/domain/errors';
import type { SplitPatch } from '@/domain/bulk';
import type { PiggyBank, SplitDraft, TransactionDraft, TransactionGroup, TransactionType } from '@/domain/models';
import { t } from '@/i18n/i18n';
import type { Big } from '@/lib/decimal';
import { clampNearFuture, toApiDateTime } from './apiDates';
import { scaledTo } from './mappers';

/**
 * Body of POST transactions and PUT transactions/{id}. Undefined keys are omitted, which on PUT means "keep the
 * stored value"; "" (or [] for tags) clears. `error_if_duplicate_hash` is only meaningful on POST.
 */
export interface TransactionWriteRequest {
  error_if_duplicate_hash?: boolean;
  apply_rules?: boolean;
  fire_webhooks?: boolean;
  group_title?: string;
  transactions: TransactionSplitWrite[];
}

/**
 * One split of the body. Deliberately has NO `currency_id`/`currency_code` (the account decides the currency), and
 * `reconciled` only on a create that asks for it: echoing `reconciled: true` would block edits of reconciled splits. `bill_id` is the subscription
 * link (v6.7.15 ignores `subscription_id` on input).
 */
export interface TransactionSplitWrite {
  transaction_journal_id?: string;
  type?: string;
  date: string;
  amount: string;
  description: string;
  source_id?: string;
  source_name?: string;
  destination_id?: string;
  destination_name?: string;
  category_name?: string;
  budget_id?: string;
  bill_id?: string;
  tags?: string[];
  notes?: string;
  foreign_amount?: string;
  foreign_currency_code?: string;
  /** The bank's payment id (statement import); omitted on PUT unless the draft sets it. */
  external_id?: string;
  reconciled?: boolean;
  /** 0-based position in the form: the server lists splits by order ASC, then by journal id DESC. */
  order: number;
}

/** The only foreign_amount value that makes v6.7.15 remove a stored foreign amount on PUT (strict '0' === check). */
const CLEAR_FOREIGN_AMOUNT = '0';

export function validation(field: string, message: string): FireflyError {
  return FireflyError.validation(message, { [field]: [message] });
}

const nonBlank = (s: string | null | undefined): string | null => (s != null && s.trim() !== '' ? s : null);

/** Lowercase write type of the three user types; null for system types the app does not write. */
export function writeType(type: TransactionType): string | null {
  switch (type) {
    case 'WITHDRAWAL':
      return 'withdrawal';
    case 'DEPOSIT':
      return 'deposit';
    case 'TRANSFER':
      return 'transfer';
    default:
      return null;
  }
}

/**
 * POST transactions. `error_if_duplicate_hash` is false (the server default): with true, a second identical
 * transaction (same second, amount, description and accounts) would be rejected as a duplicate. [serverNow] (epoch
 * ms) moves a "now" that is slightly in the server's future back (see clampNearFuture).
 */
export function createTransactionRequest(draft: TransactionDraft, serverNow: number = Date.now()): TransactionWriteRequest {
  // The correction of a reconciliation is created between the account and its reconciliation account.
  const type = draft.type === 'RECONCILIATION' ? 'reconciliation' : writeType(draft.type);
  if (!type) throw validation('transactions.0.type', t('data_tx_type_not_creatable'));
  return transactionRequest(draft, type, false, serverNow);
}

/**
 * PUT transactions/{id}. Every split the editor keeps must be in [draft] (with its journal id): the server deletes
 * splits that are not listed. Empty optional values are sent as "" / [] so the server clears them. A missing foreign
 * amount is sent as exactly "0" (without a foreign currency): JournalUpdateService::updateForeignAmount clears the
 * foreign amount and currency of both legs only for the string "0". The budget is sent as "" for every type but
 * withdrawals, so a former withdrawal loses its budget. For system types (reconciliation, opening balance, liability
 * credit) the type is omitted, so the server keeps the stored one.
 */
export function updateTransactionRequest(draft: TransactionDraft, serverNow: number = Date.now()): TransactionWriteRequest {
  return transactionRequest(draft, writeType(draft.type), true, serverNow);
}

function transactionRequest(draft: TransactionDraft, type: string | null, update: boolean, serverNow: number): TransactionWriteRequest {
  if (draft.splits.length === 0) throw validation('transactions', t('data_tx_no_splits'));
  draft.splits.forEach((split, index) => {
    if (split.amount.lte(0)) throw validation(`transactions.${index}.amount`, t('data_amount_positive'));
  });
  const isWithdrawal = draft.type === 'WITHDRAWAL';
  const ownTitle = draft.groupTitle?.trim() || null;
  let groupTitle: string | null;
  if (draft.splits.length > 1) {
    // Required (non-blank) by the server whenever more than one split is sent, also on PUT ("" would become null
    // there and fail): fall back to the first non-blank split description.
    groupTitle = ownTitle ?? draft.splits.map((s) => s.description.trim()).find((d) => d !== '') ?? null;
    if (!groupTitle) throw validation('group_title', t('data_tx_split_title_required'));
  } else {
    groupTitle = ownTitle;
  }
  const body: TransactionWriteRequest = {
    error_if_duplicate_hash: update ? undefined : false,
    apply_rules: draft.applyRules ?? true,
    fire_webhooks: draft.fireWebhooks ?? true,
    group_title: groupTitle ?? undefined,
    // order = form position (also on PUT): without it every split stores order 0 and the server lists them newest
    // journal first, so "the first split" of the answer would not be the first one the user typed.
    transactions: draft.splits.map((split, index) => splitWrite(split, type, isWithdrawal, update, index, serverNow)),
  };
  return withoutUndefined(body);
}

function splitWrite(
  split: SplitDraft,
  type: string | null,
  isWithdrawal: boolean,
  update: boolean,
  order: number,
  serverNow: number,
): TransactionSplitWrite {
  const clear = update ? '' : undefined;
  const source = nonBlank(split.sourceId);
  const destination = nonBlank(split.destinationId);
  const tags = [...new Set((split.tags ?? []).map((tag) => tag.trim()).filter((tag) => tag !== ''))];
  const foreignCode = nonBlank(split.foreignCurrencyCode);
  const foreign = split.foreignAmount && split.foreignAmount.gt(0) && foreignCode ? split.foreignAmount : null;
  return withoutUndefined({
    transaction_journal_id: update ? nonBlank(split.journalId) ?? undefined : undefined,
    type: type ?? undefined,
    // A browser clock running ahead would put a "now" transaction in the server's future (missing from balances).
    date: toApiDateTime(clampNearFuture(split.date, serverNow)),
    amount: plain(split.amount),
    description: split.description,
    source_id: source ?? undefined,
    source_name: source === null ? nonBlank(split.sourceName) ?? undefined : undefined,
    destination_id: destination ?? undefined,
    destination_name: destination === null ? nonBlank(split.destinationName) ?? undefined : undefined,
    category_name: nonBlank(split.categoryName?.trim()) ?? clear,
    // A budget is only stored for withdrawals. On PUT the server touches the budget only when budget_id is present
    // (and removes it by itself only for transfers), so other types send "" to drop a stale budget.
    budget_id: (isWithdrawal ? nonBlank(split.budgetId) : null) ?? clear,
    // bill_id = subscription link (subscription_id is ignored on input by v6.7.15); withdrawals only.
    bill_id: isWithdrawal || update ? ((isWithdrawal ? nonBlank(split.subscriptionId) : null) ?? clear) : undefined,
    tags: tags.length > 0 || update ? tags : undefined,
    notes: nonBlank(split.notes) ?? clear,
    // Create: omitted = none. Update: exactly "0" clears a stored foreign amount.
    foreign_amount: foreign ? plain(foreign) : update ? CLEAR_FOREIGN_AMOUNT : undefined,
    foreign_currency_code: foreign ? foreignCode!.trim() : undefined,
    // Only when the draft says so: the editor does not know the external id, so its PUT must keep the stored one.
    external_id: split.externalId === undefined ? undefined : (nonBlank(split.externalId?.trim()) ?? clear),
    reconciled: !update && split.reconciled ? true : undefined,
    order,
  });
}

// ------------------------------------------------------------------------------------------------------ Bulk edits

/**
 * Body of the PUT transactions/{id} of a bulk edit: only the changed fields. Verified in the v6.7.18 source:
 * JournalUpdateService touches only the keys that are present (hasFields), so amounts, dates and accounts stay; but
 * GroupUpdateService DELETES every journal of a split group that is missing from `transactions`, so every split is
 * listed (unchanged ones with just their journal id, which updateTransactionJournal skips but still counts as kept),
 * and GroupValidation::validateGroupDescription requires a non-blank group_title when more than one split is sent.
 * Rules are not run (an update-journal rule could undo the edit); webhooks fire as for any edit.
 */
export interface TransactionPatchRequest {
  apply_rules: boolean;
  fire_webhooks: boolean;
  group_title?: string;
  transactions: TransactionSplitPatch[];
}

export interface TransactionSplitPatch {
  transaction_journal_id: string;
  category_name?: string;
  budget_id?: string;
  tags?: string[];
  /** A reconciled split accepts everything but a new amount, currency or account. */
  reconciled?: boolean;
}

export function transactionPatchRequest(group: TransactionGroup, patches: SplitPatch[]): TransactionPatchRequest {
  const byJournal = new Map(patches.map((p) => [p.journalId, p]));
  let groupTitle: string | undefined;
  if (group.splits.length > 1) {
    groupTitle = group.title?.trim() || group.splits.map((s) => s.description.trim()).find((d) => d !== '');
    if (!groupTitle) throw validation('group_title', t('data_tx_split_title_required'));
  }
  return withoutUndefined({
    apply_rules: false,
    fire_webhooks: true,
    group_title: groupTitle,
    transactions: group.splits.map((s) => {
      // Without the id the server could not tell the splits apart (and would delete the unlisted one).
      if (!s.journalId) throw new FireflyError('server', `Transaction ${group.id} has a split without a journal id`, 0);
      const p = byJournal.get(s.journalId);
      return withoutUndefined({
        transaction_journal_id: s.journalId,
        category_name: p?.categoryName,
        budget_id: p?.budgetId,
        tags: p?.tags,
        reconciled: p?.reconciled,
      });
    }),
  });
}

/** Plain decimal string with a dot, never an exponent. */
export function plain(amount: Big): string {
  return amount.toFixed();
}

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

// --------------------------------------------------------------------------------------------------- Piggy banks

/** Body of PUT piggy-banks/{id} that changes saved amounts; every linked account must be listed. */
export interface PiggyBankAmountRequest {
  accounts: { account_id: string; current_amount?: string }[];
}

export type PiggyRetry = 'apply' | 'alreadyApplied';

/**
 * Compares the fresh amount of [accountId] in [piggyBank] with the amount the user started from ([expectedCurrent],
 * null = no check): unchanged = apply; already expectedCurrent + delta = an earlier attempt whose answer was lost was
 * stored (alreadyApplied); anything else = changed meanwhile, rejected.
 */
export function piggyBankRetryCheck(piggyBank: PiggyBank, accountId: string, delta: Big, expectedCurrent: Big | null | undefined): PiggyRetry {
  if (expectedCurrent == null || delta.eq(0)) return 'apply';
  const index = piggyBank.accounts.findIndex((a) => a.accountId === accountId);
  if (index < 0) return 'apply'; // piggyBankAmount reports the missing link
  const fresh = piggyBank.accounts[index].currentAmount;
  if (fresh.eq(expectedCurrent)) return 'apply';
  if (fresh.eq(expectedCurrent.plus(delta))) return 'alreadyApplied';
  throw validation(`accounts.${index}.current_amount`, t('data_piggy_amount_changed'));
}

/**
 * PUT piggy-banks/{id} body that adds [delta] (negative = removes) on [accountId]. The server expects the NEW ABSOLUTE
 * amount of that account and every other linked account listed (without an amount, so it keeps its own): an omitted
 * account would be detached and lose its money.
 */
export function piggyBankAmountRequest(piggyBank: PiggyBank, accountId: string, delta: Big): PiggyBankAmountRequest {
  const index = piggyBank.accounts.findIndex((a) => a.accountId === accountId);
  if (index < 0) throw validation('accounts', t('data_piggy_account_not_linked'));
  const field = `accounts.${index}.current_amount`;
  const decimals = piggyBank.currency.decimals;
  const newAmount = scaledTo(piggyBank.accounts[index].currentAmount.plus(delta), decimals);
  if (newAmount.lt(0)) throw validation(field, t('data_piggy_remove_too_much'));
  const target = piggyBank.targetAmount;
  if (target !== null && delta.gt(0) && piggyBank.currentAmount.plus(delta).gt(target)) {
    throw validation(field, t('data_piggy_over_target'));
  }
  return {
    accounts: piggyBank.accounts.map((account, i) =>
      i === index ? { account_id: account.accountId, current_amount: newAmount.toFixed(Math.max(0, decimals)) } : { account_id: account.accountId },
    ),
  };
}
