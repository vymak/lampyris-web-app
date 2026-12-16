/*
 * Pure logic of the receipts batch (web only, /receipts): one row per receipt file, filled by the AI (applyScan) or
 * by hand, matched with existing transactions (findMatches), whose attachment the receipt then becomes, and compared
 * with the other rows (batchDuplicates). A row without a match is turned into a withdrawal (rowDraft); the receipt file
 * is uploaded as the attachment (rowAttachment) either way.
 */
import type { ReceiptScan } from '@/domain/ai';
import type { Account, AccountSuggestion, TransactionDraft, TransactionGroup } from '@/domain/models';
import { formatAmountPlain, parseAmount } from '@/format/money';
import { Big } from '@/lib/decimal';
import { addDays, daysBetween, dateOf, isValidLocalDate, makeDateTime, type LocalDate } from '@/lib/dates';
import { appendNotes, cleanWarnings, receiptAttachmentName, receiptCurrencyMismatch, type ScannableKind } from '@/screens/editor/receiptLogic';
import { sameParty } from '@/screens/import/suggestions';

/** Days a receipt may be away from a stored transaction and still be the same purchase. */
export const DUPLICATE_DAYS = 2;
/** A card payment is often stored with its booking day: this many days after the receipt it may still be it. */
export const BOOKED_DAYS = 7;
/** Receipts the AI reads at the same time. */
export const SCAN_CONCURRENCY = 2;

/** idle: not read (no AI, no consent yet, or stopped); queued/reading: waiting for or at the AI. */
export type ScanState = 'idle' | 'queued' | 'reading' | 'done' | 'error';

export interface ReceiptRow {
  key: string;
  /** The file as it came in. */
  file: Blob;
  name: string;
  kind: ScannableKind;
  /** The photo downscaled to a JPEG (what the AI reads and what is attached); null for PDFs or until prepared. */
  jpeg: Blob | null;
  scan: ScanState;
  /** Why the AI could not read it (shown on the row). */
  scanError: string | null;
  /** The AI's warnings, in the UI language. */
  warnings: string[];
  date: LocalDate;
  /** In the currency of the account, as typed ("1275,50"). */
  amount: string;
  /** The receipt total when the receipt is in another currency than the account. */
  foreignAmount: string;
  foreignCurrency: string | null;
  /** Currency of the receipt as the AI read it: decides what the amounts are when the account changes. */
  receiptCurrency: string | null;
  /** Filled in or corrected by hand: "read all" leaves it alone. */
  edited: boolean;
  /** Counterparty (expense account) name. */
  merchant: string;
  /** The existing expense account the merchant matched, sent by id. */
  merchantId: string | null;
  description: string;
  category: string;
  budgetId: string;
  accountId: string;
  notes: string;
  /** null = the default (selected once it can be saved and is no duplicate); true/false = the user's choice. */
  selected: boolean | null;
  /** The user wants a new transaction although a stored one matches. */
  asNew: boolean;
  /** The stored transaction the user agreed to attach the receipt to (an uncertain match needs it). */
  confirmedGroup: string | null;
  /**
   * Saved as this transaction group, or (attached) added to it; attachmentFailed = the file could not be attached,
   * fillFailed = the category or budget of the existing transaction could not be filled in.
   */
  saved: { groupId: string; attachmentFailed: boolean; attached?: boolean; fillFailed?: boolean } | null;
  saveError: string | null;
  /**
   * Its creation ended without an answer: the transactions known then. A newer one like this row is the lost one, so
   * it is looked for before another try; until then the row cannot be edited.
   */
  lost: ReadonlySet<string> | null;
}

export function newRow(key: string, file: Blob, name: string, kind: ScannableKind, date: LocalDate, accountId: string, notes = ''): ReceiptRow {
  return {
    key,
    file,
    name,
    kind,
    jpeg: null,
    scan: 'idle',
    scanError: null,
    warnings: [],
    date,
    amount: '',
    foreignAmount: '',
    foreignCurrency: null,
    receiptCurrency: null,
    edited: false,
    merchant: '',
    merchantId: null,
    description: '',
    category: '',
    budgetId: '',
    accountId,
    notes,
    selected: null,
    asNew: false,
    confirmedGroup: null,
    saved: null,
    saveError: null,
    lost: null,
  };
}

/**
 * [row] filled from what the AI read. Values the receipt does not have keep what the row had. A receipt in another
 * currency than the account ([accountCurrency]) puts its total into the foreign amount and leaves the amount to the
 * user (it is not converted). [match] is an existing expense account named like the merchant.
 */
