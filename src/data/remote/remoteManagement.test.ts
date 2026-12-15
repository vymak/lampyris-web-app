import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FireflyError } from '@/domain/errors';
import type { DataSource } from '@/domain/repository';
import type { RecurrenceDraft, RuleDraft } from '@/domain/models';
import { setLanguageForTests, t } from '@/i18n/i18n';
import { today } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import { createRemoteDataSource } from './index';
import { FakeServer, fixture, fixtureResponse, fixtureText, json, noContent, testClient, type Recorded } from './__fixtures__/support';

let server: FakeServer;
let source: DataSource;
let changes: number;
let routes: Map<string, () => Response>;

beforeEach(() => {
  setLanguageForTests('cs');
  server = new FakeServer();
  routes = new Map();
  server.router = (r) => routes.get(`${r.method} ${r.path}`)?.();
  server.install();
  source = createRemoteDataSource(testClient());
  changes = 0;
  source.changes.subscribe(() => changes++);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const on = (method: string, path: string, name: string, status = 200) => routes.set(`${method} ${path}`, () => fixtureResponse(name, status));
const onNoContent = (method: string, path: string) => routes.set(`${method} ${path}`, noContent);
const writes = () => server.requests.filter((r) => r.method !== 'GET');
const line = (r: Recorded) => `${r.method} ${r.path}`;
const bodyOf = (r: Recorded | undefined) => r!.body as Record<string, unknown>;

async function rejection(promise: Promise<unknown>): Promise<FireflyError> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(FireflyError);
    return e as FireflyError;
  }
  throw new Error('No error');
}

