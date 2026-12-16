/* Which transactions belong to a part of the statistics. */
import { describe, expect, it } from 'vitest';
import { period } from '@/domain/period';
import { Big } from '@/lib/decimal';
import { group, split } from '@/screens/editor/testFixtures';
import { insightsBreakdown } from './insightsBreakdown';
import { OTHER_KEY, keyOfSlice, pickSplits, rowKey, selectionOf, sliceOf } from './insightsTransactions';

const CZK = split({}).currency;
const DECEMBER = period('2026-12-01', '2026-12-31');
const item = (id: string | null, name: string, amount: string) => ({ id, name, amount: new Big(amount), currency: CZK });
const pay = (destinationId: string, fields = {}) => split({ type: 'WITHDRAWAL', date: '2026-12-10T10:00:00+01:00', destinationId, destinationName: `Shop ${destinationId}`, amount: new Big('10'), tags: [], ...fields });

describe('merchants', () => {
  const breakdown = insightsBreakdown('MERCHANTS', Array.from({ length: 9 }, (_, i) => item(String(i + 1), `Shop ${i + 1}`, String(100 - i))), CZK);

  it('selects a row, the folded rest, or everything', () => {
    const key = rowKey(breakdown.rows[0]);
    expect(key).toBe('id:1');
    expect(sliceOf(breakdown, selectionOf(breakdown, key))).toBe(0);
    expect(keyOfSlice(breakdown, 0)).toBe(key);
    const other = breakdown.slices.length - 1;
    expect(keyOfSlice(breakdown, other)).toBe(OTHER_KEY);
    expect(sliceOf(breakdown, selectionOf(breakdown, OTHER_KEY))).toBe(other);
    expect(selectionOf(breakdown, null).kind).toBe('all');
    expect(selectionOf(breakdown, 'id:999').kind).toBe('all');
  });

  it('keeps only the splits that belong there', () => {
    const g = group([pay('1', { journalId: 'a' }), pay('8', { journalId: 'b' })], 'Nákupy', '5');
    const journals = (key: string | null) => pickSplits(g, 'MERCHANTS', selectionOf(breakdown, key), DECEMBER)?.splits.map((s) => s.journalId) ?? null;
    expect(journals(null)).toEqual(['a', 'b']);
    expect(journals('id:1')).toEqual(['a']);
    expect(journals(OTHER_KEY)).toEqual(['b']);
    expect(journals('id:2')).toBeNull();
  });

  it('leaves out other days and types', () => {
    const all = selectionOf(breakdown, null);
    expect(pickSplits(group([pay('1', { date: '2027-01-01T00:00:00+01:00' })]), 'MERCHANTS', all, DECEMBER)).toBeNull();
    expect(pickSplits(group([pay('1', { type: 'TRANSFER' })]), 'MERCHANTS', all, DECEMBER)).toBeNull();
  });
});

describe('tags', () => {
  const breakdown = insightsBreakdown('TAGS', [item('3', 'Práce', '50'), item(null, '', '20')], CZK);

  it('finds a tag ignoring case, and the untagged rest', () => {
    const tagged = group([pay('1', { tags: ['práce', 'auto'] })]);
    const bare = group([pay('1')]);
    expect(pickSplits(tagged, 'TAGS', selectionOf(breakdown, 'id:3'), DECEMBER)).toBe(tagged);
    expect(pickSplits(bare, 'TAGS', selectionOf(breakdown, 'id:3'), DECEMBER)).toBeNull();
    expect(pickSplits(bare, 'TAGS', selectionOf(breakdown, 'untagged'), DECEMBER)).toBe(bare);
    expect(pickSplits(tagged, 'TAGS', selectionOf(breakdown, 'untagged'), DECEMBER)).toBeNull();
  });
});
