import { describe, expect, it } from 'vitest';
import { addDays, dateOf, firstOfMonth, today } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import { LIVE } from '../live';
import { expectAmount, expectFireflyError, liveKit } from '../liveKit';

describe.skipIf(!LIVE)('live: categories, tags and object groups', () => {
  const kit = liveKit();

  it('creates, updates and deletes a category with its spending and earnings', async () => {
    const k = kit();
    const name = k.name('Category');
    const category = await k.m.createCategory({ name, notes: 'notes 1' });
    k.later(`category ${category.id}`, () => k.m.deleteCategory(category.id));
    expect(category.name).toBe(name);
    expect(category.notes).toBe('notes 1');
    const renamed = k.name('Category renamed');
    const updated = await k.m.updateCategory(category.id, { name: renamed, notes: 'notes 2' });
    expect(updated.name).toBe(renamed);
    expect(updated.notes).toBe('notes 2');

    const checking = await k.asset('Category account');
    const spent = await k.withdrawal(checking, '123.40', k.name('category purchase'), { categoryName: renamed });
    expect(spent.splits[0].categoryId).toBe(category.id);
    const earned = await k.create({
      type: 'DEPOSIT',
      splits: [{ date: k.now(), amount: new Big('50'), description: k.name('category income'), sourceName: k.name('Category payer'), destinationId: checking.id, categoryName: renamed }],
    });
    const day = dateOf(spent.splits[0].date);

    // A range (list endpoint sums) and a single day (insight sums).
    for (const [from, to] of [[addDays(day, -3), addDays(day, 3)], [day, day]]) {
      const listed = (await k.f.categories(from, to)).find((c) => c.id === category.id);
      expect(listed, `listed for ${from}..${to}`).toBeDefined();
      expect(listed!.spent.map((m) => [m.amount.abs().toFixed(), m.currency.code])).toEqual([['123.4', 'CZK']]);
      expect(listed!.earned.map((m) => [m.amount.abs().toFixed(), m.currency.code])).toEqual([['50', 'CZK']]);
    }
    const transactions = await k.f.categoryTransactions(category.id, 1, addDays(day, -1), addDays(day, 1));
    expect(transactions.items.map((g) => g.id).sort()).toEqual([spent.id, earned.id].sort());
    expectAmount((await k.f.expensesByCategory(day, day)).find((c) => c.id === category.id)?.amount, '123.40', 'expenses by category');

    await k.m.deleteCategory(category.id);
    expect((await k.f.categories(day, day)).some((c) => c.id === category.id)).toBe(false);
    expect((await k.f.transaction(spent.id)).splits[0].categoryId).toBeNull();
  });

  it('creates, renames and deletes a tag and lists its transactions', async () => {
    const k = kit();
    const name = k.name('tag');
    const tag = await k.m.createTag({ name, description: 'description 1', date: today() });
    k.later(`tag ${tag.id}`, () => k.m.deleteTag(tag.id));
    expect(tag.name).toBe(name);
    expect(tag.description).toBe('description 1');
    expect(tag.date).toBe(today());

    const renamed = k.name('tag renamed');
    const updated = await k.m.updateTag(tag.id, { name: renamed, description: 'description 2', date: null });
    expect(updated.name).toBe(renamed);
    expect(updated.description).toBe('description 2');
    expect(updated.date).toBeNull();
    expect((await k.f.tags()).find((t) => t.id === tag.id)?.name).toBe(renamed);

    const checking = await k.asset('Tag account');
    const tagged = await k.withdrawal(checking, '33', k.name('tagged purchase'), { tags: [renamed] });
    expect(tagged.splits[0].tags).toEqual([renamed]);
    expect((await k.m.tagTransactions(tag.id, 1)).items.map((g) => g.id)).toEqual([tagged.id]);
    const day = dateOf(tagged.splits[0].date);
    expectAmount((await k.x.expensesByTag(day, day)).find((t) => t.name === renamed)?.amount, '33', 'expenses by tag');

    await k.m.deleteTag(tag.id);
    expect((await k.f.tags()).some((t) => t.id === tag.id)).toBe(false);
    expect((await k.f.transaction(tagged.id)).splits[0].tags).toEqual([]);
  });

  it('object groups: created by a title, list their members, are renamed, reordered and deleted cleanly', async () => {
    const k = kit();
    const title = k.name('Group');
    const account = await k.asset('Grouped account');
    await k.m.updateAccount(account.id, { ...(await k.m.accountDraft(account.id)), groupTitle: title });
    const category = await k.m.createCategory({ name: k.name('Grouped category'), groupTitle: title });
    k.later(`category ${category.id}`, () => k.m.deleteCategory(category.id));
    const piggy = await k.m.createPiggyBank({ name: k.name('Grouped piggy'), accountIds: [account.id], targetAmount: new Big('100'), groupTitle: title });
    k.later(`piggy bank ${piggy.id}`, () => k.m.deletePiggyBank(piggy.id));
    const subscription = await k.m.createSubscription({
      name: k.name('Grouped subscription'),
      amountMin: new Big('10'),
      amountMax: new Big('20'),
      date: firstOfMonth(today()),
      repeatFrequency: 'monthly',
      currencyCode: 'CZK',
      groupTitle: title,
    });
    k.later(`subscription ${subscription.id}`, () => k.m.deleteSubscription(subscription.id));

    const group = (await k.m.objectGroups()).find((g) => g.title === title);
    expect(group, 'group created from the title').toBeDefined();
    k.later(`object group ${group!.id}`, () => k.m.deleteObjectGroup(group!.id));
    expect((await k.f.account(account.id)).groupTitle).toBe(title);
    expect((await k.f.account(account.id)).groupId).toBe(group!.id);

    const members = await k.m.objectGroupMembers(group!.id);
    expect(members.accounts.map((a) => a.id)).toEqual([account.id]);
    expect(members.categories.map((c) => c.id)).toEqual([category.id]);
    expect(members.piggyBanks.map((p) => p.id)).toEqual([piggy.id]);
    expect(members.subscriptions.map((s) => s.id)).toEqual([subscription.id]);

    const renamed = k.name('Group renamed');
    const updated = await k.m.updateObjectGroup(group!.id, renamed, 1);
    expect(updated.title).toBe(renamed);
    expect(updated.order).toBe(1);
    await expectFireflyError(() => k.m.updateObjectGroup(group!.id, '   '), 'validation');

    // Deleting the group detaches every member; they stay readable.
    await k.m.deleteObjectGroup(group!.id);
    expect((await k.m.objectGroups()).some((g) => g.id === group!.id)).toBe(false);
    const detached = await k.f.account(account.id);
    expect(detached.groupTitle).toBeNull();
    expect(detached.groupId).toBeNull();
    expect((await k.f.categories(today(), today())).find((c) => c.id === category.id)?.groupId).toBeNull();
    expect((await k.f.piggyBanks()).find((p) => p.id === piggy.id)?.groupId).toBeNull();
    expect((await k.f.subscriptions(today(), today())).find((s) => s.id === subscription.id)?.groupId).toBeNull();
    await k.f.accounts('asset'); // must not fail with HTTP 500 (orphan group links)
  });
});
