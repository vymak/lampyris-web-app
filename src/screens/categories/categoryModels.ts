/*
 * UI models of the category screens and the pure calculations behind them (Android: ui/categories/CategoryModels.kt,
 * plus assignSliceColors / formatShare of ui/budgets/BudgetComponents.kt and stableColorIndex of
 * ui/components/CategoryColor.kt).
 */
import { ZERO, type Big } from '@/lib/decimal';
import { addMonths, lastOfMonth, type LocalDate } from '@/lib/dates';
import type { Category, Currency, Money } from '@/domain/models';
import { language } from '@/i18n/i18n';
import { NBSP, formatPercent } from '@/format/money';
import { shareFractions } from '@/ui/charts/chartMath';

/** Number of named slices in the donut; the rest is folded into "Ostatní". */
export const MAX_CATEGORY_SLICES = 6;

/** Number of months in the bar chart of the category detail. */
export const HISTORY_MONTHS = 6;

export type CategoryDirection = 'expenses' | 'income';

/** One category in the ranking; amount in the primary currency (positive), share 0..1. */
export interface CategoryRow {
  id: string;
  name: string;
  amount: Big;
  currency: Currency;
  share: number;
  /** Index of the donut slice drawn for this category; null when it is folded into "Ostatní". */
  sliceIndex: number | null;
  /** Spending (or income) in other currencies, positive. */
  otherCurrencies: Money[];
}

/** A donut slice; isOther marks the folded "Ostatní" slice (its name is empty). */
export interface CategorySlice {
  id: string | null;
  name: string;
  amount: Big;
  isOther: boolean;
}

export interface CategoryBreakdown {
  currency: Currency;
  total: Big;
  /** Categories with activity, largest first. */
  rows: CategoryRow[];
  /** Categories without activity in this direction, by name. */
  inactive: CategoryRow[];
  slices: CategorySlice[];
}

export interface CategoriesData {
  primary: Currency;
  categories: Category[];
}

/** Spent and earned of one category in the period, plus its editable details. */
export interface CategoryDetailData {
  id: string;
  name: string;
  spent: Money;
  earned: Money;
  otherSpent: Money[];
  otherEarned: Money[];
  notes: string | null;
  groupId: string | null;
  groupTitle: string | null;
}

/** Monthly spent and earned of one category in the primary currency, oldest month first ("YYYY-MM"). */
export interface CategoryHistory {
  months: string[];
  spent: Big[];
  earned: Big[];
  currency: Currency;
}

export const historyHasIncome = (h: CategoryHistory) => h.earned.some((v) => v.gt(0));

const collator = () => new Intl.Collator(language(), { sensitivity: 'base', numeric: true });

/** Positive sum of the entries in [currency]. */
export function sumIn(money: Money[], currency: Currency): Big {
  return money.filter((m) => m.currency.code === currency.code).reduce((acc, m) => acc.plus(m.amount.abs()), ZERO);
}

/** Non-zero entries outside [currency], summed per currency, positive. */
export function otherThan(money: Money[], currency: Currency): Money[] {
  const byCode = new Map<string, Money>();
  for (const m of money) {
    if (m.currency.code === currency.code || m.amount.eq(0)) continue;
    const prev = byCode.get(m.currency.code);
    byCode.set(m.currency.code, { amount: (prev?.amount ?? ZERO).plus(m.amount.abs()), currency: prev?.currency ?? m.currency });
  }
  return [...byCode.values()];
}

/**
 * Ranks the categories by spent (expenses) or earned amount in the [primary] currency and builds the donut slices:
 * all categories when they fit, otherwise the top MAX_CATEGORY_SLICES + "Ostatní".
 */
export function categoryBreakdown(categories: Category[], primary: Currency, direction: CategoryDirection): CategoryBreakdown {
  const c = collator();
  const raw = categories.map((category) => {
    const money = direction === 'expenses' ? category.spent : category.earned;
    return { category, amount: sumIn(money, primary), others: otherThan(money, primary) };
  });
  const active = raw
    .filter((r) => r.amount.gt(0) || r.others.length > 0)
    .sort((a, b) => b.amount.cmp(a.amount) || c.compare(a.category.name, b.category.name));
  const inactive = raw
    .filter((r) => r.amount.lte(0) && r.others.length === 0)
    .sort((a, b) => c.compare(a.category.name, b.category.name));

  const total = active.reduce((acc, r) => acc.plus(r.amount), ZERO);
  const shares = shareFractions(active.map((r) => Number(r.amount.toString())));
  const positive = active.filter((r) => r.amount.gt(0));
  const fits = positive.length <= MAX_CATEGORY_SLICES + 1;
  const named = fits ? positive : positive.slice(0, MAX_CATEGORY_SLICES);
  const sliceIndexById = new Map(named.map((r, i) => [r.category.id, i]));
  const slices: CategorySlice[] = named.map((r) => ({ id: r.category.id, name: r.category.name, amount: r.amount, isOther: false }));
  if (!fits) {
    const rest = positive.slice(MAX_CATEGORY_SLICES).reduce((acc, r) => acc.plus(r.amount), ZERO);
    slices.push({ id: null, name: '', amount: rest, isOther: true });
  }

  return {
    currency: primary,
    total,
    rows: active.map((r, i) => ({
      id: r.category.id,
      name: r.category.name,
      amount: r.amount,
      currency: primary,
      share: shares[i] ?? 0,
      sliceIndex: sliceIndexById.get(r.category.id) ?? null,
      otherCurrencies: r.others,
    })),
    inactive: inactive.map((r) => ({
      id: r.category.id,
      name: r.category.name,
      amount: ZERO,
      currency: primary,
      share: 0,
      sliceIndex: null,
      otherCurrencies: [],
    })),
    slices,
  };
}

