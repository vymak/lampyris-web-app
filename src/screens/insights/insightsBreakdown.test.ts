import { beforeAll, describe, expect, it } from 'vitest';
import type { Currency, NamedAmount } from '@/domain/models';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import {
  MAX_INSIGHT_SLICES, assignSliceColors, breakdownIsEmpty, formatShare, insightsBreakdown, opensAccount, otherSliceLabel, percentageShares,
  shareFractions, stableColorIndex,
} from './insightsBreakdown';

const czk: Currency = { id: '31', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Koruna' };
const eur: Currency = { id: '1', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
const item = (id: string | null, name: string, amount: string, currency: Currency = czk): NamedAmount => ({ id, name, amount: new Big(amount), currency });
const eq = (a: Big | null | undefined, b: string) => expect(a?.toString(), `expected ${b}`).toBe(new Big(b).toString());

beforeAll(() => setLanguageForTests('cs'));

describe('currency', () => {
  it('keeps only the primary currency and names the others', () => {
    const b = insightsBreakdown('MERCHANTS', [item('1', 'Albert', '500'), item('2', 'Hotel', '900', eur), item('1', 'Albert', '20', eur)], czk);
    expect(b.currency?.code).toBe('CZK');
    expect(b.rows.map((r) => r.id)).toEqual(['1']);
    eq(b.total, '500');
    expect(b.omittedCurrencies).toEqual(['EUR']);
  });

  it('without primary rows uses the currency of the largest row', () => {
    const b = insightsBreakdown('INCOME', [item('1', 'Mzda', '100', eur), item('2', 'Dárek', '50')], { ...czk, code: 'USD', id: '9' });
    expect(b.currency?.code).toBe('EUR');
    expect(b.omittedCurrencies).toEqual(['CZK']);
  });

  it('empty input is empty with the primary currency', () => {
    const b = insightsBreakdown('MERCHANTS', [], czk);
    expect(breakdownIsEmpty(b)).toBe(true);
    expect(b.currency).toBe(czk);
    expect(b.slices).toEqual([]);
  });
});

describe('ranking', () => {
  it('ranks largest first, ties by Czech name, and drops zero rows', () => {
    const b = insightsBreakdown('MERCHANTS', [item('1', 'Čedok', '100'), item('2', 'Cyklo', '100'), item('3', 'Albert', '300'), item('4', 'Nic', '0')], czk);
    expect(b.rows.map((r) => r.name)).toEqual(['Albert', 'Cyklo', 'Čedok']);
    eq(b.total, '500');
  });

  it('merges duplicate ids and takes absolute values', () => {
    const b = insightsBreakdown('MERCHANTS', [item('1', 'Albert', '100'), item('1', 'Albert', '-50'), item('2', 'Lidl', '120')], czk);
    expect(b.rows.map((r) => r.id)).toEqual(['1', '2']);
    eq(b.rows[0].amount, '150');
  });

  it('shares are parts of the total', () => {
    const b = insightsBreakdown('MERCHANTS', [item('1', 'A', '750'), item('2', 'B', '250')], czk);
    expect(b.rows[0].share).toBeCloseTo(0.75, 4);
    expect(b.rows[1].share).toBeCloseTo(0.25, 4);
  });

  it('seven rows are all slices, eight fold the rest into other', () => {
    const seven = Array.from({ length: 7 }, (_, i) => item(String(i + 1), `M${i + 1}`, String(100 - (i + 1))));
    const all = insightsBreakdown('MERCHANTS', seven, czk);
    expect(all.slices).toHaveLength(7);
    expect(all.slices.some((s) => s.isOther)).toBe(false);
    expect(all.rows.map((r) => r.sliceIndex)).toEqual([0, 1, 2, 3, 4, 5, 6]);

    const folded = insightsBreakdown('MERCHANTS', [...seven, item('8', 'M8', '10'), item('9', 'M9', '5')], czk);
    expect(folded.slices).toHaveLength(MAX_INSIGHT_SLICES + 1);
    expect(folded.slices[folded.slices.length - 1].isOther).toBe(true);
    eq(folded.slices[folded.slices.length - 1].amount, '108');
    expect(folded.rows.map((r) => r.sliceIndex)).toEqual([0, 1, 2, 3, 4, 5, null, null, null]);
    expect(folded.rows).toHaveLength(9);
  });

  it('the cash account is marked and does not open an account', () => {
    const b = insightsBreakdown('MERCHANTS', [item('5', 'Cash account', '200'), item(null, 'Neznámý', '10')], czk);
    expect(b.rows[0].kind).toBe('CASH');
    expect(b.slices[0].kind).toBe('CASH');
    expect(opensAccount(b.rows[0], 'MERCHANTS')).toBe(false);
    expect(opensAccount({ ...b.rows[0], kind: 'NORMAL' }, 'MERCHANTS')).toBe(true);
    expect(opensAccount(b.rows[1], 'MERCHANTS')).toBe(false);
  });
});

describe('tags', () => {
  it('split off the untagged row, have no donut and bars relative to the largest', () => {
    const b = insightsBreakdown(
      'TAGS',
      [item('4', 'auto', '1200'), item(null, 'Bez štítku', '2400'), item('3', 'dovolená', '300'), item(null, 'Bez štítku', '10', eur)],
      czk,
    );
    expect(b.rows.map((r) => r.id)).toEqual(['4', '3']);
    expect(b.slices).toEqual([]);
    expect(b.untagged?.kind).toBe('UNTAGGED');
    eq(b.untagged?.amount, '2400');
    expect(b.untagged?.share).toBe(1);
    expect(b.rows[0].share).toBeCloseTo(0.5, 4);
    expect(b.rows[1].share).toBeCloseTo(0.125, 4);
    expect(b.omittedCurrencies).toEqual(['EUR']);
    expect(b.rows.some((r) => opensAccount(r, 'TAGS'))).toBe(false);
    expect(breakdownIsEmpty(b)).toBe(false);
  });

  it('only untagged expenses are not empty', () => {
    const b = insightsBreakdown('TAGS', [item(null, 'Bez štítku', '99')], czk);
    expect(b.rows).toEqual([]);
    expect(breakdownIsEmpty(b)).toBe(false);
  });

  it('the cash name is not special for tags', () => {
    expect(insightsBreakdown('TAGS', [item('7', 'Cash account', '10')], czk).rows[0].kind).toBe('NORMAL');
  });
});

describe('chart helpers', () => {
  it('whole percentages add up to 100 with the largest remainder', () => {
    expect(percentageShares([1, 1, 1])).toEqual([34, 33, 33]);
    expect(percentageShares([0, -1, NaN])).toEqual([0, 0, 0]);
    expect(percentageShares([80, 70, 60, 50, 40, 30, 20, 10]).reduce((a, b) => a + b, 0)).toBe(100);
  });

  it('tiny shares read "< 1 %"', () => {
    const shares = shareFractions([1000, 1]);
    expect(shares[0]).toBe(1);
    expect(shares[1]).toBe(0.001);
    const plain = (s: string) => s.replace(/ /g, ' ');
    expect(plain(formatShare(shares[1]))).toBe('< 1 %');
    expect(plain(formatShare(0.23))).toBe('23 %');
  });

  it('stable colour slots follow FNV-1a and never repeat while free slots remain', () => {
    expect(stableColorIndex('Potraviny', 8)).toBe(stableColorIndex('  potraviny ', 8));
    const colors = assignSliceColors(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], Array(8).fill(false), ['1', '2', '3', '4', '5', '6', '7', '8'], 'x');
    expect(new Set(colors).size).toBe(8);
    expect(assignSliceColors(['a', ''], [false, true], ['1'], 'x')[1]).toBe('x');
  });

  it('the other label avoids a clash with a real name', () => {
    expect(otherSliceLabel(['Jídlo'])).toBe('Ostatní');
    expect(otherSliceLabel([' ostatní '])).toBe('Ostatní dohromady');
  });
});
