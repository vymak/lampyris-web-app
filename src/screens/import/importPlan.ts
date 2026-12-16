/*
 * The review plan of a statement import (the firefly-import-statement skill's logic):
 * 1. duplicates in three layers: the same external_id; the same signed amount within ±3 days of the booking or the
 *    value date (a group with ANOTHER external id is never matched automatically); near matches (that group with
 *    another id, the same counterparty with another amount, or with this amount within 7 days) are flagged, unselected, for a manual decision;
 * 2. transfers: a counterparty account that is another own asset account makes a transfer (out = from the statement
 *    account, in = to it), so a transfer already stored from the other account's statement is found as a duplicate;
 * 3. suggestions: rules first (the server runs them on store anyway), then earlier transactions of the counterparty;
 * 4. drafts with external_id, notes and the foreign amount, so a re-import finds every row again.
 */
import type { Account, Rule, Suggestion, TransactionDraft, TransactionGroup, TransactionType } from '@/domain/models';
import { groupSignedAmount } from '@/domain/transactions';
import { addDays, daysBetween, dateOf, makeDateTime, type LocalDate } from '@/lib/dates';
import { findAccountByNumber } from './accountNumbers';
import { cardStampOf, type StatementRow } from './statement';
import { HistoryIndex, ruleHint, sameParty, type Hint } from './suggestions';

/** Days a booking may be away from an existing transaction's date and still be the same payment. */
export const DAY_TOLERANCE = 3;
/**
 * The same amount at the same counterparty up to this many days away is only flagged for the user: a late booking, or
 * the next payment of a weekly habit.
 */
export const NEAR_DAYS = 7;

export interface ImportContext {
  /** The account the statement belongs to. */
  account: Account;
  /** Every asset account (to recognise transfers). */
  ownAccounts: readonly Account[];
  /** Transactions of [account] around the statement period (see existingRange). */
  existing: readonly TransactionGroup[];
  /** Earlier transactions (any account) for the suggestions. */
  history: readonly TransactionGroup[];
  rules: readonly Rule[];
  /** Every active budget (rules name budgets; the review offers them). */
  budgets: readonly Suggestion[];
}

export type DuplicateReason = 'externalId' | 'amountDate' | 'imported';

export interface ImportRow {
  key: string;
  row: StatementRow;
  type: Extract<TransactionType, 'WITHDRAWAL' | 'DEPOSIT' | 'TRANSFER'>;
  /** The other own account of a transfer. */
  transferAccount: Account | null;
  /** Already in Firefly III. */
  duplicate: { group: TransactionGroup; reason: DuplicateReason } | null;
  /** A transaction that looks similar (same counterparty, other amount): the user decides. */
  nearMatch: TransactionGroup | null;
  description: string;
  /** Expense account (withdrawal) or revenue account (deposit) name; unused for transfers. */
  counterparty: string;
  categoryName: string;
  /** Withdrawals only. */
  budgetId: string;
  /** Name of [budgetId] for display. */
  budgetName: string | null;
  notes: string;
  suggestedBy: Hint['source'] | 'ai' | null;
  selected: boolean;
  /** E-mail sync: the same payment is in an earlier statement of this sync and is imported from there. */
  batchDuplicate?: boolean;
  /** A [batchDuplicate] card payment the user may still choose: the statement's row then gives way to it. */
  canTakeOver?: boolean;
}

const externalIdsOf = (g: TransactionGroup) => g.splits.map((s) => s.externalId?.trim()).filter((x): x is string => !!x);

function counterpartyOfGroup(g: TransactionGroup, accountId: string): string | null {
  const s = g.splits[0];
  return s.sourceId === accountId ? s.destinationName : s.sourceName;
}

function withinDays(date: LocalDate | null, groupDate: LocalDate, tolerance = DAY_TOLERANCE): number | null {
  if (!date) return null;
  const d = Math.abs(daysBetween(date, groupDate));
  return d <= tolerance ? d : null;
}

/** Both are card payments from e-mails, authorised at different times: two payments, however similar. */
function otherCardPayment(row: StatementRow, g: TransactionGroup): boolean {
  const stamp = row.cardStamp ? cardStampOf(g.splits[0].notes) : null;
  return stamp !== null && stamp !== row.cardStamp;
}

