/*
 * Loads the budget planning: every limit of the plannable months with one range, the spending of the past months month
 * by month (the server adds a budget's spending up over the asked range), and the income for the average.
 */
import type { Currency } from '@/domain/models';
import type { Period } from '@/domain/period';
import type { DataSource } from '@/domain/repository';
import { mapLimit } from '@/data/remote/rest';
import type { LocalDate } from '@/lib/dates';
import type { Big } from '@/lib/decimal';
import { averageIncome, pastMonths, plannableMonths, planRows, type PlanRow } from './planLogic';

export interface PlanData {
  primary: Currency;
  past: Period[];
  months: Period[];
  rows: PlanRow[];
  /** null: no income in the past months, or it could not be loaded (the plan works without it). */
  averageIncome: Big | null;
}

/** Budget reads at a time; each is two requests. */
const CONCURRENCY = 2;

export async function loadPlan(source: DataSource, today: LocalDate): Promise<PlanData> {
  const past = pastMonths(today);
  const months = plannableMonths(today);
  const whole = past.slice(0, -1);
  const ranges = [{ start: months[0].start, end: months[months.length - 1].end }, ...past];
  const [primary, budgets, income] = await Promise.all([
    source.firefly.primaryCurrency(),
    mapLimit(ranges, CONCURRENCY, (r) => source.firefly.budgets(r.start, r.end)),
    source.firefly.incomeExpenseHistory(whole[0].start, whole[whole.length - 1].end, '1M').catch(() => []),
  ]);
  const [planned, ...history] = budgets;
  return {
    primary,
    past,
    months,
    rows: planRows(planned, months, past.map((month, i) => ({ month, budgets: history[i] })), primary, today),
    averageIncome: averageIncome(income, whole, primary),
  };
}
