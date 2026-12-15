import { describe, expect, it } from 'vitest';
import { addDays, addMonths, dateOf, firstOfMonth, lastOfMonth, today } from '@/lib/dates';
import { Big, ZERO } from '@/lib/decimal';
import { LIVE } from '../live';
import { expectAmount, expectFireflyError, liveKit } from '../liveKit';

describe.skipIf(!LIVE)('live: subscriptions and piggy banks', () => {
  const kit = liveKit();

  it('creates, reads, updates and deletes a subscription and links a payment to it', async () => {
    const k = kit();
    const start = firstOfMonth(today());
    const end = lastOfMonth(today());
    const name = k.name('Phone plan');
    const subscription = await k.m.createSubscription({
      name,
      amountMin: new Big('449'),
      amountMax: new Big('449'),
      date: start,
      repeatFrequency: 'monthly',
      currencyCode: 'CZK',
      notes: 'subscription notes',
    });
    k.later(`subscription ${subscription.id}`, () => k.m.deleteSubscription(subscription.id));
    expect(subscription.name).toBe(name);
    expect(subscription.active).toBe(true);
    expect(subscription.repeatFrequency).toBe('monthly');
    expectAmount(subscription.amountMin, '449', 'min');

    const draft = await k.m.subscriptionDraft(subscription.id);
    expect(draft.name).toBe(name);
    expect(draft.date).toBe(start);
    expect(draft.repeatFrequency).toBe('monthly');
    expect(draft.notes).toBe('subscription notes');
    const renamed = k.name('Phone plan 2');
    const updated = await k.m.updateSubscription(subscription.id, { ...draft, name: renamed, amountMax: new Big('499'), skip: 0, endDate: addMonths(start, 12) });
    expect(updated.name).toBe(renamed);
    expectAmount(updated.amountMax, '499', 'max after update');
    expect(updated.endDate).toBe(addMonths(start, 12));

    const listed = (await k.f.subscriptions(start, end)).find((s) => s.id === subscription.id);
    expect(listed?.payDates).toEqual([start]);
    expect(listed?.paidDates).toEqual([]);

    // A withdrawal linked to the subscription counts as paid.
    const checking = await k.asset('Subscription account');
    const payment = await k.withdrawal(checking, '470', k.name('phone payment'), { subscriptionId: subscription.id });
    expect(payment.splits[0].subscriptionId).toBe(subscription.id);
    expect(payment.splits[0].subscriptionName).toBe(renamed);
    const paid = (await k.f.subscriptions(start, end)).find((s) => s.id === subscription.id);
    expect(paid?.paidDates.map((p) => p.transactionGroupId)).toEqual([payment.id]);
    expect(paid?.paidDates[0].date).toBe(dateOf(payment.splits[0].date));
    const summary = await k.f.summary(start, end);
    expect(summary.billsPaid.some((m) => m.currency.code === 'CZK' && m.amount.abs().gte(470))).toBe(true);

    // Deactivate, then delete: the payment stays (the server soft-deletes the subscription and keeps the journal's
    // bill_id, so the split may still carry the old id).
    const paused = await k.m.updateSubscription(subscription.id, { ...(await k.m.subscriptionDraft(subscription.id)), active: false });
    expect(paused.active).toBe(false);
    await k.m.deleteSubscription(subscription.id);
    expect((await k.f.subscriptions(start, end)).some((s) => s.id === subscription.id)).toBe(false);
    expectAmount((await k.f.transaction(payment.id)).splits[0].amount, '470', 'the payment stays');
  });

  it('creates a piggy bank, changes its amount (safe retry), updates and deletes it', async () => {
    const k = kit();
    const savings = await k.asset('Piggy savings', '20000', 'savingAsset');
    const second = await k.asset('Piggy second', '5000', 'savingAsset');
    const name = k.name('Holiday');
    const piggy = await k.m.createPiggyBank({
      name,
      accountIds: [savings.id],
      targetAmount: new Big('8000'),
      currencyId: savings.currency.id,
      startDate: today(),
      targetDate: addDays(today(), 200),
      notes: 'piggy notes',
    });
    k.later(`piggy bank ${piggy.id}`, () => k.m.deletePiggyBank(piggy.id));
    expect(piggy.name).toBe(name);
    expectAmount(piggy.targetAmount, '8000', 'target');
    expectAmount(piggy.currentAmount, '0', 'nothing saved yet');
    expect(piggy.accounts.map((a) => a.accountId)).toEqual([savings.id]);
    expect(piggy.targetDate).toBe(addDays(today(), 200));
    expect(piggy.currency.code).toBe('CZK');

    const added = await k.f.changePiggyBankAmount(piggy.id, savings.id, new Big('1500'), ZERO);
    expectAmount(added.currentAmount, '1500', 'after adding');
    expectAmount(added.leftToSave, '6500', 'left to save');
    // The same change again from the same starting point (its answer "was lost"): not applied twice.
    const retried = await k.f.changePiggyBankAmount(piggy.id, savings.id, new Big('1500'), ZERO);
    expectAmount(retried.currentAmount, '1500', 'retry not applied twice');
    const removed = await k.f.changePiggyBankAmount(piggy.id, savings.id, new Big('-500'), new Big('1500'));
    expectAmount(removed.currentAmount, '1000', 'after removing');
    // More than saved cannot be removed (checked before any write).
    await expectFireflyError(() => k.f.changePiggyBankAmount(piggy.id, savings.id, new Big('-5000')), 'validation');
    expectAmount((await k.f.piggyBanks()).find((p) => p.id === piggy.id)?.currentAmount, '1000', 'listed amount');

    const draft = await k.m.piggyBankDraft(piggy.id);
    expect(draft.accountIds).toEqual([savings.id]);
    expect(draft.notes).toBe('piggy notes');
    const renamed = k.name('Holiday 2');
    const updated = await k.m.updatePiggyBank(piggy.id, { ...draft, name: renamed, targetAmount: new Big('9000'), accountIds: [savings.id, second.id] });
    expect(updated.name).toBe(renamed);
    expectAmount(updated.targetAmount, '9000', 'new target');
    expectAmount(updated.currentAmount, '1000', 'saved amount kept after the update');
    expect(updated.accounts.map((a) => a.accountId).sort()).toEqual([savings.id, second.id].sort());
    const onSecond = await k.f.changePiggyBankAmount(piggy.id, second.id, new Big('250'));
    expectAmount(onSecond.currentAmount, '1250', 'saved on two accounts');
    expectAmount(onSecond.accounts.find((a) => a.accountId === second.id)?.currentAmount, '250', 'on the second account');

    await k.m.deletePiggyBank(piggy.id);
    expect((await k.f.piggyBanks()).some((p) => p.id === piggy.id)).toBe(false);
    expectAmount((await k.f.account(savings.id)).balance, '20000', 'a piggy bank never moves money');
  });
});
