/*
 * The Android DemoManagementRepositoryTest, ported (rules, recurrences and their trigger, accounts, budgets,
 * categories, tags, object groups, subscriptions, piggy banks), plus the demo extras and attachments.
 */
process.env.TZ = 'Europe/Prague';

import { beforeEach, describe, expect, it } from 'vitest';
import { Big, ZERO } from '@/lib/decimal';
import { addDays, dateOf, dayOfWeek } from '@/lib/dates';
import { FireflyError } from '@/domain/errors';
import type { DataSource } from '@/domain/repository';
import type { RecurrenceDraft, RuleAction, RuleDraft, RuleTrigger, TransactionGroup } from '@/domain/models';
import { setLanguageForTests } from '@/i18n/i18n';
import { createDemoDataSourceWith } from './dataSource';
import { EXPORT_COLUMNS } from './extras';
import { DemoSeed } from './seed';

const TODAY = '2026-12-10';
const MONTH_START = '2026-12-01';
const MONTH_END = '2026-12-31';
const HISTORY_START = '2026-08-01';

function fixture() {
  const ds: DataSource = createDemoDataSourceWith({ today: () => TODAY, latencyMs: 0 });
  const counter = { emissions: 0 };
  ds.changes.subscribe(() => counter.emissions++);
  return { ds, f: ds.firefly, m: ds.management, counter };
}

async function allTransactions(ds: DataSource): Promise<TransactionGroup[]> {
  const result: TransactionGroup[] = [];
  for (let page = 1; ; page++) {
    const current = await ds.firefly.transactions(page);
    result.push(...current.items);
    if (current.currentPage >= current.totalPages) return result;
  }
}

async function failure(promise: Promise<unknown>): Promise<FireflyError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(FireflyError);
  return error as FireflyError;
}

async function invalid(promise: Promise<unknown>, ...keys: string[]): Promise<void> {
  const error = await failure(promise);
  expect(error.kind).toBe('validation');
  for (const key of keys) expect(error.fieldErrors[key], `${key} in ${JSON.stringify(error.fieldErrors)}`).toBeDefined();
}

async function notFound(promise: Promise<unknown>): Promise<void> {
  expect((await failure(promise)).kind).toBe('notFound');
}

const same = (expected: Big | string | number, actual: Big | null | undefined) => {
  expect(actual, `expected ${expected}`).not.toBeNull();
  expect(actual!.eq(expected), `expected ${expected} but was ${actual}`).toBe(true);
};

const trigger = (type: string, value: string, o: Partial<RuleTrigger> = {}): RuleTrigger => ({
  type, value, prohibited: false, active: true, stopProcessing: false, ...o,
});
const action = (type: string, value: string): RuleAction => ({ type, value, active: true, stopProcessing: false });

beforeEach(() => setLanguageForTests('cs'));

