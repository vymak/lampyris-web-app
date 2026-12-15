import { describe, expect, it } from 'vitest';
import { nextOccurrence } from '@/domain/models';
import { addDays, dateOf, dayOfWeek, today } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import { LIVE } from '../live';
import { expectAmount, expectFireflyError, liveKit } from '../liveKit';

describe.skipIf(!LIVE)('live: recurring transactions', () => {
  const kit = liveKit();

  it('creates, pauses, updates and deletes a recurrence', async () => {
    const k = kit();
    const checking = await k.asset('Recurring');
    const landlord = await k.expense('Landlord');
    const category = await k.m.createCategory({ name: k.name('Rent category') });
    k.later(`category ${category.id}`, () => k.m.deleteCategory(category.id));
    const title = k.name('Rent');
    const notes = `${k.name('line 1')}\nline 2`;
    const recurrence = await k.m.createRecurrence({
      type: 'WITHDRAWAL',
      title,
      description: 'recurrence description',
      firstDate: addDays(today(), 1),
      repetitionType: 'monthly',
      repetitionMoment: '15',
      weekend: 4,
      amount: new Big('12000'),
      transactionDescription: k.name('rent'),
      sourceId: checking.id,
      destinationId: landlord.id,
      categoryId: category.id,
      active: true,
      applyRules: false,
      notes,
    });
    k.later(`recurrence ${recurrence.id}`, () => k.m.deleteRecurrence(recurrence.id));
    expect(recurrence.title).toBe(title);
    expect(recurrence.type).toBe('WITHDRAWAL');
    expect(recurrence.firstDate).toBe(addDays(today(), 1));
    expect(recurrence.applyRules).toBe(false);
    expect(recurrence.repetitions.length).toBe(1);
    expect(recurrence.repetitions[0].type).toBe('monthly');
    expect(recurrence.repetitions[0].moment).toBe('15');
    expect(recurrence.repetitions[0].weekend).toBe(4);
    expect(recurrence.transactions.length).toBe(1);
    const t = recurrence.transactions[0];
    expectAmount(t.amount, '12000', 'amount');
    expect(t.currency?.code, 'currency of the source account').toBe('CZK');
    expect(t.sourceId).toBe(checking.id);
    expect(t.destinationId).toBe(landlord.id);
    expect(t.categoryId).toBe(category.id);
    expect(nextOccurrence(recurrence)).not.toBeNull();
    expect(nextOccurrence(recurrence)!.slice(8, 10)).toMatch(/^(15|16|17)$/);

    const stored = await k.m.recurrence(recurrence.id);
    expect(stored.notes).toBe(notes);
    expect((await k.m.recurrences()).some((r) => r.id === recurrence.id)).toBe(true);

    const paused = await k.m.setRecurrenceActive(recurrence.id, false);
    expect(paused.active).toBe(false);
    expect((await k.m.recurrence(recurrence.id)).notes, 'pausing keeps the notes').toBe(notes);
    expect((await k.m.setRecurrenceActive(recurrence.id, true)).active).toBe(true);

    const newTitle = k.name('Rent 2');
    const updated = await k.m.updateRecurrence(recurrence.id, {
      type: 'WITHDRAWAL',
      title: newTitle,
      firstDate: recurrence.firstDate,
      repetitionType: 'weekly',
      repetitionMoment: '3',
      weekend: 1,
      transactionId: t.id,
      amount: new Big('12500'),
      transactionDescription: t.description,
      sourceId: checking.id,
      destinationId: landlord.id,
      notes,
      nrOfRepetitions: 5,
    });
    expect(updated.title).toBe(newTitle);
    expect(updated.repetitions[0].type).toBe('weekly');
    expect(updated.repetitions[0].moment).toBe('3');
    expect(updated.nrOfRepetitions).toBe(5);
    expectAmount(updated.transactions[0].amount, '12500', 'updated amount');
    expect(updated.transactions[0].id, 'the transaction was updated, not replaced').toBe(t.id);
    expect((await k.m.recurrence(recurrence.id)).notes).toBe(notes);
    // The type cannot change.
    await expectFireflyError(
      () => k.m.updateRecurrence(recurrence.id, { type: 'DEPOSIT', title: newTitle, firstDate: recurrence.firstDate, repetitionType: 'daily', repetitionMoment: '', amount: new Big('1'), transactionDescription: 'x', sourceId: landlord.id, destinationId: checking.id }),
      'validation',
    );

    await k.m.deleteRecurrence(recurrence.id);
    expect((await k.m.recurrences()).some((r) => r.id === recurrence.id)).toBe(false);
    await expectFireflyError(() => k.m.recurrence(recurrence.id), 'notFound');
  });

  it('a missed occurrence can be created now, once', async () => {
    const k = kit();
    const checking = await k.asset('Create now', '5000');
    const publisher = await k.expense('Publisher');
    // Weekly on the weekday of two days ago, starting the day before: that day is a missed occurrence and today is
    // none, so the server's cron cannot create anything during the test.
    const occurrence = addDays(today(), -2);
    const description = k.name('magazine');
    const recurrence = await k.m.createRecurrence({
      type: 'WITHDRAWAL',
      title: k.name('Create now'),
      firstDate: addDays(occurrence, -1),
      repetitionType: 'weekly',
      repetitionMoment: String(dayOfWeek(occurrence)),
      weekend: 1,
      amount: new Big('123.45'),
      currencyCode: 'CZK',
      transactionDescription: description,
      sourceId: checking.id,
      destinationId: publisher.id,
    });
    k.later(`recurrence ${recurrence.id}`, () => k.m.deleteRecurrence(recurrence.id));
    // Runs before the recurrence is deleted: whatever it created goes too.
    k.later(`transactions of recurrence ${recurrence.id}`, async () => {
      for (const g of (await k.m.recurrenceTransactions(recurrence.id, 1)).items) await k.f.deleteTransaction(g.id);
    });
    const latestBefore = (await k.m.recurrence(recurrence.id)).latestDate;

    expect(await k.m.triggerRecurrence(recurrence.id, addDays(occurrence, 1)), 'not an occurrence: nothing created').toEqual([]);
    const created = await k.m.triggerRecurrence(recurrence.id, occurrence);
    expect(created.length).toBe(1);
    const group = created[0];
    k.later(`transaction ${group.id}`, () => k.f.deleteTransaction(group.id));
    expect(group.splits[0].type).toBe('WITHDRAWAL');
    expect(group.splits[0].description).toBe(description);
    expectAmount(group.splits[0].amount, '123.45', 'created amount');
    expect(group.splits[0].sourceId).toBe(checking.id);
    expect(group.splits[0].destinationId).toBe(publisher.id);
    const day = dateOf(group.splits[0].date);
    expect(day >= addDays(today(), -1) && day <= addDays(today(), 1), `dated now, not on the occurrence: ${day}`).toBe(true);
    const listed = await k.m.recurrenceTransactions(recurrence.id, 1);
    expect(listed.items.map((g) => g.id)).toEqual([group.id]);
    expect(listed.total).toBe(1);
    expectAmount((await k.f.account(checking.id)).balance, '4876.55', 'balance after the created withdrawal');
    expect((await k.m.recurrence(recurrence.id)).latestDate, 'the trigger restores latest_date').toBe(latestBefore);

    expect(await k.m.triggerRecurrence(recurrence.id, occurrence), 'the same occurrence is not created twice').toEqual([]);
    await expectFireflyError(() => k.m.triggerRecurrence('999999999', occurrence), 'notFound');
    await expectFireflyError(() => k.m.triggerRecurrence(recurrence.id, '1960-01-01'), 'validation');
  });
});