/**
 * The main amount of [money]: the sum in [primary] when there is any (or nothing at all), else the sum in the first
 * currency present; plus the remaining currencies.
 */
export function mainAndOthers(money: Money[], primary: Currency): { main: Money; others: Money[] } {
  const nonZero = money.filter((m) => !m.amount.eq(0));
  const mainCurrency = nonZero.length === 0 || nonZero.some((m) => m.currency.code === primary.code) ? primary : nonZero[0].currency;
  return { main: { amount: sumIn(nonZero, mainCurrency), currency: mainCurrency }, others: otherThan(nonZero, mainCurrency) };
}

export function categoryToDetail(category: Category, primary: Currency): CategoryDetailData {
  const spent = mainAndOthers(category.spent, primary);
  const earned = mainAndOthers(category.earned, primary);
  return {
    id: category.id,
    name: category.name,
    spent: spent.main,
    earned: earned.main,
    otherSpent: spent.others,
    otherEarned: earned.others,
    notes: category.notes?.trim() ? category.notes : null,
    groupId: category.groupId,
    groupTitle: category.groupTitle?.trim() ? category.groupTitle : null,
  };
}

/** The category as the editor needs it (amounts are not edited and left empty). */
export function detailToCategory(d: CategoryDetailData): Category {
  return { id: d.id, name: d.name, spent: [], earned: [], notes: d.notes, groupId: d.groupId, groupTitle: d.groupTitle };
}

/** The HISTORY_MONTHS months ("YYYY-MM") ending with the month of [lastDate], oldest first. */
export function historyMonths(lastDate: LocalDate): string[] {
  const first = `${lastDate.slice(0, 7)}-01`;
  return Array.from({ length: HISTORY_MONTHS }, (_, i) => addMonths(first, i - (HISTORY_MONTHS - 1)).slice(0, 7));
}

/** First and last day of a "YYYY-MM" month. */
export function monthRange(ym: string): { start: LocalDate; end: LocalDate } {
  const start = `${ym}-01`;
  return { start, end: lastOfMonth(start) };
}

/** Picks [categoryId] out of each month's category list (missing = 0). */
export function buildCategoryHistory(categoryId: string, months: string[], perMonth: Category[][], primary: Currency): CategoryHistory {
  const found = perMonth.map((list) => list.find((c) => c.id === categoryId) ?? null);
  return {
    months,
    spent: found.map((c) => (c ? sumIn(c.spent, primary) : ZERO)),
    earned: found.map((c) => (c ? sumIn(c.earned, primary) : ZERO)),
    currency: primary,
  };
}

/**
 * Deterministic index in 0 until [size] for [key] (FNV-1a hash of the trimmed, lower-cased key), the same as the
 * Android app's stableColorIndex, so a category keeps its colour on both.
 */
export function stableColorIndex(key: string, size: number): number {
  if (size <= 0) throw new Error('size must be positive');
  let hash = 0x811c9dc5 | 0;
  const s = key.trim().toLowerCase();
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % size;
}

/**
 * Distinct colours for chart slices: each name gets its stable palette slot unless an earlier slice took it, then the
 * next free slot. The "Ostatní" slices get [otherColor].
 */
export function assignSliceColors(names: string[], isOther: boolean[], palette: string[], otherColor: string): string[] {
  const used = new Set<number>();
  return names.map((name, i) => {
    if (isOther[i] || palette.length === 0) return otherColor;
    let index = stableColorIndex(name, palette.length);
    let tries = 0;
    while (used.has(index) && tries < palette.length) {
      index = (index + 1) % palette.length;
      tries++;
    }
    used.add(index);
    return palette[index];
  });
}

/** Whether the "Ostatní" label clashes with a real name (trimmed, case-insensitive). */
export function otherLabelClashes(plainLabel: string, realNames: string[]): boolean {
  const p = plainLabel.trim().toLowerCase();
  return realNames.some((n) => n.trim().toLowerCase() === p);
}

/** A share 0..1 as "23 %"; a positive share below half a percent reads "< 1 %". */
export function formatShare(share: number): string {
  return share > 0 && share < 0.005 ? `<${NBSP}${formatPercent(1)}` : formatPercent(share * 100);
}

/** First letter of the name, upper case, for the avatar ("?" for a blank name). */
export function initialOf(name: string): string {
  const first = [...name.trim()][0];
  return first ? first.toUpperCase() : '?';
}
