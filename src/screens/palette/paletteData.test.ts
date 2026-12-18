import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDemoDataSourceWith } from '@/data/demo/dataSource';
import type { DataSource } from '@/domain/repository';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import { ENTITY_KINDS, PaletteCache, paletteCache, templateEntities, transactionsSearchPath } from './paletteData';
import type { TransactionTemplate } from '@/screens/templates/templateStore';
import { rankItems } from './paletteLogic';

const demo = (): DataSource => createDemoDataSourceWith({ today: () => '2026-12-10', latencyMs: 0 });

describe('PaletteCache (demo data)', () => {
  beforeEach(() => setLanguageForTests('cs'));

  it('loads every kind of record with paths and balances', async () => {
    const load = await new PaletteCache(demo()).entities();
    expect(load.failed).toEqual([]);
    // Templates live in the browser (none saved here); every other kind comes from the demo data.
    for (const kind of ENTITY_KINDS.filter((k) => k !== 'template')) expect(load.items.some((e) => e.kind === kind), kind).toBe(true);
    const shop = load.items.find((e) => e.kind === 'counterparty')!;
    expect(shop.path).toBe(`/accounts/${shop.id}`);
    expect(shop.money).toBeNull();
    const recurrence = load.items.find((e) => e.kind === 'recurrence')!;
    expect(recurrence.path).toBe(`/recurrences/${recurrence.id}`);
    const group = load.items.find((e) => e.kind === 'group')!;
    expect(group.path).toBe(`/groups/${group.id}`);
    const account = load.items.find((e) => e.kind === 'account' && e.title === 'Běžný účet')!;
    expect(account.path).toBe(`/accounts/${account.id}`);
    expect(account.money?.currency.code).toBe('CZK');
    const category = load.items.find((e) => e.kind === 'category' && e.title === 'Potraviny')!;
    expect(category.path).toBe(`/categories/${category.id}`);
    // Diacritics-insensitive search over the loaded records.
    expect(rankItems('potraviny', load.items)[0].item).toBe(category);
    expect(rankItems('bezny', load.items)[0].item).toBe(account);
  });

  it('keeps the records and searches for the session, and drops them after a write', async () => {
    const source = demo();
    const cache = paletteCache(source);
    expect(paletteCache(source)).toBe(cache);
    const accounts = vi.spyOn(source.firefly, 'accounts');
    const search = vi.spyOn(source.firefly, 'searchTransactions');

    const first = await cache.entities();
    expect(await cache.entities()).toBe(first);
    expect(accounts).toHaveBeenCalledTimes(4); // asset, liabilities, expense and revenue, once

    const page = await cache.searchTransactions('category:Potraviny');
    expect(page.items.length).toBeGreaterThan(0);
    await cache.searchTransactions(' category:Potraviny ');
    expect(search).toHaveBeenCalledTimes(1);

    const account = first.items.find((e) => e.kind === 'account')!;
    await source.management.createCategory({ name: 'Paleta test', notes: null });
    const second = await cache.entities();
    expect(second).not.toBe(first);
    expect(second.items.some((e) => e.kind === 'category' && e.title === 'Paleta test')).toBe(true);
    expect(second.items.find((e) => e.id === account.id && e.kind === 'account')?.money?.amount).toBeInstanceOf(Big);
    await cache.searchTransactions('category:Potraviny');
    expect(search).toHaveBeenCalledTimes(2);
  });

  it('reports a kind that fails and keeps the others', async () => {
    const source = demo();
    vi.spyOn(source.firefly, 'tags').mockRejectedValue(new Error('offline'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const load = await new PaletteCache(source).entities();
    expect(load.failed).toEqual(['tag']);
    expect(load.items.some((e) => e.kind === 'account')).toBe(true);
  });

  it('does not cache a failed transaction search', async () => {
    const source = demo();
    const search = vi.spyOn(source.firefly, 'searchTransactions').mockRejectedValueOnce(new Error('offline'));
    const cache = new PaletteCache(source);
    await expect(cache.searchTransactions('kava')).rejects.toThrow('offline');
    await cache.searchTransactions('kava');
    expect(search).toHaveBeenCalledTimes(2);
  });
});

describe('templateEntities', () => {
  it('starts a new transaction from the template', () => {
    setLanguageForTests('cs');
    const template = {
      id: 'tpl1', name: 'Oběd', type: 'WITHDRAWAL', amount: null, amountDecimals: 2, currencyCode: null, currencySymbol: null,
      description: 'Oběd v práci', assetAccountId: null, assetAccountName: null, otherAccountId: null, otherAccountName: 'Jídelna',
      categoryName: 'Jídlo', budgetId: null, budgetName: null, tags: [], notes: null,
    } satisfies TransactionTemplate;
    const [row] = templateEntities([template]);
    expect(row.kind).toBe('template');
    expect(row.path).toBe('/transactions/new?type=WITHDRAWAL&template=tpl1');
    expect(row.subtitle).toBe('Výdaj · Oběd v práci');
    expect(rankItems('jidelna', [row])[0].item).toBe(row);
  });
});

describe('transactionsSearchPath', () => {
  it('opens the list with the query', () => {
    expect(transactionsSearchPath(' category:"Velký nákup" ')).toBe('/transactions?q=category%3A%22Velk%C3%BD+n%C3%A1kup%22');
  });
});
