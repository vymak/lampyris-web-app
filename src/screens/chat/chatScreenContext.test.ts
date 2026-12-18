import { beforeEach, describe, expect, it } from 'vitest';
import { setLanguageForTests, t } from '@/i18n/i18n';
import { describeScreen, screenKindOf, screenSuggestions, type ScreenKind } from './chatScreenContext';

const entry = (kind: 'page' | 'master' | 'pane' | 'sheet', title: string, subtitle: string | null = null, id = 1) => ({ id, kind, title, subtitle });

describe('screenKindOf', () => {
  it('tells lists, details and other pages apart', () => {
    expect(screenKindOf('/')).toBe('dashboard');
    expect(screenKindOf('/accounts')).toBe('accounts');
    expect(screenKindOf('/accounts/3')).toBe('account');
    expect(screenKindOf('/accounts/3/')).toBe('account');
    expect(screenKindOf('/accounts/3/edit')).toBe('other');
    expect(screenKindOf('/accounts/new')).toBe('other');
    expect(screenKindOf('/budgets/7')).toBe('budget');
    expect(screenKindOf('/budget-plan')).toBe('budget-plan');
    expect(screenKindOf('/transactions/12')).toBe('transaction');
    expect(screenKindOf('/settings')).toBe('other');
  });
});

describe('describeScreen', () => {
  beforeEach(() => setLanguageForTests('cs'));

  it('names the list, the detail beside it and the filters', () => {
    const text = describeScreen('/accounts/3', '', [entry('pane', 'Běžný účet', 'Účet aktiv', 2), entry('master', 'Účty')]);
    expect(text).toBe('obrazovka „Účty“, vedle ní otevřený detail „Běžný účet“ (Účet aktiv) [/accounts/3]');
    expect(describeScreen('/transactions', '?q=kava&period=2026-12', [entry('master', 'Transakce')])).toBe(
      'obrazovka „Transakce“ [/transactions, hledání „kava“, období 2026-12]',
    );
  });

  it('says nothing on the chat page or without screens', () => {
    expect(describeScreen('/chat', '', [entry('page', 'Chat')])).toBeNull();
    expect(describeScreen('/', '', [])).toBeNull();
  });

  it('writes English and shortens long names', () => {
    setLanguageForTests('en');
    const long = 'x'.repeat(200);
    const text = describeScreen('/', '', [entry('page', long), entry('sheet', 'New transaction', null, 2)])!;
    expect(text.startsWith('the screen "xxx')).toBe(true);
    expect(text).toContain('…"');
    expect(text).toContain('with the editor "New transaction" over it');
  });
});

describe('screenSuggestions', () => {
  it('has texts in both languages for every kind', () => {
    const kinds: ScreenKind[] = [
      'dashboard', 'transactions', 'transaction', 'accounts', 'account', 'budgets', 'budget', 'categories', 'category', 'tags', 'tag',
      'subscriptions', 'subscription', 'piggy-banks', 'piggy-bank', 'recurrences', 'recurrence', 'insights', 'monthly', 'cash-flow',
      'spending-calendar', 'budget-plan', 'other',
    ];
    for (const lang of ['cs', 'en'] as const) {
      setLanguageForTests(lang);
      for (const kind of kinds) for (const key of screenSuggestions(kind)) expect(t(key), key).not.toBe(key);
    }
    expect(screenSuggestions('dashboard')).toEqual([]);
  });
});