describe('accounts', () => {
  it('prefills the account draft from the stored account', async () => {
    on('GET', 'accounts/5', 'mgmt_account_asset.json');
    on('GET', 'accounts/9', 'mgmt_account_liability.json');
    const asset = await source.management.accountDraft('5');
    expect(asset.type).toBe('ASSET');
    expect(asset.role).toBe('defaultAsset');
    expect(asset.openingBalance?.eq(1000)).toBe(true);
    expect(asset.openingBalanceDate).toBe('2025-01-01');
    expect(asset.virtualBalance).toBeNull();
    expect(asset.groupTitle).toBe('Rodina');
    expect(asset.currencyCode).toBe('CZK');

    const liability = await source.management.accountDraft('9');
    expect(liability.type).toBe('LIABILITY');
    expect(liability.openingBalance?.eq(50000)).toBe(true); // positive; the direction gives the sign
    expect(liability.liabilityType).toBe('loan');
    expect(liability.liabilityDirection).toBe('debit');
    expect(liability.interest?.eq('4.5')).toBe(true);
    expect(liability.interestPeriod).toBe('monthly');
    expect(liability.groupTitle).toBe('');
  });

  it('never sends the type and sends only real changes', async () => {
    on('GET', 'accounts/5', 'mgmt_account_asset.json');
    on('PUT', 'accounts/5', 'account_single.json');
    const draft = await source.management.accountDraft('5');
    // A draft that claims another family must not change anything about the type.
    await source.management.updateAccount('5', { ...draft, name: 'Přejmenovaný účet', type: 'EXPENSE', notes: null });
    const put = writes().at(-1)!;
    expect(line(put)).toBe('PUT accounts/5');
    const body = bodyOf(put);
    expect(body.name).toBe('Přejmenovaný účet');
    expect(body.notes).toBe(''); // cleared
    for (const key of ['type', 'account_role', 'opening_balance', 'opening_balance_date', 'virtual_balance', 'iban', 'account_number', 'currency_code', 'object_group_title', 'object_group_id', 'order']) {
      expect(key in body, key).toBe(false);
    }
    expect(changes).toBe(1);
  });

  it('sends a new credit card role with the card fields', async () => {
    on('GET', 'accounts/5', 'mgmt_account_asset.json');
    on('PUT', 'accounts/5', 'account_single.json');
    const draft = { ...(await source.management.accountDraft('5')), role: 'ccAsset' as const };
    expect((await rejection(source.management.updateAccount('5', draft))).fieldErrors).toHaveProperty('monthly_payment_date');
    expect(writes()).toEqual([]);
    await source.management.updateAccount('5', { ...draft, monthlyPaymentDate: '2026-12-20' });
    const body = bodyOf(writes()[0]);
    expect([body.account_role, body.credit_card_type, body.monthly_payment_date]).toEqual(['ccAsset', 'monthlyFull', '2026-12-20']);
  });

  it('deletes a cleared opening balance with null and detaches with an empty group title', async () => {
    on('GET', 'accounts/5', 'mgmt_account_asset.json');
    on('PUT', 'accounts/5', 'account_single.json');
    const draft = await source.management.accountDraft('5');
    await source.management.updateAccount('5', { ...draft, openingBalance: null, openingBalanceDate: null, iban: ' ', groupTitle: '' });
    const body = bodyOf(writes()[0]);
    expect(body.opening_balance).toBeNull();
    expect('opening_balance_date' in body).toBe(false);
    expect(body.iban).toBeNull();
    expect(body.object_group_title).toBe('');
    expect('virtual_balance' in body).toBe(false); // stored 0, still none
  });

  it('resends the liability opening balance with the direction when the direction changes', async () => {
    on('GET', 'accounts/9', 'mgmt_account_liability.json');
    on('PUT', 'accounts/9', 'account_single.json');
    const draft = await source.management.accountDraft('9');
    await source.management.updateAccount('9', { ...draft, liabilityDirection: 'credit' });
    const body = bodyOf(writes()[0]);
    expect('type' in body).toBe(false);
    expect(body.liability_direction).toBe('credit');
    expect(body.liability_type).toBe('loan');
    expect(body.opening_balance).toBe('50000');
    expect(body.opening_balance_date).toBe('2025-03-01');
    expect(body.interest).toBe('4.5');
    expect(body.interest_period).toBe('monthly');
  });

  it('lists enabled currencies first, then by code', async () => {
    on('GET', 'currencies', 'mgmt_currencies.json');
    expect((await source.management.currencies()).map((c) => c.code)).toEqual(['CZK', 'USD', 'EUR', 'GBP']);
  });

  it('reports a 422 with field keys and emits nothing', async () => {
    on('POST', 'categories', 'error_422_laravel.json', 422);
    const error = await rejection(source.management.createCategory({ name: 'Jídlo' }));
    expect(error.kind).toBe('validation');
    expect(error.fieldErrors['transactions.0.amount']).toEqual(['The amount must be more than zero.']);
    expect(changes).toBe(0);
  });
});

