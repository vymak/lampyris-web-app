import { afterEach, describe, expect, it } from 'vitest';
import { Big } from '@/lib/decimal';
import type { Category, Currency, Money } from '@/domain/models';
import { setLanguageForTests } from '@/i18n/i18n';
import { NBSP } from '@/format/money';
import {
  MAX_CATEGORY_SLICES, assignSliceColors, buildCategoryHistory, categoryBreakdown, categoryToDetail, formatShare, historyHasIncome, historyMonths,
  initialOf, mainAndOthers, monthRange, otherLabelClashes, otherThan, stableColorIndex, sumIn,
} from './categoryModels';

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Koruna' };
const EUR: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
const m = (amount: string, currency: Currency = CZK): Money => ({ amount: new Big(amount), currency });

function category(id: string, name: string, spent: Money[] = [], earned: Money[] = [], extra: Partial<Category> = {}): Category {
  return { id, name, spent, earned, notes: null, groupId: null, groupTitle: null, ...extra };
}

afterEach(() => setLanguageForTests('cs'));

describe('sums', () => {
  it('sums one currency as positive values and groups the others', () => {
    const money = [m('-100'), m('-50.5'), m('-10', EUR), m('-5', EUR), m('0', { ...EUR, code: 'USD' })];
    expect(sumIn(money, CZK).toString()).toBe('150.5');
    const others = otherThan(money, CZK);
    expect(others).toHaveLength(1);
    expect(others[0].currency.code).toBe('EUR');
    expect(others[0].amount.toString()).toBe('15');
  });

  it('takes the primary currency as main, else the first one present', () => {
    expect(mainAndOthers([], CZK).main.currency.code).toBe('CZK');
    const onlyEur = mainAndOthers([m('-20', EUR)], CZK);
    expect(onlyEur.main.currency.code).toBe('EUR');
    expect(onlyEur.main.amount.toString()).toBe('20');
    expect(onlyEur.others).toEqual([]);
    const both = mainAndOthers([m('-20', EUR), m('-300')], CZK);
    expect(both.main.amount.toString()).toBe('300');
    expect(both.others[0].amount.toString()).toBe('20');
  });

  it('builds the detail with blank notes and group as null', () => {
    const d = categoryToDetail(category('1', 'Jídlo', [m('-12')], [], { notes: '  ', groupTitle: '' }), CZK);
    expect(d.spent.amount.toString()).toBe('12');
    expect(d.earned.amount.toString()).toBe('0');
    expect(d.notes).toBeNull();
    expect(d.groupTitle).toBeNull();
  });
});

