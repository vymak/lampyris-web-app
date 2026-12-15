/*
 * Bulk edits and deletes in the demo, and the external id of transactions (statement import).
 */
process.env.TZ = 'Europe/Prague';

import { beforeEach, describe, expect, it } from 'vitest';
import type { DataSource } from '@/domain/repository';
import type { TransactionGroup } from '@/domain/models';
import { setLanguageForTests } from '@/i18n/i18n';
import { makeDateTime } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import { createDemoDataSourceWith } from './dataSource';

const TODAY = '2026-12-10';
const demo = (): DataSource => createDemoDataSourceWith({ today: () => TODAY, latencyMs: 0 });

beforeEach(() => setLanguageForTests('cs'));

async function firstOfType(ds: DataSource, type: 'withdrawal' | 'deposit' | 'transfer', count: number): Promise<TransactionGroup[]> {
  return (await ds.firefly.transactions(1, type)).items.slice(0, count);
}

describe('demo bulk edits', () => {
  it('sets a category on many groups and emits once', async () => {
    const ds = demo();
    const groups = await firstOfType(ds, 'withdrawal', 3);
    let changes = 0;
    ds.changes.subscribe(() => changes++);
    const result = await ds.firefly.updateTransactions(groups.map((g) => g.id), { kind: 'category', categoryName: 'Hromadná kategorie' });
    expect(result.items.map((i) => i.status)).toEqual(['done', 'done', 'done']);
    expect(changes).toBe(1);
    for (const g of groups) {
      const after = await ds.firefly.transaction(g.id);
      expect(after.splits.every((s) => s.categoryName === 'Hromadná kategorie' && s.categoryId !== null)).toBe(true);
      // Nothing else changed.
      expect(after.splits[0].amount.eq(g.splits[0].amount)).toBe(true);
      expect(after.splits[0].description).toBe(g.splits[0].description);
    }
    // Again: nothing to change, no emit.
    const again = await ds.firefly.updateTransactions(groups.map((g) => g.id), { kind: 'category', categoryName: 'Hromadná kategorie' });
    expect(again.items.every((i) => i.status === 'unchanged')).toBe(true);
    expect(changes).toBe(1);
  });

  it('sets budgets on withdrawals, skips transfers and fails for an unknown budget or transaction', async () => {
    const ds = demo();
    const [withdrawal] = await firstOfType(ds, 'withdrawal', 1);
    const [transfer] = await firstOfType(ds, 'transfer', 1);
    const budget = (await ds.firefly.autocompleteBudgets('')).find((b) => b.id !== withdrawal.splits[0].budgetId)!;
    const result = await ds.firefly.updateTransactions([withdrawal.id, transfer.id, '999999'], { kind: 'budget', budgetId: budget.id! });
    expect(result.items.map((i) => [i.status, i.reason ?? i.error?.kind ?? null])).toEqual([
      ['done', null],
      ['skipped', 'noWithdrawal'],
      ['failed', 'notFound'],
    ]);
    expect((await ds.firefly.transaction(withdrawal.id)).splits[0].budgetName).toBe(budget.name);

    const unknown = await ds.firefly.updateTransactions([withdrawal.id], { kind: 'budget', budgetId: '424242' });
    expect(unknown.items[0].status).toBe('failed');
    expect(unknown.items[0].error?.kind).toBe('validation');

    const cleared = await ds.firefly.updateTransactions([withdrawal.id], { kind: 'budget', budgetId: null });
    expect(cleared.items[0].status).toBe('done');
    expect((await ds.firefly.transaction(withdrawal.id)).splits[0].budgetId).toBeNull();
  });

  it('adds and removes tags, creating a missing tag', async () => {
    const ds = demo();
    const [a, b] = await firstOfType(ds, 'withdrawal', 2);
    await ds.firefly.updateTransactions([a.id, b.id], { kind: 'addTags', tags: ['dovolená-test'] });
    expect((await ds.firefly.transaction(a.id)).splits[0].tags).toContain('dovolená-test');
    expect((await ds.firefly.tags()).some((t) => t.name === 'dovolená-test')).toBe(true);
    const removed = await ds.firefly.updateTransactions([a.id], { kind: 'removeTags', tags: ['DOVOLENÁ-TEST'] });
    expect(removed.items[0].status).toBe('done');
    expect((await ds.firefly.transaction(a.id)).splits[0].tags).not.toContain('dovolená-test');
    expect((await ds.firefly.transaction(b.id)).splits[0].tags).toContain('dovolená-test');
  });

  it('deletes many groups and reports the ones already gone', async () => {
    const ds = demo();
    const groups = await firstOfType(ds, 'withdrawal', 2);
    const total = (await ds.firefly.transactions(1)).total;
    const result = await ds.firefly.deleteTransactions([groups[0].id, groups[1].id, groups[0].id, '999999']);
    expect(result.items.map((i) => [i.id, i.status, i.reason ?? null])).toEqual([
      [groups[0].id, 'done', null],
      [groups[1].id, 'done', null],
      ['999999', 'skipped', 'alreadyDeleted'],
    ]);
    expect((await ds.firefly.transactions(1)).total).toBe(total - 2);
  });
});

describe('demo external id', () => {
  it('is stored on create, kept by an edit that does not know it, and cleared on request', async () => {
    const ds = demo();
    const accounts = await ds.firefly.accounts('asset');
    const created = await ds.firefly.createTransaction({
      type: 'WITHDRAWAL',
      splits: [{ date: makeDateTime(TODAY, 0, 0), amount: new Big('42'), description: 'Import', sourceId: accounts[0].id, destinationName: 'Obchod', externalId: 'BANK-1' }],
    });
    expect(created.splits[0].externalId).toBe('BANK-1');
    const s = created.splits[0];
    const edited = await ds.firefly.updateTransaction(created.id, {
      type: 'WITHDRAWAL',
      splits: [{ journalId: s.journalId, date: s.date, amount: new Big('43'), description: s.description, sourceId: s.sourceId, destinationId: s.destinationId }],
    });
    expect(edited.splits[0].externalId).toBe('BANK-1');
    const cleared = await ds.firefly.updateTransaction(created.id, {
      type: 'WITHDRAWAL',
      splits: [{ journalId: s.journalId, date: s.date, amount: new Big('43'), description: s.description, sourceId: s.sourceId, destinationId: s.destinationId, externalId: '' }],
    });
    expect(cleared.splits[0].externalId).toBeNull();
  });
});