describe('categories, tags, object groups', () => {
  it('clears category notes and detaches with an empty group title', async () => {
    on('PUT', 'categories/11', 'mgmt_category_single.json');
    const category = await source.management.updateCategory('11', { name: 'Jídlo', notes: null, groupTitle: '' });
    expect([category.groupId, category.groupTitle]).toEqual(['3', 'Rodina']);
    expect(bodyOf(server.requests[0])).toEqual({ name: 'Jídlo', notes: '', object_group_title: '' });
  });

  it('resends the stored tag location unchanged', async () => {
    on('GET', 'tags/7', 'mgmt_tag_located.json');
    on('PUT', 'tags/7', 'mgmt_tag_located.json');
    const tag = await source.management.updateTag('7', { name: 'výlet na hory', description: null, date: null });
    expect(tag.date).toBe('2026-07-01');
    expect(server.requests.map(line)).toEqual(['GET tags/7', 'PUT tags/7']);
    const body = bodyOf(server.requests[1]);
    expect([body.tag, body.date, body.description]).toEqual(['výlet na hory', null, '']);
    const stored = ((fixture('mgmt_tag_located.json') as Record<string, Record<string, Record<string, unknown>>>).data.attributes);
    expect([body.latitude, body.longitude, body.zoom_level]).toEqual([stored.latitude, stored.longitude, stored.zoom_level]);
  });

  it('sends no location keys for a tag without one', async () => {
    on('GET', 'tags/12', 'mgmt_tag_twelve.json');
    on('PUT', 'tags/12', 'mgmt_tag_twelve.json');
    await source.management.updateTag('12', { name: 'dvanáctka', date: '2026-08-01' });
    const body = bodyOf(writes()[0]);
    expect(body.date).toBe('2026-08-01');
    expect(['latitude', 'longitude', 'zoom_level'].some((k) => k in body)).toBe(false);
  });

  it("never writes a tag named like another tag's id by mistake", async () => {
    on('GET', 'tags/12', 'mgmt_tag_shadow.json'); // the tag NAMED "12" has id 40
    on('GET', 'tags/012', 'mgmt_tag_twelve.json'); // the leading zero skips the name lookup
    onNoContent('DELETE', 'tags/012');
    await source.management.deleteTag('12');
    expect(server.requests.map(line)).toEqual(['GET tags/12', 'GET tags/012', 'DELETE tags/012']);
  });

  it('detaches every member of an object group before the DELETE', async () => {
    routes.set('GET accounts', () => fixtureResponse('mgmt_accounts_grouped.json'));
    routes.set('GET categories', () => fixtureResponse('mgmt_categories_grouped.json'));
    on('GET', 'object-groups/3/piggy-banks', 'mgmt_object_group_piggy_banks.json');
    on('GET', 'object-groups/3/bills', 'mgmt_object_group_bills.json');
    server.router = (r) => {
      if (r.method === 'PUT') return json({ data: { id: '1', type: 'x', attributes: {} } });
      if (r.method === 'DELETE') return noContent();
      return routes.get(`${r.method} ${r.path}`)?.();
    };
    await source.management.deleteObjectGroup('3');
    const ws = writes();
    expect(ws.at(-1)?.path).toBe('object-groups/3');
    expect(ws.length).toBeGreaterThan(1);
    for (const w of ws.slice(0, -1)) {
      expect(w.method).toBe('PUT');
      expect(w.body).toEqual(w.path.startsWith('piggy-banks/') ? { object_group_title: '' } : { object_group_id: 0 });
    }
    expect(changes).toBe(1);
  });
});

describe('budget limits', () => {
  it('updates the limit with exactly the same dates and currency', async () => {
    on('GET', 'budgets/7/limits', 'mgmt_budget_limits.json');
    on('PUT', 'budgets/7/limits/101', 'mgmt_budget_limit_single.json');
    const limit = await source.management.setBudgetLimit('7', '2026-12-01', '2026-12-31', new Big(5000), 'CZK');
    expect(limit?.amount.eq(5000)).toBe(true);
    const [get, put] = server.requests;
    expect([get.query.get('start'), get.query.get('end')]).toEqual(['2026-12-01', '2026-12-31']);
    expect(line(put)).toBe('PUT budgets/7/limits/101');
    expect(put.body).toEqual({ amount: '5000' });
  });

  it('prefers the primary currency among exact matches without a currency', async () => {
    on('GET', 'budgets/7/limits', 'mgmt_budget_limits.json');
    on('GET', 'currencies/primary', 'currency_primary.json');
    on('PUT', 'budgets/7/limits/101', 'mgmt_budget_limit_single.json');
    await source.management.setBudgetLimit('7', '2026-12-01', '2026-12-31', new Big(5000));
    expect(writes().map(line)).toEqual(['PUT budgets/7/limits/101']);
  });

  it('deletes the limit for a zero amount and emits', async () => {
    on('GET', 'budgets/7/limits', 'mgmt_budget_limits.json');
    onNoContent('DELETE', 'budgets/7/limits/101');
    expect(await source.management.setBudgetLimit('7', '2026-12-01', '2026-12-31', new Big(0), 'CZK')).toBeNull();
    expect(writes().map(line)).toEqual(['DELETE budgets/7/limits/101']);
    expect(changes).toBe(1);
  });

  it('creates a limit when only overlapping limits exist, and changes nothing without an amount', async () => {
    on('GET', 'budgets/7/limits', 'mgmt_budget_limits_overlap_only.json');
    on('POST', 'budgets/7/limits', 'mgmt_budget_limit_single.json');
    await source.management.setBudgetLimit('7', '2026-12-01', '2026-12-31', new Big('4500.50'));
    expect(bodyOf(writes()[0])).toEqual({ start: '2026-12-01', end: '2026-12-31', amount: '4500.5' });
    server.requests.length = 0;
    expect(await source.management.setBudgetLimit('7', '2026-12-01', '2026-12-31', null)).toBeNull();
    expect(writes()).toEqual([]);
  });

  it('rejects a period that does not end after it starts', async () => {
    const day = today();
    expect((await rejection(source.management.setBudgetLimit('7', day, day, new Big(10)))).fieldErrors).toHaveProperty('start');
    expect(server.requests).toEqual([]);
  });
});

