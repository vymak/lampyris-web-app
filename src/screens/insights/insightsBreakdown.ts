/*
 * UI models of the statistics screen ("Statistiky") and the pure calculations behind them (Android:
 * ui/insights/InsightsModels.kt), shared with the dashboard's "Top obchodníci" card. Also the small chart helpers the
 * Android app has in ui/budgets/BudgetComponents.kt and ui/charts (stable slice colours, whole-percent shares).
 */
import type { Currency, NamedAmount } from '@/domain/models';
import { formatPercent, NBSP } from '@/format/money';
import { language, t } from '@/i18n/i18n';
import { ZERO, toChartNumber, type Big } from '@/lib/decimal';

/** What the statistics screen breaks down. */
export type InsightsMode = 'MERCHANTS' | 'TAGS' | 'INCOME';

/** Named slices in the donut before the rest is folded into "Ostatní". */
export const MAX_INSIGHT_SLICES = 6;

/**
 * Name Firefly III stores for the per-user cash account (not localised). Cash withdrawals and deposits without a
 * counterparty end up there, so it appears among merchants and income sources.
 */
export const FIREFLY_CASH_ACCOUNT_NAME = 'Cash account';

/** NORMAL: own name; CASH: Firefly III's cash account shown as "Hotovost"; UNTAGGED: expenses without a tag. */
export type InsightRowKind = 'NORMAL' | 'CASH' | 'UNTAGGED';

/**
 * One ranked row. [share] is 0..1: part of the total for merchants and income; for tags (which overlap) the amount
 * relative to the largest tag, used only for the bar length. [sliceIndex] is the donut slice drawn for this row, null
 * when it is folded into "Ostatní" (or there is no donut).
 */
export interface InsightRow {
  id: string | null;
  name: string;
  amount: Big;
  share: number;
  sliceIndex: number | null;
  kind: InsightRowKind;
}

/**
 * Rows of a real merchant or income account can be opened (account detail). Tags, the untagged row and the cash row
 * cannot.
 */
export function opensAccount(row: InsightRow, mode: InsightsMode): boolean {
  return row.id !== null && row.kind !== 'CASH' && mode !== 'TAGS';
}

/** A donut slice; isOther marks the folded "Ostatní" slice (its name is empty). */
export interface InsightSlice {
  id: string | null;
  name: string;
  amount: Big;
  isOther: boolean;
  kind: InsightRowKind;
}

/**
 * One mode of one period, ready to draw. Amounts in different currencies are never added up: only [currency] (the
 * primary one when anything is in it) is shown, and [omittedCurrencies] lists the codes left out. [total] is the sum of
 * the rows for merchants and income; for tags it double counts and must not be shown.
 */
export interface InsightsBreakdown {
  mode: InsightsMode;
  currency: Currency | null;
  total: Big;
  rows: InsightRow[];
  slices: InsightSlice[];
  untagged: InsightRow | null;
  omittedCurrencies: string[];
}

export const breakdownIsEmpty = (b: InsightsBreakdown): boolean => b.rows.length === 0 && b.untagged === null;

// ---------------------------------------------------------------------------------------------------------------
// Shared helpers

/** Same currency: equal codes (ignoring case), or blank codes with the same id. */
export function sameCurrency(a: Currency, b: Currency | null | undefined): boolean {
  return b != null && (a.code.toLowerCase() === b.code.toLowerCase() || (a.code.trim() === '' && a.id === b.id));
}

export const currencyLabel = (c: Currency): string => (c.code.trim() ? c.code : c.symbol);

/** Collation of names in the UI language (Android: nameCollator). */
export function nameCollator(): Intl.Collator {
  return new Intl.Collator(language() === 'cs' ? 'cs-CZ' : 'en-GB');
}

/**
 * Whole percentages of the positive [values] with the largest remainder method, so they sum to exactly 100 when at
 * least one value is positive (Android: ChartMath.percentageShares).
 */