describe('rules', () => {
  it('seeded rules test and apply', async () => {
    const { ds, f, m, counter } = fixture();
    expect((await m.ruleGroups()).map((g) => g.title)).toEqual([DemoSeed.RULE_GROUP_DEFAULT, DemoSeed.RULE_GROUP_SHOPPING]);
    const rules = await m.rules();
    expect(rules.length).toBe(7);
    expect(rules.map((r) => r.order)).toEqual([1, 2, 3, 4, 1, 2, 3]);

    const small = rules.find((r) => r.title === DemoSeed.RULE_SMALL_PURCHASES)!;
    expect(small.moment).toBe('manual-activation');
    const preview = await m.testRule(small.id, HISTORY_START, TODAY);
    expect(preview.length).toBeGreaterThan(0);
    for (const g of preview) expect(g.splits.some((s) => s.type === 'WITHDRAWAL' && s.categoryId == null && s.amount.lte(200))).toBe(true);
    expect(counter.emissions).toBe(0);
    expect(await m.testRule(small.id, HISTORY_START, TODAY)).toEqual(preview);
    expect(await m.testRule(small.id, addDays(TODAY, 1), addDays(TODAY, 30))).toEqual([]);

    await m.applyRule(small.id, HISTORY_START, TODAY);
    expect(counter.emissions).toBe(1);
    for (const g of preview) expect((await f.transaction(g.id)).splits[0].categoryName).toBe(DemoSeed.CAT_OTHER);
    expect(await m.testRule(small.id, HISTORY_START, TODAY)).toEqual([]);

    // Prohibited trigger: fuel bought on the holiday (tag "dovolená") is excluded.
    const fuel = await m.testRule(rules.find((r) => r.title === 'Tankování mimo dovolenou')!.id, HISTORY_START, TODAY);
    expect(fuel.length).toBeGreaterThan(0);
    expect(fuel.every((g) => g.splits.some((s) => s.description.includes('Tankování')))).toBe(true);
    expect(fuel.some((g) => g.splits.some((s) => s.tags.includes(DemoSeed.TAG_HOLIDAY)))).toBe(false);
    const allFuel = (await allTransactions(ds)).filter((g) => g.splits.some((s) => s.description.includes('Tankování')));
    expect(fuel.length).toBe(allFuel.filter((g) => g.splits.every((s) => !s.tags.includes(DemoSeed.TAG_HOLIDAY))).length);

    // Non-strict: any trigger is enough.
    const supermarket = await m.testRule(rules.find((r) => r.title === 'Supermarket')!.id, HISTORY_START, TODAY);
    expect(supermarket.length).toBeGreaterThan(0);
    expect(supermarket.every((g) => g.splits.some((s) => s.destinationName!.includes('Supermarket') || s.description.includes('Supermarket')))).toBe(true);

    // A group test is the union of its rules.
    const shopping = (await m.ruleGroups()).find((g) => g.title === DemoSeed.RULE_GROUP_SHOPPING)!;
    const union = new Set<string>();
    for (const r of rules.filter((x) => x.groupId === shopping.id)) for (const g of await m.testRule(r.id, HISTORY_START, TODAY)) union.add(g.id);
    expect(new Set((await m.testRuleGroup(shopping.id, HISTORY_START, TODAY)).map((g) => g.id))).toEqual(union);
    await notFound(m.testRule('999', HISTORY_START, TODAY));
  });

  it('rule create, validation, apply, move and delete', async () => {
    const { f, m } = fixture();
    const shopping = (await m.ruleGroups()).find((g) => g.title === DemoSeed.RULE_GROUP_SHOPPING)!;
    const coffee = trigger('description_contains', 'Káva');
    const draft = (o: Partial<RuleDraft> = {}): RuleDraft => ({
      groupId: shopping.id,
      title: 'Kavárny',
      triggers: [coffee, trigger('amount_more', '100')],
      actions: [action('add_tag', 'kavárna')],
      ...o,
    });
    await invalid(m.createRule(draft({ triggers: [{ ...coffee, active: false }] })), 'triggers.0.active');
    await invalid(m.createRule(draft({ actions: [] })), 'title');
    await invalid(m.createRule(draft({ triggers: [] })), 'title');
    await invalid(m.createRule(draft({ actions: [action('set_budget', 'Neexistuje')] })), 'actions.0.value');
    await invalid(m.createRule(draft({ actions: [action('append_description', '!')] })), 'actions.0.type');
    await invalid(m.createRule(draft({ triggers: [trigger('no_such_trigger', 'x')] })), 'triggers.0.type');
    await invalid(m.createRule(draft({ triggers: [trigger('amount_more', 'sto')] })), 'triggers.0.value');
    await invalid(m.createRule(draft({ triggers: [trigger('description_is', ' ')] })), 'triggers.0.value');
    await invalid(m.createRule(draft({ title: 'pekárna' })), 'title');
    await invalid(m.createRule(draft({ groupId: '999' })), 'rule_group_id');

    const rule = await m.createRule(draft({ triggers: [coffee, trigger('amount_more', '100'), trigger('has_no_tag', 'true')] }));
    expect(rule.order).toBe(4);
    expect(rule.groupTitle).toBe(shopping.title);
    await invalid(m.createRule(draft({ title: 'X', triggers: [trigger('has_no_tag', 'ano')] })), 'triggers.0.value');
    const matches = await m.testRule(rule.id, HISTORY_START, TODAY);
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.every((g) => g.splits.some((s) => s.description.toLowerCase().includes('káva') && s.amount.gte(100)))).toBe(true);

    await m.applyRule(rule.id, HISTORY_START, TODAY);
    expect((await f.tags()).some((x) => x.name === 'kavárna')).toBe(true);
    for (const g of matches) expect((await f.transaction(g.id)).splits[0].tags).toContain('kavárna');

    const inactive = await m.updateRule(rule.id, draft({ active: false, actions: [action('set_description', 'Kafe')] }));
    expect(inactive.active).toBe(false);
    await m.applyRule(rule.id, HISTORY_START, TODAY);
    for (const g of matches) expect((await f.transaction(g.id)).splits[0].description).not.toBe('Kafe');

    await m.moveRule(rule.id, -1);
    expect((await m.rules()).filter((r) => r.groupId === shopping.id).map((r) => r.title)).toEqual([
      'Supermarket', 'Pekárna', 'Kavárny', 'Tankování mimo dovolenou',
    ]);
    await m.moveRule(rule.id, -10);
    expect((await m.rules()).filter((r) => r.groupId === shopping.id).map((r) => r.order)).toEqual([1, 2, 3, 4]);
    expect((await m.rules()).find((r) => r.groupId === shopping.id)!.title).toBe('Kavárny');

    const newGroup = await m.createRuleGroup({ title: 'Ostatní pravidla', description: 'Pokusy' });
    expect(newGroup.order).toBe(3);
    await invalid(m.createRuleGroup({ title: 'nákupy' }), 'title');
    const moved = await m.updateRule(rule.id, draft({ groupId: newGroup.id }));
    expect(moved.order).toBe(1);
    expect((await m.rules()).filter((r) => r.groupId === shopping.id).map((r) => r.order)).toEqual([1, 2, 3]);

    await m.deleteRule(rule.id);
    await notFound(m.rule(rule.id));
    const defaults = (await m.ruleGroups()).find((g) => g.title === DemoSeed.RULE_GROUP_DEFAULT)!;
    await m.deleteRuleGroup(defaults.id);
    expect((await m.ruleGroups()).map((g) => [g.title, g.order])).toEqual([[DemoSeed.RULE_GROUP_SHOPPING, 1], ['Ostatní pravidla', 2]]);
    expect(await m.testRuleGroup(newGroup.id, HISTORY_START, TODAY)).toEqual([]);
  });
});