describe('piggy banks and subscriptions', () => {
  it('lists every linked account with its current amount on update', async () => {
    on('GET', 'piggy-banks/1', 'piggy_bank_single.json');
    on('PUT', 'piggy-banks/1', 'piggy_bank_single.json');
    const draft = await source.management.piggyBankDraft('1');
    await source.management.updatePiggyBank('1', { ...draft, name: 'Dovolená u moře', accountIds: [...draft.accountIds, '6'] });
    const body = bodyOf(writes()[0]);
    expect(body.name).toBe('Dovolená u moře');
    expect(body.accounts).toEqual([
      { account_id: 1, current_amount: '2000.00' },
      { account_id: 2, current_amount: '5000.00' },
      { account_id: 6, current_amount: '0' },
    ]);
    expect([body.target_amount, body.start_date, body.target_date]).toEqual(['20000', '2026-01-01', '2027-06-30']);
    expect('transaction_currency_id' in body).toBe(false); // unchanged
  });

  it('refuses to drop saved money', async () => {
    on('GET', 'piggy-banks/1', 'piggy_bank_single.json');
    const draft = await source.management.piggyBankDraft('1');
    expect((await rejection(source.management.updatePiggyBank('1', { ...draft, accountIds: ['1'] }))).fieldErrors).toHaveProperty('accounts');
    expect((await rejection(source.management.updatePiggyBank('1', { ...draft, targetAmount: new Big(5000) }))).fieldErrors).toHaveProperty('target_amount');
    expect(writes()).toEqual([]);
  });

  it('starts every account of a new piggy bank at zero with the currency id', async () => {
    on('GET', 'accounts/5', 'mgmt_account_asset.json');
    on('POST', 'piggy-banks', 'piggy_bank_single.json');
    await source.management.createPiggyBank({ name: 'Kolo', accountIds: ['5'], targetAmount: null });
    const body = bodyOf(writes()[0]);
    expect(body.transaction_currency_id).toBe(31);
    expect(body.target_amount).toBe('0');
    expect(body.start_date).toBe(today());
    expect(body.accounts).toEqual([{ account_id: 5, current_amount: '0' }]);
  });

  it('moves a subscription group change into a second PUT', async () => {
    on('GET', 'subscriptions/31', 'mgmt_subscription.json');
    on('PUT', 'subscriptions/31', 'mgmt_subscription.json');
    const draft = await source.management.subscriptionDraft('31');
    await source.management.updateSubscription('31', { ...draft, name: 'Nový název', groupTitle: 'Práce' });
    const puts = writes();
    expect(puts).toHaveLength(2);
    const first = bodyOf(puts[0]);
    expect([first.name, first.active, first.repeat_freq, first.end_date]).toEqual(['Nový název', true, 'monthly', '2027-12-31']);
    expect('object_group_title' in first).toBe(false);
    expect(puts[1].body).toEqual({ object_group_title: 'Práce' });
    expect(changes).toBe(2);
  });

  it('stores whatever frequency the user chose for a daily subscription', async () => {
    const daily = fixtureText('mgmt_subscription.json').replace('"repeat_freq": "monthly"', '"repeat_freq": "daily"');
    routes.set('GET subscriptions/31', () => json(daily));
    on('PUT', 'subscriptions/31', 'mgmt_subscription.json');
    const draft = await source.management.subscriptionDraft('31');
    expect(draft.unsupportedFrequency).toBe('daily');
    await source.management.updateSubscription('31', { ...draft, repeatFrequency: 'weekly', groupTitle: null });
    expect(writes().map((w) => bodyOf(w).repeat_freq)).toEqual(['weekly']);
  });

  it('cannot clear a subscription end date through the API', async () => {
    on('GET', 'subscriptions/31', 'mgmt_subscription.json');
    const draft = await source.management.subscriptionDraft('31');
    expect((await rejection(source.management.updateSubscription('31', { ...draft, endDate: null }))).fieldErrors).toHaveProperty('end_date');
    expect(writes()).toEqual([]);
  });
});

