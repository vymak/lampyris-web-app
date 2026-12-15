/*
 * "Tempo výdajů": this month's cumulative spending day by day against the previous month's (Android:
 * ui/spending/SpendingPaceModels.kt). Pure.
 */
import type { Currency, TransactionGroup } from '@/domain/models';
import { parts, type LocalDate } from '@/lib/dates';
import { ZERO, type Big } from '@/lib/decimal';
import { addMonthsTo, dailyExpenses, dailyOn, dayOfMonth, monthLength, monthOfDate, type DailyExpenses, type YearMonth } from './spendingDays';

/**
 * The pace of [month] up to [today]. [current] has one cumulative value per day of [month], null after [today];
 * [previous] the previous month's cumulative spending on the same day of the month (a day the shorter previous month
 * does not have keeps its last value). [spentToDate] and [previousToDate] are the values on [today]'s day.
 */
export interface SpendingPace {
  month: YearMonth;
  today: LocalDate;
  currency: Currency | null;
  current: (Big | null)[];
  previous: Big[];
  spentToDate: Big;
  previousToDate: Big;
  previousTotal: Big;
  omittedCurrencies: string[];
}

/** Positive: more spent than by the same day of the previous month. */
export const paceDelta = (pace: SpendingPace): Big => pace.spentToDate.minus(pace.previousToDate);

export const paceIsEmpty = (pace: SpendingPace): boolean => pace.spentToDate.eq(0) && pace.previousTotal.eq(0);

/**
 * The card's data: the pace with and without subscription payments (the chip switches between them without a new
 * request). hasSubscriptionPayments false: no withdrawal is linked to a subscription, the chip is not offered.
 * complete false: there were more withdrawals than one load reads.
 */
export interface SpendingPaceData {
  all: SpendingPace;
  withoutSubscriptions: SpendingPace;
  hasSubscriptionPayments: boolean;
  complete: boolean;
}

/** The pace of [today]'s month against the previous one from the withdrawals of both months. */
export function spendingPaceData(groups: TransactionGroup[], today: LocalDate, primary: Currency | null, complete: boolean): SpendingPaceData {
  const hasSubscriptionPayments = groups.some((g) => g.splits.some((s) => !!s.subscriptionId?.trim()));
  return {
    all: spendingPace(dailyExpenses(groups, primary, false), today),
    withoutSubscriptions: spendingPace(dailyExpenses(groups, primary, true), today),
    hasSubscriptionPayments,
    complete,
  };
}

function cumulative(daily: DailyExpenses, month: YearMonth, days: number): Big[] {
  let sum = ZERO;
  const out: Big[] = [];
  for (let day = 1; day <= days; day++) {
    sum = sum.plus(dailyOn(daily, dayOfMonth(month, day)));
    out.push(sum);
  }
  return out;
}

/** Cumulative series of [today]'s month and the month before from [daily] (which covers both). */
export function spendingPace(daily: DailyExpenses, today: LocalDate): SpendingPace {
  const month = monthOfDate(today);
  const previousMonth = addMonthsTo(month, -1);
  const days = monthLength(month);
  const todayDay = parts(today).day;

  const previousCumulative = cumulative(daily, previousMonth, monthLength(previousMonth));
  const previous = Array.from({ length: days }, (_, i) => previousCumulative[Math.min(i + 1, previousCumulative.length) - 1]);

  const currentCumulative = cumulative(daily, month, days);
  const current = Array.from({ length: days }, (_, i) => (i + 1 > todayDay ? null : currentCumulative[i]));

  return {
    month,
    today,
    currency: daily.currency,
    current,
    previous,
    spentToDate: currentCumulative[todayDay - 1],
    previousToDate: previous[todayDay - 1],
    previousTotal: previousCumulative[previousCumulative.length - 1],
    omittedCurrencies: daily.omittedCurrencies,
  };
}
