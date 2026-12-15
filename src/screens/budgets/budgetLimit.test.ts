import { beforeAll, describe, expect, it } from 'vitest';
import type { Budget, BudgetLimit, Currency } from '@/domain/models';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import { autoBudgetTypeFromApi, autoCarriesOver, budgetLimitInfo, budgetPeriodFromApi, parseAmountInput, previousPeriod } from './budgetLimit';
import {
  autoBudgetHint, budgetCurrencyOptions, budgetDraftToForm, budgetFormToDraft, EMPTY_BUDGET_FORM, mapBudgetServerErrors, sameAmount,
  singleLineNotes, validateBudgetForm, acceptAutoAmountInput,
} from './budgetEditorLogic';

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Česká koruna' };
const EUR: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
const JPY: Currency = { id: '3', code: 'JPY', symbol: '¥', decimals: 0, name: 'Yen' };

beforeAll(() => setLanguageForTests('cs'));

function limit(amount: string, start: string, end: string, currency = CZK, spent: string | null = null): BudgetLimit {
  return { id: `${start}-${currency.code}`, budgetId: 'b', start, end, amount: new Big(amount), currency, spent: spent ? new Big(spent) : null, period: null };
}

function budget(extra: Partial<Budget> = {}): Budget {
  return { id: 'b', name: 'Jídlo', active: true, spent: [], limits: [], autoBudgetType: null, autoBudgetAmount: null, autoBudgetPeriod: null, notes: null, order: null, ...extra };
}

describe('budgetLimitInfo', () => {
  it('finds the exact limit in the primary currency and the overlapping others', () => {
    const b = budget({
      limits: [
        limit('10', '2026-12-01', '2026-12-31', EUR),
        limit('9000', '2026-12-01', '2026-12-31', CZK, '-3488.6'),
        limit('500', '2026-12-15', '2027-01-14', CZK),
        limit('1', '2026-11-01', '2026-11-30', CZK),
      ],
      autoBudgetType: 'rollover',
      autoBudgetAmount: new Big(9000),
      autoBudgetPeriod: 'monthly',
    });
    const info = budgetLimitInfo(b, '2026-12-01', '2026-12-31', CZK);
    expect(info.exact?.amount.toString()).toBe('9000');
    expect(info.currency?.code).toBe('CZK');
    expect(info.others.map((l) => l.amount.toString())).toEqual(['500']);
    expect(info.spent.toString()).toBe('3488.6');
    expect(info.autoBudget).toBe('rollover');
    expect(autoCarriesOver(info)).toBe(true);
  });

  it('without limits uses the primary currency and the spending in it', () => {
    const info = budgetLimitInfo(budget({ spent: [{ amount: new Big('-120'), currency: CZK }, { amount: new Big('-5'), currency: EUR }] }), '2026-12-01', '2026-12-31', CZK);
    expect(info.exact).toBeNull();
    expect(info.currency?.code).toBe('CZK');
    expect(info.spent.toString()).toBe('120');
  });

  it('without a primary currency falls back to the spending currency', () => {
    const info = budgetLimitInfo(budget({ spent: [{ amount: new Big('0'), currency: CZK }, { amount: new Big('-5'), currency: EUR }] }), '2026-12-01', '2026-12-31', null);
    expect(info.currency?.code).toBe('EUR');
  });
});

describe('parseAmountInput', () => {
  it('classifies typed amounts', () => {
    expect(parseAmountInput(' ', 2).kind).toBe('blank');
    expect(parseAmountInput('abc', 2).kind).toBe('invalid');
    expect(parseAmountInput('-5', 2).kind).toBe('negative');
    expect(parseAmountInput('0,00', 2).kind).toBe('zero');
    expect(parseAmountInput('10019092020', 2).kind).toBe('tooLarge');
    expect(parseAmountInput('12,5', 0)).toEqual({ kind: 'tooManyDecimals', maxDecimals: 0 });
    const valid = parseAmountInput('4500+500', 2);
    expect(valid.kind === 'valid' && valid.amount.toString()).toBe('5000');
    const grouped = parseAmountInput('1 250,50', 2);
    expect(grouped.kind === 'valid' && grouped.amount.toString()).toBe('1250.5');
  });

  it('accepts whole amounts for currencies without decimals', () => {
    expect(parseAmountInput('1500', JPY.decimals).kind).toBe('valid');
  });
});

describe('previousPeriod', () => {
  it('shifts months and other ranges', () => {
    expect(previousPeriod('2026-12-01', '2026-12-31')).toEqual({ start: '2026-11-01', end: '2026-11-30' });
    expect(previousPeriod('2026-12-10', '2026-12-19')).toEqual({ start: '2026-11-30', end: '2026-12-09' });
    expect(previousPeriod('2026-12-10', '2026-12-01')).toBeNull();
  });
});

