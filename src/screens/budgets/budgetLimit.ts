/*
 * Pure logic of the budget limit dialog (Android: ui/budgets/BudgetLimitViewModel.kt): which limit the sheet edits,
 * in which currency, and how a typed amount is checked before it is sent with management.setBudgetLimit.
 */
import type { AutoBudgetType, Budget, BudgetLimit, BudgetPeriod, Currency } from '@/domain/models';
import { type Period, period as makePeriod, shiftPeriod } from '@/domain/period';
import { evaluateAmount } from '@/format/amountExpression';
import type { LocalDate } from '@/lib/dates';
import { Big, ZERO, scaleOf } from '@/lib/decimal';

/** Largest amount Firefly III accepts (IsValidPositiveAmount: below 10019092020). */
export const MAX_BUDGET_AMOUNT = new Big('10019092020');

export const AUTO_BUDGET_TYPES: AutoBudgetType[] = ['none', 'reset', 'rollover', 'adjusted'];
export const BUDGET_PERIODS: BudgetPeriod[] = ['daily', 'weekly', 'monthly', 'quarterly', 'half_year', 'yearly'];

export function autoBudgetTypeFromApi(value: string | null | undefined): AutoBudgetType {
  return (AUTO_BUDGET_TYPES as string[]).includes(value ?? '') ? (value as AutoBudgetType) : 'none';
}

export function budgetPeriodFromApi(value: string | null | undefined): BudgetPeriod | null {
  if (value === 'half-year') return 'half_year';
  return (BUDGET_PERIODS as string[]).includes(value ?? '') ? (value as BudgetPeriod) : null;
}

/** Text key of an auto-budget period ("Měsíčně"). */
export function budgetPeriodLabelKey(period: BudgetPeriod): string {
  const keys: Record<BudgetPeriod, string> = {
    daily: 'common_freq_daily',
    weekly: 'common_freq_weekly',
    monthly: 'common_freq_monthly',
    quarterly: 'common_freq_quarterly',
    half_year: 'common_freq_half_year',
    yearly: 'common_freq_yearly',
  };
  return keys[period];
}

/** Text key of an auto-budget type. */
export function autoBudgetTypeLabelKey(type: AutoBudgetType): string {
  return `budgets_auto_${type}`;
}

/**
 * What the limit sheet shows and edits for one budget in exactly start..end.
 * - exact: the limit with exactly these dates (updated or removed), preferring the primary currency; null = new one.
 * - others: limits in [currency] that overlap the period with OTHER dates; Firefly III adds them up with a new limit.
 * - currency: the exact limit's, else an overlapping limit's (primary preferred), else the primary currency, else the
 *   currency of the spending; null = unknown (the server then uses the primary).
 * - spent: spent in the period in [currency], positive.
 */
export interface BudgetLimitInfo {
  exact: BudgetLimit | null;
  others: BudgetLimit[];
  currency: Currency | null;
  spent: Big;
  autoBudget: AutoBudgetType;
  autoAmount: Big | null;
  autoPeriod: BudgetPeriod | null;
}

export const hasAutoBudget = (i: BudgetLimitInfo) => i.autoBudget !== 'none';
/** Rollover and adjusted auto-budgets compute the next period from this one, so a manual change carries over. */
export const autoCarriesOver = (i: BudgetLimitInfo) => i.autoBudget === 'rollover' || i.autoBudget === 'adjusted';

export function budgetLimitInfo(budget: Budget, start: LocalDate, end: LocalDate, primary: Currency | null): BudgetLimitInfo {
  const overlapping = budget.limits.filter((l) => !(l.end < start) && !(l.start > end));
  const exactAll = overlapping.filter((l) => l.start === start && l.end === end);
  const exact = exactAll.find((l) => l.currency.code === primary?.code) ?? exactAll[0] ?? null;
  const currency =
    exact?.currency ??
    overlapping.find((l) => l.currency.code === primary?.code)?.currency ??
    overlapping[0]?.currency ??
    primary ??
    budget.spent.find((m) => !m.amount.eq(0))?.currency ??
    null;
  const others = overlapping.filter((l) => l !== exact && (l.start !== start || l.end !== end) && l.currency.code === currency?.code);
  const spent =
    exact?.spent?.abs() ??
    budget.spent.filter((m) => currency === null || m.currency.code === currency.code).reduce((acc, m) => acc.plus(m.amount.abs()), ZERO);
  return {
    exact,
    others,
    currency,
    spent,
    autoBudget: autoBudgetTypeFromApi(budget.autoBudgetType),
    autoAmount: budget.autoBudgetAmount,
    autoPeriod: budgetPeriodFromApi(budget.autoBudgetPeriod),
  };
}

/** Result of checking a typed amount (of a limit or an auto-budget). */
export type AmountInput =
  | { kind: 'blank' }
  | { kind: 'invalid' }
  | { kind: 'negative' }
  | { kind: 'zero' }
  | { kind: 'tooLarge' }
  | { kind: 'tooManyDecimals'; maxDecimals: number }
  | { kind: 'valid'; amount: Big };

/** Checks [text] as a positive amount with at most [decimals] decimals; calculations ("120+85") are evaluated. */
export function parseAmountInput(text: string, decimals: number): AmountInput {
  if (!text.trim()) return { kind: 'blank' };
  const maxDecimals = Math.min(12, Math.max(0, decimals));
  const amount = evaluateAmount(text, maxDecimals);
  if (amount === null) return { kind: 'invalid' };
  if (amount.lt(0)) return { kind: 'negative' };
  if (amount.eq(0)) return { kind: 'zero' };
  if (scaleOf(amount) > maxDecimals) return { kind: 'tooManyDecimals', maxDecimals };
  if (amount.gte(MAX_BUDGET_AMOUNT)) return { kind: 'tooLarge' };
  return { kind: 'valid', amount };
}

/** The period just before start..end with the same shape (the previous month for a month); null if invalid. */
export function previousPeriod(start: LocalDate, end: LocalDate): Period | null {
  return end < start ? null : shiftPeriod(makePeriod(start, end), -1);
}
