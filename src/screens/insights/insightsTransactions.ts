/*
 * The transactions behind a part of the statistics (web only, the right pane on a desktop): everything of the mode and
 * period, one merchant, tag or income source, the folded "Ostatní" slice, or the untagged rest.
 *
 * One merchant, source or tag is asked for on the server; the rest filters the pages of the period's withdrawals or
 * deposits, so a page may come out empty while later ones are not (the list goes on loading). Of a split transaction
 * only the splits that belong there are kept, so the amounts agree with the chart.
 */
import type { Page, TransactionGroup, TransactionSplit } from '@/domain/models';
import type { Period } from '@/domain/period';
import { periodContains } from '@/domain/period';
import type { DataSource } from '@/domain/repository';
import type { Big } from '@/lib/decimal';
import { dateOf } from '@/lib/dates';
import { FIREFLY_CASH_ACCOUNT_NAME, type InsightRow, type InsightsBreakdown, type InsightsMode } from './insightsBreakdown';

export type InsightSelection =
  | { kind: 'all' }
  | { kind: 'row'; key: string; row: InsightRow }
  /** Everything outside the named slices. */
  | { kind: 'other'; named: readonly InsightRow[]; amount: Big };

export const OTHER_KEY = 'other';
const UNTAGGED_KEY = 'untagged';

/** The row in the URL (?sel=): stable across reloads of the breakdown. */
export function rowKey(row: InsightRow): string {
  if (row.kind === 'UNTAGGED') return UNTAGGED_KEY;
  return row.id !== null ? `id:${row.id}` : `name:${row.name}`;
}

/** The selection [key] means in [breakdown]; a part that is not there (another period) means everything. */
export function selectionOf(breakdown: InsightsBreakdown, key: string | null): InsightSelection {
  if (!key) return { kind: 'all' };
  if (key === OTHER_KEY) {
    const other = breakdown.slices.find((s) => s.isOther);
    return other ? { kind: 'other', named: breakdown.rows.filter((r) => r.sliceIndex !== null), amount: other.amount } : { kind: 'all' };
  }
  const row = [...breakdown.rows, ...(breakdown.untagged ? [breakdown.untagged] : [])].find((r) => rowKey(r) === key);
  return row ? { kind: 'row', key, row } : { kind: 'all' };
}

/** The donut slice of the selection, or null. */
export function sliceOf(breakdown: InsightsBreakdown, selection: InsightSelection): number | null {
  if (selection.kind === 'all') return null;
  if (selection.kind === 'row') return selection.row.sliceIndex;
  const index = breakdown.slices.findIndex((s) => s.isOther);
  return index >= 0 ? index : null;
}

/** What a click on slice [index] selects: the key of its row, OTHER_KEY, or null. */
export function keyOfSlice(breakdown: InsightsBreakdown, index: number | null): string | null {
  if (index === null) return null;
  if (breakdown.slices[index]?.isOther) return OTHER_KEY;
  const row = breakdown.rows.find((r) => r.sliceIndex === index);
  return row ? rowKey(row) : null;
}

function isParty(split: TransactionSplit, row: InsightRow, mode: InsightsMode): boolean {
  const id = mode === 'INCOME' ? split.sourceId : split.destinationId;
  const name = (mode === 'INCOME' ? split.sourceName : split.destinationName) ?? '';
  if (row.id !== null) return id === row.id;
  if (row.kind === 'CASH') return name.trim().toLowerCase() === FIREFLY_CASH_ACCOUNT_NAME.toLowerCase();
  return name.trim() === row.name.trim();
}

/** The splits of [group] that belong to [selection], or null when none does. */
export function pickSplits(group: TransactionGroup, mode: InsightsMode, selection: InsightSelection, period: Period): TransactionGroup | null {
  const type = mode === 'INCOME' ? 'DEPOSIT' : 'WITHDRAWAL';
  const splits = group.splits.filter((s) => {
    if (s.type !== type || !periodContains(period, dateOf(s.date))) return false;
    if (selection.kind === 'all') return true;
    if (selection.kind === 'other') return !selection.named.some((r) => isParty(s, r, mode));
    const { row } = selection;
    if (mode !== 'TAGS') return isParty(s, row, mode);
    if (row.kind === 'UNTAGGED') return s.tags.length === 0;
    return s.tags.some((tag) => tag.trim().toLowerCase() === row.name.trim().toLowerCase());
  });
  if (splits.length === 0) return null;
  return splits.length === group.splits.length ? group : { ...group, splits };
}

/** One page of the transactions of [selection], newest first. */
export async function loadInsightTransactions(source: DataSource, page: number, mode: InsightsMode, selection: InsightSelection, period: Period): Promise<Page<TransactionGroup>> {
  const id = selection.kind === 'row' ? selection.row.id : null;
  const result =
    id === null
      ? await source.firefly.transactions(page, mode === 'INCOME' ? 'deposit' : 'withdrawal', period.start, period.end)
      : mode === 'TAGS'
        ? await source.management.tagTransactions(id, page, period.start, period.end)
        : await source.firefly.accountTransactions(id, page, period.start, period.end);
  return { ...result, items: result.items.map((g) => pickSplits(g, mode, selection, period)).filter((g): g is TransactionGroup => g !== null) };
}
