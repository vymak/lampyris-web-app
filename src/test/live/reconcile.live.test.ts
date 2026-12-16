/* Reconciliation against the Firefly III TEST user: marks, taking a mark off, the correction and the balances. */
import { describe, expect, it } from 'vitest';
import { dateOf, makeDateTime } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import { correctionDraft, reconcileRows, reconcileSums, unmarkedRows } from '@/screens/reconcile/reconcileLogic';
import { LIVE } from '../live';
import { expectAmount, liveKit } from '../liveKit';

describe.skipIf(!LIVE)('live: reconciliation', () => {
  const kit = liveKit();

  it('marks a statement, corrects the rest and undoes a mark', async () => {
    const k = kit();
    const checking = await k.asset('Reconcile account', '1000');
    const own = await k.withdrawal(checking, '100', k.name('reconcile one'), {}, false);
    const day = dateOf(k.now());
    const period = { start: day, end: day };
    const shop = k.name('Reconcile shop');
    const split = await k.create({
      type: 'WITHDRAWAL',
      applyRules: false,
      groupTitle: k.name('reconcile split'),
      splits: ['30', '20'].map((amount) => ({ date: k.now(), amount: new Big(amount), description: k.name(`reconcile ${amount}`), sourceId: checking.id, destinationName: shop })),
    });
    const load = async () => reconcileRows((await k.f.accountTransactions(checking.id, 1, day, day)).items, checking, period);
    const rows = await load();
    const opening = rows.find((r) => r.type === 'OPENING_BALANCE');
    const skipped = split.splits.find((s) => s.amount.eq(20))!.journalId;
    const choices = new Map([[skipped, false]]);
    const toMark = unmarkedRows(rows, choices);
    const result = await k.f.updateTransactions([...new Set(toMark.map((r) => r.groupId))], { kind: 'reconcile', journalIds: toMark.map((r) => r.journalId), reconciled: true });
    expect(result.items.every((i) => i.status === 'done')).toBe(true);
    // The opening balance of a new account is on its first statement too.
    expect(result.items).toHaveLength(opening ? 3 : 2);
    const marked = await load();
    expect(marked.filter((r) => !r.reconciled).map((r) => r.journalId)).toEqual([skipped]);
    expect((await k.f.transaction(split.id)).splits).toHaveLength(2);

    // No reconciliation account exists for a new account, so the correction is an ordinary deposit.
    expect(await k.f.reconciliationAccountId(checking)).toBeNull();
    const start = opening ? new Big(0) : new Big(1000);
    const { difference } = reconcileSums(marked, choices, start, new Big('872.5'), start);
    expectAmount(difference, '2.5');
    const correction = await k.create(correctionDraft(checking, difference, makeDateTime(day, 0, 0), k.name('reconcile correction'), null, k.name('Reconcile party')));
    expect(correction.splits[0]).toMatchObject({ type: 'DEPOSIT', reconciled: true });
    expectAmount((await k.f.account(checking.id)).balance, '852.5');

    await k.f.updateTransactions([own.id], { kind: 'reconcile', journalIds: [own.splits[0].journalId], reconciled: false });
    expect((await k.f.transaction(own.id)).splits[0].reconciled).toBe(false);
  });
});
