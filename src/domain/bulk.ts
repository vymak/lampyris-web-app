/*
 * Bulk edits of many transaction groups (the transaction table's "select and set category / budget / tags, or
 * delete"). Shared by data/remote and data/demo: what a change means for one group (planBulkChange) and the runner
 * that applies it to many groups with a concurrency limit and one result per group (runBulk).
 *
 * Firefly III has no API for this: v6.7.18 offers only POST /api/v1/data/bulk/transactions, whose query accepts just
 * {"where":{"account_id":N},"update":{"account_id":M}} (move every transaction of one account to another,
 * config/bulk.php), and DELETE /api/v1/data/destroy, which removes whole classes of data. So every group is updated
 * (PUT) or deleted on its own, and the caller gets which ones failed and why. Nothing is retried automatically.
 */
import { FireflyError, isAbort, isFireflyError, writeOutcomeUnknown } from './errors';
import type { TransactionGroup } from './models';

/** One change applied to every selected group. */
export type BulkChange =
  /** Sets the category of every split (by name; the server creates a missing one). null removes it. */
  | { kind: 'category'; categoryName: string | null }
  /** Sets the budget of every WITHDRAWAL split (budgets exist only on withdrawals). null removes it. */
  | { kind: 'budget'; budgetId: string | null }
  /** Adds the tags to every split (the server creates missing ones). */
  | { kind: 'addTags'; tags: string[] }
  /** Removes the tags (ignoring case) from every split. */
  | { kind: 'removeTags'; tags: string[] }
  /** Marks the splits [journalIds] as reconciled with the bank, or takes the mark off again. */
  | { kind: 'reconcile'; journalIds: readonly string[]; reconciled: boolean };

/**
 * done: changed or deleted; unchanged: nothing to change (e.g. it already had the category); skipped: the change
 * does not apply (see reason); failed: see error; cancelled: not started because the run was aborted.
 */
export type BulkItemStatus = 'done' | 'unchanged' | 'skipped' | 'failed' | 'cancelled';

/** noWithdrawal: a budget change on a group without withdrawal splits; alreadyDeleted: a delete answered 404. */
export type BulkSkipReason = 'noWithdrawal' | 'alreadyDeleted';

export interface BulkItemResult {
  /** The transaction group id. */
  id: string;
  status: BulkItemStatus;
  reason?: BulkSkipReason;
  /** Set when status is failed. */
  error?: FireflyError;
  /** The group after the change (done updates only). */
  group?: TransactionGroup;
}

/** One result per requested id, in the order of the ids (duplicate ids are processed once). */
export interface BulkResult {
  items: BulkItemResult[];
}

export interface BulkOptions {
  /** Groups processed at the same time (default 4, at least 1). */
  concurrency?: number;
  /** Called after every finished group. */
  onProgress?: (finished: number, total: number) => void;
  /** Groups not started when it fires are reported as cancelled; running requests finish. */
  signal?: AbortSignal;
  /**
   * After a group failed because the server cannot be reached or refuses the token, the groups not started yet are
   * reported as cancelled instead of each waiting for its own timeout.
   */
  stopWhenDisconnected?: boolean;
}

export const DEFAULT_BULK_CONCURRENCY = 4;

/** The new values of one split; a missing key keeps the stored value. */
export interface SplitPatch {
  journalId: string;
  /** "" removes the category. */
  categoryName?: string;
  /** "" removes the budget. */
  budgetId?: string;
  tags?: string[];
  reconciled?: boolean;
}

export type BulkPlan =
  | { status: 'change'; patches: SplitPatch[] }
  | { status: 'unchanged' }
  | { status: 'skipped'; reason: BulkSkipReason };

const clean = (values: string[]) => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const v = raw.trim();
    if (v && !seen.has(v.toLowerCase())) {
      seen.add(v.toLowerCase());
      out.push(v);
    }
  }
  return out;
};

/**
 * What [change] does to [group]: one patch per split that changes (splits that stay as they are get none). Only
 * withdrawals carry a budget, so a budget change on a group without withdrawals is skipped.
 */
