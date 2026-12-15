import { describe, expect, it } from 'vitest';
import { dateOf, firstOfMonth, lastOfMonth, today } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import { LIVE } from '../live';
import { expectAmount, expectFireflyError, liveKit } from '../liveKit';

describe.skipIf(!LIVE)('live: budgets and budget limits', () => {
  const kit = liveKit();

  it('creates, reads, updates and deletes a budget with a monthly limit and spending', async () => {
    const k = kit();
    const start = firstOfMonth(today());
    const end = lastOfMonth(today());
    const name = k.name('Budget');
    const budget = await k.m.createBudget({ name, notes: 'budget notes' });
    k.later(`budget ${budget.id}`, () => k.m.deleteBudget(budget.id));
    expect(budget.name).toBe(name);
    expect(budget.active).toBe(true);
    expect((await k.m.budget(budget.id)).notes).toBe('budget notes');
    const draft = await k.m.budgetDraft(budget.id);
    expect(draft.name).toBe(name);
    expect(draft.autoBudgetType).toBe('none');

    // Limit for exactly this month: create, update in place, read.
    const created = await k.m.setBudgetLimit(budget.id, start, end, new Big('5000'));
    expectAmount(created?.amount, '5000', 'created limit');
    expect(created?.start).toBe(start);
    expect(created?.end).toBe(end);
    expect(created?.currency.code).toBe('CZK');
    const updated = await k.m.setBudgetLimit(budget.id, start, end, new Big('6500'));
    expectAmount(updated?.amount, '6500', 'updated limit');
    expect(updated?.id).toBe(created?.id);

    const checking = await k.asset('Budget account');
    const spent = await k.withdrawal(checking, '420', k.name('budget purchase'), { budgetId: budget.id });
    expect(spent.splits[0].budgetId).toBe(budget.id);
    expect(spent.splits[0].budgetName).toBe(name);

    const listed = (await k.f.budgets(start, end)).find((b) => b.id === budget.id);
    expect(listed).toBeDefined();
    expect(listed!.limits.map((l) => l.amount.toFixed())).toEqual(['6500']);
    expectAmount(listed!.limits[0].spent, '420', 'spent against the limit');
    expect(listed!.spent.map((s) => [s.amount.toFixed(), s.currency.code])).toEqual([['420', 'CZK']]);

    const day = dateOf(spent.splits[0].date);
    expect((await k.f.budgets(day, day)).find((b) => b.id === budget.id)?.spent.map((s) => s.amount.toFixed())).toEqual(['420']);
    expect((await k.f.budgetTransactions(budget.id, 1, start, end)).items.map((g) => g.id)).toEqual([spent.id]);
    const byBudget = await k.f.expensesByBudget(day, day);
    expectAmount(byBudget.find((b) => b.id === budget.id)?.amount, '420', 'expenses by budget');
    expect((await k.f.autocompleteBudgets('')).map((b) => b.id)).toContain(budget.id);
    expect((await k.f.autocompleteBudgets(name)).map((b) => b.name)).toEqual([name]);

    // Removing the limit.
    expect(await k.m.setBudgetLimit(budget.id, start, end, null)).toBeNull();
    expect((await k.f.budgets(start, end)).find((b) => b.id === budget.id)?.limits).toEqual([]);

    // Auto budget, rename, deactivate.
    const renamed = k.name('Budget renamed');
    const auto = await k.m.updateBudget(budget.id, {
      name: renamed,
      notes: 'changed',
      autoBudgetType: 'reset',
      autoBudgetAmount: new Big('3000'),
      autoBudgetPeriod: 'monthly',
      autoBudgetCurrencyCode: 'CZK',
    });
    expect(auto.name).toBe(renamed);
    const autoDraft = await k.m.budgetDraft(budget.id);
    expect(autoDraft.autoBudgetType).toBe('reset');
    expectAmount(autoDraft.autoBudgetAmount, '3000', 'auto budget amount');
    expect(autoDraft.autoBudgetPeriod).toBe('monthly');
    expect(autoDraft.notes).toBe('changed');

    const off = await k.m.updateBudget(budget.id, { ...autoDraft, autoBudgetType: 'none', active: false });
    expect(off.active).toBe(false);
    expect((await k.m.budgetDraft(budget.id)).autoBudgetType).toBe('none');
    expect((await k.f.autocompleteBudgets('')).map((b) => b.id), 'inactive budgets are not suggested').not.toContain(budget.id);
    expect((await k.f.budgets(start, end)).some((b) => b.id === budget.id && !b.active), 'inactive budgets are listed').toBe(true);

    await k.m.deleteBudget(budget.id);
    await expectFireflyError(() => k.m.budget(budget.id), 'notFound');
    expect((await k.f.transaction(spent.id)).splits[0].budgetId, 'the transaction stays without a budget').toBeNull();
  });
});
