/*
 * Exact decimal amounts. Money is never a JS number: every amount is a Big (big.js), parsed from the API's strings
 * and formatted only through src/format/money.ts. Convert to number only for chart geometry (toChartNumber).
 */
import Big from 'big.js';

// Enough precision for divisions (averages, shares); amounts themselves keep their own scale.
Big.DP = 20;
Big.RM = Big.roundHalfUp;

export { Big };
export type Decimal = Big;

export const ZERO: Big = new Big(0);
export const ONE: Big = new Big(1);

/** Parses an API amount ("12.50", "-3", 12.5, null). Returns null for missing or malformed values. */
export function decimalOrNull(value: unknown): Big | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? new Big(value) : null;
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (s === '') return null;
  try {
    return new Big(s);
  } catch {
    return null;
  }
}

/** [decimalOrNull] with zero for missing values. */
export function decimal(value: unknown): Big {
  return decimalOrNull(value) ?? ZERO;
}

export function sum(values: Iterable<Big>): Big {
  let total = ZERO;
  for (const v of values) total = total.plus(v);
  return total;
}

export function signum(value: Big): -1 | 0 | 1 {
  return value.eq(0) ? 0 : value.lt(0) ? -1 : 1;
}

export function maxOf(a: Big, b: Big): Big {
  return a.gte(b) ? a : b;
}

export function minOf(a: Big, b: Big): Big {
  return a.lte(b) ? a : b;
}

/** For chart geometry only. */
export function toChartNumber(value: Big): number {
  return Number(value.toString());
}

/** Number of digits after the decimal point as written ("12.50" -> 2, "3" -> 0). */
export function scaleOf(value: Big): number {
  return Math.max(0, value.c.length - value.e - 1);
}
