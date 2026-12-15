/*
 * Bulk edits, bulk deletes and the statement import's external id against the Firefly III TEST user. Everything is
 * created here (named with TEST_MARK) and removed in afterAll; no other data is touched.
 */
import { describe, expect, it } from 'vitest';
import { bulkCounts } from '@/domain/bulk';
import type { TransactionGroup } from '@/domain/models';
import { dateOf } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import { loadImportContext, writeImport } from '@/screens/import/importData';
import { planImport, rowsToImport } from '@/screens/import/importPlan';
import { parseStatementText } from '@/screens/import/parseStatement';
import { csobCsv } from '@/screens/import/testStatements';
import { LIVE } from '../live';
import { expectAmount, liveKit, type Kit } from '../liveKit';

/** Removes the categories and tags named [names] at the end (created by name through the bulk edit). */
function laterNamed(k: Kit, categories: string[], tags: string[]) {
  k.later(`categories ${categories.join(', ')}`, async () => {
    for (const c of await k.f.autocompleteCategories('')) if (c.id && categories.includes(c.name)) await k.m.deleteCategory(c.id);
  });
  k.later(`tags ${tags.join(', ')}`, async () => {
    for (const tag of await k.f.tags()) if (tags.includes(tag.name)) await k.m.deleteTag(tag.id);
  });
}

