/*
 * Pure logic of the desktop transaction table (web only, ≥ 1100 px): sorting of the loaded rows, multi-selection with
 * shift ranges, which columns fit, what a category / budget / tags cell shows and whether it can be edited in place,
 * the optimistic patch of an inline edit, and the summary of a bulk run.
 */
import { planBulkChange, type BulkChange, type BulkItemResult, type BulkResult, type BulkSkipReason } from '@/domain/bulk';
import type { TransactionGroup, TransactionType } from '@/domain/models';
import { displayTitle, groupSignedAmount } from '@/domain/transactions';
import { epochMillis } from '@/lib/dates';

// ---- Sorting ----

export type SortKey = 'date' | 'amount' | 'description';
export type SortDir = 'asc' | 'desc';
export interface SortState {
  key: SortKey;
  dir: SortDir;
}

/** The direction a column starts with: dates oldest first (the server's order is newest first), amounts largest first. */
const FIRST_DIR: Record<SortKey, SortDir> = { date: 'asc', amount: 'desc', description: 'asc' };

/**
 * The sort after a click on [key]'s header: its first direction, then the other one, then back to the server's order
 * (null). The date column's "newest first" is the server's order, so dates go asc → server order.
 */
export function nextSort(current: SortState | null, key: SortKey): SortState | null {
  if (!current || current.key !== key) return { key, dir: FIRST_DIR[key] };
  if (key === 'date') return null;
  if (current.dir === FIRST_DIR[key]) return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' };
  return null;
}

/** Whether the rows keep their day separators: the server's order and both date orders. */
export const groupsByDay = (sort: SortState | null) => sort === null || sort.key === 'date';

/**
 * The loaded groups in [sort]'s order (a new array; null keeps the server's order). Amounts compare by their signed
 * value as the table shows it (withdrawals negative) regardless of the currency; descriptions by the UI language's
 * collation. Ties keep the server's order.
 */
export function sortGroups(groups: readonly TransactionGroup[], sort: SortState | null, locale = 'cs'): TransactionGroup[] {
  if (!sort) return [...groups];
  const sign = sort.dir === 'asc' ? 1 : -1;
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
  const keyed = groups.map((g, index) => ({ g, index }));
  const compare = (a: TransactionGroup, b: TransactionGroup): number => {
    switch (sort.key) {
      case 'date':
        return epochMillis(a.splits[0].date) - epochMillis(b.splits[0].date);
      case 'amount': {
        const x = groupSignedAmount(a);
        const y = groupSignedAmount(b);
        return x.cmp(y);
      }
      case 'description':
        return collator.compare(displayTitle(a), displayTitle(b));
    }
  };
  keyed.sort((a, b) => sign * compare(a.g, b.g) || a.index - b.index);
  return keyed.map((k) => k.g);
}

// ---- Selection ----

/** [selection] with [id] added or removed. */
export function toggleSelected(selection: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selection);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/**
 * Shift-click: every row between [anchor] and [target] (both included, in the order shown) gets [checked]. Without
 * an anchor that is still shown, only [target] changes.
 */
export function selectRange(selection: ReadonlySet<string>, orderedIds: readonly string[], anchor: string | null, target: string, checked: boolean): Set<string> {
  const next = new Set(selection);
  const to = orderedIds.indexOf(target);
  const from = anchor === null ? -1 : orderedIds.indexOf(anchor);
  const [lo, hi] = from < 0 || to < 0 ? [to, to] : [Math.min(from, to), Math.max(from, to)];
  if (lo < 0) return next;
  for (let i = lo; i <= hi; i++) {
    if (checked) next.add(orderedIds[i]);
    else next.delete(orderedIds[i]);
  }
  return next;
}

/** The header checkbox: none, some or all of the loaded rows are selected. */
export function selectionState(selection: ReadonlySet<string>, loadedIds: readonly string[]): 'none' | 'some' | 'all' {
  let count = 0;
  for (const id of loadedIds) if (selection.has(id)) count++;
  if (count === 0) return 'none';
  return count === loadedIds.length ? 'all' : 'some';
}

/** The selected ids that are still loaded, in the order shown. */
export function selectedInOrder(selection: ReadonlySet<string>, orderedIds: readonly string[]): string[] {
  return orderedIds.filter((id) => selection.has(id));
}

