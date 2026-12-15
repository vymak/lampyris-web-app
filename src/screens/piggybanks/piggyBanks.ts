/*
 * Pure logic of the piggy bank list and its add/remove sheet (Android: ui/piggybanks/PiggyBanksViewModel.kt helpers).
 */
import type { Currency, PiggyBank, PiggyBankAccount } from '@/domain/models';
import { Big, ZERO, maxOf, minOf, scaleOf, toChartNumber } from '@/lib/decimal';
import { type LocalDate, parts } from '@/lib/dates';
import { evaluateAmount } from '@/format/amountExpression';

/** Direction of a manual piggy bank change. */
export type PiggyAmountMode = 'add' | 'withdraw';

/** A piggy bank prepared for display. */
export interface PiggyBankUi {
  piggyBank: PiggyBank;
  /** Saved / target in 0..1; null without a target. */
  fraction: number | null;
  /** Whole percent for the ring label (floored, 100 only when reached); null without a target. */
  percent: number | null;
  /** The target is set and fully saved. */
  reached: boolean;
  /** What is still missing to the target (never negative); null without a target. */
  leftToSave: Big | null;
  /** Amount to save per month to reach the target on its target date; null when not applicable. */
  monthlyNeeded: Big | null;
  /** The target date has passed and the target is not reached. */
  targetDatePassed: boolean;
  /** Money can be added: there is a linked account and the target (if any) is not reached yet. */
  canAdd: boolean;
  /** Money can be withdrawn: some linked account holds a saved amount. */
  canWithdraw: boolean;
}

/** Piggy banks of one object group; title null = not in a group. */
export interface PiggyBankSection {
  title: string | null;
  items: PiggyBankUi[];
}

/** Totals for the summary card, in one currency (the primary currency when any piggy bank uses it). */
export interface PiggyBanksSummary {
  currency: Currency;
  saved: Big;
  savedTowardsTargets: Big | null;
  targetTotal: Big | null;
  fraction: number | null;
  count: number;
  withTargetCount: number;
  reachedCount: number;
  hasOtherCurrencies: boolean;
}

export interface PiggyBanksData {
  today: LocalDate;
  primaryCurrency: Currency | null;
  piggyBanks: PiggyBank[];
  sections: PiggyBankSection[];
  summary: PiggyBanksSummary | null;
}

/** Whole months from [from] to [to] (java.time ChronoUnit.MONTHS.between for dates). */
export function monthsBetween(from: LocalDate, to: LocalDate): number {
  const a = parts(from);
  const b = parts(to);
  let months = (b.year - a.year) * 12 + (b.month - a.month);
  const days = b.day - a.day;
  if (months > 0 && days < 0) months--;
  else if (months < 0 && days > 0) months++;
  return months;
}

/** [value] / [divisor] rounded up (towards positive infinity) to [decimals] places, exactly. */
export function divideCeiling(value: Big, divisor: number, decimals: number): Big {
  const d = Math.max(0, Math.min(8, decimals));
  const scaled = value.times(new Big(10).pow(d));
  const div = new Big(divisor);
  // Truncation is the ceiling for a negative quotient; a positive one with a remainder goes one unit up.
  const truncated = scaled.div(div).round(0, Big.roundDown);
  const units = truncated.times(div).lt(scaled) ? truncated.plus(1) : truncated;
  return units.div(new Big(10).pow(d));
}

const positiveTarget = (p: PiggyBank): Big | null => (p.targetAmount && p.targetAmount.gt(0) ? p.targetAmount : null);

/** What is left to the target (never negative), or null without a target. */
export function leftToSave(p: PiggyBank): Big | null {
  const target = positiveTarget(p);
  if (!target) return null;
  return maxOf(p.leftToSave ?? target.minus(p.currentAmount), ZERO);
}

export function toUi(p: PiggyBank, today: LocalDate): PiggyBankUi {
  const target = positiveTarget(p);
  const left = leftToSave(p);
  const reached = target !== null && (left!.lte(0) || p.currentAmount.gte(target));
  const ratio = target ? toChartNumber(p.currentAmount) / toChartNumber(target) : null;
  const fraction = ratio === null ? null : Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  let percent: number | null = null;
  if (target) {
    if (reached) percent = 100;
    else {
      const raw = p.percentage ?? (ratio ?? 0) * 100;
      percent = Math.min(99, Math.max(0, Number.isFinite(raw) ? Math.floor(raw) : 0));
    }
  }
  const date = p.targetDate;
  let monthly: Big | null = null;
  if (target && !reached && date && date >= today) {
    // Like Firefly III's suggested monthly amount: whole months from today (or a future start date).
    const from = p.startDate && p.startDate > today ? p.startDate : today;
    const months = monthsBetween(from, date);
    monthly = months > 0 ? divideCeiling(left!, months, p.currency.decimals) : left!;
  }
  return {
    piggyBank: p,
    fraction,
    percent,
    reached,
    leftToSave: left,
    monthlyNeeded: monthly && monthly.gt(0) ? monthly : null,
    targetDatePassed: target !== null && !reached && date !== null && date < today,
    canAdd: p.accounts.length > 0 && !reached,
    canWithdraw: p.accounts.some((a) => a.currentAmount.gt(0)),
  };
}

