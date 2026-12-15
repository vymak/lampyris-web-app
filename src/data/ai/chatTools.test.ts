/*
 * Port of the Android FireflyChatToolsTest: the chat's read-only tools over the demo data source (shapes of the
 * results, data minimisation, argument errors and failure texts without the error's own message).
 */
process.env.TZ = 'Europe/Prague';

import { beforeEach, describe, expect, it } from 'vitest';
import type { JsonObject } from '@/domain/ai';
import { FireflyError } from '@/domain/errors';
import type { DataSource, FireflyRepository } from '@/domain/repository';
import { setLanguageForTests } from '@/i18n/i18n';
import { createDemoDataSourceWith } from '@/data/demo/dataSource';
import {
  EXPENSES_BY_BUDGET, EXPENSES_BY_CATEGORY, FireflyChatTools, GET_SUMMARY, INCOME_EXPENSE_HISTORY, LIST_ACCOUNTS, LIST_BUDGETS, LIST_CATEGORIES,
  LIST_PIGGY_BANKS, LIST_SUBSCRIPTIONS, LIST_TAGS, LIST_TRANSACTIONS, SEARCH_TRANSACTIONS,
} from './chatTools';
import { createChatToolbox } from './index';

let source: DataSource;
let tools: FireflyChatTools;

beforeEach(() => {
  setLanguageForTests('cs');
  source = createDemoDataSourceWith({ today: () => '2026-12-10', latencyMs: 0 });
  tools = new FireflyChatTools(source.firefly, true);
});

const list = (value: unknown) => value as Record<string, unknown>[];