describe('api values', () => {
  it('parses auto-budget types and periods', () => {
    expect(autoBudgetTypeFromApi('adjusted')).toBe('adjusted');
    expect(autoBudgetTypeFromApi(null)).toBe('none');
    expect(budgetPeriodFromApi('half-year')).toBe('half_year');
    expect(budgetPeriodFromApi('fortnightly')).toBeNull();
  });
});

describe('budget editor', () => {
  it('validates the name and the auto amount', () => {
    const errors = (form: Partial<typeof EMPTY_BUDGET_FORM>, attempted: boolean) =>
      Object.fromEntries([...validateBudgetForm({ ...EMPTY_BUDGET_FORM, ...form }, 2, attempted)].map(([k, v]) => [k, v.kind === 'amount' ? v.input.kind : v.kind === 'local' ? v.key : v.message]));
    expect(errors({}, false)).toEqual({});
    expect(errors({}, true)).toEqual({ NAME: 'budgets_editor_name_required' });
    expect(errors({ name: 'x'.repeat(101) }, false)).toEqual({ NAME: 'budgets_editor_name_too_long' });
    expect(errors({ name: 'A', autoType: 'reset' }, false)).toEqual({});
    expect(errors({ name: 'A', autoType: 'reset' }, true)).toEqual({ AUTO_AMOUNT: 'blank' });
    expect(errors({ name: 'A', autoType: 'reset', autoAmount: '0' }, false)).toEqual({ AUTO_AMOUNT: 'zero' });
    expect(errors({ name: 'A', autoType: 'none', autoAmount: '0' }, true)).toEqual({});
  });

  it('builds drafts with one-line notes', () => {
    const form = { ...EMPTY_BUDGET_FORM, name: ' Jídlo ', notes: 'a\n\n  b ', autoType: 'reset' as const, autoAmount: '9 000', autoCurrencyCode: 'EUR' };
    const d = budgetFormToDraft(form, true, EMPTY_BUDGET_FORM, 2);
    expect(d.name).toBe('Jídlo');
    expect(d.notes).toBe('a b');
    expect(d.autoBudgetAmount?.toString()).toBe('9000');
    expect(d.autoBudgetCurrencyCode).toBe('EUR');
    expect(singleLineNotes('  ')).toBe('');
  });

  it('sends cleared notes as "" only when editing a stored note', () => {
    const original = { ...EMPTY_BUDGET_FORM, name: 'A', notes: 'old' };
    expect(budgetFormToDraft({ ...original, notes: '' }, false, original, 2).notes).toBe('');
    expect(budgetFormToDraft({ ...original, notes: '' }, true, original, 2).notes).toBeNull();
    expect(budgetFormToDraft({ ...original, notes: '', autoType: 'none', autoCurrencyCode: 'EUR' }, false, { ...original, notes: '' }, 2)).toMatchObject({ notes: null, autoBudgetAmount: null, autoBudgetCurrencyCode: null });
  });

  it('prefills the form', () => {
    const form = budgetDraftToForm({ name: 'A', autoBudgetType: 'adjusted', autoBudgetAmount: new Big('9000'), autoBudgetPeriod: 'half_year', autoBudgetCurrencyCode: ' ' }, 2);
    expect(form).toMatchObject({ autoType: 'adjusted', autoAmount: '9000', autoPeriod: 'half_year', autoCurrencyCode: null, active: true });
  });

  it('explains the auto-budget change', () => {
    const none = { ...EMPTY_BUDGET_FORM, name: 'A' };
    const reset = { ...none, autoType: 'reset' as const, autoAmount: '100' };
    expect(autoBudgetHint(true, reset, none, 2)).toBe('NEW');
    expect(autoBudgetHint(true, none, none, 2)).toBeNull();
    expect(autoBudgetHint(false, reset, none, 2)).toBe('ENABLE');
    expect(autoBudgetHint(false, none, reset, 2)).toBe('DISABLE');
    expect(autoBudgetHint(false, { ...reset, autoAmount: '100,00' }, reset, 2)).toBeNull();
    expect(autoBudgetHint(false, { ...reset, autoAmount: '200' }, reset, 2)).toBe('CHANGE');
    expect(sameAmount('x', ' x', 2)).toBe(true);
  });

  it('lists currency options with the primary first', () => {
    expect(budgetCurrencyOptions(CZK, [EUR, CZK], 'USD').map((c) => c.code)).toEqual(['CZK', 'EUR', 'USD']);
  });

  it('maps server errors', () => {
    const { mapped, unmapped } = mapBudgetServerErrors({ name: [' Taken '], auto_budget_type: ['bad'], auto_budget_amount: ['too'], foo: ['x'], notes: [''] });
    expect([...mapped]).toEqual([['NAME', 'Taken'], ['AUTO_AMOUNT', 'bad']]);
    expect(unmapped).toEqual({ foo: ['x'] });
  });

  it('filters the auto amount input', () => {
    expect(acceptAutoAmountInput('1 250,50')).toBe(true);
    expect(acceptAutoAmountInput('12a')).toBe(false);
    expect(acceptAutoAmountInput('1'.repeat(21))).toBe(false);
  });
});