export function planBulkChange(group: TransactionGroup, change: BulkChange): BulkPlan {
  const patches: SplitPatch[] = [];
  switch (change.kind) {
    case 'category': {
      const name = change.categoryName?.trim() || null;
      for (const s of group.splits) {
        const current = s.categoryName?.trim() || null;
        // The server matches category names exactly (case included), so a different case is a change.
        if (current !== name) patches.push({ journalId: s.journalId, categoryName: name ?? '' });
      }
      break;
    }
    case 'budget': {
      const id = change.budgetId?.trim() || null;
      const withdrawals = group.splits.filter((s) => s.type === 'WITHDRAWAL');
      if (withdrawals.length === 0) return { status: 'skipped', reason: 'noWithdrawal' };
      for (const s of withdrawals) if ((s.budgetId ?? null) !== id) patches.push({ journalId: s.journalId, budgetId: id ?? '' });
      break;
    }
    case 'addTags': {
      const add = clean(change.tags);
      for (const s of group.splits) {
        const have = new Set(s.tags.map((tag) => tag.toLowerCase()));
        const missing = add.filter((tag) => !have.has(tag.toLowerCase()));
        if (missing.length > 0) patches.push({ journalId: s.journalId, tags: [...s.tags, ...missing] });
      }
      break;
    }
    case 'removeTags': {
      const remove = new Set(clean(change.tags).map((tag) => tag.toLowerCase()));
      for (const s of group.splits) {
        const kept = s.tags.filter((tag) => !remove.has(tag.toLowerCase()));
        if (kept.length !== s.tags.length) patches.push({ journalId: s.journalId, tags: kept });
      }
      break;
    }
    case 'reconcile': {
      for (const s of group.splits) {
        if (change.journalIds.includes(s.journalId) && s.reconciled !== change.reconciled) patches.push({ journalId: s.journalId, reconciled: change.reconciled });
      }
      break;
    }
  }
  return patches.length > 0 ? { status: 'change', patches } : { status: 'unchanged' };
}

/** A failure of one group as a FireflyError (anything else becomes a 'server' error with its message). */
function asFireflyError(e: unknown): FireflyError {
  if (isFireflyError(e)) return e;
  return new FireflyError('server', e instanceof Error ? e.message : String(e), 0);
}

/**
 * Runs [work] for every distinct id, at most [options.concurrency] at once, and never throws for a single group:
 * its failure becomes a 'failed' result. The results keep the order of [ids].
 */
export async function runBulk(
  ids: readonly string[],
  work: (id: string) => Promise<Omit<BulkItemResult, 'id'>>,
  options: BulkOptions = {},
): Promise<BulkResult> {
  const unique = [...new Set(ids.filter((id) => id.trim() !== ''))];
  const results = new Array<BulkItemResult>(unique.length);
  const limit = Math.max(1, Math.floor(options.concurrency ?? DEFAULT_BULK_CONCURRENCY));
  let next = 0;
  let finished = 0;
  let disconnected = false;
  const worker = async () => {
    while (next < unique.length) {
      const index = next++;
      const id = unique[index];
      if (disconnected || options.signal?.aborted) {
        results[index] = { id, status: 'cancelled' };
      } else {
        try {
          results[index] = { id, ...(await work(id)) };
        } catch (e) {
          results[index] = isAbort(e) ? { id, status: 'cancelled' } : { id, status: 'failed', error: asFireflyError(e) };
        }
      }
      const kind = results[index].error?.kind;
      if (options.stopWhenDisconnected && (kind === 'network' || kind === 'unauthorized')) disconnected = true;
      finished++;
      try {
        options.onProgress?.(finished, unique.length);
      } catch (e) {
        console.error('Bulk progress listener failed', e);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, unique.length) }, worker));
  return { items: results };
}

export interface BulkCounts {
  done: number;
  unchanged: number;
  skipped: number;
  failed: number;
  cancelled: number;
}

export function bulkCounts(result: BulkResult): BulkCounts {
  const counts: BulkCounts = { done: 0, unchanged: 0, skipped: 0, failed: 0, cancelled: 0 };
  for (const item of result.items) counts[item.status]++;
  return counts;
}

/** The failed items (to show which ones and why, or to retry them). */
export const bulkFailures = (result: BulkResult) => result.items.filter((i) => i.status === 'failed');

/** Whether the run may have changed data: something was done, or a write failed in a way it may have been stored. */
export const bulkMayHaveChanged = (result: BulkResult) =>
  result.items.some((i) => i.status === 'done' || (i.status === 'failed' && i.error != null && writeOutcomeUnknown(i.error)));