export function applyScan(row: ReceiptRow, scan: ReceiptScan, match: AccountSuggestion | null, accountCurrency: string | null, decimals = 2): ReceiptRow {
  const total = scan.total ? scan.total.abs() : null;
  const amount = total !== null && total.gt(0) ? total : null;
  const foreign = receiptCurrencyMismatch(scan.currencyCode, accountCurrency);
  const merchant = match?.name ?? scan.merchant?.trim() ?? '';
  return {
    ...row,
    scan: 'done',
    scanError: null,
    warnings: cleanWarnings(scan.warnings),
    date: scan.date ?? row.date,
    amount: amount !== null && foreign === null ? formatAmountPlain(amount, decimals) : foreign !== null ? '' : row.amount,
    foreignAmount: amount !== null && foreign !== null ? formatAmountPlain(amount, 2) : foreign !== null ? '' : row.foreignAmount,
    foreignCurrency: foreign ?? null,
    receiptCurrency: receiptCurrencyOf(scan.currencyCode),
    merchant: merchant || row.merchant,
    merchantId: merchant ? (match?.id ?? null) : row.merchantId,
    description: scan.description?.trim() || merchant || row.description,
    category: scan.categoryName?.trim() || row.category,
    notes: appendNotes(row.notes, scan.notes),
  };
}

function receiptCurrencyOf(code: string | null | undefined): string | null {
  const c = code?.trim().toUpperCase() ?? '';
  return c.length === 3 ? c : null;
}

/**
 * [row] paid from [account] instead of one in the currency [from]. With another currency the amounts change their
 * place, never their currency: the total of a receipt in the new account's currency is the amount, the total of any
 * other one is the foreign amount, and an amount typed for the former account is dropped.
 */
export function withAccount<T extends Pick<ReceiptRow, 'accountId' | 'amount' | 'foreignAmount' | 'foreignCurrency' | 'receiptCurrency'>>(row: T, from: string | null, account: Pick<Account, 'id' | 'currency'>): T {
  const moved = { ...row, accountId: account.id };
  const receipt = receiptCurrencyOf(row.foreignCurrency) ?? row.receiptCurrency;
  const target = account.currency.code.toUpperCase();
  if (receipt === null) return moved;
  if (receipt === target) return row.foreignCurrency === null ? moved : { ...moved, amount: row.foreignAmount.trim() ? row.foreignAmount : row.amount, foreignAmount: '', foreignCurrency: null };
  if (from?.toUpperCase() === target) return moved;
  if (row.foreignCurrency === null) return { ...moved, amount: '', foreignAmount: row.amount, foreignCurrency: receipt };
  return { ...moved, amount: '' };
}

/** The amount in the account's currency, or null when it is empty or not a positive number. */
export function rowAmount(row: Pick<ReceiptRow, 'amount'>): Big | null {
  const value = parseAmount(row.amount.trim(), 12);
  return value !== null && value.gt(0) ? value : null;
}

/** The receipt total in its own currency (only for a receipt in another currency). */
export function rowForeignAmount(row: Pick<ReceiptRow, 'foreignAmount' | 'foreignCurrency'>): Big | null {
  if (!row.foreignCurrency) return null;
  const value = parseAmount(row.foreignAmount.trim(), 12);
  return value !== null && value.gt(0) ? value : null;
}

/** What is missing before the row can be saved. */
export type RowProblem = 'amount' | 'description' | 'account' | 'date';

export function rowProblems(row: ReceiptRow): RowProblem[] {
  const problems: RowProblem[] = [];
  if (rowAmount(row) === null) problems.push('amount');
  if (!row.description.trim() && !row.merchant.trim()) problems.push('description');
  if (!row.accountId) problems.push('account');
  if (!isValidLocalDate(row.date)) problems.push('date');
  return problems;
}

/** Not saved yet, not being read, and complete (a receipt for an existing transaction needs no more data). */
export const canSaveRow = (row: ReceiptRow, attach = false) =>
  row.saved === null && row.scan !== 'queued' && row.scan !== 'reading' && (attach || rowProblems(row).length === 0);

/** Whether the row goes into "Uložit vybrané": the user's choice, else complete and nothing to check ([flagged]). */
export function isRowSelected(row: ReceiptRow, flagged: boolean, attach = false): boolean {
  if (!canSaveRow(row, attach)) return false;
  return row.selected ?? !flagged;
}

