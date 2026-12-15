/*
 * A small calculator for amount fields: "120+85,50", "3×49,90", "1 000/4" (core/ui/format/AmountExpression.kt).
 * Operators + - − * × / ÷; × and ÷ bind tighter. No parentheses. Only the first number may carry a sign.
 */
import { Big, scaleOf } from '@/lib/decimal';
import type { Currency } from '@/domain/models';
import { formatMoney, formatNumber, parseAmount } from './money';

export const AMOUNT_OPERATORS = '+-−*×/÷';
export const MAX_AMOUNT_EXPRESSION_LENGTH = 40;

const MULTIPLY = new Set(['*', '×']);
const DIVIDE = new Set(['/', '÷']);

/** Characters an amount field accepts while typing. */
export function amountInputFilter(text: string, maxLength = MAX_AMOUNT_EXPRESSION_LENGTH): string {
  return [...text].filter((c) => /[0-9,. ]/.test(c) || AMOUNT_OPERATORS.includes(c)).join('').slice(0, maxLength);
}

/** True when [text] holds an operator after its first character (a calculation, not a signed number). */
export function isAmountExpression(text: string): boolean {
  const s = text.trim();
  return s.length > 1 && [...s.slice(1)].some((c) => AMOUNT_OPERATORS.includes(c));
}

/** "= 205,50 Kč" under a field holding a calculation; null otherwise. */
export function amountExpressionPreview(text: string, amount: Big | null, currency: Currency | null): string | null {
  if (amount === null || !isAmountExpression(text)) return null;
  const value = currency ? formatMoney(amount, currency) : formatNumber(amount, scaleOf(amount));
  return `= ${value}`;
}

/** Evaluates an amount typed by the user; a plain number gives exactly parseAmount. Null when malformed. */
export function evaluateAmount(text: string, maxFractionDigits = 2): Big | null {
  if (!isAmountExpression(text)) return parseAmount(text, maxFractionDigits);
  const s = text.trim();
  const numbers: string[] = [];
  const operators: string[] = [];
  let current = '';
  [...s].forEach((c, i) => {
    if (AMOUNT_OPERATORS.includes(c) && !(i === 0 && (c === '-' || c === '−' || c === '+'))) {
      numbers.push(current);
      current = '';
      operators.push(c);
    } else {
      current += c;
    }
  });
  numbers.push(current);

  const values: Big[] = [];
  for (const token of numbers) {
    if (!token.trim()) return null;
    const v = parseAmount(token, maxFractionDigits);
    if (v === null) return null;
    values.push(v);
  }

  const terms: Big[] = [];
  const termOps: string[] = [];
  let term = values[0];
  for (let i = 0; i < operators.length; i++) {
    const op = operators[i];
    const next = values[i + 1];
    if (MULTIPLY.has(op)) term = term.times(next);
    else if (DIVIDE.has(op)) {
      if (next.eq(0)) return null;
      term = term.div(next);
    } else {
      terms.push(term);
      termOps.push(op);
      term = next;
    }
  }
  terms.push(term);
  let result = terms[0];
  termOps.forEach((op, i) => {
    result = op === '+' ? result.plus(terms[i + 1]) : result.minus(terms[i + 1]);
  });
  const d = Math.min(12, Math.max(0, maxFractionDigits));
  return new Big(result.round(d, Big.roundHalfUp).toFixed(d));
}