export function percentageShares(values: number[]): number[] {
  const positive = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const maxValue = Math.max(0, ...positive);
  if (maxValue <= 0) return values.map(() => 0);
  const scaled = positive.map((v) => v / maxValue);
  const total = scaled.reduce((a, b) => a + b, 0);
  const raw = scaled.map((v) => (v / total) * 100);
  const result = raw.map((r) => Math.floor(r));
  let remaining = 100 - result.reduce((a, b) => a + b, 0);
  const order = raw
    .map((_, i) => i)
    .filter((i) => positive[i] > 0)
    .sort((a, b) => raw[b] - result[b] - (raw[a] - result[a]) || raw[b] - raw[a] || a - b);
  let k = 0;
  while (remaining > 0 && order.length > 0) {
    result[order[k % order.length]]++;
    remaining--;
    k++;
  }
  return result;
}

/** Share of a positive value that rounds to 0 %: positive, but below half a percent. */
const TINY_SHARE = 0.001;

/** percentageShares as fractions 0..1; a positive value whose whole percentage is 0 gets TINY_SHARE ("< 1 %"). */
export function shareFractions(values: number[]): number[] {
  return percentageShares(values).map((percent, i) => (percent === 0 && Number.isFinite(values[i]) && values[i] > 0 ? TINY_SHARE : percent / 100));
}

/** A share 0..1 as "23 %"; a positive share below half a percent reads "< 1 %". */
export function formatShare(share: number): string {
  return share > 0 && share < 0.005 ? `<${NBSP}${formatPercent(1)}` : formatPercent(share * 100);
}

