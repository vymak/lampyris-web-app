/*
 * Bulk edits in the demo (the remote repository does one PUT or DELETE per group, see domain/bulk.ts). Like the
 * server, a missing category or tag is created by name, an unknown budget is a validation error, budgets are set on
 * withdrawal splits only and no rules run.
 */
import { planBulkChange, type BulkChange, type BulkItemResult } from '@/domain/bulk';
import { isFireflyError } from '@/domain/errors';
import type { TransactionGroup, TransactionSplit } from '@/domain/models';
import { t } from '@/i18n/i18n';
import { validation, type DemoLedger } from './ledger';

export function bulkUpdate(l: DemoLedger, id: string, change: BulkChange): Omit<BulkItemResult, 'id'> {
  const group = l.transaction(id);
  const plan = planBulkChange(group, change);
  if (plan.status === 'unchanged') return { status: 'unchanged' };
  if (plan.status === 'skipped') return { status: 'skipped', reason: plan.reason };
  if (change.kind === 'budget' && change.budgetId && !l.findBudget(change.budgetId)) {
    throw validation('transactions.0.budget_id', t('demo_budget_not_found', change.budgetId));
  }
  const patches = new Map(plan.patches.map((p) => [p.journalId, p]));
  const splits = group.splits.map((split): TransactionSplit => {
    const p = patches.get(split.journalId);
    if (!p) return split;
    const next = { ...split };
    if (p.categoryName !== undefined) {
      const category = p.categoryName ? l.categoryNamed(p.categoryName) : null;
      next.categoryId = category?.id ?? null;
      next.categoryName = category?.name ?? null;
    }
    if (p.budgetId !== undefined) {
      const budget = p.budgetId ? l.findBudget(p.budgetId) : null;
      next.budgetId = budget?.id ?? null;
      next.budgetName = budget?.name ?? null;
    }
    if (p.reconciled !== undefined) next.reconciled = p.reconciled;
    if (p.tags !== undefined) next.tags = p.tags.map((name) => l.tagNamed(name).name);
    return next;
  });
  const updated: TransactionGroup = { ...group, splits };
  l.replaceGroup(updated);
  return { status: 'done', group: updated };
}

export function bulkDelete(l: DemoLedger, id: string): Omit<BulkItemResult, 'id'> {
  try {
    l.deleteGroup(id);
    return { status: 'done' };
  } catch (e) {
    if (isFireflyError(e) && e.kind === 'notFound') return { status: 'skipped', reason: 'alreadyDeleted' };
    throw e;
  }
}
