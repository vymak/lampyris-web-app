/*
 * Pure logic of the budget limit sheet (Android: ui/budgets/BudgetLimitViewModel.kt): which limit the sheet edits, in
 * which currency, and how the typed amount is checked before it is sent with ManagementRepository.setBudgetLimit.
 */
import type { AutoBudgetType, Budget, BudgetLimit, BudgetPeriod, Currency } from '@/domain/models';
import { type Period, period as makePeriod, shiftPeriod } from '@/domain/period';
import { evaluateAmount } from '@/format/amountExpression';
import type { LocalDate } from '@/lib/dates';
import { Big, ZERO, scaleOf } from '@/lib/decimal';

/** Largest amount Firefly III accepts (IsValidPositiveAmount: below 10019092020). */
export const MAX_BUDGET_AMOUNT = new Big('10019092020');

/**
 * What the limit sheet shows and edits for one budget in exactly start..end.
 *
 * exact: the limit with exactly these dates (the one the sheet updates or removes), preferring the primary currency;
 * null = the sheet creates a new one. others: limits in [currency] that overlap the period with OTHER dates (Firefly
 * III adds them up with a new limit, so the sheet warns). currency: the exact limit's, else an overlapping limit's
 * (primary preferred), else the primary currency, else the currency of the spending. spent: in [currency], positive.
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

export const hasAutoBudget = (info: BudgetLimitInfo) => info.autoBudget !== 'none';
/** Rollover and adjusted auto-budgets compute the next period from this one, so a manual change carries over. */
export const autoCarriesOver = (info: BudgetLimitInfo) => info.autoBudget === 'rollover' || info.autoBudget === 'adjusted';

export function autoBudgetTypeFromApi(value: string | null | undefined): AutoBudgetType {
  return value === 'reset' || value === 'rollover' || value === 'adjusted' || value === 'none' ? value : 'none';
}

export function budgetPeriodFromApi(value: string | null | undefined): BudgetPeriod | null {
  if (value === 'half-year') return 'half_year';
  return value === 'daily' || value === 'weekly' || value === 'monthly' || value === 'quarterly' || value === 'half_year' || value === 'yearly' ? value : null;
}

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

/** Checks [text] as a positive amount with at most [decimals] decimals (Czech or international separators). */
export function parseAmountInput(text: string, decimals: number): AmountInput {
  if (!text.trim()) return { kind: 'blank' };
  const maxDecimals = Math.min(12, Math.max(0, decimals));
  const amount = evaluateAmount(text, maxDecimals);
  if (amount === null) return { kind: 'invalid' };
  if (amount.lt(0)) return { kind: 'negative' };
  if (amount.eq(0)) return { kind: 'zero' };
  if (scaleOf(new Big(amount.toString())) > maxDecimals) return { kind: 'tooManyDecimals', maxDecimals };
  if (amount.gte(MAX_BUDGET_AMOUNT)) return { kind: 'tooLarge' };
  return { kind: 'valid', amount };
}

/** The period just before start..end with the same shape (the previous month for a month); null if invalid. */
export function previousPeriod(start: LocalDate, end: LocalDate): Period | null {
  if (end < start) return null;
  return shiftPeriod(makePeriod(start, end), -1);
}
