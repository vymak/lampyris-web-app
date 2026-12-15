/*
 * Number and money formatting in the style of the UI language, by hand (not Intl) so the output is identical to the
 * Android app (core/ui/format/Formatters.kt). ASCII hyphen-minus for negative numbers.
 *
 * Czech: digit groups separated by a no-break space, decimal comma, currency symbol after the number separated by a
 * no-break space ("1 234,56 Kč", "45 %").
 * English: comma between groups, decimal point; a one-character currency symbol before the number ("$1,234.56",
 * "-€12.50"), any other symbol or code after it ("1,234.56 Kč"); "45%".
 */
import { Big, scaleOf } from '@/lib/decimal';
import { language } from '@/i18n/i18n';
import type { Currency, Money } from '@/domain/models';

/** No-break space between digit groups and between a number and its unit. */
export const NBSP = ' ';

const MAX_DECIMALS = 8;

interface NumberStyle {
  group: string;
  decimal: string;
  percentSpace: string;
}

const CZECH_STYLE: NumberStyle = { group: NBSP, decimal: ',', percentSpace: NBSP };
const ENGLISH_STYLE: NumberStyle = { group: ',', decimal: '.', percentSpace: '' };

const numberStyle = (): NumberStyle => (language() === 'cs' ? CZECH_STYLE : ENGLISH_STYLE);

/** The decimal separator of the UI language. */
export const decimalSeparator = (): string => numberStyle().decimal;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function symbolFirst(symbol: string): boolean {
  return language() === 'en' && [...symbol].length === 1 && !/\p{L}/u.test(symbol);
}

function withSymbol(number: string, symbol: string): string {
  return symbolFirst(symbol) ? symbol + number : number + NBSP + symbol;
}

/** Symbol shown for a currency: its own symbol, or the ISO code when the symbol is blank. */
export function currencySymbol(currency: Currency): string {
  return currency.symbol.trim() || currency.code;
}

function groupThousands(digits: string, separator: string): string {
  if (digits.length <= 3) return digits;
  const head = digits.length % 3;
  const groups: string[] = [];
  if (head > 0) groups.push(digits.slice(0, head));
  for (let i = head; i < digits.length; i += 3) groups.push(digits.slice(i, i + 3));
  return groups.join(separator);
}

/**
 * Formats a number with [decimals] places (half-up), the UI language's decimal separator and, with [grouping], its
 * group separator: 1234.5 with 2 decimals -> "1 234,50" / "1,234.50".
 */
export function formatNumber(value: Big, decimals: number, grouping = true): string {
  const d = clamp(decimals, 0, MAX_DECIMALS);
  const scaled = value.round(d, Big.roundHalfUp);
  const plain = scaled.abs().toFixed(d);
  const [integerPart, fractionPart = ''] = plain.split('.');
  const sign = scaled.lt(0) ? '-' : '';
  const style = numberStyle();
  const integerText = grouping ? groupThousands(integerPart, style.group) : integerPart;
  return fractionPart ? `${sign}${integerText}${style.decimal}${fractionPart}` : sign + integerText;
}

/**
 * Formats a money amount: "1 234,56 Kč", "-1 234,56 Kč", "+1 234,56 Kč" in Czech, "$1,234.56", "1,234.56 Kč" in
 * English. Rounds half-up to the currency's decimals; a plus sign only with [showPlusSign] for a positive amount.
 */
export function formatMoney(amount: Big, currency: Currency, showPlusSign = false): string {
  const decimals = clamp(currency.decimals, 0, MAX_DECIMALS);
  const rounded = amount.round(decimals, Big.roundHalfUp);
  const sign = rounded.lt(0) ? '-' : showPlusSign && rounded.gt(0) ? '+' : '';
  return sign + withSymbol(formatNumber(rounded.abs(), decimals), currencySymbol(currency));
}

export function formatMoneyOf(money: Money, showPlusSign = false): string {
  return formatMoney(money.amount, money.currency, showPlusSign);
}

/** Joins amounts in several currencies: "1 234,00 Kč · 50,00 €". */
export function formatMoneyList(items: Money[], separator = ' · ', showPlusSign = false): string {
  return items.map((m) => formatMoneyOf(m, showPlusSign)).join(separator);
}

/** Masked amount for Hide amounts: "••• Kč", "$•••". */
export function formatMaskedMoney(currency: Currency | null | undefined): string {
  return currency ? withSymbol('•••', currencySymbol(currency)) : '•••';
}

