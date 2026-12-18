/*
 * Pure logic of the subscription detail (web only: on Android the expandable row holds everything). The detail loads
 * a wide window around today for its payments and shows the status of the current month, like the list does for its
 * default period.
 */
import type { PaidDate, Subscription } from '@/domain/models';
import { type Period, period, periodContains, thisMonth } from '@/domain/period';
import { type LocalDate, addMonths, firstOfMonth, lastOfMonth } from '@/lib/dates';
import { type SubscriptionItem, buildSubscriptionItem } from './subscriptionMath';

/** Months of payments shown before the current month, and of expected payments after it. */
export const DETAIL_MONTHS_BACK = 12;
export const DETAIL_MONTHS_AHEAD = 3;

/** From the first day of the month 12 months ago to the last day of the month 3 months ahead. */
export function detailWindow(today: LocalDate): Period {
  const month = firstOfMonth(today);
  return period(addMonths(month, -DETAIL_MONTHS_BACK), lastOfMonth(addMonths(month, DETAIL_MONTHS_AHEAD)));
}

export interface SubscriptionDetail {
  /** The subscription prepared for the current month (status chip, next payment, monthly cost), as the list shows it. */
  item: SubscriptionItem;
  /** The window the payments come from. */
  window: Period;
  /** Payments matched in the window, newest first. */
  paid: PaidDate[];
  /** Expected payments from today to the end of the window that are not paid yet, oldest first. */
  upcoming: LocalDate[];
}

/** Builds the detail of [subscription] loaded for detailWindow([today]). */
export function buildSubscriptionDetail(subscription: Subscription, today: LocalDate): SubscriptionDetail {
  const window = detailWindow(today);
  const item = buildSubscriptionItem(subscription, thisMonth(today), today);
  const paid = subscription.paidDates
    .filter((p) => periodContains(window, p.date))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  // The same rules as the list's rows (dates on or before the last payment and dates a payment settled are not due),
  // over the whole window; overdue dates stay in the status of the month.
  const upcoming = buildSubscriptionItem(subscription, window, today).unpaidDates.filter((d) => d >= today);
  return { item, window, paid, upcoming };
}