describe('rules', () => {
  it('unescapes descriptions and keeps the order of triggers and actions', async () => {
    on('GET', 'rules/5', 'mgmt_rule.json');
    const rule = await source.management.rule('5');
    expect(rule.description).toBe('Nákup & "test" <3 \'x\' &lt;');
    expect(rule.moment).toBe('update-journal');
    expect(rule.triggers.map((x) => x.type)).toEqual(['description_contains', 'amount_more', 'has_any_tag']);
    expect(rule.triggers[1].prohibited).toBe(true);
    expect(rule.triggers[2].active).toBe(false);
    expect(rule.actions.map((x) => x.type)).toEqual(['set_category', 'clear_budget']);
    expect(rule.actions[0].stopProcessing).toBe(true);
  });

  it('sends the complete triggers and actions with every key and strict', async () => {
    on('GET', 'rules/5', 'mgmt_rule.json');
    on('PUT', 'rules/5', 'mgmt_rule.json');
    const rule = await source.management.rule('5');
    const draft: RuleDraft = {
      groupId: rule.groupId,
      title: rule.title,
      description: rule.description,
      active: rule.active,
      strict: rule.strict,
      stopProcessing: rule.stopProcessing,
      moment: rule.moment,
      triggers: [...rule.triggers, { type: 'has_no_category', value: '', prohibited: false, active: true, stopProcessing: false }],
      actions: [...rule.actions, { type: 'add_tag', value: 'nákup', active: true, stopProcessing: false }],
    };
    await source.management.updateRule('5', draft);
    const body = bodyOf(writes()[0]);
    expect(JSON.stringify(body)).not.toContain('null');
    expect([body.strict, body.stop_processing, body.trigger, body.rule_group_id]).toEqual([false, true, 'update-journal', '2']);
    // The decoded text is sent; the server escapes it again (no double escaping).
    expect(body.description).toBe('Nákup & "test" <3 \'x\' &lt;');
    const triggers = body.triggers as Record<string, unknown>[];
    expect(triggers).toHaveLength(4);
    triggers.forEach((trigger, index) => {
      expect(Object.keys(trigger).sort()).toEqual(['active', 'order', 'prohibited', 'stop_processing', 'type', 'value']);
      expect(trigger.order).toBe(index + 1);
    });
    expect(triggers[0].value).toBe('Albert');
    expect(triggers[1].prohibited).toBe(true);
    expect(triggers[2].active).toBe(false);
    expect(triggers[3].value).toBe('true'); // no-value trigger
    const actions = body.actions as Record<string, unknown>[];
    expect(actions.map((a) => Object.keys(a).sort())).toEqual(Array(3).fill(['active', 'order', 'stop_processing', 'type', 'value']));
    expect([actions[1].value, actions[2].value]).toEqual(['', 'nákup']);
  });

  it('rejects rules without an active trigger or with too long values locally', async () => {
    const base: RuleDraft = {
      groupId: '2',
      title: 'Pravidlo',
      triggers: [{ type: 'description_contains', value: 'x', prohibited: false, active: true, stopProcessing: false }],
      actions: [{ type: 'set_category', value: 'Jídlo', active: true, stopProcessing: false }],
    };
    const inactive = await rejection(source.management.createRule({ ...base, triggers: [{ ...base.triggers[0], active: false }] }));
    expect(inactive.fieldErrors).toHaveProperty('triggers');
    const tooLong = await rejection(source.management.createRule({ ...base, actions: [{ ...base.actions[0], type: 'set_notes', value: 'a'.repeat(256) }] }));
    expect(tooLong.fieldErrors).toHaveProperty(['actions.0.value']);
    const empty = await rejection(source.management.createRule({ ...base, triggers: [{ ...base.triggers[0], value: ' ' }] }));
    expect(empty.fieldErrors).toHaveProperty(['triggers.0.value']);
    expect(server.requests).toEqual([]);
  });

  it('applies a rule with the dates in the query and an empty body', async () => {
    onNoContent('POST', 'rules/4/trigger');
    await source.management.applyRule('4', '2026-11-30', '2026-11-01'); // reversed on purpose
    const request = server.requests[0];
    expect(line(request)).toBe('POST rules/4/trigger');
    expect([request.query.get('start'), request.query.get('end')]).toEqual(['2026-11-01', '2026-11-30']);
    expect(request.body).toEqual({});
    expect(changes).toBe(1);
  });

  it('reports a rule group without active rules as a validation error', async () => {
    routes.set('GET rule-groups/3/test', () => json({ message: 'Internal Firefly III Exception: 200023: No rules in this rule group.', exception: 'UndisclosedException' }, 500));
    const error = await rejection(source.management.testRuleGroup('3', '2026-01-01', '2026-01-31'));
    expect(error.kind).toBe('validation');
    expect(error.message).toBe(t('data_rule_group_no_active_rules'));
  });

  it('sorts rules by group order, then rule order', async () => {
    on('GET', 'rule-groups', 'mgmt_rule_groups.json');
    on('GET', 'rules', 'mgmt_rules.json');
    // Group 2 (order 1): rules 4 (1), 5 (3), 9 (4); group 1 (order 2): rule 1; unknown group 7 last.
    expect((await source.management.rules()).map((r) => r.id)).toEqual(['4', '5', '9', '1', '8']);
  });

  it('moves a rule to the neighbour position even when orders have gaps', async () => {
    on('GET', 'rules/5', 'mgmt_rule.json');
    on('GET', 'rule-groups/2/rules', 'mgmt_rule_group_rules.json');
    on('PUT', 'rules/5', 'mgmt_rule.json');
    await source.management.moveRule('5', -1); // positions: 4 (order 1), 5 (order 3), 9 (order 4)
    expect(writes().map((w) => w.body)).toEqual([{ order: 1 }]);
    server.requests.length = 0;
    await source.management.moveRule('5', 1);
    expect(writes().map((w) => w.body)).toEqual([{ order: 3 }]);
  });

  it('re-reads a created rule group for its stored order', async () => {
    on('POST', 'rule-groups', 'mgmt_rule_group_temp_order.json');
    on('GET', 'rule-groups/15', 'mgmt_rule_group.json');
    const group = await source.management.createRuleGroup({ title: 'Nová skupina' });
    expect(group.order).toBe(3);
    expect(server.requests[0].body).toEqual({ title: 'Nová skupina', active: true });
  });

  it('switches a rule with only active', async () => {
    on('PUT', 'rules/7', 'mgmt_rule.json');
    await source.management.setRuleActive('7', false);
    expect(server.requests[0].body).toEqual({ active: false });
  });
});