describe.skipIf(!LIVE)('live: bulk edits', () => {
  const kit = liveKit();

  it('sets category, budget and tags on many groups, keeps split groups whole and deletes many', async () => {
    const k = kit();
    const checking = await k.asset('Bulk account', '5000');
    const savings = await k.asset('Bulk savings', '0', 'savingAsset');
    const category = k.name('Bulk category');
    const tagA = k.name('bulk tag A');
    const tagB = k.name('bulk tag B');
    laterNamed(k, [category], [tagA, tagB]);
    const budget = await k.m.createBudget({ name: k.name('Bulk budget') });
    k.later(`budget ${budget.id}`, () => k.m.deleteBudget(budget.id));

    // rules off: the test user's own rules must not change what is checked here.
    const one = await k.withdrawal(checking, '100', k.name('bulk one'), { tags: [tagA] }, false);
    const shop = k.name('Bulk shop');
    const split = await k.create({
      type: 'WITHDRAWAL',
      applyRules: false,
      groupTitle: k.name('bulk split'),
      splits: [
        { date: k.now(), amount: new Big('30'), description: k.name('bulk split a'), sourceId: checking.id, destinationName: shop },
        { date: k.now(), amount: new Big('20'), description: k.name('bulk split b'), sourceId: checking.id, destinationName: shop },
      ],
    });
    const transfer = await k.create({
      type: 'TRANSFER',
      applyRules: false,
      splits: [{ date: k.now(), amount: new Big('10'), description: k.name('bulk transfer'), sourceId: checking.id, destinationId: savings.id }],
    });
    const ids = [one.id, split.id, transfer.id];

    const categorised = await k.f.updateTransactions(ids, { kind: 'category', categoryName: category });
    expect(categorised.items.map((i) => i.status)).toEqual(['done', 'done', 'done']);
    const splitBack = await k.f.transaction(split.id);
    expect(splitBack.splits).toHaveLength(2);
    expect(splitBack.splits.map((s) => s.categoryName)).toEqual([category, category]);
    expect(splitBack.splits.map((s) => s.amount.toFixed())).toEqual(['30', '20']);
    expect(splitBack.title).toBe(split.title);

    const budgeted = await k.f.updateTransactions(ids, { kind: 'budget', budgetId: budget.id });
    expect(budgeted.items.map((i) => [i.status, i.reason ?? null])).toEqual([['done', null], ['done', null], ['skipped', 'noWithdrawal']]);
    expect((await k.f.transaction(split.id)).splits.map((s) => s.budgetId)).toEqual([budget.id, budget.id]);

    const tagged = await k.f.updateTransactions(ids, { kind: 'addTags', tags: [tagB] });
    expect(bulkCounts(tagged).done).toBe(3);
    expect((await k.f.transaction(one.id)).splits[0].tags.sort()).toEqual([tagA, tagB].sort());
    const untagged = await k.f.updateTransactions(ids, { kind: 'removeTags', tags: [tagA] });
    expect(untagged.items.map((i) => i.status)).toEqual(['done', 'unchanged', 'unchanged']);
    expect((await k.f.transaction(one.id)).splits[0].tags).toEqual([tagB]);

    const cleared = await k.f.updateTransactions([one.id], { kind: 'category', categoryName: null });
    expect(cleared.items[0].status).toBe('done');
    expect((await k.f.transaction(one.id)).splits[0].categoryName).toBeNull();
    // Nothing but the edited fields changed.
    expectAmount((await k.f.account(checking.id)).balance, '4840', 'balance after the edits');

    const deleted = await k.f.deleteTransactions([one.id, split.id, one.id]);
    expect(deleted.items.map((i) => [i.id, i.status])).toEqual([[one.id, 'done'], [split.id, 'done']]);
    const again = await k.f.deleteTransactions([one.id]);
    expect(again.items[0]).toMatchObject({ status: 'skipped', reason: 'alreadyDeleted' });
    expectAmount((await k.f.account(checking.id)).balance, '4990', 'balance after the deletes');
  });

  it('imports a statement with external ids and finds every row again', async () => {
    const k = kit();
    const accountNumber = `19-${String(Date.now()).slice(-9)}/0800`;
    const checking = await k.m.createAccount({ name: k.name('Import account'), type: 'ASSET', role: 'defaultAsset', currencyCode: 'CZK', accountNumber });
    k.laterAccount(checking.id);
    const savingsNumber = `${String(Date.now() + 1).slice(-9)}/0300`;
    const savings = await k.m.createAccount({ name: k.name('Import savings'), type: 'ASSET', role: 'savingAsset', currencyCode: 'CZK', accountNumber: savingsNumber });
    k.laterAccount(savings.id);
    const day = dateOf(k.now());
    const shop = k.name('Import shop');
    const payer = k.name('Import payer');
    const run = Date.now().toString(36);
    const csv = csobCsv({
      account: accountNumber,
      rows: [
        { date: day, amount: '-123.40', counterpartyName: shop, id: `LIVE-${run}-1`, operation: 'Platba kartou', message: k.name('import card') },
        { date: day, amount: '-1000.00', counterpartyAccount: savingsNumber, counterpartyName: k.name('Import transfer'), id: `LIVE-${run}-2`, operation: 'Odchozí úhrada' },
        { date: day, amount: '250.00', counterpartyAccount: '2001234567/2010', counterpartyName: payer, id: `LIVE-${run}-3`, operation: 'Příchozí úhrada', vs: '42' },
      ],
    });
    const statement = parseStatementText(csv);
    const accounts = await k.f.accounts('asset');
    const plan = planImport(statement.rows, await loadImportContext(k.source, checking, accounts, statement.start!, statement.end!));
    expect(plan.map((r) => [r.type, r.duplicate, r.transferAccount?.id ?? null])).toEqual([
      ['WITHDRAWAL', null, null],
      ['TRANSFER', null, savings.id],
      ['DEPOSIT', null, null],
    ]);
    // Descriptions carry TEST_MARK for the cleanup (the transfer's description is the counterparty name).
    const rows = plan.map((r) => ({ ...r, description: r.description.includes('Lampyris') ? r.description : k.name(r.description) }));
    const result = await writeImport(k.source, rowsToImport(rows), checking);
    const created = result.items.map((i) => i.group).filter((g): g is TransactionGroup => !!g);
    for (const g of created) k.registerCreated(g);
    expect(result.items.map((i) => i.status)).toEqual(['done', 'done', 'done']);
    // Accounts created by name (shop, payer) are removed too.
    expect(created[0].splits[0]).toMatchObject({ externalId: `LIVE-${run}-1`, destinationName: shop, description: shop });
    expect(created[0].splits[0].notes).toMatch(/^Platba kartou \| /);
    expect(created[2].splits[0].notes).toBe('Příchozí úhrada | VS:42');
    expectAmount((await k.f.account(checking.id)).balance, '-873.40', 'statement account after the import');
    expectAmount((await k.f.account(savings.id)).balance, '1000', 'savings after the import');

    const again = planImport(statement.rows, await loadImportContext(k.source, checking, accounts, statement.start!, statement.end!));
    expect(again.map((r) => r.duplicate?.reason ?? null)).toEqual(['externalId', 'externalId', 'externalId']);
    expect(again.map((r) => r.duplicate?.group.id)).toEqual(created.map((g) => g.id));
  });
});