describe('recurrences', () => {
  it('seeded recurrences have next occurrences with weekend handling', async () => {
    const { f, m } = fixture();
    const recurrences = await m.recurrences();
    expect(recurrences.map((r) => r.title)).toEqual([
      DemoSeed.RECURRENCE_POCKET_MONEY, DemoSeed.RECURRENCE_PHONE, DemoSeed.RECURRENCE_MORTGAGE, DemoSeed.RECURRENCE_INSURANCE,
    ]);
    const phone = recurrences.find((r) => r.title === DemoSeed.RECURRENCE_PHONE)!;
    expect(phone.repetitions[0].weekend).toBe(3);
    // 12 December 2026 is a Saturday, so it moves to Friday the 11th.
    expect(phone.repetitions[0].occurrences).toEqual(['2026-12-11', '2027-01-12', '2027-02-12', '2027-03-12', '2027-04-12']);
    expect(phone.repetitions[0].description).toBe('Každý měsíc, 12. den');
    expect(phone.transactions[0].subscriptionName).toBe('Mobilní tarif');
    expect(phone.transactions[0].sourceName).toBe(DemoSeed.CHECKING);
    const insurance = recurrences.find((r) => r.title === DemoSeed.RECURRENCE_INSURANCE)!;
    expect(insurance.repetitions[0].occurrences).toEqual(['2027-09-22', '2028-09-22', '2029-09-24', '2030-09-23', '2031-09-22']);
    const pocket = recurrences[0];
    expect(pocket.repetitions[0].occurrences.length).toBe(5);
    expect(pocket.repetitions[0].occurrences.every((d) => dayOfWeek(d) === 5 && d > TODAY)).toBe(true);
    expect(pocket.repetitions[0].description).toBe('Každý týden v pátek');
    const mortgage = recurrences.find((r) => r.title === DemoSeed.RECURRENCE_MORTGAGE)!;
    expect(mortgage.latestDate).toBe('2026-11-15');
    expect(mortgage.repetitions[0].occurrences[0]).toBe('2026-12-15');
    const history = await m.recurrenceTransactions(mortgage.id, 1);
    expect(history.total).toBe(4);
    expect(history.items.every((g) => g.splits[0].description === 'Splátka hypotéky')).toBe(true);
    expect(await m.recurrence(mortgage.id)).toEqual(mortgage);
    expect((await f.searchTransactions('Splátka hypotéky', 1)).total).toBeGreaterThanOrEqual(4);
    await notFound(m.recurrence('999'));
  });

  it('occurrences honour weekend handling, skip and count', async () => {
    const { f, m } = fixture();
    const pocket = (await f.accounts('expense')).find((a) => a.name === 'Kapesné')!;
    const draft = (o: Partial<RecurrenceDraft> = {}): RecurrenceDraft => ({
      type: 'WITHDRAWAL',
      title: 'Nájem garáže',
      firstDate: '2027-01-01',
      repetitionType: 'monthly',
      repetitionMoment: '31',
      weekend: 2,
      amount: new Big(1500),
      transactionDescription: 'Nájem garáže',
      sourceId: '1',
      destinationId: pocket.id,
      ...o,
    });
    const occurrences = async (o: Partial<RecurrenceDraft>) => (await m.createRecurrence(draft(o))).repetitions[0].occurrences;
    expect(await occurrences({})).toEqual(['2027-03-31', '2027-04-30', '2027-05-31', '2027-06-30', '2027-08-31']);
    expect(await occurrences({ weekend: 4, title: 'Pondělí' })).toEqual(['2027-02-01', '2027-03-01', '2027-03-31', '2027-04-30', '2027-05-31']);
    expect((await occurrences({ weekend: 3, title: 'Pátek' }))[0]).toBe('2027-01-29');
    expect(await occurrences({ weekend: 1, title: 'Třikrát', nrOfRepetitions: 3 })).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
    expect((await occurrences({ weekend: 1, title: 'Do dubna', repeatUntil: '2027-04-15' })).length).toBe(3);
    const ndom = await m.createRecurrence(draft({ repetitionType: 'ndom', repetitionMoment: '2,3', title: 'Druhá středa' }));
    expect(ndom.repetitions[0].occurrences).toEqual(['2027-01-13', '2027-02-10', '2027-03-10', '2027-04-14', '2027-05-12']);
    expect(ndom.repetitions[0].description).toBe('Každý měsíc, 2. středa');
    const everyOther = await m.createRecurrence(
      draft({ repetitionType: 'weekly', repetitionMoment: '1', title: 'Ob týden', firstDate: TODAY, repetitionSkip: 1 }),
    );
    expect(everyOther.repetitions[0].occurrences).toEqual(['2026-12-14', '2026-12-28', '2027-01-11', '2027-01-25', '2027-02-08']);
    expect(everyOther.repetitions[0].description).toBe('Každý 2. týden v pondělí');
    expect(await occurrences({ repetitionType: 'daily', repetitionMoment: '', weekend: 1, title: 'Denně', firstDate: TODAY })).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => addDays(TODAY, n)),
    );
    const workdays = [11, 14, 15, 16, 17, 18, 21, 22, 23].map((d) => `2026-12-${d}`);
    expect(await occurrences({ repetitionType: 'daily', repetitionMoment: '', title: 'Pracovní dny', firstDate: TODAY })).toEqual(workdays);
    expect(await occurrences({ repetitionType: 'daily', repetitionMoment: '', weekend: 4, title: 'Posun', firstDate: TODAY })).toEqual(workdays);
    expect((await m.recurrences()).length).toBe(4 + 10);
  });

  it('validation, update and delete', async () => {
    const { ds, f, m } = fixture();
    const supermarket = (await f.accounts('expense')).find((a) => a.name === 'Supermarket Lípa')!;
    const groceries = (await f.categories(MONTH_START, MONTH_END)).find((c) => c.name === DemoSeed.CAT_GROCERIES)!;
    const draft: RecurrenceDraft = {
      type: 'WITHDRAWAL',
      title: 'Týdenní nákup',
      firstDate: TODAY,
      repetitionType: 'weekly',
      repetitionMoment: '6',
      amount: new Big(1200),
      transactionDescription: 'Nákup potravin',
      sourceId: '1',
      destinationId: supermarket.id,
      categoryId: groceries.id,
      tags: ['nákup', ' ', 'NÁKUP'],
    };
    await invalid(m.createRecurrence({ ...draft, repeatUntil: '2027-12-10', nrOfRepetitions: 5 }), 'repeat_until', 'nr_of_repetitions');
    await invalid(m.createRecurrence({ ...draft, repetitionMoment: '8' }), 'repetitions.0.moment');
    await invalid(m.createRecurrence({ ...draft, sourceId: supermarket.id, destinationId: '1' }), 'transactions.0.source_id');
    await invalid(m.createRecurrence({ ...draft, type: 'TRANSFER', destinationId: '5' }), 'transactions.0.foreign_amount');
    await invalid(m.createRecurrence({ ...draft, title: 'mobilní TARIF' }), 'title');
    await invalid(m.createRecurrence({ ...draft, amount: ZERO, transactionDescription: '' }), 'transactions.0.amount', 'transactions.0.description');
    await invalid(m.createRecurrence({ ...draft, categoryId: '999', nrOfRepetitions: 0 }), 'transactions.0.category_id', 'nr_of_repetitions');

    const created = await m.createRecurrence(draft);
    expect(created.transactions[0].tags).toEqual(['nákup']);
    expect(created.transactions[0].categoryName).toBe(DemoSeed.CAT_GROCERIES);
    expect(created.repetitions[0].description).toBe('Každý týden v sobotu');
    expect(created.repetitions[0].occurrences[0]).toBe('2026-12-12');
    const updated = await m.updateRecurrence(created.id, { ...draft, type: 'DEPOSIT', amount: new Big(1350), repetitionMoment: '5', description: 'Pátek' });
    expect(updated.type).toBe('WITHDRAWAL');
    expect(updated.transactions[0].id).toBe(created.transactions[0].id);
    expect(updated.repetitions[0].id).toBe(created.repetitions[0].id);
    same(1350, updated.transactions[0].amount);
    expect(updated.repetitions[0].occurrences[0]).toBe('2026-12-11');
    expect(updated.description).toBe('Pátek');

    await m.updateCategory(groceries.id, { name: 'Potraviny a drogerie' });
    expect((await m.recurrence(created.id)).transactions[0].categoryName).toBe('Potraviny a drogerie');
    await m.deleteCategory(groceries.id);
    expect((await m.recurrence(created.id)).transactions[0].categoryId).toBeNull();
    await m.deleteRecurrence(created.id);
    await notFound(m.recurrence(created.id));
    const mortgage = (await m.recurrences()).find((r) => r.title === DemoSeed.RECURRENCE_MORTGAGE)!;
    await m.deleteRecurrence(mortgage.id);
    expect((await allTransactions(ds)).filter((g) => g.splits[0].description === 'Splátka hypotéky').length).toBeGreaterThanOrEqual(4);
  });

  it('trigger creates an occurrence now, once, and only for a valid date', async () => {
    const { ds, f, m, counter } = fixture();
    const supermarket = (await f.accounts('expense')).find((a) => a.name === 'Supermarket Lípa')!;
    const recurrence = await m.createRecurrence({
      type: 'WITHDRAWAL',
      title: 'Časopis',
      firstDate: '2026-10-01',
      repetitionType: 'monthly',
      repetitionMoment: '5',
      amount: new Big(750),
      transactionDescription: 'Předplatné časopisu',
      sourceId: '1',
      destinationId: supermarket.id,
      tags: ['časopis'],
    });
    const emissions = counter.emissions;
    const before = (await allTransactions(ds)).length;
    expect(await m.triggerRecurrence(recurrence.id, '2026-12-04')).toEqual([]);
    expect(await m.triggerRecurrence(recurrence.id, '2026-09-05')).toEqual([]);
    expect(counter.emissions).toBe(emissions);

    const [group] = await m.triggerRecurrence(recurrence.id, '2026-12-05');
    expect(dateOf(group.splits[0].date)).toBe(TODAY);
    expect(group.splits[0].description).toBe('Předplatné časopisu');
    same(750, group.splits[0].amount);
    expect(group.splits[0].tags).toEqual(['časopis']);
    expect(group.title).toBeNull();
    expect(counter.emissions).toBe(emissions + 1);
    expect((await allTransactions(ds)).length).toBe(before + 1);
    expect(await f.transaction(group.id)).toEqual(group);
    expect((await m.recurrenceTransactions(recurrence.id, 1)).items.map((g) => g.id)).toEqual([group.id]);
    expect((await m.recurrence(recurrence.id)).latestDate).toBeNull();

    expect(await m.triggerRecurrence(recurrence.id, '2026-12-05')).toEqual([]);
    expect((await m.triggerRecurrence(recurrence.id, '2026-11-05')).length).toBe(1);
    expect((await m.triggerRecurrence(recurrence.id, '2027-01-05')).length).toBe(1);
    expect((await m.recurrenceTransactions(recurrence.id, 1)).total).toBe(3);

    const mortgage = (await m.recurrences()).find((r) => r.title === DemoSeed.RECURRENCE_MORTGAGE)!;
    expect(await m.triggerRecurrence(mortgage.id, '2026-11-15')).toEqual([]);
    expect(await m.triggerRecurrence(mortgage.id, '2026-10-15')).toEqual([]);
    expect((await m.triggerRecurrence(mortgage.id, '2026-12-15')).length).toBe(1);

    await m.setRecurrenceActive(recurrence.id, false);
    expect(await m.triggerRecurrence(recurrence.id, '2027-02-05')).toEqual([]);
    const once = await m.createRecurrence({
      type: 'WITHDRAWAL',
      title: 'Jednou',
      firstDate: '2026-11-01',
      nrOfRepetitions: 1,
      repetitionType: 'weekly',
      repetitionMoment: '1',
      amount: new Big(100),
      transactionDescription: 'Jednou',
      sourceId: '1',
      destinationId: supermarket.id,
    });
    expect((await m.triggerRecurrence(once.id, '2026-11-02')).length).toBe(1);
    expect(await m.triggerRecurrence(once.id, '2026-11-09')).toEqual([]);
    await notFound(m.triggerRecurrence('999', '2026-12-05'));
    await invalid(m.triggerRecurrence(recurrence.id, '1970-01-02'), 'date');
  });
});

