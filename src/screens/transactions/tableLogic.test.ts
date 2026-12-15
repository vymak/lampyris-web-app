import { describe, expect, it } from 'vitest';
import { FireflyError } from '@/domain/errors';
import type { BulkResult } from '@/domain/bulk';
import {
  applyChangeLocally, budgetApplicableCount, budgetCell, bulkSummary, categoryCell, cellAction, groupsByDay, nextSort,
  selectedInOrder, selectionState, selectRange, sortGroups, tagChanges, tagsCell, tagsOf, toggleSelected, visibleColumns,
  COLUMN_MIN_WIDTH, ALL_COLUMNS,
} from './tableLogic';
import { group, split } from './testData';

const g = (id: string, o: Parameters<typeof split>[1] = {}, title: string | null = null) => group(id, [split(`j${id}`, o)], title);

describe('nextSort', () => {
  it('cycles a column through its first direction, the other one and the server order', () => {
    expect(nextSort(null, 'amount')).toEqual({ key: 'amount', dir: 'desc' });
    expect(nextSort({ key: 'amount', dir: 'desc' }, 'amount')).toEqual({ key: 'amount', dir: 'asc' });
    expect(nextSort({ key: 'amount', dir: 'asc' }, 'amount')).toBeNull();
    expect(nextSort(null, 'description')).toEqual({ key: 'description', dir: 'asc' });
    expect(nextSort({ key: 'description', dir: 'asc' }, 'description')).toEqual({ key: 'description', dir: 'desc' });
  });

  it('dates go oldest first, then back to the server order (newest first)', () => {
    expect(nextSort(null, 'date')).toEqual({ key: 'date', dir: 'asc' });
    expect(nextSort({ key: 'date', dir: 'asc' }, 'date')).toBeNull();
  });

  it('another column starts fresh', () => {
    expect(nextSort({ key: 'amount', dir: 'asc' }, 'description')).toEqual({ key: 'description', dir: 'asc' });
  });

  it('keeps day separators only in date order', () => {
    expect(groupsByDay(null)).toBe(true);
    expect(groupsByDay({ key: 'date', dir: 'asc' })).toBe(true);
    expect(groupsByDay({ key: 'amount', dir: 'desc' })).toBe(false);
  });
});

describe('sortGroups', () => {
  const rows = [
    g('1', { description: 'Pečivo', amount: 45, date: '2026-12-10T08:00:00+01:00' }),
    g('2', { description: 'čaj', amount: 120, type: 'DEPOSIT', date: '2026-12-09T08:00:00+01:00' }),
    g('3', { description: 'Benzín', amount: 1200, date: '2026-12-11T08:00:00+01:00' }),
    g('4', { description: 'Apple', amount: 45, date: '2026-12-10T08:00:00+01:00' }),
  ];
  const ids = (list: { id: string }[]) => list.map((x) => x.id);

  it('keeps the server order without a sort, as a copy', () => {
    const sorted = sortGroups(rows, null);
    expect(ids(sorted)).toEqual(['1', '2', '3', '4']);
    expect(sorted).not.toBe(rows);
  });

  it('sorts by the signed amount, ties in server order', () => {
    expect(ids(sortGroups(rows, { key: 'amount', dir: 'desc' }))).toEqual(['2', '1', '4', '3']);
    expect(ids(sortGroups(rows, { key: 'amount', dir: 'asc' }))).toEqual(['3', '1', '4', '2']);
  });

  it('sorts by date and time', () => {
    expect(ids(sortGroups(rows, { key: 'date', dir: 'asc' }))).toEqual(['2', '1', '4', '3']);
    expect(ids(sortGroups(rows, { key: 'date', dir: 'desc' }))).toEqual(['3', '1', '4', '2']);
  });

  it('sorts descriptions by the Czech collation, ignoring case', () => {
    expect(ids(sortGroups(rows, { key: 'description', dir: 'asc' }, 'cs'))).toEqual(['4', '3', '2', '1']);
    expect(ids(sortGroups(rows, { key: 'description', dir: 'desc' }, 'cs'))).toEqual(['1', '2', '3', '4']);
  });

  it('sorts split groups by their title', () => {
    const splitGroup = group('5', [split('a', { description: 'Zzz' }), split('b', { description: 'Zzz 2' })], 'Aaa nákup');
    expect(ids(sortGroups([rows[0], splitGroup], { key: 'description', dir: 'asc' }))).toEqual(['5', '1']);
  });
});