// ---- Columns ----

export type ColumnKey = 'select' | 'date' | 'description' | 'counterparty' | 'category' | 'budget' | 'tags' | 'amount';

export const ALL_COLUMNS: ColumnKey[] = ['select', 'date', 'description', 'counterparty', 'category', 'budget', 'tags', 'amount'];

/** Width of every column in px (table.css gives them these widths; the description takes the rest). */
export const COLUMN_MIN_WIDTH: Record<ColumnKey, number> = {
  select: 44,
  date: 88,
  description: 180,
  counterparty: 150,
  category: 130,
  budget: 120,
  tags: 120,
  amount: 130,
};

/** The columns given up first when the table gets narrower (a detail opens beside it). */
const DROP_ORDER: ColumnKey[] = ['tags', 'budget', 'counterparty', 'category', 'date'];

/** The columns that fit into [width] px: the less important ones go first; select, description and amount stay. */
export function visibleColumns(width: number): ColumnKey[] {
  const shown = new Set(ALL_COLUMNS);
  const total = () => [...shown].reduce((sum, c) => sum + COLUMN_MIN_WIDTH[c], 0);
  for (const column of DROP_ORDER) {
    if (total() <= width) break;
    shown.delete(column);
  }
  return ALL_COLUMNS.filter((c) => shown.has(c));
}

// ---- Cells ----

/** What a category / budget / tags cell shows. */
export type CellValue =
  /** Nothing set. */
  | { kind: 'none' }
  /** One value for the whole group. */
  | { kind: 'one'; text: string; id?: string | null }
  /** The same tags on every split (maybe none). */
  | { kind: 'tags'; tags: string[] }
  /** Splits differ: "Více kategorií"; editing opens the detail. */
  | { kind: 'many' }
  /** Does not apply (a budget on a group without withdrawals). */
  | { kind: 'na' };

export type EditableColumn = 'category' | 'budget' | 'tags';

const clean = (s: string | null | undefined) => (s && s.trim() ? s.trim() : null);

export function categoryCell(group: TransactionGroup): CellValue {
  const names = new Set(group.splits.map((s) => clean(s.categoryName)));
  if (names.size > 1) return { kind: 'many' };
  const name = [...names][0] ?? null;
  return name === null ? { kind: 'none' } : { kind: 'one', text: name };
}

export function budgetCell(group: TransactionGroup): CellValue {
  const withdrawals = group.splits.filter((s) => s.type === 'WITHDRAWAL');
  if (withdrawals.length === 0) return { kind: 'na' };
  const ids = new Set(withdrawals.map((s) => s.budgetId ?? null));
  if (ids.size > 1) return { kind: 'many' };
  const first = withdrawals[0];
  return first.budgetId ? { kind: 'one', text: first.budgetName ?? first.budgetId, id: first.budgetId } : { kind: 'none' };
}

const tagKey = (tags: string[]) => tags.map((t) => t.toLowerCase()).sort().join('\u0000');

export function tagsCell(group: TransactionGroup): CellValue {
  const keys = new Set(group.splits.map((s) => tagKey(s.tags)));
  if (keys.size > 1) return { kind: 'many' };
  return { kind: 'tags', tags: [...group.splits[0].tags] };
}

export function cellValue(group: TransactionGroup, column: EditableColumn): CellValue {
  return column === 'category' ? categoryCell(group) : column === 'budget' ? budgetCell(group) : tagsCell(group);
}

const INLINE_TYPES: TransactionType[] = ['WITHDRAWAL', 'DEPOSIT', 'TRANSFER'];

/**
 * What a click on a cell does: edit it in place, open the detail (the splits differ, so one value for all would be a
 * guess, or the type is not one the editor handles), or nothing (a budget on a deposit or transfer).
 */
export function cellAction(group: TransactionGroup, column: EditableColumn): 'edit' | 'detail' | 'none' {
  const value = cellValue(group, column);
  if (value.kind === 'na') return 'none';
  if (value.kind === 'many') return 'detail';
  return group.splits.every((s) => INLINE_TYPES.includes(s.type)) ? 'edit' : 'detail';
}