describe('management', () => {
  it('accounts round trip', async () => {
    const { f, m, counter } = fixture();
    const assetsBefore = (await f.accounts('asset')).length;
    await invalid(m.createAccount({ name: 'Nový účet', type: 'ASSET' }), 'account_role');
    await invalid(m.createAccount({ name: 'běžný ÚČET', type: 'ASSET', role: 'defaultAsset' }), 'name');
    await invalid(m.createAccount({ name: 'Peněženka', type: 'CASH' }), 'type');
    await invalid(m.createAccount({ name: 'S IBAN', type: 'ASSET', role: 'defaultAsset', iban: 'CZ00 1234' }), 'iban');
    await invalid(m.createAccount({ name: 'Bez data', type: 'ASSET', role: 'defaultAsset', openingBalance: new Big(10) }), 'opening_balance_date');
    await invalid(m.createAccount({ name: 'Karta 2', type: 'ASSET', role: 'ccAsset' }), 'monthly_payment_date');
    expect(counter.emissions).toBe(0);

    const created = await m.createAccount({
      name: 'Dětský účet',
      type: 'ASSET',
      role: 'savingAsset',
      iban: 'CZ65 0800 0000 1920 0014 5399',
      openingBalance: new Big(5000),
      openingBalanceDate: addDays(TODAY, -10),
      groupTitle: DemoSeed.GROUP_SAVINGS,
    });
    expect(counter.emissions).toBe(1);
    expect(created.iban).toBe('CZ6508000000192000145399');
    same(5000, created.balance);
    expect(created.groupTitle).toBe(DemoSeed.GROUP_SAVINGS);
    expect((await f.accounts('asset')).length).toBe(assetsBefore + 1);
    const history = (await f.accountBalanceHistory(addDays(TODAY, -20), TODAY, '1D', [created.id]))[0];
    same(0, history.points[0].value);
    same(5000, history.points[history.points.length - 1].value);

    const draft = await m.accountDraft(created.id);
    expect(draft.openingBalanceDate).toBe(addDays(TODAY, -10));
    const updated = await m.updateAccount(created.id, { ...draft, name: 'Účet pro děti', groupTitle: 'Děti', type: 'EXPENSE' });
    expect(updated.type).toBe('ASSET');
    expect((await m.objectGroups()).map((g) => g.title)).toEqual([DemoSeed.GROUP_HOME, DemoSeed.GROUP_SAVINGS, 'Děti']);

    // A seeded account keeps its opening balance "before all history" when saved unchanged; every seeded one saves.
    const checkingDraft = await m.accountDraft('1');
    expect(checkingDraft.openingBalanceDate).toBe('2026-07-31');
    const checkingBefore = (await f.account('1')).balance;
    for (const account of await f.accounts('all')) await m.updateAccount(account.id, await m.accountDraft(account.id));
    same(checkingBefore, (await f.account('1')).balance);

    await m.deleteAccount(created.id);
    await notFound(f.account(created.id));
    expect((await f.accounts('asset')).length).toBe(assetsBefore);
    expect((await m.currencies()).map((c) => c.code)).toEqual(['CZK', 'EUR', 'USD', 'GBP']);
  });

  it('deleting an account removes its transactions, recurrences and piggy bank shares', async () => {
    const { ds, f, m } = fixture();
    const before = await allTransactions(ds);
    const checkingBefore = (await f.account('1')).balance;
    const toSavings = before.flatMap((g) => g.splits).filter((s) => s.sourceId === '1' && s.destinationId === '2').reduce((x, s) => x.plus(s.amount), ZERO);
    const touching = before.filter((g) => g.splits.some((s) => s.sourceId === '2' || s.destinationId === '2')).length;
    await m.deleteAccount('2');
    expect((await allTransactions(ds)).length).toBe(before.length - touching);
    same(checkingBefore.plus(toSavings), (await f.account('1')).balance);
    const piggyBanks = await f.piggyBanks();
    expect(piggyBanks.map((p) => p.name)).toEqual(['Nový notebook']);
    same(4000, piggyBanks[0].currentAmount);
    expect((await m.recurrences()).length).toBe(4);
    await m.deleteAccount('1');
    expect((await m.recurrences()).map((r) => r.title)).toEqual([DemoSeed.RECURRENCE_POCKET_MONEY]);
    expect(await f.piggyBanks()).toEqual([]);
  });

  it('budgets with auto budget and limits', async () => {
    const { ds, f, m } = fixture();
    await invalid(m.createBudget({ name: 'jídlo' }), 'name');
    await invalid(m.createBudget({ name: 'Dovolená', autoBudgetType: 'reset' }), 'auto_budget_amount');
    const holiday = await m.createBudget({ name: 'Dovolená', autoBudgetType: 'reset', autoBudgetAmount: new Big(5000) });
    expect(holiday.autoBudgetType).toBe('reset');
    expect([holiday.limits[0].start, holiday.limits[0].end]).toEqual([MONTH_START, MONTH_END]);
    expect((await f.budgets('2026-11-01', '2026-11-30')).find((b) => b.id === holiday.id)!.limits).toEqual([]);

    const food = (await f.budgets(MONTH_START, MONTH_END)).find((b) => b.name === DemoSeed.BUDGET_FOOD)!;
    const leftBefore = (await f.summary(MONTH_START, MONTH_END)).leftToSpend[0].amount;
    const set = await m.setBudgetLimit(food.id, MONTH_START, MONTH_END, new Big(12000));
    same(12000, (await m.budget(food.id)).limits[0].amount);
    same(leftBefore.plus(3000), (await f.summary(MONTH_START, MONTH_END)).leftToSpend[0].amount);
    same(food.spent[0].amount, set!.spent);
    expect(await m.setBudgetLimit(food.id, MONTH_START, MONTH_END, null)).toBeNull();
    expect((await m.budget(food.id)).limits).toEqual([]);
    same(9000, (await f.budgets('2026-11-01', '2026-11-30')).find((b) => b.id === food.id)!.limits[0].amount);
    await invalid(m.setBudgetLimit(food.id, MONTH_END, MONTH_START, new Big(10)), 'start');

    const transport = (await f.budgets(MONTH_START, MONTH_END)).find((b) => b.name === DemoSeed.BUDGET_TRANSPORT)!;
    await m.updateBudget(transport.id, { ...(await m.budgetDraft(transport.id)), autoBudgetAmount: new Big(4200) });
    same(3500, (await m.budget(transport.id)).limits[0].amount);
    same(4200, (await f.budgets('2027-01-01', '2027-01-31')).find((b) => b.id === transport.id)!.limits[0].amount);

    const renamed = await m.updateBudget(food.id, { ...(await m.budgetDraft(food.id)), name: 'Strava' });
    expect(renamed.name).toBe('Strava');
    expect((await m.rules()).find((r) => r.title === 'Pekárna')!.actions.some((a) => a.type === 'set_budget' && a.value === 'Strava')).toBe(true);
    await m.deleteBudget(food.id);
    await notFound(m.budget(food.id));
    expect((await allTransactions(ds)).flatMap((g) => g.splits).some((s) => s.budgetId === food.id)).toBe(false);
  });

  it('categories, tags and object groups', async () => {
    const { ds, f, m } = fixture();
    await invalid(m.createCategory({ name: 'POTRAVINY' }), 'name');
    const groceries = (await f.categories(HISTORY_START, TODAY)).find((c) => c.name === DemoSeed.CAT_GROCERIES)!;
    expect((await m.updateCategory(groceries.id, { name: 'Jídlo domů', groupTitle: '' })).groupTitle).toBeNull();
    const page = await f.categoryTransactions(groceries.id, 1, HISTORY_START, TODAY);
    expect(page.items.flatMap((g) => g.splits).filter((s) => s.categoryId === groceries.id).every((s) => s.categoryName === 'Jídlo domů')).toBe(true);
    expect((await m.rules()).find((r) => r.title === 'Supermarket')!.actions.some((a) => a.value === 'Jídlo domů')).toBe(true);

    await invalid(m.createTag({ name: 'PRÁCE' }), 'tag');
    const christmas = await m.createTag({ name: 'Vánoce', description: 'Dárky\na cukroví', date: '2026-12-24' });
    expect(christmas.description).toBe('Dárky a cukroví');
    const work = (await f.tags()).find((x) => x.name === DemoSeed.TAG_WORK)!;
    const tagged = await m.tagTransactions(work.id, 1);
    await m.updateTag(work.id, { name: 'zaměstnání' });
    expect((await m.tagTransactions(work.id, 1)).total).toBe(tagged.total);
    await m.deleteTag(work.id);
    expect((await allTransactions(ds)).flatMap((g) => g.splits).some((s) => s.tags.includes('zaměstnání'))).toBe(false);

    const groups = await m.objectGroups();
    const members = await m.objectGroupMembers(groups[0].id);
    expect(new Set(members.accounts.map((a) => a.name))).toEqual(new Set([DemoSeed.CHECKING, DemoSeed.CASH, DemoSeed.CREDIT_CARD]));
    expect(members.categories.length).toBe(3); // Groceries left the group above
    expect(members.piggyBanks.map((p) => p.name)).toEqual(['Nový notebook']);
    await invalid(m.updateObjectGroup(groups[0].id, 'spoření'), 'title');
    expect((await m.updateObjectGroup(groups[1].id, 'Úspory', 1)).order).toBe(1);
    expect((await m.objectGroups()).map((g) => g.title)).toEqual(['Úspory', DemoSeed.GROUP_HOME]);
    await m.deleteObjectGroup(groups[0].id);
    expect((await m.objectGroups()).map((g) => [g.title, g.order])).toEqual([['Úspory', 1]]);
    expect((await f.accounts('asset')).find((a) => a.name === DemoSeed.CHECKING)!.groupTitle).toBeNull();
  });

  it('subscriptions and piggy banks round trip', async () => {
    const { ds, f, m } = fixture();
    const draft = { name: 'Internet', amountMin: new Big(599), amountMax: new Big(599), date: '2026-12-20', repeatFrequency: 'monthly' as const };
    await invalid(m.createSubscription({ ...draft, amountMin: new Big(700) }), 'amount_min');
    await invalid(m.createSubscription({ ...draft, endDate: '2026-12-01' }), 'end_date');
    await invalid(m.createSubscription({ ...draft, name: 'posilovna' }), 'name');
    const internet = await m.createSubscription({ ...draft, groupTitle: DemoSeed.GROUP_HOME });
    expect(internet.payDates).toEqual(['2026-12-20']);
    same(-1048, (await f.summary(MONTH_START, MONTH_END)).billsUnpaid[0].amount);
    const gym = (await f.subscriptions(MONTH_START, MONTH_END)).find((s) => s.name === 'Posilovna')!;
    await m.updateSubscription(gym.id, { ...(await m.subscriptionDraft(gym.id)), name: 'Fitko' });
    const gymSplits = (await allTransactions(ds)).flatMap((g) => g.splits).filter((s) => s.subscriptionId === gym.id);
    expect(gymSplits.length > 0 && gymSplits.every((s) => s.subscriptionName === 'Fitko')).toBe(true);
    await m.deleteSubscription(gym.id);
    expect((await allTransactions(ds)).flatMap((g) => g.splits).some((s) => s.subscriptionId === gym.id)).toBe(false);

    const piggy = { name: 'Nové kolo', accountIds: ['1'], targetAmount: new Big(15000) };
    await invalid(m.createPiggyBank({ ...piggy, accountIds: [] }), 'accounts');
    await invalid(m.createPiggyBank({ ...piggy, accountIds: ['1', '5'] }), 'accounts');
    await invalid(m.createPiggyBank({ ...piggy, accountIds: ['11'] }), 'accounts.0.account_id');
    await invalid(m.createPiggyBank({ ...piggy, startDate: TODAY, targetDate: TODAY }), 'target_date');
    const bike = await m.createPiggyBank({ ...piggy, groupTitle: 'Sport' });
    expect(bike.startDate).toBe(TODAY);
    await f.changePiggyBankAmount(bike.id, '1', new Big(2000));
    const moved = await m.updatePiggyBank(bike.id, { ...(await m.piggyBankDraft(bike.id)), accountIds: ['1', '2'] });
    same(2000, moved.currentAmount);
    const holiday = (await f.piggyBanks()).find((p) => p.name === 'Dovolená u moře')!;
    const lowered = await m.updatePiggyBank(holiday.id, { ...(await m.piggyBankDraft(holiday.id)), targetAmount: new Big(10000) });
    same(10000, lowered.currentAmount);
    await m.deletePiggyBank(bike.id);
    expect((await f.piggyBanks()).length).toBe(3);
  });
});

