import { beforeEach, describe, expect, it } from 'vitest';
import { Big } from '@/lib/decimal';
import { group, split } from '@/screens/editor/testFixtures';
import {
  MAX_TEMPLATES_PER_SOURCE, addTemplate, dataSourceKey, decodeTemplates, deleteTemplate, encodeTemplates, getTemplate, listTemplates,
  removeTemplateSource, renameTemplate, setTemplateStorageForTests, templateOf, type TransactionTemplate,
} from './templateStore';
import type { AppSettings } from '@/data/settings';

const SOURCE = 'https://firefly.example.com';

beforeEach(() => setTemplateStorageForTests());

const base: AppSettings = { connectionMode: 'none', serverUrl: null, themeMode: 'dark', defaultAccountId: null, hideAmounts: false, paceExcludesSubscriptions: false, offlineReading: false };

function template(id: string, fields: Partial<TransactionTemplate> = {}): TransactionTemplate {
  return {
    id,
    name: `Šablona ${id}`,
    type: 'WITHDRAWAL',
    amount: new Big('851'),
    amountDecimals: 2,
    currencyCode: 'CZK',
    currencySymbol: 'Kč',
    description: 'Nájem',
    assetAccountId: '1',
    assetAccountName: 'Běžný účet',
    otherAccountId: '20',
    otherAccountName: 'Pronajímatel',
    categoryName: 'Bydlení',
    budgetId: null,
    budgetName: null,
    tags: [],
    notes: null,
    ...fields,
  };
}

describe('dataSourceKey', () => {
  it('is the server URL, "demo" or nothing', () => {
    expect(dataSourceKey({ ...base, connectionMode: 'server', serverUrl: SOURCE })).toBe(SOURCE);
    expect(dataSourceKey({ ...base, connectionMode: 'demo' })).toBe('demo');
    expect(dataSourceKey(base)).toBeNull();
  });
});

describe('templateOf', () => {
  it('keeps the own account and the counterparty by type', () => {
    const t = templateOf(group([split({ amount: new Big('851.000000000000') })]), '  Nákup  ', 'id1')!;
    expect(t).toMatchObject({ id: 'id1', name: 'Nákup', type: 'WITHDRAWAL', currencyCode: 'CZK', currencySymbol: 'Kč', assetAccountId: '1', otherAccountId: '20', budgetId: '7', tags: ['týden'], notes: 'Rohlíky' });
    expect(t.amount?.toString()).toBe('851');
    expect(t.amountDecimals).toBe(2);
    const deposit = templateOf(group([split({ type: 'DEPOSIT', sourceId: '40', sourceName: 'Zaměstnavatel', destinationId: '1', destinationName: 'Běžný účet' })]), '', 'id2')!;
    expect(deposit).toMatchObject({ name: 'Nákup potravin', assetAccountId: '1', otherAccountId: '40', budgetId: null, budgetName: null });
  });

  it('refuses split transactions and other types', () => {
    expect(templateOf(group([split(), split({ journalId: '12' })]), 'x')).toBeNull();
    expect(templateOf(group([split({ type: 'OPENING_BALANCE' })]), 'x')).toBeNull();
  });
});

describe('codec', () => {
  it('round-trips templates with the amount scale', () => {
    const text = encodeTemplates({ [SOURCE]: [template('a')], demo: [] });
    expect(JSON.parse(text)).toEqual({
      sources: {
        [SOURCE]: [{ id: 'a', name: 'Šablona a', type: 'withdrawal', amount: '851.00', currencyCode: 'CZK', currencySymbol: 'Kč', description: 'Nájem', assetAccountId: '1', assetAccountName: 'Běžný účet', otherAccountId: '20', otherAccountName: 'Pronajímatel', categoryName: 'Bydlení' }],
      },
    });
    const decoded = decodeTemplates(text)[SOURCE][0];
    expect(decoded).toMatchObject({ ...template('a'), amount: expect.anything() });
    expect(decoded.amount?.eq(851)).toBe(true);
  });

  it('drops damaged documents and entries', () => {
    expect(decodeTemplates('{nope')).toEqual({});
    expect(decodeTemplates('{"sources": []}')).toEqual({});
    const text = JSON.stringify({ sources: { x: [{ id: '', name: 'a', type: 'withdrawal' }, { id: '1', name: 'b', type: 'reconciliation' }, { id: '2', name: 'c', type: 'deposit', amount: 'abc', tags: ['a', 1] }] } });
    expect(decodeTemplates(text).x).toEqual([expect.objectContaining({ id: '2', type: 'DEPOSIT', amount: null, tags: ['a'], description: '' })]);
  });
});

describe('store', () => {
  it('keeps every data source apart', () => {
    expect(addTemplate(template('a'), SOURCE)).toBe('ADDED');
    expect(addTemplate(template('b'), 'demo')).toBe('ADDED');
    expect(addTemplate(template('c'), null)).toBe('NOT_CONNECTED');
    expect(listTemplates(SOURCE).map((t) => t.id)).toEqual(['a']);
    expect(listTemplates('demo').map((t) => t.id)).toEqual(['b']);
    expect(listTemplates(null)).toEqual([]);
    expect(getTemplate('b', 'demo')?.name).toBe('Šablona b');
    expect(getTemplate('b', SOURCE)).toBeNull();
  });

  it('renames, deletes and limits', () => {
    addTemplate(template('a'), SOURCE);
    renameTemplate('a', `  ${'x'.repeat(80)}  `, SOURCE);
    expect(listTemplates(SOURCE)[0].name).toBe('x'.repeat(60));
    renameTemplate('a', '   ', SOURCE);
    expect(listTemplates(SOURCE)[0].name).toBe('x'.repeat(60));
    deleteTemplate('a', SOURCE);
    expect(listTemplates(SOURCE)).toEqual([]);
    for (let i = 0; i < MAX_TEMPLATES_PER_SOURCE; i++) addTemplate(template(`t${i}`), SOURCE);
    expect(addTemplate(template('over'), SOURCE)).toBe('FULL');
    expect(removeTemplateSource(SOURCE)).toHaveLength(MAX_TEMPLATES_PER_SOURCE);
    expect(listTemplates(SOURCE)).toEqual([]);
  });

  it('returns the same list while nothing changed (React snapshots)', () => {
    addTemplate(template('a'), SOURCE);
    expect(listTemplates(SOURCE)).toBe(listTemplates(SOURCE));
  });
});
