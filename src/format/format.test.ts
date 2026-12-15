import { afterEach, describe, expect, it } from 'vitest';
import { Big } from '@/lib/decimal';
import { setLanguageForTests } from '@/i18n/i18n';
import { formatAmountPlain, formatMoney, formatMoneyCompact, formatPercent, parseAmount, NBSP } from './money';
import { evaluateAmount, amountExpressionPreview } from './amountExpression';
import { formatDate, formatDayHeader, formatPeriod, formatDateLong } from './date';
import type { Currency } from '@/domain/models';

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Czech koruna' };
const EUR: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
const S = NBSP;

afterEach(() => setLanguageForTests('cs'));

describe('money (cs)', () => {
  it('formats like the Android app', () => {
    setLanguageForTests('cs');
    expect(formatMoney(new Big('116397.5'), CZK)).toBe(`116${S}397,50${S}Kč`);
    expect(formatMoney(new Big('-1546'), CZK)).toBe(`-1${S}546,00${S}Kč`);
    expect(formatMoney(new Big('2697.1'), CZK, true)).toBe(`+2${S}697,10${S}Kč`);
    expect(formatMoney(new Big('0.004'), CZK, true)).toBe(`0,00${S}Kč`);
    expect(formatMoney(new Big('99.25'), EUR)).toBe(`99,25${S}€`);
    expect(formatPercent(45)).toBe(`45${S}%`);
  });

  it('compacts chart values', () => {
    setLanguageForTests('cs');
    expect(formatMoneyCompact(850)).toBe('850');
    expect(formatMoneyCompact(12500)).toBe(`12,5${S}tis.`);
    expect(formatMoneyCompact(125000)).toBe(`125${S}tis.`);
    expect(formatMoneyCompact(999950)).toBe(`1${S}mil.`);
  });
});

describe('money (en)', () => {
  it('puts one-character symbols first', () => {
    setLanguageForTests('en');
    expect(formatMoney(new Big('1234.56'), EUR)).toBe('€1,234.56');
    expect(formatMoney(new Big('-12.5'), EUR)).toBe('-€12.50');
    expect(formatMoney(new Big('1234.56'), CZK)).toBe(`1,234.56${S}Kč`);
    expect(formatMoneyCompact(12500)).toBe('12.5k');
    expect(formatPercent(45)).toBe('45%');
  });
});

describe('parseAmount', () => {
  it('accepts both separators and grouping', () => {
    expect(parseAmount('1 234,5')?.toString()).toBe('1234.5');
    expect(parseAmount('1.234,50')?.toString()).toBe('1234.5');
    expect(parseAmount('1,234.50')?.toString()).toBe('1234.5');
    expect(parseAmount(',5')?.toString()).toBe('0.5');
    expect(parseAmount('12,')?.toString()).toBe('12');
    expect(parseAmount('-12')?.toString()).toBe('-12');
  });
  it('rejects malformed input', () => {
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('12.3.4')).toBeNull();
    expect(parseAmount('0,125')).toBeNull();
    expect(parseAmount('abc')).toBeNull();
    expect(parseAmount('--1')).toBeNull();
  });
  it('formats plain amounts for fields', () => {
    setLanguageForTests('cs');
    expect(formatAmountPlain(new Big('450'))).toBe('450');
    expect(formatAmountPlain(new Big('12.5'))).toBe('12,50');
  });
});

describe('evaluateAmount', () => {
  it('calculates with precedence', () => {
    expect(evaluateAmount('120+85,50')?.toString()).toBe('205.5');
    expect(evaluateAmount('3×49,90')?.toString()).toBe('149.7');
    expect(evaluateAmount('1 000/4')?.toString()).toBe('250');
    expect(evaluateAmount('10+2*3')?.toString()).toBe('16');
    expect(evaluateAmount('-12+5')?.toString()).toBe('-7');
  });
  it('rejects broken calculations', () => {
    expect(evaluateAmount('10+')).toBeNull();
    expect(evaluateAmount('10*-2')).toBeNull();
    expect(evaluateAmount('5/0')).toBeNull();
  });
  it('previews the result', () => {
    setLanguageForTests('cs');
    expect(amountExpressionPreview('120+85,50', evaluateAmount('120+85,50'), CZK)).toBe(`= 205,50${S}Kč`);
    expect(amountExpressionPreview('120', evaluateAmount('120'), CZK)).toBeNull();
  });
});

describe('dates', () => {
  it('formats Czech dates', () => {
    setLanguageForTests('cs');
    expect(formatDate('2026-12-10')).toBe(`10.${S}12.${S}2026`);
    expect(formatDateLong('2026-12-09')).toBe(`9.${S}prosince 2026`);
    expect(formatDayHeader('2026-12-15', '2026-12-15')).toBe('Dnes');
    expect(formatDayHeader('2026-12-14', '2026-12-15')).toBe('Včera');
    expect(formatDayHeader('2026-12-09', '2026-12-15')).toBe(`Středa 9.${S}prosince`);
    expect(formatPeriod('2026-12-01', '2026-12-31')).toBe(`1.–31.${S}12.${S}2026`);
  });
  it('formats English dates', () => {
    setLanguageForTests('en');
    expect(formatDate('2026-12-10')).toBe(`Dec${S}10, 2026`);
    expect(formatDayHeader('2026-12-09', '2026-12-15')).toBe(`Wednesday, December${S}9`);
    expect(formatPeriod('2026-12-01', '2026-12-31')).toBe(`Dec${S}1–31, 2026`);
  });
});
