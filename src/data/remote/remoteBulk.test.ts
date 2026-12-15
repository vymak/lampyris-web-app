/*
 * Bulk edits over the REST API (stubbed fetch): one GET + PUT per group with only the changed fields and every split's
 * journal id, per-group results, no automatic retry, one change notification.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from '@/domain/repository';
import { setLanguageForTests } from '@/i18n/i18n';
import { createRemoteDataSource } from './index';
import { FakeServer, fixtureResponse, json, noContent, testClient, type Recorded } from './__fixtures__/support';

let server: FakeServer;
let source: DataSource;
let changes: number;

beforeEach(() => {
  setLanguageForTests('cs');
  server = new FakeServer();
  server.install();
  source = createRemoteDataSource(testClient());
  changes = 0;
  source.changes.subscribe(() => changes++);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

interface SplitJson {
  journal: string;
  type?: string;
  category?: string | null;
  budget?: string | null;
  tags?: string[];
  description?: string;
}

function groupJson(id: string, splits: SplitJson[], title: string | null = null) {
  return {
    data: {
      type: 'transactions',
      id,
      attributes: {
        group_title: title,
        transactions: splits.map((s, i) => ({
          transaction_journal_id: s.journal,
          type: s.type ?? 'withdrawal',
          date: '2026-12-10T10:00:00+01:00',
          amount: '100.000000000000',
          currency_id: '1',
          currency_code: 'CZK',
          currency_symbol: 'Kč',
          currency_decimal_places: 2,
          description: s.description ?? `split ${s.journal}`,
          source_id: '1',
          source_name: 'Checking',
          source_type: 'Asset account',
          destination_id: '9',
          destination_name: 'Shop',
          destination_type: 'Expense account',
          category_name: s.category ?? null,
          budget_id: s.budget ?? null,
          tags: s.tags ?? [],
          order: i,
          external_id: null,
        })),
      },
    },
  };
}

const body = (r: Recorded) => r.body as { apply_rules: boolean; group_title?: string; transactions: Record<string, unknown>[] };

describe('bulk updates', () => {
  it('sends only the changed field, lists every split of a split group and keeps its title', async () => {
    const split = groupJson('501', [{ journal: '601', category: 'Food' }, { journal: '602' }], 'Big shopping');
    server.enqueue(json(split), json(groupJson('501', [{ journal: '601', category: 'Food' }, { journal: '602', category: 'Food' }], 'Big shopping')));
    const result = await source.firefly.updateTransactions(['501'], { kind: 'category', categoryName: 'Food' });
    expect(result.items).toHaveLength(1);
    expect(result.items[0].status).toBe('done');
    expect(result.items[0].group?.splits.map((s) => s.categoryName)).toEqual(['Food', 'Food']);
    expect(server.take()).toMatchObject({ method: 'GET', path: 'transactions/501' });
    const put = server.take();
    expect(put).toMatchObject({ method: 'PUT', path: 'transactions/501' });
    expect(body(put)).toEqual({
      apply_rules: false,
      fire_webhooks: true,
      group_title: 'Big shopping',
      transactions: [{ transaction_journal_id: '601' }, { transaction_journal_id: '602', category_name: 'Food' }],
    });
    expect(changes).toBe(1);
  });

  it('starts tag changes from the fresh tags, sends no group title for one split and skips unchanged groups', async () => {
    server.router = (r) => {
      if (r.method === 'GET' && r.path === 'transactions/1') return json(groupJson('1', [{ journal: '11', tags: ['cash'] }]));
      if (r.method === 'GET' && r.path === 'transactions/2') return json(groupJson('2', [{ journal: '21', tags: ['trip', 'cash'] }]));
      if (r.method === 'PUT' && r.path === 'transactions/1') return json(groupJson('1', [{ journal: '11', tags: ['cash', 'trip'] }]));
      return undefined;
    };
    const result = await source.firefly.updateTransactions(['1', '2'], { kind: 'addTags', tags: ['trip'] });
    expect(result.items.map((i) => [i.id, i.status])).toEqual([['1', 'done'], ['2', 'unchanged']]);
    const put = server.requests.find((r) => r.method === 'PUT')!;
    expect(body(put)).toEqual({ apply_rules: false, fire_webhooks: true, transactions: [{ transaction_journal_id: '11', tags: ['cash', 'trip'] }] });
    expect(server.requests.filter((r) => r.method === 'PUT')).toHaveLength(1);
  });

  it('reports failures per group without stopping or retrying the others', async () => {
    server.router = (r) => {
      if (r.method === 'GET' && r.path === 'transactions/1') return json(groupJson('1', [{ journal: '11' }]));
      if (r.method === 'GET' && r.path === 'transactions/2') return fixtureResponse('error_404.json', 404);
      if (r.method === 'GET' && r.path === 'transactions/3') return json(groupJson('3', [{ journal: '31', type: 'deposit' }]));
      if (r.method === 'GET' && r.path === 'transactions/4') return json(groupJson('4', [{ journal: '41' }]));
      if (r.method === 'PUT' && r.path === 'transactions/1') return fixtureResponse('error_422_firefly.json', 422);
      if (r.method === 'PUT' && r.path === 'transactions/4') return json(groupJson('4', [{ journal: '41', budget: '7' }]));
      return undefined;
    };
    const result = await source.firefly.updateTransactions(['1', '2', '3', '4'], { kind: 'budget', budgetId: '7' }, { concurrency: 2 });
    expect(result.items.map((i) => [i.id, i.status, i.error?.kind ?? i.reason ?? null])).toEqual([
      ['1', 'failed', 'validation'],
      ['2', 'failed', 'notFound'],
      ['3', 'skipped', 'noWithdrawal'],
      ['4', 'done', null],
    ]);
    // Exactly one PUT per changed group: no retry of the failed one.
    expect(server.requests.filter((r) => r.method === 'PUT').map((r) => r.path)).toEqual(['transactions/1', 'transactions/4']);
    expect(body(server.requests.find((r) => r.path === 'transactions/4' && r.method === 'PUT')!).transactions).toEqual([{ transaction_journal_id: '41', budget_id: '7' }]);
    expect(changes).toBe(1);
  });

  it('reports a split the server dropped as a failure', async () => {
    server.enqueue(json(groupJson('5', [{ journal: '51' }, { journal: '52' }], 'Two')), json(groupJson('5', [{ journal: '51', category: 'X' }], 'Two')));
    const result = await source.firefly.updateTransactions(['5'], { kind: 'category', categoryName: 'X' });
    expect(result.items[0].status).toBe('failed');
    expect(result.items[0].error?.kind).toBe('validation');
  });

  it('does not notify when nothing changed', async () => {
    server.enqueue(json(groupJson('6', [{ journal: '61', category: 'X' }])));
    const result = await source.firefly.updateTransactions(['6'], { kind: 'category', categoryName: 'X' });
    expect(result.items[0].status).toBe('unchanged');
    expect(changes).toBe(0);
  });
});

describe('bulk deletes', () => {
  it('deletes one by one, treats 404 as already gone and reports other failures', async () => {
    server.router = (r) => {
      if (r.method !== 'DELETE') return undefined;
      if (r.path === 'transactions/1') return noContent();
      if (r.path === 'transactions/2') return fixtureResponse('error_404.json', 404);
      if (r.path === 'transactions/3') return json({ message: 'Server error' }, 500);
      return undefined;
    };
    const progress: number[] = [];
    const result = await source.firefly.deleteTransactions(['1', '2', '3'], { onProgress: (n) => progress.push(n) });
    expect(result.items.map((i) => [i.id, i.status, i.reason ?? i.error?.kind ?? null])).toEqual([
      ['1', 'done', null],
      ['2', 'skipped', 'alreadyDeleted'],
      ['3', 'failed', 'server'],
    ]);
    expect(progress).toEqual([1, 2, 3]);
    expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['DELETE transactions/1', 'DELETE transactions/2', 'DELETE transactions/3']);
    expect(changes).toBe(1);
  });
});