/** The withdrawal of a row: from its own account to the merchant (an existing account by id, else by name). */
export function rowDraft(row: ReceiptRow): TransactionDraft {
  const amount = rowAmount(row);
  if (amount === null) throw new Error('The row has no amount');
  const description = row.description.trim() || row.merchant.trim();
  const merchant = row.merchant.trim();
  const destination = row.merchantId && merchant ? { destinationId: row.merchantId } : { destinationName: merchant || description };
  const foreign = rowForeignAmount(row);
  return {
    type: 'WITHDRAWAL',
    splits: [
      {
        // A receipt says the day, not the time: midnight of that day, as a date-only import stores it.
        date: makeDateTime(row.date, 0, 0),
        amount,
        description,
        sourceId: row.accountId,
        ...destination,
        categoryName: row.category.trim() || null,
        budgetId: row.budgetId || null,
        notes: row.notes.trim() || null,
        ...(foreign !== null && row.foreignCurrency ? { foreignAmount: foreign, foreignCurrencyCode: row.foreignCurrency } : {}),
      },
    ],
  };
}

/** The file attached to the saved transaction: the downscaled photo ("uctenka-20261210.jpg"), else the file itself. */
export function rowAttachment(row: Pick<ReceiptRow, 'jpeg' | 'file' | 'name' | 'date'>): { file: Blob; name: string } {
  if (row.jpeg) return { file: row.jpeg, name: receiptAttachmentName(row.date) };
  return { file: row.file, name: row.name.trim() || receiptAttachmentName(row.date).replace(/\.jpg$/, '.pdf') };
}

// ---- Duplicates ----

/** What a receipt looks like for the duplicate check. */
export interface DuplicateProbe {
  date: LocalDate;
  amount: Big | null;
  /** The receipt total in its own currency (a foreign receipt). */
  foreignAmount?: Big | null;
  merchant: string;
  description: string;
}

export const probeOf = (row: ReceiptRow): DuplicateProbe => ({
  date: row.date,
  amount: rowAmount(row),
  foreignAmount: rowForeignAmount(row),
  merchant: row.merchant,
  description: row.description,
});

const similarParty = (probe: DuplicateProbe, names: (string | null | undefined)[]) => {
  // The shop, else the description: "Nákup potravin" alone says nothing while the shop is known.
  const own = [probe.merchant.trim() ? probe.merchant : probe.description].filter((x) => x.trim() !== '');
  // Without a merchant or a description only the amount and the date can tell.
  if (own.length === 0) return true;
  return own.some((x) => names.some((n) => sameParty(x, n)));
};

/** The stored transaction a receipt belongs to. */
export interface ReceiptMatch {
  group: TransactionGroup;
  /** The split with the receipt's amount: the file is attached to it. */
  journalId: string;
  /** Amount, day and counterparty agree; otherwise the user has to confirm it. */
  sure: boolean;
}

/**
 * The stored withdrawal each row belongs to. Sure: the same amount (or foreign amount), at most DUPLICATE_DAYS
 * after the receipt, a similar counterparty. To confirm: the same without a similar counterparty, stored before the day
 * of the receipt (yesterday's equal lunch), or with a similar one up to BOOKED_DAYS after it. Every transaction goes to one row only, the best matches first; [ignore] lists
 * groups this batch has already used, [currencyOf] gives the currency of a row's amount.
 */
export function findMatches(
  rows: readonly ReceiptRow[],
  groups: readonly TransactionGroup[],
  ignore: ReadonlySet<string> = new Set(),
  currencyOf: (row: ReceiptRow) => string | null = () => null,
): Map<string, ReceiptMatch> {
  const pairs: { key: string; match: ReceiptMatch; days: number }[] = [];
  for (const row of rows) {
    const probe = probeOf(row);
    if (row.saved || !isValidLocalDate(probe.date) || (probe.amount === null && !probe.foreignAmount)) continue;
    const currency = currencyOf(row);
    const named = probe.merchant.trim() !== '' || probe.description.trim() !== '';
    for (const group of groups) {
      if (ignore.has(group.id)) continue;
      for (const split of group.splits) {
        if (split.type !== 'WITHDRAWAL') continue;
        const sameAmount =
          (probe.amount !== null && split.amount.eq(probe.amount) && (currency === null || split.currency.code === currency)) ||
          (!!probe.foreignAmount && !!split.foreignAmount && split.foreignAmount.eq(probe.foreignAmount) && (!split.foreignCurrency || split.foreignCurrency.code === row.foreignCurrency));
        if (!sameAmount) continue;
        const after = daysBetween(probe.date, dateOf(split.date));
        const near = Math.abs(after) <= DUPLICATE_DAYS;
        const similar = named && similarParty(probe, [split.destinationName, split.description, group.title]);
        if (!near && !(similar && after > 0 && after <= BOOKED_DAYS)) continue;
        pairs.push({ key: row.key, match: { group, journalId: split.journalId, sure: near && similar && after >= 0 }, days: Math.abs(after) });
      }
    }
  }
  pairs.sort((a, b) => Number(b.match.sure) - Number(a.match.sure) || a.days - b.days);
  const out = new Map<string, ReceiptMatch>();
  const used = new Set<string>();
  for (const { key, match } of pairs) {
    if (out.has(key) || used.has(match.group.id)) continue;
    used.add(match.group.id);
    out.set(key, match);
  }
  return out;
}