describe('categoryBreakdown', () => {
  const categories = [
    category('1', 'Potraviny', [m('-6230.50')]),
    category('2', 'Bydlení', [m('-14500')]),
    category('3', 'Restaurace', [m('-2890')]),
    category('4', 'Doprava', [m('-1640')]),
    category('5', 'Zábava', [m('-990')]),
    category('6', 'Zdraví', [m('-450')]),
    category('7', 'Oblečení', [m('-2199')]),
    category('8', 'Dárky', [m('-120')]),
    category('9', 'Mzda', [], [m('48200')]),
    category('10', 'Vzdělávání'),
    category('11', 'Cestování', [m('-30', EUR)]),
  ];

  it('ranks expenses and folds the rest into Ostatní', () => {
    const b = categoryBreakdown(categories, CZK, 'expenses');
    expect(b.rows.map((r) => r.id)).toEqual(['2', '1', '3', '7', '4', '5', '6', '8', '11']);
    expect(b.total.toString()).toBe('29019.5');
    expect(b.slices).toHaveLength(MAX_CATEGORY_SLICES + 1);
    const other = b.slices[MAX_CATEGORY_SLICES];
    expect(other.isOther).toBe(true);
    expect(other.amount.toString()).toBe('570');
    expect(b.rows.find((r) => r.id === '6')!.sliceIndex).toBeNull();
    expect(b.rows[0].sliceIndex).toBe(0);
    // Only foreign currency: ranked (with its other currency), but no slice.
    const travel = b.rows.find((r) => r.id === '11')!;
    expect(travel.amount.toString()).toBe('0');
    expect(travel.otherCurrencies[0].amount.toString()).toBe('30');
    expect(travel.sliceIndex).toBeNull();
    expect(b.inactive.map((r) => r.id).sort()).toEqual(['10', '9']);
    expect(Math.abs(b.rows.reduce((a, r) => a + r.share, 0) - 1)).toBeLessThan(0.01);
  });

  it('shows every category when one more than the limit fits', () => {
    const seven = categories.slice(0, 7);
    const b = categoryBreakdown(seven, CZK, 'expenses');
    expect(b.slices).toHaveLength(7);
    expect(b.slices.some((s) => s.isOther)).toBe(false);
  });

  it('ranks income separately', () => {
    const b = categoryBreakdown(categories, CZK, 'income');
    expect(b.rows.map((r) => r.id)).toEqual(['9']);
    expect(b.rows[0].share).toBe(1);
    expect(b.inactive).toHaveLength(10);
  });

  it('sorts equal amounts and inactive categories by name', () => {
    setLanguageForTests('cs');
    const b = categoryBreakdown([category('a', 'Čaj', [m('-5')]), category('b', 'Cukr', [m('-5')]), category('c', 'Žádná'), category('d', 'Auto')], CZK, 'expenses');
    expect(b.rows.map((r) => r.name)).toEqual(['Cukr', 'Čaj']);
    expect(b.inactive.map((r) => r.name)).toEqual(['Auto', 'Žádná']);
  });
});

describe('history', () => {
  it('lists six months ending with the period month', () => {
    expect(historyMonths('2026-12-31')).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(historyMonths('2026-02-15')).toEqual(['2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02']);
    expect(monthRange('2024-02')).toEqual({ start: '2024-02-01', end: '2024-02-29' });
  });

  it('picks the category out of each month', () => {
    const months = ['2026-11', '2026-12'];
    const h = buildCategoryHistory('1', months, [[category('1', 'X', [m('-10')], [m('5')])], [category('2', 'Y', [m('-7')])]], CZK);
    expect(h.spent.map(String)).toEqual(['10', '0']);
    expect(h.earned.map(String)).toEqual(['5', '0']);
    expect(historyHasIncome(h)).toBe(true);
  });
});

describe('colours and labels', () => {
  it('hashes names like the Android app (FNV-1a, trimmed, lower case)', () => {
    expect(stableColorIndex('Potraviny', 8)).toBe(stableColorIndex('  potraviny ', 8));
    // FNV-1a 32-bit of "a" is 0xe40c292c.
    expect(stableColorIndex('a', 1_000_000)).toBe(0xe40c292c % 1_000_000);
    for (const name of ['Bydlení', 'Žluťoučký kůň', '']) {
      const i = stableColorIndex(name, 8);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(8);
    }
  });

  it('gives distinct slots and the other colour to Ostatní', () => {
    const palette = ['p0', 'p1', 'p2'];
    const colors = assignSliceColors(['a', 'a', 'a', ''], [false, false, false, true], palette, 'other');
    expect(new Set(colors.slice(0, 3)).size).toBe(3);
    expect(colors[3]).toBe('other');
  });

  it('detects a clash with the Ostatní label', () => {
    expect(otherLabelClashes('Ostatní', ['Jídlo', ' ostatní '])).toBe(true);
    expect(otherLabelClashes('Ostatní', ['Jídlo'])).toBe(false);
  });

  it('formats shares', () => {
    setLanguageForTests('cs');
    expect(formatShare(0.23)).toBe(`23${NBSP}%`);
    expect(formatShare(0.001)).toBe(`<${NBSP}1${NBSP}%`);
    expect(formatShare(0)).toBe(`0${NBSP}%`);
  });

  it('takes the initial', () => {
    expect(initialOf(' čaj')).toBe('Č');
    expect(initialOf('  ')).toBe('?');
  });
});