const COMPACT_DIVISORS = [1, 1_000, 1_000_000, 1_000_000_000].map((n) => new Big(n));
const COMPACT_SUFFIXES_CS = ['', 'tis.', 'mil.', 'mld.'];
const COMPACT_SUFFIXES_EN = ['', 'k', 'M', 'B'];

function compactRound(value: Big): Big {
  const decimals = value.abs().gte(100) ? 0 : 1;
  return new Big(value.round(decimals, Big.roundHalfUp).toString()); // toString drops trailing zeros
}

/**
 * Short form for chart axes: "850", "12,5 tis.", "1,2 mil." in Czech, "12.5k", "1.2M" in English, with the symbol
 * when [currency] is given. At most one decimal, none from 100 up.
 */
export function formatMoneyCompact(value: Big | number, currency?: Currency | null): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '–';
    value = new Big(value);
  }
  const abs = value.abs();
  let unit = 0;
  while (unit < COMPACT_DIVISORS.length - 1 && abs.gte(COMPACT_DIVISORS[unit + 1])) unit++;
  let scaled = compactRound(value.div(COMPACT_DIVISORS[unit]));
  if (scaled.abs().gte(1000) && unit < COMPACT_DIVISORS.length - 1) {
    unit++;
    scaled = compactRound(value.div(COMPACT_DIVISORS[unit]));
  }
  const czech = language() === 'cs';
  const number = formatNumber(scaled.abs(), scaleOf(scaled));
  const suffix = (czech ? COMPACT_SUFFIXES_CS : COMPACT_SUFFIXES_EN)[unit];
  const withUnit = !suffix ? number : czech ? `${number}${NBSP}${suffix}` : number + suffix;
  const sign = scaled.lt(0) ? '-' : '';
  return sign + (currency ? withSymbol(withUnit, currencySymbol(currency)) : withUnit);
}

/** Amount for an editable field: no grouping, the language's separator; whole numbers without decimals ("450"). */
export function formatAmountPlain(amount: Big, decimals = 2): string {
  const d = clamp(decimals, 0, MAX_DECIMALS);
  const scaled = amount.round(d, Big.roundHalfUp);
  if (scaled.eq(scaled.round(0))) return scaled.toFixed(0);
  return scaled.toFixed(d).replace('.', numberStyle().decimal);
}

/**
 * Parses an amount typed by the user. Accepts "1 234,5", "1234.50", "1.234,50", "1,234.50", "-12", "+7", ",5" and a
 * trailing separator while typing ("12,"). The last ',' or '.' is the decimal separator when followed by at most
 * [maxFractionDigits] digits (2..12); every other separator must separate groups of exactly three digits. Returns
 * null for empty or malformed input.
 */
export function parseAmount(text: string, maxFractionDigits = 2): Big | null {
  const fractionLimit = clamp(maxFractionDigits, 2, 12);
  let s = text.replace(/[\s   ']/g, '');
  if (!s) return null;
  let negative = false;
  if (s[0] === '-' || s[0] === '−') {
    negative = true;
    s = s.slice(1);
  } else if (s[0] === '+') {
    s = s.slice(1);
  }
  if (!s || /[^0-9,.]/.test(s)) return null;

  const lastSeparator = Math.max(s.lastIndexOf(','), s.lastIndexOf('.'));
  let integerRaw = s;
  let fraction = '';
  if (lastSeparator >= 0 && s.length - lastSeparator - 1 <= fractionLimit) {
    integerRaw = s.slice(0, lastSeparator);
    fraction = s.slice(lastSeparator + 1);
  }
  if (integerRaw.includes(',') && integerRaw.includes('.')) return null;
  const groups = integerRaw.split(/[,.]/);
  if (groups.length > 1) {
    const first = groups[0];
    if (first.length < 1 || first.length > 3 || first.startsWith('0')) return null;
    if (groups.slice(1).some((g) => g.length !== 3)) return null;
  }
  const integerDigits = groups.join('');
  if (!integerDigits && !fraction) return null;
  const result = new Big(`${integerDigits || '0'}${fraction ? '.' + fraction : ''}`);
  return negative ? result.neg() : result;
}

/** Ordinal: "2." in Czech, "2nd" in English. */
export function formatOrdinal(n: number): string {
  if (language() === 'cs') return `${n}.`;
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th';
  return `${n}${suffix}`;
}

/** "45 %", "12,5 %" in Czech, "45%" in English. */
export function formatPercent(value: number, decimals = 0): string {
  if (!Number.isFinite(value)) return '–';
  return formatNumber(new Big(value), decimals) + numberStyle().percentSpace + '%';
}
