import { beforeEach, describe, expect, it } from 'vitest';
import { Big } from '@/lib/decimal';
import { FireflyError } from '@/domain/errors';
import { setLanguageForTests } from '@/i18n/i18n';
import type { Budget } from '@/domain/models';
import type { TransactionTemplate } from '@/screens/templates/templateStore';
import { accountField, newEditorForm, splitForm, type EditorForm } from './editorLogic';
import { resolveTemplate, withTemplate, type ResolvedTemplate } from './templateLogic';
import { CZK, EUR, account } from './testFixtures';

beforeEach(() => setLanguageForTests('cs'));

const template: TransactionTemplate = {
  id: 't1',
  name: 'Oběd',
  type: 'WITHDRAWAL',
  amount: new Big('145'),
  amountDecimals: 2,
  currencyCode: 'CZK',
  currencySymbol: 'Kč',
  description: 'Oběd v menze',
  assetAccountId: '1',
  assetAccountName: 'Běžný účet',
  otherAccountId: '20',
  otherAccountName: 'Menza',
  categoryName: 'Jídlo',
  budgetId: '7',
  budgetName: 'Stravování',
  tags: ['práce', 'oběd'],
  notes: 'Polévka',
};

const resolved = (fields: Partial<ResolvedTemplate> = {}): ResolvedTemplate => ({
  template,
  asset: accountField({ text: 'Běžný účet', id: '1', type: 'Asset account', currency: CZK }),
  other: accountField({ text: 'Menza', id: '20', type: 'Expense account' }),
  category: 'Jídlo',
  budget: { id: '7', name: 'Stravování' },
  tags: ['práce', 'oběd'],
  missing: false,
  ...fields,
});

const empty = (): EditorForm => newEditorForm('DEPOSIT', '2026-12-15', '12:00', 1);

describe('withTemplate', () => {
  it('fills the form and keeps date and time', () => {
    const f = withTemplate(empty(), resolved(), CZK);
    expect(f).toMatchObject({ type: 'WITHDRAWAL', date: '2026-12-15', time: '12:00', asset: { id: '1' } });
    expect(f.splits[0]).toMatchObject({ amount: '145', description: 'Oběd v menze', counterparty: { id: '20' }, category: 'Jídlo', budgetId: '7', tags: ['práce', 'oběd'], notes: 'Polévka' });
  });

  it('keeps a typed amount and skips an amount in another currency', () => {
    const typed = { ...empty(), splits: [splitForm(1, { amount: '99' })] };
    expect(withTemplate(typed, resolved(), CZK).splits[0].amount).toBe('99');
    const euro = resolved({ asset: accountField({ id: '5', text: 'Eurový', currency: EUR }) });
    expect(withTemplate(empty(), euro, CZK).splits[0].amount).toBe('');
  });

  it('does nothing for a split transaction', () => {
    const f = { ...empty(), splits: [splitForm(1), splitForm(2)] };
    expect(withTemplate(f, resolved(), CZK)).toBe(f);
  });

  it('fills a transfer destination instead of a counterparty', () => {
    const transfer = { ...template, type: 'TRANSFER' as const, budgetId: null };
    const other = accountField({ id: '5', text: 'Spořicí', type: 'Asset account', currency: CZK });
    const f = withTemplate(empty(), resolved({ template: transfer, other }), CZK);
    expect(f.destination).toBe(other);
    expect(f.splits[0].counterparty).toEqual(accountField());
    expect(f.splits[0].budgetId).toBeNull();
  });
});

describe('resolveTemplate', () => {
  const budget = (fields: Partial<Budget>): Budget => ({
    id: '7', name: 'Stravování', active: true, spent: [], limits: [], autoBudgetType: null, autoBudgetAmount: null, autoBudgetPeriod: null, notes: null, order: null, ...fields,
  });

  it('keeps what still exists', async () => {
    const repo = {
      account: async (id: string) => (id === '1' ? account() : account({ id: '20', name: 'Menza', type: 'EXPENSE', role: null })),
      autocompleteCategories: async () => [{ id: '3', name: 'jídlo' }],
      budgets: async () => [budget({ name: 'Stravování nově' })],
      tags: async () => [{ id: '1', name: 'Práce', description: null, date: null }, { id: '2', name: 'oběd', description: null, date: null }],
    };
    const r = await resolveTemplate(repo, template, '2026-12-15');
    expect(r.missing).toBe(false);
    expect(r.asset?.id).toBe('1');
    expect(r.other).toMatchObject({ id: '20', type: 'Expense account' });
    expect(r.category).toBe('jídlo');
    expect(r.budget).toEqual({ id: '7', name: 'Stravování nově' });
    expect(r.tags).toEqual(['Práce', 'oběd']);
  });

  it('reports what is gone and keeps a gone counterparty by name', async () => {
    const repo = {
      account: async (id: string) => {
        if (id === '1') return account({ active: false });
        throw FireflyError.notFound();
      },
      autocompleteCategories: async () => [],
      budgets: async () => [budget({ active: false })],
      tags: async () => [{ id: '2', name: 'oběd', description: null, date: null }],
    };
    const r = await resolveTemplate(repo, template, '2026-12-15');
    expect(r).toMatchObject({ missing: true, asset: null, category: null, budget: null, tags: ['oběd'] });
    expect(r.other).toEqual(accountField({ text: 'Menza' }));
  });

  it('keeps the stored values when the server cannot be asked', async () => {
    const fail = async () => {
      throw FireflyError.network(new Error('offline'));
    };
    const r = await resolveTemplate({ account: fail, autocompleteCategories: fail, budgets: fail, tags: fail }, template, '2026-12-15');
    expect(r.missing).toBe(false);
    expect(r.asset).toMatchObject({ id: '1', text: 'Běžný účet' });
    expect(r.other).toMatchObject({ id: '20', text: 'Menza' });
    expect(r.category).toBe('Jídlo');
    expect(r.budget).toEqual({ id: '7', name: 'Stravování' });
    expect(r.tags).toEqual(['práce', 'oběd']);
  });
});
