/*
 * Data of the statement import: what the review needs from Firefly III (or the demo), and the write of the approved
 * rows, one transaction at a time with a result per row.
 */
import { runBulk, type BulkItemResult, type BulkResult } from '@/domain/bulk';
import { FireflyError, writeOutcomeUnknown } from '@/domain/errors';
import type { Account, Page, TransactionGroup } from '@/domain/models';
import type { DataSource } from '@/domain/repository';
import { mergePage } from '@/domain/transactions';
import { addDays, type LocalDate } from '@/lib/dates';
import { draftOf, existingRange, planImport, type ImportContext, type ImportRow } from './importPlan';
import type { ParsedStatement } from './statement';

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

/** The first and the last day of [statement]. */
export function periodOf(statement: ParsedStatement): [LocalDate, LocalDate] {
  return [statement.start ?? statement.rows[0].date, statement.end ?? statement.rows[statement.rows.length - 1].date];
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

export interface ImportTarget {
  source: DataSource;
  account: Account;
  ownAccounts: Account[];
  statement: ParsedStatement;
  /** Ids of the transactions there were before the import, and of those it has created: never taken for a lost write. */
  known: ReadonlySet<string>;
}

export interface ImportOutcome {
  items: BulkItemResult[];
  /** Keys of rows whose write may be stored although it was not found. */
  uncertain: Set<string>;
}

/**
 * writeImport for rows whose writes may get lost: a write without an answer (a timeout, a proxy error) is looked up
 * among the transactions that were not there before. One that is not found stays uncertain (a slow server may still
 * store it): it is looked up again before its next try, and not written when that fails.
 */
export async function importRows(target: ImportTarget, rows: readonly ImportRow[], onProgress?: (finished: number, total: number) => void): Promise<ImportOutcome> {
  const { source, account, statement } = target;
  const known = new Set(target.known);
  const items = new Map<string, BulkItemResult>();
  const uncertain = new Set<string>();

  const lookUp = async (lost: readonly ImportRow[]) => {
    const context = await loadImportContext(source, account, target.ownAccounts, ...periodOf(statement));
    const found = planImport(lost.map((r) => r.row), { ...context, existing: context.existing.filter((g) => !known.has(g.id)) });
    for (const { key, duplicate } of found) {
      if (!duplicate) continue;
      known.add(duplicate.group.id);
      uncertain.delete(key);
      items.set(key, { id: key, status: 'done', group: duplicate.group });
    }
  };

  const open = rows.filter((r) => r.uncertain);
  for (const r of open) uncertain.add(r.key);
  if (open.length > 0) {
    try {
      await lookUp(open);
    } catch (e) {
      const error = e instanceof FireflyError ? e : new FireflyError('server', e instanceof Error ? e.message : String(e), 0);
      return { items: rows.map((r) => ({ id: r.key, status: 'failed' as const, error })), uncertain };
    }
  }
  const before = items.size;
  const result = await writeImport(source, rows.filter((r) => !items.has(r.key)), account, (finished) => onProgress?.(before + finished, rows.length));
  for (const item of result.items) {
    items.set(item.id, item);
    if (item.group) known.add(item.group.id);
    if (item.status === 'failed' && item.error && writeOutcomeUnknown(item.error)) uncertain.add(item.id);
    else uncertain.delete(item.id);
  }
  if (uncertain.size > 0) {
    try {
      await lookUp(rows.filter((r) => uncertain.has(r.key)));
    } catch {
      // They stay uncertain.
    }
  }
  return { items: rows.flatMap((r) => items.get(r.key) ?? []), uncertain };
}

/** [rows] after an import: written ones are duplicates now, uncertain ones are unticked (trying again is the user's choice). */
export function withOutcome(rows: readonly ImportRow[], outcome: ImportOutcome): ImportRow[] {
  const byKey = new Map(outcome.items.map((i) => [i.id, i]));
  return rows.map((r) => {
    const item = byKey.get(r.key);
    if (item?.status === 'done' && item.group) return { ...r, duplicate: { group: item.group, reason: 'imported' as const }, nearMatch: null, selected: false, uncertain: false };
    if (outcome.uncertain.has(r.key)) return { ...r, selected: false, uncertain: true };
    return item ? { ...r, uncertain: false } : r;
  });
}
