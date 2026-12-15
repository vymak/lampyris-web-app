/*
 * Data of the statement import: what the review needs from Firefly III (or the demo), and the write of the approved
 * rows, one transaction at a time with a result per row.
 */
import { runBulk, type BulkResult } from '@/domain/bulk';
import type { Account, Page, TransactionGroup } from '@/domain/models';
import type { DataSource } from '@/domain/repository';
import { mergePage } from '@/domain/transactions';
import { addDays, type LocalDate } from '@/lib/dates';
import { draftOf, existingRange, type ImportContext, type ImportRow } from './importPlan';

/** History for the suggestions: this many days before the statement's end, at most [HISTORY_PAGES] pages. */
export const HISTORY_DAYS = 365;
export const HISTORY_PAGES = 10;
/** Safety stop for the duplicate check of one account (100 pages of 50 splits). */
const EXISTING_PAGES = 100;

async function pages(load: (page: number) => Promise<Page<TransactionGroup>>, max: number): Promise<TransactionGroup[]> {
  let items: TransactionGroup[] = [];
  for (let page = 1; page <= max; page++) {
    const result = await load(page);
    items = mergePage(items, result.items);
    if (result.items.length === 0 || result.currentPage >= result.totalPages) break;
  }
  return items;
}

/** Everything planImport needs for [account] and a statement period. */
export async function loadImportContext(source: DataSource, account: Account, ownAccounts: Account[], start: LocalDate, end: LocalDate): Promise<ImportContext> {
  const [from, to] = existingRange(start, end);
  const [existing, history, rules, budgets] = await Promise.all([
    pages((p) => source.firefly.accountTransactions(account.id, p, from, to), EXISTING_PAGES),
    pages((p) => source.firefly.transactions(p, 'all', addDays(end, -HISTORY_DAYS), end), HISTORY_PAGES),
    // Suggestions only: without rules (e.g. no permission) the import still works.
    source.management.rules().catch(() => []),
    source.firefly.autocompleteBudgets(''),
  ]);
  return { account, ownAccounts, existing, history, rules, budgets };
}

/**
 * Creates the transactions of [rows] in order, one at a time (results keyed by ImportRow.key). A failed row does not
 * stop the others; nothing is retried automatically.
 */
export function writeImport(
  source: DataSource,
  rows: readonly ImportRow[],
  account: Account,
  onProgress?: (finished: number, total: number) => void,
): Promise<BulkResult> {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return runBulk(
    rows.map((r) => r.key),
    async (key) => ({ status: 'done', group: await source.firefly.createTransaction(draftOf(byKey.get(key)!, account)) }),
    { concurrency: 1, onProgress },
  );
}
