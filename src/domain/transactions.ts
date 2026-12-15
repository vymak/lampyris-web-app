/*
 * Helpers on transaction groups (Android: TransactionGroup's properties, TransactionPaging.kt and the signedAmount /
 * counterpartyText helpers of ui/components).
 */
import { ZERO, type Big } from '@/lib/decimal';
import type { TransactionGroup, TransactionSplit, TransactionType } from './models';

export const firstSplit = (g: TransactionGroup): TransactionSplit => g.splits[0];
export const groupType = (g: TransactionGroup): TransactionType => g.splits[0].type;
export const groupDate = (g: TransactionGroup) => g.splits[0].date;
export const isSplit = (g: TransactionGroup) => g.splits.length > 1;

/** Group title for split transactions, else the description of the only split. */
export function displayTitle(g: TransactionGroup): string {
  return g.title && g.title.trim() && isSplit(g) ? g.title : g.splits[0].description;
}

/** Sum of the split amounts (positive) in the currency of the first split. */
export function totalAmount(g: TransactionGroup): Big {
  const code = g.splits[0].currency.code;
  return g.splits.filter((s) => s.currency.code === code).reduce((acc, s) => acc.plus(s.amount), ZERO);
}

/**
 * The split's amount with the sign it has for the account [perspectiveAccountId] (money in positive, out negative),
 * or without one: withdrawals negative, everything else positive.
 */
export function splitSignedAmount(split: TransactionSplit, perspectiveAccountId?: string | null): Big {
  const positive = split.amount.abs();
  if (perspectiveAccountId != null && split.destinationId === perspectiveAccountId) return positive;
  if (perspectiveAccountId != null && split.sourceId === perspectiveAccountId) return positive.neg();
  return split.type === 'WITHDRAWAL' ? positive.neg() : positive;
}

/** Sum of the signed amounts of the splits in the first split's currency. */
export function groupSignedAmount(g: TransactionGroup, perspectiveAccountId?: string | null): Big {
  const code = g.splits[0].currency.code;
  return g.splits
    .filter((s) => s.currency.code === code)
    .reduce((acc, s) => acc.plus(splitSignedAmount(s, perspectiveAccountId)), ZERO);
}

/** "→ Supermarket" for a withdrawal, "← Employer" for a deposit, "A → B" for a transfer. */
export function counterpartyText(split: TransactionSplit, perspectiveAccountId?: string | null): string | null {
  const source = split.sourceName?.trim() ? split.sourceName : null;
  const destination = split.destinationName?.trim() ? split.destinationName : null;
  if (perspectiveAccountId != null) {
    if (split.sourceId === perspectiveAccountId) return destination ? `→ ${destination}` : null;
    if (split.destinationId === perspectiveAccountId) return source ? `← ${source}` : null;
  }
  if (split.type === 'WITHDRAWAL') return destination ? `→ ${destination}` : null;
  if (split.type === 'DEPOSIT') return source ? `← ${source}` : null;
  if (source && destination) return `${source} → ${destination}`;
  if (destination) return `→ ${destination}`;
  if (source) return `← ${source}`;
  return null;
}

function mergedWith(a: TransactionGroup, b: TransactionGroup): TransactionGroup {
  if (a.id !== b.id || a === b) return a;
  const known = new Set(a.splits.map((s) => s.journalId).filter(Boolean));
  const added = b.splits.filter((s) => (s.journalId ? !known.has(s.journalId) : !a.splits.includes(s)));
  if (added.length === 0 && (a.title !== null || b.title === null)) return a;
  return {
    ...a,
    title: a.title ?? b.title,
    splits: [...a.splits, ...added].map((s, i) => [s, i] as const).sort((x, y) => x[0].order - y[0].order || x[1] - y[1]).map(([s]) => s),
  };
}

/**
 * Appends a loaded page to the groups loaded so far. Firefly III pages by split, so a split group can come back on
 * several pages, each time with only some of its splits: a known group gets the missing splits and keeps its place.
 */
export function mergePage(loaded: TransactionGroup[], page: TransactionGroup[]): TransactionGroup[] {
  if (page.length === 0) return loaded;
  const merged = new Map<string, TransactionGroup>();
  for (const g of [...loaded, ...page]) {
    const existing = merged.get(g.id);
    merged.set(g.id, existing ? mergedWith(existing, g) : g);
  }
  return [...merged.values()];
}