/** Plans every row of a statement for review. */
export function planImport(rows: readonly StatementRow[], ctx: ImportContext): ImportRow[] {
  const accountId = ctx.account.id;
  const used = new Set<string>();
  const byExternalId = new Map<string, TransactionGroup>();
  for (const g of ctx.existing) for (const id of externalIdsOf(g)) byExternalId.set(id, g);
  const others = ctx.ownAccounts.filter((a) => a.id !== accountId && a.type === 'ASSET');
  const history = new HistoryIndex(ctx.history);

  // Layer 1: external ids (all rows first, so layer 2 never takes a group that a later row owns by its id).
  const duplicates = new Map<number, ImportRow['duplicate']>();
  for (const row of rows) {
    const group = row.externalId ? byExternalId.get(row.externalId.trim()) : undefined;
    if (group && !used.has(group.id)) {
      used.add(group.id);
      duplicates.set(row.index, { group, reason: 'externalId' });
    }
  }
  // Layer 2: exact signed amount, the closest pairs of all rows first, so a row never takes the transaction that fits
  // another row better. The day of the purchase counts before the booking day.
  const pairs: { row: StatementRow; group: TransactionGroup; distance: number }[] = [];
  for (const row of rows) {
    if (duplicates.has(row.index)) continue;
    for (const g of ctx.existing) {
      if (used.has(g.id) || !groupSignedAmount(g, accountId).eq(row.amount) || otherCardPayment(row, g)) continue;
      const ids = externalIdsOf(g);
      if (row.externalId && ids.length > 0 && !ids.includes(row.externalId.trim())) continue;
      const day = dateOf(g.splits[0].date);
      const bought = withinDays(row.valueDate ?? row.date, day);
      const booked = withinDays(row.date, day);
      if (bought === null && booked === null) continue;
      // The very same authorisation wins over any other transaction of that amount.
      const same = row.cardStamp && cardStampOf(g.splits[0].notes) === row.cardStamp;
      pairs.push({ row, group: g, distance: same ? -1 : Math.min(bought ?? Infinity, (booked ?? Infinity) + 0.5) });
    }
  }
  pairs.sort((a, b) => a.distance - b.distance);
  for (const { row, group } of pairs) {
    if (duplicates.has(row.index) || used.has(group.id)) continue;
    used.add(group.id);
    duplicates.set(row.index, { group, reason: 'amountDate' });
  }

  return rows.map((row) => {
    const duplicate = duplicates.get(row.index) ?? null;
    const transferAccount = findAccountByNumber(row.counterpartyAccount, others);
    const type: ImportRow['type'] = transferAccount ? 'TRANSFER' : row.amount.lt(0) ? 'WITHDRAWAL' : 'DEPOSIT';
    // Layer 3, for a manual decision: (a) the same amount and date but ANOTHER bank id: a different payment, or the
    // same payment imported before from another format of the bank (CSV vs GPC vs XML ids may differ); (b) a similar
    // transaction (same counterparty, another amount, or the same amount up to NEAR_DAYS away). Transfers only by (a):
    // regular transfers to the same own account would all look "similar".
    const nearMatch = duplicate
      ? null
      : (ctx.existing.find((g) => {
          if (used.has(g.id) || otherCardPayment(row, g)) return false;
          const day = dateOf(g.splits[0].date);
          const sameAmount = groupSignedAmount(g, accountId).eq(row.amount);
          if (sameAmount && (withinDays(row.date, day) !== null || withinDays(row.valueDate, day) !== null)) return true;
          const tolerance = sameAmount ? NEAR_DAYS : DAY_TOLERANCE;
          if (type === 'TRANSFER' || (withinDays(row.date, day, tolerance) === null && withinDays(row.valueDate, day, tolerance) === null)) return false;
          const party = counterpartyOfGroup(g, accountId);
          return [row.counterpartyName, row.description].some((x) => sameParty(x, party) || sameParty(x, g.splits[0].description));
        }) ?? null);
    const subject = {
      type,
      description: row.description,
      sourceName: row.amount.lt(0) ? ctx.account.name : (transferAccount?.name ?? row.counterpartyName ?? row.description),
      destinationName: row.amount.lt(0) ? (transferAccount?.name ?? row.counterpartyName ?? row.description) : ctx.account.name,
      amount: row.amount.abs(),
    };
    const fromRule = type === 'TRANSFER' ? null : ruleHint(ctx.rules, ctx.budgets, subject);
    const fromHistory = type === 'TRANSFER' ? null : history.lookup(type, [row.counterpartyName, row.description]);
    const categoryName = fromRule?.categoryName ?? fromHistory?.categoryName ?? '';
    const suggestedBudget = type === 'WITHDRAWAL' ? (fromRule?.budgetId ?? fromHistory?.budgetId ?? null) : null;
    const budget = ctx.budgets.find((b) => b.id !== null && b.id === suggestedBudget) ?? null;
    const budgetId = budget?.id ?? '';
    return {
      key: `${row.index}`,
      row,
      type,
      transferAccount,
      duplicate,
      nearMatch,
      description: row.description,
      counterparty: fromHistory?.counterparty ?? row.counterpartyName ?? row.description,
      categoryName,
      budgetId,
      budgetName: budget?.name ?? null,
      notes: row.notes ?? '',
      suggestedBy: fromRule && (fromRule.categoryName || fromRule.budgetId) ? 'rule' : categoryName || budgetId ? 'history' : null,
      selected: !duplicate && !nearMatch,
    };
  });
}