describe('recurrences', () => {
  const draft = (): RecurrenceDraft => ({
    type: 'WITHDRAWAL',
    title: 'Testovací nájem',
    description: 'Měsíční platba',
    firstDate: '2026-01-10',
    repetitionType: 'monthly',
    repetitionMoment: '10',
    weekend: 4,
    amount: new Big('15000.00'),
    currencyCode: 'CZK',
    transactionDescription: 'Nájem',
    sourceId: '5',
    destinationId: '40',
    categoryId: '11',
    subscriptionId: '31',
  });

  it('hides occurrences before the first date and of inactive recurrences', async () => {
    on('GET', 'recurrences', 'mgmt_recurrences.json');
    const recurrences = await source.management.recurrences();
    expect(recurrences.map((r) => r.id)).toEqual(['14', '12', '13']); // by next occurrence, none last
    const rent = recurrences.find((r) => r.id === '12')!;
    expect(rent.repetitions[0].occurrences).toEqual(['2027-01-11', '2027-02-10']);
    expect(rent.repetitions[0].weekend).toBe(4);
    const transaction = rent.transactions[0];
    expect(transaction.id).toBe('18');
    expect(transaction.amount.eq(15000)).toBe(true);
    expect(transaction.foreignAmount).toBeNull(); // "" means none
    expect(transaction.subscriptionId).toBe('31');
    expect(recurrences.find((r) => r.id === '13')!.repetitions[0].occurrences).toEqual([]);
  });

  it('creates with forever as an explicit null and without empty tags', async () => {
    on('POST', 'recurrences', 'mgmt_recurrence.json');
    await source.management.createRecurrence(draft());
    const body = bodyOf(server.requests[0]);
    expect([body.type, body.first_date, body.repeat_until]).toEqual(['withdrawal', '2026-01-10', null]);
    expect('nr_of_repetitions' in body).toBe(false);
    expect(body.repetitions).toEqual([{ type: 'monthly', moment: '10', skip: 0, weekend: 4 }]);
    const transaction = (body.transactions as Record<string, unknown>[])[0];
    expect(['id', 'tags', 'budget_id'].some((k) => k in transaction)).toBe(false);
    expect([transaction.bill_id, transaction.source_id, transaction.amount]).toEqual([31, 5, '15000']);
  });

  it('uses the currency of the asset account when the draft has none', async () => {
    on('GET', 'accounts/5', 'mgmt_account_asset.json');
    on('POST', 'recurrences', 'mgmt_recurrence.json');
    await source.management.createRecurrence({ ...draft(), currencyCode: null });
    expect(server.requests.map(line)).toEqual(['GET accounts/5', 'POST recurrences']);
    expect((bodyOf(server.requests[1]).transactions as Record<string, unknown>[])[0].currency_code).toBe('CZK');
  });

  it('leaves repeat_until out with a count', async () => {
    on('POST', 'recurrences', 'mgmt_recurrence.json');
    await source.management.createRecurrence({ ...draft(), nrOfRepetitions: 12, tags: ['bydlení', ' '] });
    const body = bodyOf(server.requests[0]);
    expect(body.nr_of_repetitions).toBe(12);
    expect('repeat_until' in body).toBe(false);
    expect((body.transactions as Record<string, unknown>[])[0].tags).toEqual(['bydlení']);
  });

  it('updates with the stored transaction id and the full repetition', async () => {
    on('GET', 'recurrences/12', 'mgmt_recurrence.json');
    on('PUT', 'recurrences/12', 'mgmt_recurrence.json');
    await source.management.updateRecurrence('12', { ...draft(), description: '', amount: new Big(15500), categoryId: null, repeatUntil: '2027-12-31' });
    const body = bodyOf(writes()[0]);
    expect('type' in body || 'description' in body).toBe(false);
    expect(body.repeat_until).toBe('2027-12-31');
    const transaction = (body.transactions as Record<string, unknown>[])[0];
    expect([transaction.id, transaction.amount, transaction.category_id]).toEqual(['18', '15500', null]);
    expect(transaction.tags).toEqual([]);
    expect(body.repetitions).toEqual([{ type: 'monthly', moment: '10', skip: 0, weekend: 4 }]);
  });

  it('sends notes only when they changed, so stored line breaks survive', async () => {
    const multiLine = fixtureText('mgmt_recurrence.json').replace('"notes": null', '"notes": "Smlouva 123\\nVS 456"');
    routes.set('GET recurrences/12', () => json(multiLine));
    on('PUT', 'recurrences/12', 'mgmt_recurrence.json');
    await source.management.updateRecurrence('12', { ...draft(), notes: 'Smlouva 123\r\nVS 456', amount: new Big(15500) });
    expect('notes' in bodyOf(writes().at(-1))).toBe(false);
    await source.management.updateRecurrence('12', { ...draft(), notes: null });
    expect(bodyOf(writes().at(-1)).notes).toBe('');
  });

  it('pauses with only active and every stored transaction id', async () => {
    on('GET', 'recurrences/12', 'mgmt_recurrence.json');
    on('PUT', 'recurrences/12', 'mgmt_recurrence.json');
    await source.management.setRecurrenceActive('12', false);
    expect(writes()[0].body).toEqual({ active: false, transactions: [{ id: '18' }] });
  });

  it('cannot change the type by an update', async () => {
    on('GET', 'recurrences/12', 'mgmt_recurrence.json');
    expect((await rejection(source.management.updateRecurrence('12', { ...draft(), type: 'DEPOSIT' }))).fieldErrors).toHaveProperty('type');
    expect(writes()).toEqual([]);
  });

  it('triggers with the date in the query and no body, and returns the created group', async () => {
    const group = (fixture('transaction_single.json') as { data: unknown }).data;
    routes.set('POST recurrences/12/trigger', () => json({ data: [group], meta: { pagination: { total: 1, count: 1, per_page: 1, current_page: 1, total_pages: 1 } } }));
    const created = await source.management.triggerRecurrence('12', '2026-12-05');
    const request = server.requests[0];
    expect(line(request)).toBe('POST recurrences/12/trigger');
    expect(request.query.get('date')).toBe('2026-12-05');
    expect(request.body).toBeNull(); // the date is never sent in a body
    expect(request.headers.get('Content-Type')).toBe('application/json'); // else 415
    expect(created.map((g) => g.id)).toEqual(['502']);
    expect(changes).toBe(1);
  });

  it('returns an empty list and does not emit when the trigger creates nothing', async () => {
    on('POST', 'recurrences/12/trigger', 'mgmt_empty_list.json');
    expect(await source.management.triggerRecurrence('12', '2026-12-04')).toEqual([]);
    expect(changes).toBe(0);
  });

  it('rejects a date outside the server range and an unknown recurrence without emitting', async () => {
    expect((await rejection(source.management.triggerRecurrence('12', '2038-01-17'))).fieldErrors).toHaveProperty('date');
    expect(server.requests).toEqual([]);
    on('POST', 'recurrences/99/trigger', 'error_404.json', 404);
    expect((await rejection(source.management.triggerRecurrence('99', '2026-12-05'))).kind).toBe('notFound');
    expect(changes).toBe(0);
  });

  it('still emits when the trigger fails on the server, the transaction may exist', async () => {
    routes.set('POST recurrences/12/trigger', () => json({ message: 'Internal Firefly III Exception: boom' }, 500));
    const error = await rejection(source.management.triggerRecurrence('12', '2026-12-05'));
    expect([error.kind, error.code]).toEqual(['server', 500]);
    expect(server.requests).toHaveLength(1); // never retried
    expect(changes).toBe(1);
  });
});