/** Deterministic index in 0 until [size] for [key] (FNV-1a of the trimmed, lower-cased key), as on Android. */
export function stableColorIndex(key: string, size: number): number {
  if (size <= 0) throw new Error('size must be positive');
  let hash = 0x811c9dc5 | 0;
  const k = key.trim().toLowerCase();
  for (let i = 0; i < k.length; i++) {
    hash ^= k.charCodeAt(i);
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

/** "Ostatní", or "Ostatní dohromady" when a real slice is already called "Ostatní". */
export function otherSliceLabel(realNames: string[]): string {
  const plain = t('common_other');
  const clash = realNames.some((n) => n.trim().toLowerCase() === plain.trim().toLowerCase());
  return clash ? t('charts_other_combined') : plain;
}

// ---------------------------------------------------------------------------------------------------------------
// Calculations

const isCashAccount = (item: NamedAmount) => item.name.trim().toLowerCase() === FIREFLY_CASH_ACCOUNT_NAME.toLowerCase();

interface Merged {
  id: string | null;
  name: string;
  amount: Big;
  kind: InsightRowKind;
}

/**
 * Builds the breakdown of one [mode] from the repository rows ([items]: per object and currency, positive).
 *
 * - Currency: [primary] when anything is in it, else the currency of the largest row.
 * - Rows of the same id (or, without an id, the same name) in that currency are merged; zero rows are dropped.
 * - TAGS: rows without an id are the untagged expenses; no donut, because a transaction with several tags counts
 *   under each of them, so the shares would not add up.
 */
export function insightsBreakdown(mode: InsightsMode, items: NamedAmount[], primary: Currency | null): InsightsBreakdown {
  const positive = items.map((it) => (it.amount.lt(0) ? { ...it, amount: it.amount.abs() } : it)).filter((it) => it.amount.gt(0));
  let currency: Currency | null = positive.find((it) => sameCurrency(it.currency, primary))?.currency ?? null;
  if (!currency) {
    let largest: NamedAmount | null = null;
    for (const it of positive) if (!largest || it.amount.gt(largest.amount)) largest = it;
    currency = largest?.currency ?? null;
  }
  if (!currency) return { mode, currency: primary, total: ZERO, rows: [], slices: [], untagged: null, omittedCurrencies: [] };
  const shown = currency;
  const omitted = [...new Set(positive.filter((it) => !sameCurrency(it.currency, shown)).map((it) => currencyLabel(it.currency)))].sort();
  const inCurrency = positive.filter((it) => sameCurrency(it.currency, shown));

  // Merge duplicates (defensive: one row per object and currency is expected).
  const groups = new Map<string, NamedAmount[]>();
  for (const it of inCurrency) {
    const key = mode === 'TAGS' && it.id === null ? '\u0000untagged' : it.id !== null ? `id:${it.id}` : `name:${it.name}`;
    const list = groups.get(key);
    if (list) list.push(it);
    else groups.set(key, [it]);
  }
  const merged: Merged[] = [...groups.values()].map((group) => {
    const first = group[0];
    const kind: InsightRowKind = mode === 'TAGS' && first.id === null ? 'UNTAGGED' : mode !== 'TAGS' && isCashAccount(first) ? 'CASH' : 'NORMAL';
    return { id: first.id, name: first.name, amount: group.reduce((acc, it) => acc.plus(it.amount), ZERO), kind };
  });

  const collator = nameCollator();
  const ranked = merged.filter((m) => m.kind !== 'UNTAGGED').sort((a, b) => b.amount.cmp(a.amount) || collator.compare(a.name, b.name));
  const untaggedRaw = merged.find((m) => m.kind === 'UNTAGGED') ?? null;
  const total = ranked.reduce((acc, m) => acc.plus(m.amount), ZERO);

  if (mode === 'TAGS') {
    const amounts = [...ranked.map((m) => m.amount), ...(untaggedRaw ? [untaggedRaw.amount] : [])];
    const largest = amounts.reduce<Big | null>((max, a) => (max === null || a.gt(max) ? a : max), null);
    const relative = (amount: Big) =>
      largest === null || largest.lte(0) ? 0 : Math.min(1, Math.max(0, toChartNumber(amount) / toChartNumber(largest)));
    return {
      mode,
      currency: shown,
      total,
      rows: ranked.map((m) => ({ id: m.id, name: m.name, amount: m.amount, share: relative(m.amount), sliceIndex: null, kind: m.kind })),
      slices: [],
      untagged: untaggedRaw
        ? { id: null, name: untaggedRaw.name, amount: untaggedRaw.amount, share: relative(untaggedRaw.amount), sliceIndex: null, kind: untaggedRaw.kind }
        : null,
      omittedCurrencies: omitted,
    };
  }

  const shares = shareFractions(ranked.map((m) => toChartNumber(m.amount)));
  const fits = ranked.length <= MAX_INSIGHT_SLICES + 1;
  const named = fits ? ranked : ranked.slice(0, MAX_INSIGHT_SLICES);
  const slices: InsightSlice[] = named.map((m) => ({ id: m.id, name: m.name, amount: m.amount, isOther: false, kind: m.kind }));
  if (!fits) {
    const rest = ranked.slice(MAX_INSIGHT_SLICES).reduce((acc, m) => acc.plus(m.amount), ZERO);
    slices.push({ id: null, name: '', amount: rest, isOther: true, kind: 'NORMAL' });
  }
  return {
    mode,
    currency: shown,
    total,
    rows: ranked.map((m, index) => ({
      id: m.id,
      name: m.name,
      amount: m.amount,
      share: shares[index] ?? 0,
      sliceIndex: index < named.length ? index : null,
      kind: m.kind,
    })),
    slices,
    untagged: null,
    omittedCurrencies: omitted,
  };
}

/** The name a row or slice is shown with: the cash account and the untagged rest get their own labels. */
export function displayName(name: string, kind: InsightRowKind): string {
  if (kind === 'CASH') return t('insights_cash_account');
  if (kind === 'UNTAGGED') return t('insights_untagged');
  return name.trim() ? name : t('common_unknown');
}
