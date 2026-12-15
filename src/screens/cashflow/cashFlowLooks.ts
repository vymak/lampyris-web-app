/*
 * Turns a CashFlowData into what the river chart and the breakdown list draw: a name, a colour and a style for every
 * stream (Android: ui/cashflow/CashFlowRiver.kt). Colours: income and saved in the income colour, spent in the
 * expense colour, planned in the chart amber and left in budgets in the chart blue (both translucent with stripes:
 * not spent yet), budgets, categories and income sources in their stable chart colours.
 */
import { Big } from '@/lib/decimal';
import { NBSP, formatMoney, formatPercent } from '@/format/money';
import { t } from '@/i18n/i18n';
import type { RiverStream, RiverStreamStyle } from './RiverFlowChart';
import {
  type CashFlowBreakdown, type CashFlowData, type CashFlowStream, breakdownChildren, cashFlowTotal,
} from './cashFlowModels';

/** The fixed chart palette (theme.css --chart-1..8) and the slate of folded "Ostatní" slices. */
export const RIVER_PALETTE = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)', 'var(--chart-7)', 'var(--chart-8)'];
export const RIVER_OTHER_COLOR = 'var(--chart-other)';

/** Palette slots used for planned payments and the room left in budgets (amber and blue). */
const PLANNED_SLOT = 1;
const LEFT_SLOT = 6;

/** How one stream looks on the screen. */
export interface StreamLook {
  name: string;
  color: string;
  style: RiverStreamStyle;
}

/** Names and colours of every stream of a river, by key, plus the trunk colour. */
export class RiverLooks {
  constructor(private readonly looks: Map<string, StreamLook>, readonly trunk: string) {}
  get(key: string): StreamLook | undefined {
    return this.looks.get(key);
  }
  nameOf(key: string): string {
    return this.looks.get(key)?.name ?? '';
  }
  colorOf(key: string): string {
    return this.looks.get(key)?.color ?? this.trunk;
  }
}

/**
 * Stable palette slot of a name (FNV-1a of the trimmed, lower-case name; Android: stableColorIndex), so a category
 * keeps its colour across screens and periods.
 */
export function stableColorIndex(key: string, size: number): number {
  if (size <= 0) throw new Error('size must be positive');
  let hash = 0x811c9dc5 | 0;
  for (const unit of key.trim().toLowerCase().split('')) {
    hash = Math.imul(hash ^ unit.charCodeAt(0), 0x01000193);
  }
  return (hash >>> 0) % size;
}

/**
 * Distinct colours for chart slices: each name gets its stable palette slot unless an earlier slice took it, then
 * the next free slot. The "Ostatní" slices get otherColor.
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

/** A share 0..1 as "23 %"; a positive share below half a percent reads "< 1 %". */
export function formatShare(share: number): string {
  return share > 0 && share < 0.005 ? `<${NBSP}${formatPercent(1)}` : formatPercent(share * 100);
}

/** Share of part in whole as 0..1 (or above 1), 0 for an empty whole. */
export function shareOf(part: Big, whole: Big): number {
  return whole.lte(0) ? 0 : Number(part.div(whole).toString());
}

/** "Ostatní", or "Ostatní dohromady" when a real item is already called "Ostatní". */
export function otherSliceLabel(realNames: string[]): string {
  const plain = t('common_other');
  const clashes = realNames.some((n) => n.trim().toLowerCase() === plain.trim().toLowerCase());
  return clashes ? t('charts_other_combined') : plain;
}

