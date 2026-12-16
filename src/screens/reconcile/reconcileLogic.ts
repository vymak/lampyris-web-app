/*
 * Reconciliation of an account with a bank statement (web only): the same sum as Firefly III's own page
 * (Json/ReconcileController): opening balance + ticked transactions = closing balance. Amounts are signed from the
 * account's view, in its currency.
 *
 * A tick says "this is on the statement" and nothing else, also for a transaction that is reconciled already: its mark
 * may come from the statement before, or from the other account of a transfer. Only ticked ones without the mark are
 * written. The list reaches a few days over the period, because a payment can be booked later than it was made; those
 * are never ticked on their own.
 */
import type { Account, TransactionDraft, TransactionGroup, TransactionType } from '@/domain/models';
import type { Period } from '@/domain/period';
import { addDays, dateOf, epochMillis, makeDateTime, type DateTime, type LocalDate } from '@/lib/dates';
import { ZERO, type Big } from '@/lib/decimal';

/** Days before and after the period whose transactions are offered too. */
export const DAYS_BEFORE = 7;
export const DAYS_AFTER = 3;

export interface ReconcileRow {
  groupId: string;
  journalId: string;
  date: LocalDate;
  type: TransactionType;
  description: string;
  /** The other account. */
  party: string | null;
  /** Signed, in the account's currency. */
  amount: Big;
  reconciled: boolean;
  place: 'before' | 'in' | 'after';
}

export const listedRange = (p: Period): Period => ({ start: addDays(p.start, -DAYS_BEFORE), end: addDays(p.end, DAYS_AFTER) });