describe('FireflyChatTools', () => {
  it('declares valid object schemas with safe names', () => {
    const names = tools.tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of tools.tools) {
      expect(tool.name).toMatch(/^[a-z_]{1,64}$/);
      expect(tool.parameters.type).toBe('object');
      expect(tool.description.trim()).not.toBe('');
    }
    expect(createChatToolbox(source).tools.find((t) => t.name === SEARCH_TRANSACTIONS)?.description).toContain('demo mode');
  });

  it('gives accounts with balances but no numbers, IBANs or notes', async () => {
    const result = await tools.call(LIST_ACCOUNTS, { type: 'asset' });
    const accounts = list(result.accounts);
    expect(accounts.length).toBeGreaterThan(0);
    expect(accounts[0].name).toBeDefined();
    expect(accounts[0].balance).toBeDefined();
    expect(accounts[0].currency).toBeDefined();
    const text = JSON.stringify(result);
    for (const forbidden of ['iban', 'account_number', 'notes', '"id"']) expect(text).not.toContain(forbidden);
  });

  it('answers summary, categories and history for a period', async () => {
    const period = { start: '2026-12-01', end: '2026-12-10' };
    const summary = await tools.call(GET_SUMMARY, period);
    expect(summary.error).toBeUndefined();
    expect(list(summary.spent).length).toBeGreaterThan(0);
    expect(list((await tools.call(EXPENSES_BY_CATEGORY, period)).items).length).toBeGreaterThan(0);
    const history = await tools.call(INCOME_EXPENSE_HISTORY, { start: '2026-06-01', end: '2026-12-10', step: 'month' });
    expect(list(history.series).length).toBeGreaterThan(0);
  });

  it('pages transactions without ids and notes', async () => {
    const page = await tools.call(LIST_TRANSACTIONS, { start: '2026-11-01', end: '2026-12-10', type: 'withdrawal' });
    expect(page.page).toBe(1);
    const transactions = list(page.transactions);
    expect(transactions.length).toBeGreaterThan(0);
    for (const t of transactions) expect(t.type).toBe('withdrawal');
    const text = JSON.stringify(page);
    expect(text).not.toContain('notes');
    expect(text).not.toContain('"id"');
  });

  it('masks account numbers and IBANs in descriptions and names, other numbers stay', async () => {
    const demo = source.firefly;
    const imported: FireflyRepository = Object.create(demo) as FireflyRepository;
    imported.transactions = async (page, type, start, end) => {
      const real = await demo.transactions(page, type, start, end);
      return {
        ...real,
        items: real.items.map((group) => ({
          ...group,
          title: 'Na 19-2000145399/0800',
          splits: group.splits.map((s) => ({
            ...s,
            description: 'Platba na 19-2000145399/0800 VS 1234567890',
            sourceName: 'Běžný účet 2000145399/0800',
            destinationName: 'CZ65 0800 0000 1920 0014 5399',
          })),
        })),
      };
    };
    const page = await new FireflyChatTools(imported, true).call(LIST_TRANSACTIONS, { start: '2026-11-01', end: '2026-12-10' });
    const first = list(page.transactions)[0];
    expect(first.description).toBe('Platba na [účet] VS 1234567890');
    expect(first.from).toBe('Běžný účet [účet]');
    expect(first.to).toBe('[IBAN]');
    const text = JSON.stringify(page);
    for (const secret of ['2000145399', '1920 0014', '/0800']) expect(text).not.toContain(secret);
  });

  it('searches with the query and refuses an empty one', async () => {
    const found = await tools.call(SEARCH_TRANSACTIONS, { query: 'type:deposit' });
    const transactions = list(found.transactions);
    expect(transactions.length).toBeGreaterThan(0);
    for (const t of transactions) expect(t.type).toBe('deposit');
    expect((await tools.call(SEARCH_TRANSACTIONS, { query: '  ' })).error).toBeDefined();
  });

  it('refuses search operators that could probe notes or account numbers', async () => {
    for (const query of ['notes_contains:pin', 'NOTES_CONTAINS:pin', 'albert -notes:pin', '(account_nr_is:123)', 'external_id:abc']) {
      const result = await tools.call(SEARCH_TRANSACTIONS, { query });
      expect(result.error, query).toBeDefined();
      expect(result.transactions, query).toBeUndefined();
    }
    expect((await tools.call(SEARCH_TRANSACTIONS, { query: 'Type:deposit amount_more:100' })).error).toBeUndefined();
    // The server-only operators are not described, so not allowed, in the demo mode.
    expect((await tools.call(SEARCH_TRANSACTIONS, { query: 'currency_is:EUR' })).error).toBeDefined();
  });

  it('describes a failure without the error message', async () => {
    const failing = {
      summary: async () => {
        throw FireflyError.network(new Error('Failed to connect to /192.168.0.107:30105'));
      },
    } as unknown as FireflyRepository;
    const result = await new FireflyChatTools(failing).call(GET_SUMMARY, { start: '2026-12-01', end: '2026-12-10' });
    const error = String(result.error);
    expect(error).toContain('network');
    expect(error).not.toContain('192.168');
    expect(error).not.toContain('30105');
  });

  it('returns bad arguments and unknown tools as errors, not exceptions', async () => {
    const errorOf = async (name: string, args: JsonObject) => (await tools.call(name, args)).error;
    expect(await errorOf(GET_SUMMARY, { start: 'yesterday', end: '2026-12-10' })).toBeDefined();
    expect(await errorOf(GET_SUMMARY, { start: '2026-12-10', end: '2026-12-01' })).toBeDefined();
    expect(await errorOf(GET_SUMMARY, { end: '2026-12-01' })).toBeDefined();
    expect(await errorOf(GET_SUMMARY, { start: '2026-02-30', end: '2026-12-01' })).toBeDefined();
    expect(await errorOf(LIST_ACCOUNTS, { type: 'cash' })).toBeDefined();
    expect(await errorOf(LIST_TRANSACTIONS, { start: '2026-12-01', end: '2026-12-10', page: 0 })).toBeDefined();
    expect(await errorOf('delete_everything', {})).toBeDefined();
  });

  it('answers the other lists', async () => {
    const period = { start: '2026-12-01', end: '2026-12-31' };
    expect((await tools.call(LIST_BUDGETS, period)).budgets).toBeDefined();
    expect((await tools.call(LIST_CATEGORIES, period)).categories).toBeDefined();
    expect((await tools.call(LIST_SUBSCRIPTIONS, period)).subscriptions).toBeDefined();
    expect((await tools.call(LIST_PIGGY_BANKS, {})).piggy_banks).toBeDefined();
    expect((await tools.call(LIST_TAGS, {})).tags).toBeDefined();
    expect((await tools.call(EXPENSES_BY_BUDGET, period)).items).toBeDefined();
  });
});