/** The names and colours of all streams of data. */
export function riverLooks(data: CashFlowData): RiverLooks {
  const past = data.phase === 'PAST';
  const otherBudgets = otherSliceLabel((data.byBudget ?? []).filter((s) => s.kind === 'BUDGET').map((s) => s.name));
  const otherCategories = otherSliceLabel((data.byCategory ?? []).filter((s) => s.kind === 'CATEGORY').map((s) => s.name));
  const nameOf = (s: CashFlowStream): string => {
    switch (s.kind) {
      case 'SOURCE': case 'BUDGET': case 'CATEGORY': return s.name.trim() ? s.name : t('common_unknown');
      case 'CASH_SOURCE': return t('insights_cash_account');
      case 'OTHER_SOURCE': return t('cashflow_other_income');
      case 'INCOME_TOTAL': return t('common_income');
      case 'DEFICIT': return t(past ? 'cashflow_deficit' : 'cashflow_not_covered');
      case 'SAVED': return t(past ? 'cashflow_saved' : 'cashflow_projected');
      case 'SPENT': return t('common_spent');
      case 'PLANNED': return t('cashflow_planned');
      case 'LEFT': return t('cashflow_left');
      case 'UNBUDGETED': return t('common_no_budget');
      case 'UNCATEGORIZED': return t('common_no_category');
      case 'OTHER_CHILD': return s.key.startsWith('b:') ? otherBudgets : otherCategories;
    }
  };

  const looks = new Map<string, StreamLook>();
  const put = (s: CashFlowStream, color: string, style: RiverStreamStyle = 'SOLID') => {
    looks.set(s.key, { name: nameOf(s), color, style });
    for (const m of s.members) if (!looks.has(m.key)) looks.set(m.key, { name: nameOf(m), color, style });
  };

  // Tributaries: stable chart colours by name; the deficit hatched (coral when it really happened).
  const tributaries = data.sources.filter((s) => s.kind === 'SOURCE' || s.kind === 'CASH_SOURCE');
  const sourceColors = assignSliceColors(tributaries.map(nameOf), tributaries.map(() => false), RIVER_PALETTE, RIVER_OTHER_COLOR);
  tributaries.forEach((s, i) => put(s, sourceColors[i]));
  for (const s of data.sources) {
    if (s.kind === 'OTHER_SOURCE') put(s, RIVER_OTHER_COLOR);
    else if (s.kind === 'INCOME_TOTAL') put(s, 'var(--income)');
    else if (s.kind === 'DEFICIT') put(s, past ? 'var(--expense)' : 'var(--outline)', 'HATCHED');
  }
  for (const s of data.outflows) {
    if (s.kind === 'SAVED') put(s, 'var(--income)');
    else if (s.kind === 'SPENT') put(s, 'var(--expense)');
    else if (s.kind === 'PLANNED') put(s, RIVER_PALETTE[PLANNED_SLOT], 'RESERVED');
    else if (s.kind === 'LEFT') put(s, RIVER_PALETTE[LEFT_SLOT], 'RESERVED');
  }
  for (const children of [data.byBudget, data.byCategory]) {
    if (!children) continue;
    const named = children.filter((s) => s.kind === 'BUDGET' || s.kind === 'CATEGORY' || s.kind === 'OTHER_CHILD');
    const colors = assignSliceColors(named.map(nameOf), named.map((s) => s.kind === 'OTHER_CHILD'), RIVER_PALETTE, RIVER_OTHER_COLOR);
    named.forEach((s, i) => put(s, colors[i]));
    children.filter((s) => s.kind === 'UNBUDGETED' || s.kind === 'UNCATEGORIZED').forEach((s) => put(s, 'var(--outline)'));
  }
  return new RiverLooks(looks, 'var(--income)');
}

/**
 * The value text under a stream of the chart: a whole amount ("28 000 Kč"), or the share of the river while amounts
 * are hidden (so the chart does not fill with "••• Kč").
 */
export function riverValueText(data: CashFlowData, hidden: boolean): (amount: Big) => string {
  const whole = { ...data.currency, decimals: 0 };
  const total = cashFlowTotal(data);
  return (amount) => (hidden ? formatShare(shareOf(amount, total)) : formatMoney(amount.round(0, Big.roundHalfUp), whole));
}

/** The chart's streams: sources and outflows, the spent stream with the children of breakdown. */
export function riverStreams(data: CashFlowData, looks: RiverLooks, breakdown: CashFlowBreakdown, hidden: boolean): { sources: RiverStream[]; outflows: RiverStream[] } {
  const valueText = riverValueText(data, hidden);
  const toStream = (item: CashFlowStream, children: RiverStream[] = []): RiverStream => {
    const look = looks.get(item.key);
    const over = item.overspent;
    return {
      key: item.key,
      value: Number(item.amount.toString()),
      label: look?.name ?? '',
      valueText: valueText(item.amount),
      color: look?.color ?? looks.trunk,
      style: look?.style ?? 'SOLID',
      hatchedFraction: over && item.amount.gt(0) ? Math.min(Math.max(shareOf(over, item.amount), 0), 1) : 0,
      children,
    };
  };
  const children = breakdownChildren(data, breakdown);
  return {
    sources: data.sources.map((s) => toStream(s)),
    outflows: data.outflows.map((s) => (s.kind === 'SPENT' && children ? toStream(s, children.map((c) => toStream(c))) : toStream(s))),
  };
}