/** The splits of [groups] on [account], newest first. */
export function reconcileRows(groups: readonly TransactionGroup[], account: Account, period: Period): ReconcileRow[] {
  const rows: ReconcileRow[] = [];
  for (const group of groups) {
    for (const s of group.splits) {
      const incoming = s.destinationId === account.id;
      if (!incoming && s.sourceId !== account.id) continue;
      const code = account.currency.code;
      const amount = s.currency.code !== code && s.foreignAmount && s.foreignCurrency?.code === code ? s.foreignAmount : s.amount;
      const date = dateOf(s.date);
      const place = date < period.start ? 'before' : date > period.end ? 'after' : 'in';
      rows.push({
        groupId: group.id,
        journalId: s.journalId,
        date,
        type: s.type,
        description: s.description,
        party: incoming ? s.sourceName : s.destinationName,
        amount: incoming ? amount.abs() : amount.abs().neg(),
        reconciled: s.reconciled,
        place,
      });
    }
  }
  return rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** Whether the row is on the statement: what the user said, else every one of the period. */
export const isTicked = (row: ReconcileRow, choices: ReadonlyMap<string, boolean>) => choices.get(row.journalId) ?? row.place === 'in';

export interface ReconcileSums {
  ticked: Big;
  /** opening + ticked. */
  computed: Big;
  /** What the statement has on top of [computed]; 0 = it fits. */
  difference: Big;
  /**
   * What Firefly III's balance before the period has on top of the statement's opening balance, as far as the ticks do
   * not explain it. Not 0 = the account stays wrong by it whatever is ticked: the cause is older than this statement.
   */
  gap: Big;
}

const sumOf = (rows: readonly ReconcileRow[]) => rows.reduce((s, r) => s.plus(r.amount), ZERO);

/** [storedBefore]: Firefly III's balance at the end of the day before the period. */
export function reconcileSums(rows: readonly ReconcileRow[], choices: ReadonlyMap<string, boolean>, opening: Big, closing: Big, storedBefore: Big): ReconcileSums {
  const ticked = sumOf(rows.filter((r) => isTicked(r, choices)));
  const computed = opening.plus(ticked);
  // Made before the period and booked in it: in Firefly III's balance, not in the statement's.
  const late = sumOf(rows.filter((r) => r.place === 'before' && isTicked(r, choices)));
  // Dated in the period but on the statement before: the other way round.
  const early = sumOf(rows.filter((r) => r.place === 'in' && r.reconciled && !isTicked(r, choices)));
  return { ticked, computed, difference: closing.minus(computed), gap: storedBefore.minus(opening).minus(late).plus(early) };
}

/**
 * Rows whose tick alone explains the difference: ticked ones to leave out, or others to add. One from before the
 * period only when Firefly III's balance then differs from the opening one by it; otherwise it is in the opening
 * balance already and ticking it would only hide the real cause.
 */
export function explainingRows(rows: readonly ReconcileRow[], choices: ReadonlyMap<string, boolean>, { difference, gap }: ReconcileSums): ReconcileRow[] {
  if (difference.eq(0)) return [];
  return rows.filter((r) => {
    if (!(isTicked(r, choices) ? r.amount.neg() : r.amount).eq(difference)) return false;
    return r.place !== 'before' || isTicked(r, choices) || gap.eq(r.amount);
  });
}

/** Ticked and not marked in Firefly III yet. */
export const unmarkedRows = (rows: readonly ReconcileRow[], choices: ReadonlyMap<string, boolean>) => rows.filter((r) => !r.reconciled && isTicked(r, choices));

/**
 * The start of [day] on the server, as the offset of its closest transaction says (without any, the browser's): the
 * server converts times to its own zone, where the browser's midnight may still be the day before.
 */
export function serverMidnight(groups: readonly TransactionGroup[], day: LocalDate): DateTime {
  const distance = (date: DateTime) => Math.abs(epochMillis(`${dateOf(date)}T00:00:00Z`) - epochMillis(`${day}T00:00:00Z`));
  const closest = groups.flatMap((g) => g.splits.map((s) => s.date)).sort((a, b) => distance(a) - distance(b))[0];
  const offset = closest?.match(/(Z|[+-]\d{2}:\d{2})$/)?.[1];
  return offset ? `${day}T00:00:00${offset}` : makeDateTime(day, 0, 0);
}

/**
 * The correction that books the difference, dated [date] (see serverMidnight) and reconciled.
 * With [reconciliationAccountId] it is Firefly III's own reconciliation (no income or expense); without it only an
 * ordinary withdrawal or deposit with [party] can be created through the API.
 */
export function correctionDraft(account: Account, difference: Big, date: DateTime, description: string, reconciliationAccountId: string | null, party: string): TransactionDraft {
  const up = difference.gt(0);
  const other = reconciliationAccountId !== null ? { id: reconciliationAccountId, name: null } : { id: null, name: party };
  return {
    type: reconciliationAccountId !== null ? 'RECONCILIATION' : up ? 'DEPOSIT' : 'WITHDRAWAL',
    applyRules: false,
    splits: [
      {
        date,
        amount: difference.abs(),
        description,
        reconciled: true,
        ...(up ? { sourceId: other.id, sourceName: other.name, destinationId: account.id } : { sourceId: account.id, destinationId: other.id, destinationName: other.name }),
      },
    ],
  };
}

/** What the protocol (PDF) of a finished reconciliation says. */
export interface ReconcileReport {
  account: Account;
  period: Period;
  opening: Big;
  closing: Big;
  /** Everything on the statement, the correction included; oldest first. */
  rows: ReconcileRow[];
  /** Rows of the period that are not on it. */
  open: ReconcileRow[];
  difference: Big;
  gap: Big;
}

export function reconcileReport(account: Account, period: Period, opening: Big, closing: Big, rows: readonly ReconcileRow[], choices: ReadonlyMap<string, boolean>, sums: ReconcileSums): ReconcileReport {
  const oldest = [...rows].reverse();
  return {
    account,
    period,
    opening,
    closing,
    rows: oldest.filter((r) => isTicked(r, choices)),
    open: oldest.filter((r) => r.place === 'in' && !isTicked(r, choices)),
    difference: sums.difference,
    gap: sums.gap,
  };
}