/** Whether the receipt may be attached to [match] without asking: a sure one, or one the user agreed to. */
export const isMatchSettled = (row: Pick<ReceiptRow, 'confirmedGroup'>, match: ReceiptMatch) => match.sure || row.confirmedGroup === match.group.id;

/** The category and budget of [row] the stored transaction lacks. Only for one split: more may differ on purpose. */
export function missingFields(row: Pick<ReceiptRow, 'category' | 'budgetId'>, group: TransactionGroup): { categoryName: string | null; budgetId: string | null } {
  const split = group.splits.length === 1 ? group.splits[0] : null;
  return {
    categoryName: split && !split.categoryName?.trim() ? row.category.trim() || null : null,
    budgetId: split && split.type === 'WITHDRAWAL' && !split.budgetId ? row.budgetId || null : null,
  };
}

/**
 * The stored transaction of [row], whose creation ended without an answer: a withdrawal that was not there before, with
 * its amount, account and day.
 */
export function findLost(row: ReceiptRow, groups: readonly TransactionGroup[], ignore: ReadonlySet<string>): TransactionGroup | null {
  const amount = rowAmount(row);
  if (row.lost === null || amount === null) return null;
  return (
    groups.find((g) => {
      const s = g.splits[0];
      return !row.lost!.has(g.id) && !ignore.has(g.id) && g.splits.length === 1 && s.type === 'WITHDRAWAL' && s.sourceId === row.accountId && s.amount.eq(amount) && dateOf(s.date) === row.date;
    }) ?? null
  );
}

/** Rows that repeat an earlier row of the batch (the same receipt twice): row key -> key of the earlier row. */
export function batchDuplicates(rows: readonly ReceiptRow[]): Map<string, string> {
  const out = new Map<string, string>();
  rows.forEach((row, index) => {
    const probe = probeOf(row);
    if (probe.amount === null) return;
    for (const earlier of rows.slice(0, index)) {
      const other = probeOf(earlier);
      if (other.amount === null || !other.amount.eq(probe.amount)) continue;
      if (!isValidLocalDate(other.date) || !isValidLocalDate(probe.date) || Math.abs(daysBetween(other.date, probe.date)) > DUPLICATE_DAYS) continue;
      const names = [other.merchant, other.description].filter((x) => x.trim() !== '');
      if (names.length > 0 && !similarParty(probe, names)) continue;
      out.set(row.key, earlier.key);
      return;
    }
  });
  return out;
}

/** The dates findMatches needs stored transactions for, or null. */
export function duplicateRange(rows: readonly ReceiptRow[]): { from: LocalDate; to: LocalDate } | null {
  const dates = rows.filter((r) => r.saved === null && isValidLocalDate(r.date)).map((r) => r.date).sort();
  if (dates.length === 0) return null;
  return { from: addDays(dates[0], -DUPLICATE_DAYS), to: addDays(dates[dates.length - 1], BOOKED_DAYS) };
}

/** Whether a loaded range covers [needed]. */
export const rangeCovers = (loaded: { from: LocalDate; to: LocalDate } | null, needed: { from: LocalDate; to: LocalDate }) =>
  loaded !== null && loaded.from <= needed.from && loaded.to >= needed.to;

// ---- Accounts ----

/** The account new rows start with: the default account of the settings when it is an active asset account, else the first one. */
export function defaultAccountId(accounts: readonly Account[], settingsDefault: string | null | undefined): string {
  const usable = accounts.filter((a) => a.active && a.type === 'ASSET');
  return usable.find((a) => a.id === settingsDefault)?.id ?? usable[0]?.id ?? '';
}

/** The total of the rows in one currency per account (for the confirmation). */
export function totalOf(rows: readonly ReceiptRow[]): Big {
  return rows.reduce((sum, r) => sum.plus(rowAmount(r) ?? 0), new Big(0));
}