function buildSummary(items: PiggyBankUi[], primary: Currency | null): PiggyBanksSummary | null {
  if (items.length === 0) return null;
  const currency = (primary && items.find((i) => i.piggyBank.currency.code === primary.code)?.piggyBank.currency) ?? items[0].piggyBank.currency;
  const inCurrency = items.filter((i) => i.piggyBank.currency.code === currency.code);
  const saved = inCurrency.reduce((acc, i) => acc.plus(i.piggyBank.currentAmount), ZERO);
  const targeted = inCurrency.filter((i) => positiveTarget(i.piggyBank) !== null);
  const targetTotal = targeted.reduce((acc, i) => acc.plus(i.piggyBank.targetAmount!), ZERO);
  const savedTowards = targeted.reduce((acc, i) => acc.plus(minOf(maxOf(i.piggyBank.currentAmount, ZERO), i.piggyBank.targetAmount!)), ZERO);
  const hasTargets = targetTotal.gt(0);
  return {
    currency,
    saved,
    savedTowardsTargets: hasTargets ? savedTowards : null,
    targetTotal: hasTargets ? targetTotal : null,
    fraction: hasTargets ? Math.min(1, Math.max(0, toChartNumber(savedTowards) / toChartNumber(targetTotal))) : null,
    count: items.length,
    withTargetCount: targeted.length,
    reachedCount: items.filter((i) => i.reached).length,
    hasOtherCurrencies: inCurrency.length < items.length,
  };
}

/** Groups and summarises [piggyBanks] for display. Groups keep the server order; ungrouped ones come last. */
export function buildPiggyBanksData(piggyBanks: PiggyBank[], primary: Currency | null, today: LocalDate): PiggyBanksData {
  const items = piggyBanks.map((p) => toUi(p, today));
  const grouped = new Map<string | null, PiggyBankUi[]>();
  for (const item of items) {
    const title = item.piggyBank.groupTitle?.trim() || null;
    const list = grouped.get(title);
    if (list) list.push(item);
    else grouped.set(title, [item]);
  }
  const entries = [...grouped.entries()];
  const sections = [...entries.filter(([k]) => k !== null), ...entries.filter(([k]) => k === null)].map(([title, list]) => ({ title, items: list }));
  return { today, primaryCurrency: primary, piggyBanks, sections, summary: buildSummary(items, primary) };
}

/** Replaces one piggy bank (e.g. the result of a change) and rebuilds the derived data. */
export function withUpdated(data: PiggyBanksData, updated: PiggyBank, today: LocalDate): PiggyBanksData {
  return buildPiggyBanksData(data.piggyBanks.map((p) => (p.id === updated.id ? updated : p)), data.primaryCurrency, today);
}

/** Result of checking the amount typed in the add/withdraw sheet. */
export type AmountValidation =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'notPositive' }
  | { kind: 'tooManyDecimals'; maxDecimals: number }
  | { kind: 'overTarget'; max: Big }
  | { kind: 'overSaved'; max: Big }
  | { kind: 'valid'; amount: Big };

/**
 * Checks [text] for a change of [piggyBank] on [account]: a positive amount with at most the currency's decimals,
 * at most what is left to the target when adding, and at most what is saved on the account when withdrawing.
 */
export function validateAmount(text: string, mode: PiggyAmountMode, piggyBank: PiggyBank, account: PiggyBankAccount | null | undefined): AmountValidation {
  if (!text.trim()) return { kind: 'empty' };
  const decimals = Math.min(12, Math.max(0, piggyBank.currency.decimals));
  const amount = evaluateAmount(text, decimals);
  if (amount === null) return { kind: 'invalid' };
  if (amount.lte(0)) return { kind: 'notPositive' };
  if (scaleOf(amount) > decimals) return { kind: 'tooManyDecimals', maxDecimals: decimals };
  if (mode === 'add') {
    const left = leftToSave(piggyBank);
    return left !== null && amount.gt(left) ? { kind: 'overTarget', max: left } : { kind: 'valid', amount };
  }
  const saved = account ? maxOf(account.currentAmount, ZERO) : ZERO;
  return amount.gt(saved) ? { kind: 'overSaved', max: saved } : { kind: 'valid', amount };
}

/** Preselected account: the first one for adding, the one with the most money for withdrawing. */
export function defaultAccountId(piggyBank: PiggyBank, mode: PiggyAmountMode): string | null {
  if (mode === 'add') return piggyBank.accounts[0]?.accountId ?? null;
  let best: PiggyBankAccount | null = null;
  for (const a of piggyBank.accounts) if (!best || a.currentAmount.gt(best.currentAmount)) best = a;
  return best?.accountId ?? null;
}

/** The amount a quick-fill chip enters: the rest to the target, or everything saved on the account. */
export function quickFillAmount(mode: PiggyAmountMode, piggyBank: PiggyBank, account: PiggyBankAccount | null | undefined): Big | null {
  const value = mode === 'add' ? leftToSave(piggyBank) : (account?.currentAmount ?? null);
  return value && value.gt(0) ? value : null;
}
