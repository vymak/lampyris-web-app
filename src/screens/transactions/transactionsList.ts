/*
 * Pure logic of the transaction list (Android: TransactionsViewModel.kt — buildSearchQuery, groupByDay, dayNet).
 */
import type { Currency, Money, TransactionGroup, TransactionListType } from '@/domain/models';
import type { Period } from '@/domain/period';
import { dateOf, type LocalDate } from '@/lib/dates';
import { ZERO, type Big } from '@/lib/decimal';

/** The filter chips in their Android order (TransactionListType.entries). */
export const LIST_TYPES: TransactionListType[] = ['all', 'withdrawal', 'deposit', 'transfer'];

/** The `type` URL parameter; anything unknown is "all". */
export function parseListType(value: string | null | undefined): TransactionListType {
  return LIST_TYPES.find((t) => t === value) ?? 'all';
}

/**
 * Firefly III search query for the user's [text] combined with the list filters as search operators: `type:` for a
 * transaction type and inclusive `date_after:` / `date_before:` for a period. The user's text is passed through, so
 * operators typed by hand (e.g. `amount_more:100`) work too.
 */
export function buildSearchQuery(text: string, type: TransactionListType, period: Period | null): string {
  const parts = [text.trim()];
  if (type !== 'all') parts.push(`type:${type}`);
  if (period) {
    parts.push(`date_after:${period.start}`);
    parts.push(`date_before:${period.end}`);
  }
  return parts.filter((p) => p.length > 0).join(' ');
}

/** One day of the list: its groups in server order and the day's net sum per currency. */
export interface TransactionDay {
  date: LocalDate;
  groups: TransactionGroup[];
  /** Income minus expenses of the day per currency (deposits +, withdrawals -); transfers and other types ignored. */
  net: Money[];
}

/**
 * Net sum of the groups per currency: deposits add, withdrawals subtract, transfers and other types (reconciliation,
 * opening balance, ...) are ignored. Currencies without any deposit or withdrawal are left out.
 */
export function dayNet(groups: TransactionGroup[]): Money[] {
  const sums = new Map<string, { currency: Currency; amount: Big }>();
  for (const group of groups) {
    for (const split of group.splits) {
      let signed: Big;
      if (split.type === 'WITHDRAWAL') signed = split.amount.abs().neg();
      else if (split.type === 'DEPOSIT') signed = split.amount.abs();
      else continue;
      const previous = sums.get(split.currency.code)?.amount ?? ZERO;
      sums.set(split.currency.code, { currency: split.currency, amount: previous.plus(signed) });
    }
  }
  return [...sums.values()].map(({ currency, amount }) => ({ amount, currency }));
}

/** Groups transactions by their (server-local) date, keeping the order in which days first appear. */
export function groupByDay(groups: TransactionGroup[]): TransactionDay[] {
  const byDate = new Map<LocalDate, TransactionGroup[]>();
  for (const group of groups) {
    const date = dateOf(group.splits[0].date);
    const list = byDate.get(date);
    if (list) list.push(group);
    else byDate.set(date, [group]);
  }
  return [...byDate.entries()].map(([date, dayGroups]) => ({ date, groups: dayGroups, net: dayNet(dayGroups) }));
}