describe('selection', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];

  it('toggles one id', () => {
    expect([...toggleSelected(new Set(['a']), 'b')]).toEqual(['a', 'b']);
    expect([...toggleSelected(new Set(['a', 'b']), 'a')]).toEqual(['b']);
  });

  it('selects a range in either direction', () => {
    expect([...selectRange(new Set(), order, 'b', 'd', true)].sort()).toEqual(['b', 'c', 'd']);
    expect([...selectRange(new Set(['a']), order, 'e', 'c', true)].sort()).toEqual(['a', 'c', 'd', 'e']);
  });

  it('clears a range', () => {
    expect([...selectRange(new Set(order), order, 'b', 'd', false)].sort()).toEqual(['a', 'e']);
  });

  it('without an anchor still shown, changes only the target', () => {
    expect([...selectRange(new Set(), order, null, 'c', true)]).toEqual(['c']);
    expect([...selectRange(new Set(), order, 'gone', 'c', true)]).toEqual(['c']);
    expect([...selectRange(new Set(['x']), order, 'a', 'gone', true)]).toEqual(['x']);
  });

  it('tells the header checkbox none, some or all of the loaded rows', () => {
    expect(selectionState(new Set(), order)).toBe('none');
    expect(selectionState(new Set(['a', 'zzz']), order)).toBe('some');
    expect(selectionState(new Set(order), order)).toBe('all');
    expect(selectionState(new Set(['zzz']), order)).toBe('none');
  });

  it('lists the selected ids in the order shown, without ids no longer loaded', () => {
    expect(selectedInOrder(new Set(['d', 'gone', 'a']), order)).toEqual(['a', 'd']);
  });
});

describe('visibleColumns', () => {
  const full = ALL_COLUMNS.reduce((sum, c) => sum + COLUMN_MIN_WIDTH[c], 0);

  it('shows every column when there is room', () => {
    expect(visibleColumns(full)).toEqual(ALL_COLUMNS);
    expect(visibleColumns(1100)).toEqual(ALL_COLUMNS);
  });

  it('gives up tags, budget, counterparty, category and date in that order', () => {
    expect(visibleColumns(full - 1)).not.toContain('tags');
    expect(visibleColumns(full - 1)).toContain('budget');
    expect(visibleColumns(full - COLUMN_MIN_WIDTH.tags - 1)).toEqual(['select', 'date', 'description', 'counterparty', 'category', 'amount']);
    expect(visibleColumns(580)).toEqual(['select', 'date', 'description', 'category', 'amount']);
    expect(visibleColumns(450)).toEqual(['select', 'date', 'description', 'amount']);
  });

  it('always keeps select, description and amount', () => {
    expect(visibleColumns(100)).toEqual(['select', 'description', 'amount']);
  });
});

describe('cells', () => {
  it('shows one category, none, or "many" when the splits differ', () => {
    expect(categoryCell(g('1', { categoryName: 'Potraviny' }))).toEqual({ kind: 'one', text: 'Potraviny' });
    expect(categoryCell(g('1', { categoryName: '  ' }))).toEqual({ kind: 'none' });
    const mixed = group('2', [split('a', { categoryName: 'Potraviny' }), split('b', { categoryName: null })]);
    expect(categoryCell(mixed)).toEqual({ kind: 'many' });
    const same = group('3', [split('a', { categoryName: 'Potraviny' }), split('b', { categoryName: 'Potraviny' })]);
    expect(categoryCell(same)).toEqual({ kind: 'one', text: 'Potraviny' });
  });

  it('shows a budget only for withdrawals', () => {
    expect(budgetCell(g('1', { budgetId: '7', budgetName: 'Jídlo' }))).toEqual({ kind: 'one', text: 'Jídlo', id: '7' });
    expect(budgetCell(g('1'))).toEqual({ kind: 'none' });
    expect(budgetCell(g('1', { type: 'DEPOSIT' }))).toEqual({ kind: 'na' });
    const mixed = group('2', [split('a', { budgetId: '7' }), split('b', { budgetId: '8' })]);
    expect(budgetCell(mixed)).toEqual({ kind: 'many' });
  });

  it('shows the tags when every split has the same ones (ignoring case and order)', () => {
    const same = group('1', [split('a', { tags: ['A', 'b'] }), split('b', { tags: ['B', 'a'] })]);
    expect(tagsCell(same)).toEqual({ kind: 'tags', tags: ['A', 'b'] });
    const mixed = group('2', [split('a', { tags: ['A'] }), split('b', { tags: [] })]);
    expect(tagsCell(mixed)).toEqual({ kind: 'many' });
  });

  it('edits in place only when the change is unambiguous', () => {
    expect(cellAction(g('1', { categoryName: 'X' }), 'category')).toBe('edit');
    expect(cellAction(group('2', [split('a', { categoryName: 'X' }), split('b', { categoryName: 'Y' })]), 'category')).toBe('detail');
    expect(cellAction(g('3', { type: 'DEPOSIT' }), 'budget')).toBe('none');
    expect(cellAction(g('4', { type: 'OPENING_BALANCE' }), 'category')).toBe('detail');
    expect(cellAction(g('5', { type: 'TRANSFER' }), 'tags')).toBe('edit');
  });
});