/** The changes that turn [before] into [after] (tags compared ignoring case): removals first, then additions. */
export function tagChanges(before: readonly string[], after: readonly string[]): BulkChange[] {
  const lower = (list: readonly string[]) => new Set(list.map((t) => t.trim().toLowerCase()).filter(Boolean));
  const had = lower(before);
  const has = lower(after);
  const removed = before.filter((t) => t.trim() && !has.has(t.trim().toLowerCase()));
  const added = after.filter((t) => t.trim() && !had.has(t.trim().toLowerCase()));
  const changes: BulkChange[] = [];
  if (removed.length) changes.push({ kind: 'removeTags', tags: removed });
  if (added.length) changes.push({ kind: 'addTags', tags: added });
  return changes;
}

/**
 * [group] as it will look after [change] (the optimistic row of an inline edit). Uses the same plan as the
 * repositories, so only the splits that really change are touched. [budgetName] names a newly set budget.
 */
export function applyChangeLocally(group: TransactionGroup, change: BulkChange, budgetName?: string | null): TransactionGroup {
  const plan = planBulkChange(group, change);
  if (plan.status !== 'change') return group;
  const patches = new Map(plan.patches.map((p) => [p.journalId, p]));
  return {
    ...group,
    splits: group.splits.map((s) => {
      const p = patches.get(s.journalId);
      if (!p) return s;
      const next = { ...s };
      if (p.categoryName !== undefined) {
        next.categoryName = p.categoryName || null;
        next.categoryId = p.categoryName ? (s.categoryName === p.categoryName ? s.categoryId : null) : null;
      }
      if (p.budgetId !== undefined) {
        next.budgetId = p.budgetId || null;
        next.budgetName = p.budgetId ? (budgetName ?? p.budgetId) : null;
      }
      if (p.tags !== undefined) next.tags = p.tags;
      if (p.reconciled !== undefined) next.reconciled = p.reconciled;
      return next;
    }),
  };
}

// ---- Bulk ----

/** How many of [groups] a budget change would touch (those with a withdrawal split). */
export function budgetApplicableCount(groups: readonly TransactionGroup[]): number {
  return groups.filter((g) => g.splits.some((s) => s.type === 'WITHDRAWAL')).length;
}

/** Tags of [groups] (each name once, first spelling wins, sorted): what "Odebrat štítky" offers. */
export function tagsOf(groups: readonly TransactionGroup[], locale = 'cs'): string[] {
  const seen = new Map<string, string>();
  for (const g of groups) for (const s of g.splits) for (const tag of s.tags) if (tag.trim() && !seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
  return [...seen.values()].sort(new Intl.Collator(locale, { sensitivity: 'base' }).compare);
}

export type ProblemReason = BulkSkipReason | 'failed' | 'cancelled';

export interface BulkProblem {
  id: string;
  title: string;
  reason: ProblemReason;
  /** The failure (reason "failed"). */
  error?: BulkItemResult['error'];
}

export interface BulkSummary {
  done: number;
  unchanged: number;
  skipped: number;
  failed: number;
  cancelled: number;
  /** Everything that was not done or unchanged, failures first, in the order of the run. */
  problems: BulkProblem[];
  /** What stays selected after the run: the failed and the cancelled groups, which may be tried again. */
  keepSelected: string[];
}

/** The result of a bulk run for the result dialog. [titleOf] names a group (its description) by id. */
export function bulkSummary(result: BulkResult, titleOf: (id: string) => string): BulkSummary {
  const summary: BulkSummary = { done: 0, unchanged: 0, skipped: 0, failed: 0, cancelled: 0, problems: [], keepSelected: [] };
  const failures: BulkProblem[] = [];
  const others: BulkProblem[] = [];
  for (const item of result.items) {
    summary[item.status]++;
    if (item.status === 'failed') failures.push({ id: item.id, title: titleOf(item.id), reason: 'failed', error: item.error });
    else if (item.status === 'skipped') others.push({ id: item.id, title: titleOf(item.id), reason: item.reason ?? 'failed' });
    else if (item.status === 'cancelled') others.push({ id: item.id, title: titleOf(item.id), reason: 'cancelled' });
    if (item.status === 'failed' || item.status === 'cancelled') summary.keepSelected.push(item.id);
  }
  summary.problems = [...failures, ...others];
  return summary;
}
