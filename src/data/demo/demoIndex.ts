/*
 * Derived data of a DemoLedger (Android: DemoIndex.kt), computed once and reused by every read until the next write
 * (the ledger drops it with invalidate()). Building it is O(n log n) in the number of splits; afterwards balances at any
 * day, budget spending in any range and the splits of a date range cost O(log n).
 */
import { type Big, ZERO } from '@/lib/decimal';
import { type DateTime, type LocalDate, dateOf, epochMillis } from '@/lib/dates';
import type { Currency, TransactionGroup, TransactionSplit } from '@/domain/models';
import { idNumber } from './models';
import type { DemoLedger } from './ledger';

/** One split with its group and its day (the date in the transaction's own offset). */
export interface DemoSplitRef {
  group: TransactionGroup;
  split: TransactionSplit;
  day: LocalDate;
  millis: number;
  groupNumber: number;
}

/** Number of elements of the sorted [values] that are <= [key]. */
function upperBound(values: LocalDate[], key: LocalDate): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (values[mid] <= key) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Number of elements of the sorted [values] that are < [key]. */
function lowerBound(values: LocalDate[], key: LocalDate): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (values[mid] < key) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Running totals of dated amounts: the sum up to a day, or between two days, in O(log n). */
class PrefixSums {
  private readonly days: LocalDate[] = [];
  private readonly sums: Big[] = [];

  /** Amounts must come in ascending day order. */
  add(day: LocalDate, amount: Big): void {
    const last = this.sums.length ? this.sums[this.sums.length - 1] : ZERO;
    this.days.push(day);
    this.sums.push(last.plus(amount));
  }

  upTo(day: LocalDate | null): Big {
    const count = day == null ? this.days.length : upperBound(this.days, day);
    return count === 0 ? ZERO : this.sums[count - 1];
  }

  between(start: LocalDate, end: LocalDate): Big {
    if (end < start) return ZERO;
    const to = upperBound(this.days, end);
    const from = lowerBound(this.days, start);
    if (to === 0) return ZERO;
    return this.sums[to - 1].minus(from === 0 ? ZERO : this.sums[from - 1]);
  }
}

export class DemoIndex {
  /** All groups, newest first (date, then id), the order of every transaction list. */
  readonly newestFirst: TransactionGroup[];
  readonly groupById: Map<string, TransactionGroup>;
  /** All splits by ascending day (then time, then group id). */
  readonly splits: DemoSplitRef[];
  private readonly splitDays: LocalDate[];
  private readonly accountDeltas = new Map<string, PrefixSums>();
  /** Newest transaction date per account id. */
  readonly lastActivity = new Map<string, DateTime>();
  private readonly lastActivityMillis = new Map<string, number>();
  /** Groups touching each account id, newest first. */
  readonly groupsByAccount = new Map<string, TransactionGroup[]>();
  /** Withdrawals per budget id and currency code. */
  private readonly budgetSums = new Map<string, Map<string, PrefixSums>>();
  /** Splits linked to each subscription id, oldest first. */
  readonly subscriptionMatches = new Map<string, DemoSplitRef[]>();
  private readonly memoized = new Map<string, unknown>();