describe('tagChanges', () => {
  it('removes and adds what differs, ignoring case', () => {
    expect(tagChanges(['A', 'b'], ['a', 'c'])).toEqual([
      { kind: 'removeTags', tags: ['b'] },
      { kind: 'addTags', tags: ['c'] },
    ]);
    expect(tagChanges(['A'], ['a'])).toEqual([]);
    expect(tagChanges([], ['x', ' '])).toEqual([{ kind: 'addTags', tags: ['x'] }]);
  });
});

describe('applyChangeLocally', () => {
  it('sets the category of every split', () => {
    const before = group('1', [split('a', { categoryName: 'X', categoryId: '1' }), split('b')]);
    const after = applyChangeLocally(before, { kind: 'category', categoryName: 'Y' });
    expect(after.splits.map((s) => s.categoryName)).toEqual(['Y', 'Y']);
    expect(before.splits[0].categoryName).toBe('X');
  });

  it('sets a budget on withdrawals only, with its name', () => {
    const before = group('1', [split('a'), split('b', { type: 'DEPOSIT' })]);
    const after = applyChangeLocally(before, { kind: 'budget', budgetId: '9' }, 'Doprava');
    expect(after.splits.map((s) => s.budgetName)).toEqual(['Doprava', null]);
  });

  it('removes tags and returns the same group when nothing changes', () => {
    const before = g('1', { tags: ['a', 'B'] });
    expect(applyChangeLocally(before, { kind: 'removeTags', tags: ['b'] }).splits[0].tags).toEqual(['a']);
    expect(applyChangeLocally(before, { kind: 'addTags', tags: ['A'] })).toBe(before);
  });
});

describe('bulk helpers', () => {
  it('counts the groups a budget change touches', () => {
    expect(budgetApplicableCount([g('1'), g('2', { type: 'DEPOSIT' }), g('3', { type: 'TRANSFER' })])).toBe(1);
  });

  it('lists the tags of the selection once each, sorted', () => {
    expect(tagsOf([g('1', { tags: ['b', 'A'] }), g('2', { tags: ['a', 'c'] })])).toEqual(['A', 'b', 'c']);
  });

  it('summarises a run: counts, problems (failures first) and what stays selected', () => {
    const error = new FireflyError('validation', 'Bad', 422);
    const result: BulkResult = {
      items: [
        { id: '1', status: 'done' },
        { id: '2', status: 'skipped', reason: 'noWithdrawal' },
        { id: '3', status: 'failed', error },
        { id: '4', status: 'unchanged' },
        { id: '5', status: 'cancelled' },
      ],
    };
    const summary = bulkSummary(result, (id) => `T${id}`);
    expect([summary.done, summary.unchanged, summary.skipped, summary.failed, summary.cancelled]).toEqual([1, 1, 1, 1, 1]);
    expect(summary.problems).toEqual([
      { id: '3', title: 'T3', reason: 'failed', error },
      { id: '2', title: 'T2', reason: 'noWithdrawal' },
      { id: '5', title: 'T5', reason: 'cancelled' },
    ]);
    expect(summary.keepSelected).toEqual(['3', '5']);
  });
});