/** Whether the AI may be asked about the row: it is ticked for the import and its category (or an expense's budget) is empty. */
export const needsCategory = (r: ImportRow) =>
  r.selected && !r.duplicate && !r.batchDuplicate && r.type !== 'TRANSFER' && (r.categoryName.trim() === '' || (r.type === 'WITHDRAWAL' && r.budgetId === ''));

/** [r] with the AI's choice in its EMPTY fields only: rules, earlier transactions and the user always win. */
export function withAiChoice(r: ImportRow, choice: { category: string | null; budget: Suggestion | null }): ImportRow {
  if (!needsCategory(r)) return r;
  const category = r.categoryName.trim() === '' ? choice.category : null;
  const budget = r.type === 'WITHDRAWAL' && r.budgetId === '' && choice.budget?.id ? choice.budget : null;
  if (!category && !budget) return r;
  return {
    ...r,
    ...(category ? { categoryName: category } : {}),
    ...(budget ? { budgetId: budget.id!, budgetName: budget.name } : {}),
    suggestedBy: 'ai',
  };
}

/** The date range of transactions to load for duplicate checks. */
export function existingRange(start: LocalDate, end: LocalDate): [LocalDate, LocalDate] {
  // A card payment may have been made several days before the first booking day of the statement.
  return [addDays(start, -2 * NEAR_DAYS), addDays(end, NEAR_DAYS)];
}

/** The transaction to create for [r] on [account]. */
export function draftOf(r: ImportRow, account: Account): TransactionDraft {
  const out = r.row.amount.lt(0);
  const description = r.description.trim() || r.row.description;
  const counterparty = r.counterparty.trim() || description;
  const foreign = r.row.foreignAmount && r.row.foreignCurrency ? { foreignAmount: r.row.foreignAmount, foreignCurrencyCode: r.row.foreignCurrency } : {};
  const [hour, minute] = r.row.cardStamp ? r.row.cardStamp.slice(11, 16).split(':').map(Number) : [0, 0];
  const sides =
    r.type === 'TRANSFER' && r.transferAccount
      ? out
        ? { sourceId: account.id, destinationId: r.transferAccount.id }
        : { sourceId: r.transferAccount.id, destinationId: account.id }
      : r.type === 'WITHDRAWAL'
        ? { sourceId: account.id, destinationName: counterparty }
        : { sourceName: counterparty, destinationId: account.id };
  return {
    type: r.type,
    splits: [
      {
        // Midnight of the booking day in the browser's zone, as a date-only import would store it; a card payment
        // from an e-mail has its time.
        date: makeDateTime(r.row.date, hour, minute),
        amount: r.row.amount.abs(),
        description,
        ...sides,
        categoryName: r.type === 'TRANSFER' ? null : r.categoryName.trim() || null,
        budgetId: r.type === 'WITHDRAWAL' ? r.budgetId || null : null,
        notes: r.notes.trim() || null,
        externalId: r.row.externalId,
        ...foreign,
      },
    ],
  };
}

/**
 * Whether the user may still choose to import the row: a match by amount and date can be a different payment (two
 * equal coffees on one day), a match by the bank's id or a row imported just now cannot.
 */
export const canImport = (r: ImportRow) => !r.batchDuplicate && (!r.duplicate || r.duplicate.reason === 'amountDate');

/** Rows that will be written: selected and importable. */
export const rowsToImport = (rows: readonly ImportRow[]) => rows.filter((r) => r.selected && canImport(r));