describe('extras and attachments', () => {
  it('links journals once and lists them per journal', async () => {
    const { ds, counter } = fixture();
    const groups = (await ds.firefly.transactions(1)).items;
    const a = groups[0].splits[0].journalId;
    const b = groups[1].splits[0].journalId;
    expect((await ds.extras.linkTypes()).map((x) => x.name)).toEqual(['Paid', 'Refund', 'Reimbursement', 'Related']);
    await invalid(ds.extras.createLink('1', a, a), 'inward_id', 'outward_id');
    await invalid(ds.extras.createLink('1', a, '999999'), 'outward_id');
    const link = await ds.extras.createLink('2', a, b, ' vratka ');
    expect(link.notes).toBe('vratka');
    expect(counter.emissions).toBe(1);
    await invalid(ds.extras.createLink('1', b, a), 'inward_id');
    expect((await ds.extras.linksOfJournal(b)).map((x) => x.id)).toEqual([link.id]);
    expect((await ds.extras.groupOfJournal(a)).id).toBe(groups[0].id);
    await ds.firefly.deleteTransaction(groups[1].id);
    expect(await ds.extras.linksOfJournal(a)).toEqual([]);
    await ds.extras.deleteLink(link.id);
    await notFound(ds.extras.deleteLink(link.id));
  });

  it('insight charts and the CSV export', async () => {
    const { ds } = fixture();
    const merchants = await ds.extras.expensesByCounterparty(HISTORY_START, TODAY);
    expect(merchants[0].amount.gte(merchants[merchants.length - 1].amount)).toBe(true);
    expect(merchants.some((x) => x.currency.code === 'EUR' && x.name === 'Trattoria Mare')).toBe(true);
    const byTag = await ds.extras.expensesByTag(HISTORY_START, TODAY);
    expect(byTag.some((x) => x.id === null && x.name === 'Bez štítku')).toBe(true);
    expect(byTag.some((x) => x.name === DemoSeed.TAG_HOLIDAY && x.currency.code === 'EUR')).toBe(true);
    const income = await ds.extras.incomeByRevenue(HISTORY_START, TODAY);
    expect(income[0].name).toBe('Zaměstnavatel s.r.o.');

    const blob = await ds.extras.exportTransactionsCsv(TODAY, MONTH_START);
    const lines = (await blob.text()).split('\n').filter(Boolean);
    expect(lines[0].split(',')).toEqual(EXPORT_COLUMNS);
    const thisMonth = (await ds.firefly.transactions(1, 'all', MONTH_START, TODAY)).items.flatMap((g) => g.splits);
    expect(lines.length - 1).toBe(thisMonth.length);
    expect(lines[1].split(',')[EXPORT_COLUMNS.indexOf('date')].startsWith(TODAY)).toBe(true);
    const concert = lines.find((l) => l.includes('Vstupenky na koncert'))!;
    expect(concert.split(',')[EXPORT_COLUMNS.indexOf('amount')]).toMatch(/^'-\d+\.\d{2}$/);
  });

  it('keeps uploaded files in memory', async () => {
    const { ds } = fixture();
    const group = (await ds.firefly.transactions(1)).items[0];
    const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])]);
    await invalid(ds.attachments.upload(group.splits[0].journalId, new Blob([]), 'empty.txt'), 'file');
    const attachment = await ds.attachments.upload(group.splits[0].journalId, png, 'účtenka/1.png', ' Účtenka ');
    expect(attachment.filename).toBe('účtenka_1.png');
    expect(attachment.title).toBe('Účtenka');
    expect(attachment.mime).toBe('image/png');
    expect(attachment.size).toBe(7);
    expect((await ds.attachments.transactionAttachments(group.id)).map((x) => x.id)).toEqual([attachment.id]);
    const downloaded = await ds.attachments.download(attachment.id);
    expect([...new Uint8Array(await downloaded.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    await ds.attachments.delete(attachment.id);
    expect(await ds.attachments.transactionAttachments(group.id)).toEqual([]);
    await notFound(ds.attachments.download(attachment.id));
  });
});

