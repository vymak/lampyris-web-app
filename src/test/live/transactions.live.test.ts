import { describe, expect, it } from 'vitest';
import type { SplitDraft, TransactionDraft } from '@/domain/models';
import { mergePage } from '@/domain/transactions';
import { dateOf } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import { LIVE } from '../live';
import { expectAmount, expectFireflyError, liveKit } from '../liveKit';

describe.skipIf(!LIVE)('live: transactions', () => {
  const kit = liveKit();

  it('withdrawal, deposit, transfer and split change balances, can be edited and deleted', async () => {
    const k = kit();
    const checking = await k.asset('Checking', '10000');
    const savings = await k.asset('Savings', '0', 'savingAsset');
    const category = k.name('Food');
    const tag = k.name('tag');

    // Withdrawal to a NEW expense account given by name: the server creates it, the category and the tag.
    const shop = k.name('Bakery');
    const withdrawal = await k.create({
      type: 'WITHDRAWAL',
      splits: [{ date: k.now(), amount: new Big('250.50'), description: k.name('purchase'), sourceId: checking.id, destinationName: shop, categoryName: category, tags: [tag], notes: 'note 1\nnote 2' }],
    });
    const w = withdrawal.splits[0];
    expect(w.type).toBe('WITHDRAWAL');
    expect(w.sourceId).toBe(checking.id);
    expect(w.destinationName).toBe(shop);
    expect(w.destinationType).toBe('Expense account');
    expect(w.categoryName).toBe(category);
    expect(w.tags).toEqual([tag]);
    expect(w.notes).toBe('note 1\nnote 2');
    expect(w.currency.code).toBe('CZK');
    expectAmount(w.amount, '250.50', 'withdrawal amount (positive)');
    expectAmount((await k.f.account(checking.id)).balance, '9749.50', 'after withdrawal');

    const payer = k.name('Employer');
    const deposit = await k.create({
      type: 'DEPOSIT',
      splits: [{ date: k.now(), amount: new Big('1000'), description: k.name('income'), sourceName: payer, destinationId: checking.id }],
    });
    expect(deposit.splits[0].type).toBe('DEPOSIT');
    expect(deposit.splits[0].sourceName).toBe(payer);
    expect(deposit.splits[0].sourceType).toBe('Revenue account');
    expectAmount((await k.f.account(checking.id)).balance, '10749.50', 'after deposit');

    const transfer = await k.create({
      type: 'TRANSFER',
      splits: [{ date: k.now(), amount: new Big('2000'), description: k.name('transfer'), sourceId: checking.id, destinationId: savings.id }],
    });
    expect(transfer.splits[0].type).toBe('TRANSFER');
    expect(transfer.splits[0].sourceId).toBe(checking.id);
    expect(transfer.splits[0].destinationId).toBe(savings.id);
    expectAmount((await k.f.account(checking.id)).balance, '8749.50', 'source after transfer');
    expectAmount((await k.f.account(savings.id)).balance, '2000', 'destination after transfer');

    // A split withdrawal keeps the typed order.
    const market = k.name('Market');
    const groupTitle = k.name('big shopping');
    const descriptions = [k.name('groceries'), k.name('drugstore')];
    const split = await k.create({
      type: 'WITHDRAWAL',
      groupTitle,
      splits: [
        { date: k.now(), amount: new Big('100'), description: descriptions[0], sourceId: checking.id, destinationName: market },
        { date: k.now(), amount: new Big('50'), description: descriptions[1], sourceId: checking.id, destinationName: market },
      ],
    });
    expect(split.title).toBe(groupTitle);
    expect(split.splits.map((s) => s.description)).toEqual(descriptions);
    const splitBack = await k.f.transaction(split.id);
    expect(splitBack.splits.map((s) => s.description)).toEqual(descriptions);
    expect(splitBack.splits.map((s) => s.order)).toEqual([0, 1]);
    expectAmount((await k.f.account(checking.id)).balance, '8599.50', 'after split');

    // Edit the withdrawal: amount, description, category and tags cleared, notes changed.
    const loaded = await k.f.transaction(withdrawal.id);
    const first = loaded.splits[0];
    const newDescription = k.name('purchase edited');
    const edited = await k.f.updateTransaction(withdrawal.id, {
      type: 'WITHDRAWAL',
      splits: [{ journalId: first.journalId, date: first.date, amount: new Big('300'), description: newDescription, sourceId: checking.id, destinationId: first.destinationId, categoryName: null, tags: [], notes: 'edited' }],
    });
    expectAmount(edited.splits[0].amount, '300', 'edited amount');
    expect(edited.splits[0].description).toBe(newDescription);
    expect(edited.splits[0].categoryName).toBeNull();
    expect(edited.splits[0].tags).toEqual([]);
    expect(edited.splits[0].notes).toBe('edited');
    expect(edited.splits[0].journalId).toBe(first.journalId);
    expectAmount((await k.f.account(checking.id)).balance, '8550', 'after edit');

    // Add a split on update, then remove the first one.
    const two = await k.f.updateTransaction(split.id, {
      type: 'WITHDRAWAL',
      groupTitle,
      splits: [
        ...splitBack.splits.map((s): SplitDraft => ({ journalId: s.journalId, date: s.date, amount: s.amount, description: s.description, sourceId: s.sourceId, destinationId: s.destinationId })),
        { date: splitBack.splits[0].date, amount: new Big('25'), description: k.name('third'), sourceId: checking.id, destinationId: splitBack.splits[0].destinationId },
      ],
    });
    expect(two.splits.length).toBe(3);
    expectAmount((await k.f.account(checking.id)).balance, '8525', 'after adding a split');
    const kept = two.splits.slice(1);
    const fewer = await k.f.updateTransaction(split.id, {
      type: 'WITHDRAWAL',
      groupTitle,
      splits: kept.map((s): SplitDraft => ({ journalId: s.journalId, date: s.date, amount: s.amount, description: s.description, sourceId: s.sourceId, destinationId: s.destinationId })),
    });
    expect(fewer.splits.map((s) => s.journalId)).toEqual(kept.map((s) => s.journalId));
    expectAmount((await k.f.account(checking.id)).balance, '8625', 'after removing a split');

    await k.f.deleteTransaction(split.id);
    await expectFireflyError(() => k.f.transaction(split.id), 'notFound');
    expectAmount((await k.f.account(checking.id)).balance, '8700', 'after deleting the split group');
  });

  it('stores a foreign amount and clears it again', async () => {
    const k = kit();
    const checking = await k.asset('Foreign', '1000');
    const tx = await k.withdrawal(checking, '250', k.name('foreign purchase'), { foreignAmount: new Big('10.25'), foreignCurrencyCode: 'EUR' });
    const s = tx.splits[0];
    expectAmount(s.foreignAmount, '10.25', 'foreign amount');
    expect(s.foreignCurrency?.code).toBe('EUR');
    expectAmount((await k.f.account(checking.id)).balance, '750', 'the account currency amount counts');
    const cleared = await k.f.updateTransaction(tx.id, {
      type: 'WITHDRAWAL',
      splits: [{ journalId: s.journalId, date: s.date, amount: s.amount, description: s.description, sourceId: s.sourceId, destinationId: s.destinationId, foreignAmount: null }],
    });
    expect(cleared.splits[0].foreignAmount).toBeNull();
    expect(cleared.splits[0].foreignCurrency).toBeNull();
  });

  it('reports a transfer to the same account as a validation error', async () => {
    const k = kit();
    const checking = await k.asset('Same account');
    const error = await expectFireflyError(
      () => k.create({ type: 'TRANSFER', splits: [{ date: k.now(), amount: new Big('1'), description: k.name('error'), sourceId: checking.id, destinationId: checking.id }] }),
      'validation',
    );
    expect(Object.keys(error.fieldErrors).length).toBeGreaterThan(0);
  });

  it('does not store a create twice when its answer was lost and it is saved again', async () => {
    const k = kit();
    const checking = await k.asset('Lost answer');
    const description = k.name('lost answer');
    const draft: TransactionDraft = {
      type: 'WITHDRAWAL',
      splits: [{ date: k.now(), amount: new Big('77'), description, sourceId: checking.id, destinationName: k.name('Shop C') }],
    };
    const realFetch = globalThis.fetch;
    let loseAnswer = true;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await realFetch(input, init);
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (loseAnswer && init?.method === 'POST' && url.endsWith('/proxy/api/v1/transactions')) {
        loseAnswer = false;
        throw new TypeError('answer lost');
      }
      return response;
    }) as typeof fetch;
    try {
      await expectFireflyError(() => k.f.createTransaction(draft), 'network');
    } finally {
      globalThis.fetch = realFetch;
    }
    const stored = await k.f.createTransaction(draft);
    k.registerCreated(stored, draft);
    const copies = (await k.f.accountTransactions(checking.id, 1)).items.filter((g) => g.splits.some((s) => s.description === description));
    for (const copy of copies.filter((c) => c.id !== stored.id)) k.later(`transaction ${copy.id}`, () => k.f.deleteTransaction(copy.id));
    expect(copies.map((c) => c.id)).toEqual([stored.id]);
  });

  it('pages by split: a group with more splits than a page comes back on two pages and merges', async () => {
    const k = kit();
    const checking = await k.asset('Paging', '100000');
    const shop = k.name('Paging shop');
    const now = k.now();
    const splits: SplitDraft[] = Array.from({ length: 52 }, (_, i) => ({
      date: now,
      amount: new Big(i + 1),
      description: k.name(`paging split ${i + 1}`),
      sourceId: checking.id,
      destinationName: shop,
    }));
    const group = await k.create({ type: 'WITHDRAWAL', groupTitle: k.name('paging group'), splits });
    expect(group.splits.length).toBe(52);
    const day = dateOf(group.splits[0].date);

    const page1 = await k.f.accountTransactions(checking.id, 1, day, day);
    const page2 = await k.f.accountTransactions(checking.id, 2, day, day);
    expect(page1.totalPages).toBe(2);
    expect(page1.items.map((g) => g.id)).toEqual([group.id]);
    expect(page2.items.map((g) => g.id)).toEqual([group.id]);
    expect(page1.items[0].splits.length + page2.items[0].splits.length).toBe(52);
    const merged = mergePage(page1.items, page2.items);
    expect(merged.length).toBe(1);
    expect(merged[0].splits.map((s) => s.description)).toEqual(splits.map((s) => s.description));

    const listPage1 = await k.f.transactions(1, 'withdrawal', day, day);
    expect(listPage1.items.some((g) => g.id === group.id)).toBe(true);
    expectAmount((await k.f.account(checking.id)).balance, String(100000 - (52 * 53) / 2), 'balance after 52 splits');
  });

  it('lists, filters, searches and autocompletes', async () => {
    const k = kit();
    const checking = await k.asset('Lists', '5000');
    const savings = await k.asset('Lists savings', '0', 'savingAsset');
    const category = k.name('List category');
    const tag = k.name('list tag');
    const description = k.name('searchable purchase');
    const shop = k.name('List shop');
    const withdrawal = await k.withdrawal(checking, '42', description, { destinationName: shop, categoryName: category, tags: [tag] });
    const deposit = await k.create({
      type: 'DEPOSIT',
      splits: [{ date: k.now(), amount: new Big('10'), description: k.name('list income'), sourceName: k.name('List payer'), destinationId: checking.id }],
    });
    const transfer = await k.create({
      type: 'TRANSFER',
      splits: [{ date: k.now(), amount: new Big('5'), description: k.name('list transfer'), sourceId: checking.id, destinationId: savings.id }],
    });
    const day = dateOf(withdrawal.splits[0].date);

    const ids = async (type: 'all' | 'withdrawal' | 'deposit' | 'transfer') => (await k.f.transactions(1, type, day, day)).items.map((g) => g.id);
    expect(await ids('all')).toEqual(expect.arrayContaining([withdrawal.id, deposit.id, transfer.id]));
    expect(await ids('withdrawal')).toContain(withdrawal.id);
    expect(await ids('withdrawal')).not.toContain(deposit.id);
    expect(await ids('deposit')).toEqual(expect.arrayContaining([deposit.id]));
    expect(await ids('deposit')).not.toContain(transfer.id);
    expect(await ids('transfer')).toContain(transfer.id);
    const page = await k.f.transactions(1);
    expect(page.currentPage).toBe(1);
    expect(page.items.length).toBeGreaterThan(0);

    const found = await k.f.searchTransactions(`description_contains:"${description}"`, 1);
    expect(found.items.map((g) => g.id)).toEqual([withdrawal.id]);
    expect((await k.f.searchTransactions(`"${description}" amount_more:41`, 1)).items.map((g) => g.id)).toEqual([withdrawal.id]);
    expect((await k.f.searchTransactions(`"${description}" amount_more:43`, 1)).items).toEqual([]);
    // v6.7.18 parses an unclosed quote without an error (older servers answered HTTP 500; the repository maps that).
    expect((await k.f.searchTransactions(`description_contains:"${description}`, 1)).items.map((g) => g.id)).toEqual([withdrawal.id]);

    const accounts = await k.f.autocompleteAccounts(checking.name, ['Asset account']);
    const suggestion = accounts.find((a) => a.id === checking.id);
    expect(suggestion?.type).toBe('Asset account');
    expect(suggestion?.currency?.code).toBe('CZK');
    expect((await k.f.autocompleteAccounts(shop, ['Expense account'])).map((a) => a.name)).toContain(shop);
    expect((await k.f.autocompleteAccounts(shop, ['Asset account', 'Loan'])).map((a) => a.name)).not.toContain(shop);
    expect((await k.f.autocompleteCategories(category)).map((c) => c.name)).toContain(category);
    expect((await k.f.autocompleteCategories('')).map((c) => c.name)).toContain(category);
    expect((await k.f.autocompleteTags(tag)).map((t) => t.name)).toContain(tag);
    const descriptions = await k.f.autocompleteDescriptions(description);
    expect(descriptions.map((d) => d.name)).toEqual([description]);
  });
});
