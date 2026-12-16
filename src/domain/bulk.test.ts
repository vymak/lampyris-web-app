import { describe, expect, it } from 'vitest';
import { Big } from '@/lib/decimal';
import { bulkCounts, bulkMayHaveChanged, planBulkChange, runBulk } from './bulk';
import { FireflyError } from './errors';
import type { Currency, TransactionGroup, TransactionSplit, TransactionType } from './models';

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Czech koruna' };

function split(journalId: string, type: TransactionType, fields: Partial<TransactionSplit> = {}): TransactionSplit {
  return {
    journalId, type, date: '2026-12-10T10:00:00+01:00', amount: new Big('100'), currency: CZK, foreignAmount: null, foreignCurrency: null,
    description: `split ${journalId}`, sourceId: '1', sourceName: 'Checking', sourceType: 'Asset account', destinationId: '9',
    destinationName: 'Shop', destinationType: 'Expense account', categoryId: null, categoryName: null, budgetId: null, budgetName: null,
    subscriptionId: null, subscriptionName: null, tags: [], notes: null, reconciled: false, hasAttachments: false, order: 0, ...fields,
  };
}

const group = (id: string, splits: TransactionSplit[]): TransactionGroup => ({ id, title: null, splits });

describe('planBulkChange', () => {
  it('sets and removes a category only where it differs', () => {
    const g = group('1', [split('11', 'WITHDRAWAL', { categoryName: 'Food' }), split('12', 'WITHDRAWAL')]);
    expect(planBulkChange(g, { kind: 'category', categoryName: 'Food' })).toEqual({ status: 'change', patches: [{ journalId: '12', categoryName: 'Food' }] });
    expect(planBulkChange(g, { kind: 'category', categoryName: null })).toEqual({ status: 'change', patches: [{ journalId: '11', categoryName: '' }] });
    expect(planBulkChange(group('2', [split('21', 'DEPOSIT')]), { kind: 'category', categoryName: '  ' })).toEqual({ status: 'unchanged' });
  });

  it('sets budgets on withdrawal splits only and skips groups without one', () => {
    expect(planBulkChange(group('1', [split('11', 'TRANSFER')]), { kind: 'budget', budgetId: '5' })).toEqual({ status: 'skipped', reason: 'noWithdrawal' });
    const g = group('2', [split('21', 'WITHDRAWAL', { budgetId: '5' }), split('22', 'WITHDRAWAL')]);
    expect(planBulkChange(g, { kind: 'budget', budgetId: '5' })).toEqual({ status: 'change', patches: [{ journalId: '22', budgetId: '5' }] });
    expect(planBulkChange(g, { kind: 'budget', budgetId: null })).toEqual({ status: 'change', patches: [{ journalId: '21', budgetId: '' }] });
  });

  it('adds and removes tags ignoring case, keeping the others', () => {
    const g = group('1', [split('11', 'WITHDRAWAL', { tags: ['Holiday', 'cash'] }), split('12', 'WITHDRAWAL', { tags: [] })]);
    expect(planBulkChange(g, { kind: 'addTags', tags: ['holiday', ' trip ', 'trip'] })).toEqual({
      status: 'change',
      patches: [
        { journalId: '11', tags: ['Holiday', 'cash', 'trip'] },
        { journalId: '12', tags: ['holiday', 'trip'] },
      ],
    });
    expect(planBulkChange(g, { kind: 'removeTags', tags: ['HOLIDAY'] })).toEqual({ status: 'change', patches: [{ journalId: '11', tags: ['cash'] }] });
    expect(planBulkChange(g, { kind: 'removeTags', tags: ['none'] })).toEqual({ status: 'unchanged' });
  });
});

describe('runBulk', () => {
  it('can end the run when the connection is lost', async () => {
    const tried: string[] = [];
    const run = (stopWhenDisconnected: boolean) => {
      tried.length = 0;
      return runBulk(['1', '2', '3', '4'], async (id) => {
        tried.push(id);
        if (id === '2') throw new FireflyError('network', 'gone');
        return { status: 'done' };
      }, { concurrency: 1, stopWhenDisconnected });
    };
    expect((await run(true)).items.map((i) => i.status)).toEqual(['done', 'failed', 'cancelled', 'cancelled']);
    expect(tried).toEqual(['1', '2']);
    expect((await run(false)).items.map((i) => i.status)).toEqual(['done', 'failed', 'done', 'done']);
  });

  it('limits concurrency, keeps the order, dedupes ids and reports every failure', async () => {
    let running = 0;
    let peak = 0;
    const progress: number[] = [];
    const result = await runBulk(
      ['a', 'b', 'c', 'b', 'd', ''],
      async (id) => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, id === 'a' ? 15 : 1));
        running--;
        if (id === 'c') throw FireflyError.validation('bad', { x: ['bad'] });
        if (id === 'd') throw new TypeError('boom');
        return { status: 'done' };
      },
      { concurrency: 2, onProgress: (done) => progress.push(done) },
    );
    expect(peak).toBe(2);
    expect(result.items.map((i) => [i.id, i.status])).toEqual([['a', 'done'], ['b', 'done'], ['c', 'failed'], ['d', 'failed']]);
    expect(result.items[2].error?.kind).toBe('validation');
    expect(result.items[3].error?.kind).toBe('server');
    expect(result.items[3].error?.message).toBe('boom');
    expect(progress).toEqual([1, 2, 3, 4]);
    expect(bulkCounts(result)).toEqual({ done: 2, unchanged: 0, skipped: 0, failed: 2, cancelled: 0 });
  });

  it('cancels what has not started when the signal fires', async () => {
    const controller = new AbortController();
    const result = await runBulk(
      ['1', '2', '3'],
      async (id) => {
        if (id === '1') controller.abort();
        return { status: 'done' };
      },
      { concurrency: 1, signal: controller.signal },
    );
    expect(result.items.map((i) => i.status)).toEqual(['done', 'cancelled', 'cancelled']);
  });

  it('knows when data may have changed', () => {
    expect(bulkMayHaveChanged({ items: [{ id: '1', status: 'unchanged' }] })).toBe(false);
    expect(bulkMayHaveChanged({ items: [{ id: '1', status: 'failed', error: FireflyError.validation('x') }] })).toBe(false);
    expect(bulkMayHaveChanged({ items: [{ id: '1', status: 'failed', error: FireflyError.network(new Error('reset')) }] })).toBe(true);
    expect(bulkMayHaveChanged({ items: [{ id: '1', status: 'done' }] })).toBe(true);
  });
});