  constructor(ledger: DemoLedger) {
    const groups = ledger.groups;
    const keyed = groups.map((group) => ({ group, millis: epochMillis(group.splits[0].date), number: idNumber(group.id) }));
    keyed.sort((a, b) => b.millis - a.millis || b.number - a.number);
    this.newestFirst = keyed.map((k) => k.group);
    this.groupById = new Map(groups.map((g) => [g.id, g]));

    const refs: DemoSplitRef[] = [];
    for (const group of groups) {
      const groupNumber = idNumber(group.id);
      for (const split of group.splits) {
        refs.push({ group, split, day: dateOf(split.date), millis: epochMillis(split.date), groupNumber });
      }
    }
    refs.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.millis - b.millis || a.groupNumber - b.groupNumber));
    this.splits = refs;
    this.splitDays = refs.map((r) => r.day);

    const accountsById = new Map(ledger.accounts.map((a) => [a.id, a]));
    for (const ref of refs) {
      const split = ref.split;
      const source = split.sourceId != null ? accountsById.get(split.sourceId) : undefined;
      const destination = split.destinationId != null ? accountsById.get(split.destinationId) : undefined;
      if (source) {
        this.deltas(source.id).add(ref.day, ledger.amountIn(split, source.currency).neg());
        this.touch(source.id, split.date, ref.millis);
      }
      if (destination) {
        this.deltas(destination.id).add(ref.day, ledger.amountIn(split, destination.currency));
        this.touch(destination.id, split.date, ref.millis);
      }
      if (split.budgetId != null && split.type === 'WITHDRAWAL') {
        let byCurrency = this.budgetSums.get(split.budgetId);
        if (!byCurrency) this.budgetSums.set(split.budgetId, (byCurrency = new Map()));
        let sums = byCurrency.get(split.currency.code);
        if (!sums) byCurrency.set(split.currency.code, (sums = new PrefixSums()));
        sums.add(ref.day, split.amount);
      }
      if (split.subscriptionId != null) {
        const list = this.subscriptionMatches.get(split.subscriptionId);
        if (list) list.push(ref);
        else this.subscriptionMatches.set(split.subscriptionId, [ref]);
      }
    }

    for (const group of this.newestFirst) {
      const touched = new Set<string>();
      for (const split of group.splits) {
        if (split.sourceId != null) touched.add(split.sourceId);
        if (split.destinationId != null) touched.add(split.destinationId);
      }
      for (const accountId of touched) {
        const list = this.groupsByAccount.get(accountId);
        if (list) list.push(group);
        else this.groupsByAccount.set(accountId, [group]);
      }
    }
  }

  private deltas(accountId: string): PrefixSums {
    let sums = this.accountDeltas.get(accountId);
    if (!sums) this.accountDeltas.set(accountId, (sums = new PrefixSums()));
    return sums;
  }

  private touch(accountId: string, date: DateTime, millis: number): void {
    const current = this.lastActivityMillis.get(accountId);
    if (current === undefined || millis > current) {
      this.lastActivityMillis.set(accountId, millis);
      this.lastActivity.set(accountId, date);
    }
  }

  /**
   * Result of [compute] for [key], computed once per index (i.e. until the next write). Only for results that depend
   * on nothing but the ledger state and the key; callers must not mutate them.
   */
  memo<T>(key: string, compute: () => T): T {
    if (this.memoized.has(key)) return this.memoized.get(key) as T;
    const value = compute();
    this.memoized.set(key, value);
    return value;
  }

  /** Splits dated in [start]..[end] (inclusive, open-ended when null), by ascending day. */
  splitsIn(start: LocalDate | null, end: LocalDate | null): DemoSplitRef[] {
    const from = start == null ? 0 : lowerBound(this.splitDays, start);
    const to = end == null ? this.splits.length : upperBound(this.splitDays, end);
    return from >= to ? [] : this.splits.slice(from, to);
  }

  /** Sum of the balance changes of [accountId] up to the end of [date] (null = all), without the opening balance. */
  accountChangeUpTo(accountId: string, date: LocalDate | null): Big {
    return this.accountDeltas.get(accountId)?.upTo(date) ?? ZERO;
  }

  /** Withdrawals of [budgetId] in [currency] dated in [start]..[end], positive. */
  budgetSpent(budgetId: string, currency: Currency, start: LocalDate, end: LocalDate): Big {
    return this.budgetSums.get(budgetId)?.get(currency.code)?.between(start, end) ?? ZERO;
  }

  /** Withdrawals of [budgetId] in [start]..[end] per currency code, positive, only non-zero entries. */
  budgetSpentByCurrency(budgetId: string, start: LocalDate, end: LocalDate): Map<string, Big> {
    const result = new Map<string, Big>();
    const byCurrency = this.budgetSums.get(budgetId);
    if (!byCurrency) return result;
    for (const [code, sums] of byCurrency) {
      const amount = sums.between(start, end);
      if (!amount.eq(0)) result.set(code, amount);
    }
    return result;
  }
}
