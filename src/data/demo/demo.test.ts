/*
 * The Android DemoFireflyRepositoryTest and DemoLanguageTest, ported: seed totals, writes updating balances, paging,
 * dashboard figures, search and autocomplete, and the same numbers in both languages.
 */
process.env.TZ = 'Europe/Prague';

import { beforeEach, describe, expect, it } from 'vitest';
import { Big, ZERO } from '@/lib/decimal';
import { addDays, dateOf, makeDateTime } from '@/lib/dates';
import { FireflyError } from '@/domain/errors';
import type { DataSource } from '@/domain/repository';
import type { SplitDraft, TransactionDraft, TransactionGroup } from '@/domain/models';
import { setLanguageForTests } from '@/i18n/i18n';
import { createDemoDataSourceWith } from './dataSource';
import { createDemoDataSource } from './index';
import { DEMO_AUTOCOMPLETE_LIMIT, DEMO_PAGE_SIZE, demoNoCategory } from './models';
import { DemoSeed } from './seed';

const TODAY = '2026-12-10';
const MONTH_START = '2026-12-01';
const MONTH_END = '2026-12-31';
const HISTORY_START = '2026-08-01';

const demo = (): DataSource => createDemoDataSourceWith({ today: () => TODAY, latencyMs: 0 });

async function allTransactions(ds: DataSource): Promise<TransactionGroup[]> {
  const result: TransactionGroup[] = [];
  for (let page = 1; ; page++) {
    const current = await ds.firefly.transactions(page);
    result.push(...current.items);
    if (current.currentPage >= current.totalPages) return result;
  }
}

async function rejection(promise: Promise<unknown>): Promise<FireflyError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(FireflyError);
  return error as FireflyError;
}

const same = (expected: Big | string | number, actual: Big | null | undefined) => {
  expect(actual, `expected ${expected}`).not.toBeNull();
  expect(actual!.eq(expected), `expected ${expected} but was ${actual}`).toBe(true);
};

const at = (date: string, hour: number, minute = 0) => makeDateTime(date, hour, minute);

beforeEach(() => setLanguageForTests('cs'));

describe('demo seed', () => {
  it('account balances equal opening balance plus transactions', async () => {
    const ds = demo();
    const transactions = await allTransactions(ds);
    expect(transactions.length).toBeGreaterThan(150);
    expect(transactions.every((g) => dateOf(g.splits[0].date) <= TODAY)).toBe(true);
    expect(transactions.every((g) => dateOf(g.splits[0].date) >= HISTORY_START)).toBe(true);

    const accounts = [...(await ds.firefly.accounts('asset')), ...(await ds.firefly.accounts('liabilities'))];
    expect(new Set(accounts.map((a) => a.name))).toEqual(new Set(DemoSeed.OPENING_BALANCES.keys()));
    for (const account of accounts) {
      let expected = DemoSeed.OPENING_BALANCES.get(account.name)!;
      for (const group of transactions) {
        for (const split of group.splits) {
          const amount =
            split.currency.code === account.currency.code
              ? split.amount
              : split.foreignCurrency?.code === account.currency.code
                ? split.foreignAmount!
                : split.amount;
          if (split.sourceId === account.id) expected = expected.minus(amount);
          if (split.destinationId === account.id) expected = expected.plus(amount);
        }
      }
      same(expected, account.balance);
      same(expected, (await ds.firefly.account(account.id)).balance);
    }
    const eur = accounts.find((a) => a.name === DemoSeed.EUR_ACCOUNT)!;
    expect(eur.currency.code).toBe('EUR');
    expect(eur.balance.gt(0)).toBe(true);
    expect((await ds.firefly.primaryCurrency()).code).toBe('CZK');
    for (const liability of accounts.filter((a) => a.type === 'LIABILITY')) {
      expect(liability.balance.lt(0)).toBe(true);
      expect(liability.liabilityDirection).toBe('debit');
    }
    const card = accounts.find((a) => a.name === DemoSeed.CREDIT_CARD)!;
    expect(card.role).toBe('ccAsset');
    expect(card.balance.lt(0)).toBe(true);
  });

  it('is deterministic for the same day and matches the Android figures', async () => {
    const first = await allTransactions(demo());
    const second = await allTransactions(demo());
    expect(first).toEqual(second);

    // The Android demo shows a net worth of 116 397,50 Kč + 99,25 € on 11 December 2026 (same java.util.Random
    // sequence, same rules, Europe/Prague).
    const ds = createDemoDataSourceWith({ today: () => '2026-12-11', latencyMs: 0 });
    const summary = await ds.firefly.summary(MONTH_START, '2026-12-11');
    same('116397.50', summary.netWorth.find((x) => x.currency.code === 'CZK')!.amount);
    same('99.25', summary.netWorth.find((x) => x.currency.code === 'EUR')!.amount);
    expect((await ds.firefly.transactions(1)).total).toBe(230);
    const assets = await ds.firefly.accounts('asset');
    expect(assets.map((a) => a.name)).toEqual([
      DemoSeed.CHECKING, DemoSeed.SAVINGS, DemoSeed.CASH, DemoSeed.CREDIT_CARD, DemoSeed.EUR_ACCOUNT,
    ]);
  });

  it('createDemoDataSource gives an independent demo source', async () => {
    const a = createDemoDataSource();
    const b = createDemoDataSource();
    expect(a.mode).toBe('demo');
    expect(a.changes).not.toBe(b.changes);
  });
});

describe('demo writes', () => {
  it('create, update and delete round trip updates balances and emits changes', async () => {
    const ds = demo();
    let emissions = 0;
    ds.changes.subscribe(() => emissions++);
    const checking = (await ds.firefly.accounts('asset')).find((a) => a.name === DemoSeed.CHECKING)!;
    const before = checking.balance;
    const countBefore = (await ds.firefly.transactions(1)).total;

    const created = await ds.firefly.createTransaction({
      type: 'WITHDRAWAL',
      splits: [
        {
          date: at(TODAY, 23, 59),
          amount: new Big('123.45'),
          description: 'Testovací nákup',
          sourceId: checking.id,
          destinationName: 'Nový obchod',
          categoryName: 'Nová kategorie',
          tags: ['test'],
        },
      ],
    });
    expect(emissions).toBe(1);
    const split = created.splits[0];
    expect(split.description).toBe('Testovací nákup');
    expect(split.destinationName).toBe('Nový obchod');
    expect(split.destinationType).toBe('Expense account');
    expect(split.currency.code).toBe('CZK');
    expect(split.categoryId).not.toBeNull();
    expect(split.tags).toEqual(['test']);
    expect(await ds.firefly.transaction(created.id)).toEqual(created);
    expect((await ds.firefly.transactions(1)).total).toBe(countBefore + 1);
    expect((await ds.firefly.transactions(1)).items[0].id).toBe(created.id);
    expect((await ds.firefly.accounts('expense')).some((a) => a.name === 'Nový obchod')).toBe(true);
    expect((await ds.firefly.tags()).some((x) => x.name === 'test')).toBe(true);
    same(before.minus('123.45'), (await ds.firefly.account(checking.id)).balance);

    const updated = await ds.firefly.updateTransaction(created.id, {
      type: 'WITHDRAWAL',
      splits: [
        {
          journalId: split.journalId,
          date: split.date,
          amount: new Big('200'),
          description: 'Upravený nákup',
          sourceId: checking.id,
          destinationId: split.destinationId,
        },
      ],
    });
    expect(emissions).toBe(2);
    expect(updated.id).toBe(created.id);
    expect(updated.splits[0].journalId).toBe(split.journalId);
    same(200, updated.splits[0].amount);
    same(before.minus(200), (await ds.firefly.account(checking.id)).balance);

    await ds.firefly.deleteTransaction(created.id);
    expect(emissions).toBe(3);
    same(before, (await ds.firefly.account(checking.id)).balance);
    expect((await ds.firefly.transactions(1)).total).toBe(countBefore);
    expect((await rejection(ds.firefly.transaction(created.id))).kind).toBe('notFound');
    expect((await rejection(ds.firefly.deleteTransaction(created.id))).kind).toBe('notFound');
    expect(emissions).toBe(3);
  });

  it('a transfer between currencies needs a foreign amount', async () => {
    const ds = demo();
    const assets = await ds.firefly.accounts('asset');
    const checking = assets.find((a) => a.name === DemoSeed.CHECKING)!;
    const eur = assets.find((a) => a.name === DemoSeed.EUR_ACCOUNT)!;
    const draft = (foreign: Big | null): TransactionDraft => ({
      type: 'TRANSFER',
      splits: [
        {
          date: at(TODAY, 12),
          amount: new Big('2435'),
          description: 'Dobití',
          sourceId: checking.id,
          destinationId: eur.id,
          foreignAmount: foreign,
          foreignCurrencyCode: foreign ? 'EUR' : null,
        },
      ],
    });
    const error = await rejection(ds.firefly.createTransaction(draft(null)));
    expect(error.fieldErrors['transactions.0.foreign_amount']).toBeDefined();
    await ds.firefly.createTransaction(draft(new Big('100')));
    same(eur.balance.plus(100), (await ds.firefly.account(eur.id)).balance);
    same(checking.balance.minus(2435), (await ds.firefly.account(checking.id)).balance);
  });

  it('rejects invalid drafts with field errors and changes nothing', async () => {
    const ds = demo();
    let emissions = 0;
    ds.changes.subscribe(() => emissions++);
    const checking = (await ds.firefly.accounts('asset')).find((a) => a.name === DemoSeed.CHECKING)!;
    const supermarket = (await ds.firefly.accounts('expense')).find((a) => a.name === 'Supermarket Lípa')!;
    const countBefore = (await ds.firefly.transactions(1)).total;
    const accountsBefore = (await ds.firefly.accounts('all')).length;
    const split = (o: Partial<SplitDraft> = {}): SplitDraft => ({
      date: at(TODAY, 10),
      amount: new Big('100'),
      description: 'Nákup',
      sourceId: checking.id,
      destinationName: 'Obchod, který nevznikne',
      ...o,
    });
    const fails = async (draft: TransactionDraft, ...keys: string[]) => {
      const error = await rejection(ds.firefly.createTransaction(draft));
      for (const key of keys) expect(error.fieldErrors[key], `${key} in ${JSON.stringify(error.fieldErrors)}`).toBeDefined();
      expect(error.message.trim()).not.toBe('');
    };
    await fails({ type: 'WITHDRAWAL', splits: [split({ amount: new Big(0), description: '  ' })] }, 'transactions.0.amount', 'transactions.0.description');
    await fails({ type: 'WITHDRAWAL', splits: [split({ amount: new Big(-5) })] }, 'transactions.0.amount');
    await fails({ type: 'WITHDRAWAL', splits: [split({ sourceId: null })] }, 'transactions.0.source_id');
    await fails({ type: 'TRANSFER', splits: [split({ destinationId: checking.id, destinationName: null })] }, 'transactions.0.destination_id');
    await fails({ type: 'TRANSFER', splits: [split({ destinationId: supermarket.id, destinationName: null })] }, 'transactions.0.destination_id');
    await fails({ type: 'WITHDRAWAL', splits: [split(), split()] }, 'group_title');
    await fails({ type: 'WITHDRAWAL', splits: [split({ budgetId: '999' })] }, 'transactions.0.budget_id');
    expect((await rejection(ds.firefly.updateTransaction('999999', { type: 'WITHDRAWAL', splits: [split()] }))).kind).toBe('notFound');
    expect((await ds.firefly.transactions(1)).total).toBe(countBefore);
    expect((await ds.firefly.accounts('all')).length).toBe(accountsBefore);
    expect(emissions).toBe(0);
  });
});

describe('demo reads', () => {
  it('pages transactions by fifty, newest first', async () => {
    const ds = demo();
    const first = await ds.firefly.transactions(1);
    expect(first.currentPage).toBe(1);
    expect(first.items.length).toBe(DEMO_PAGE_SIZE);
    expect(first.totalPages).toBe(Math.ceil(first.total / DEMO_PAGE_SIZE));
    const last = await ds.firefly.transactions(first.totalPages);
    expect(last.items.length).toBe(first.total - DEMO_PAGE_SIZE * (first.totalPages - 1));
    expect((await ds.firefly.transactions(first.totalPages + 1)).items).toEqual([]);
    const all = await allTransactions(ds);
    expect(all.length).toBe(first.total);
    expect(new Set(all.map((g) => g.id)).size).toBe(all.length);
    for (let i = 1; i < all.length; i++) {
      expect(Date.parse(all[i - 1].splits[0].date)).toBeGreaterThanOrEqual(Date.parse(all[i].splits[0].date));
    }
    const yesterday = addDays(TODAY, -1);
    const oneDay = await ds.firefly.transactions(1, 'all', yesterday, yesterday);
    expect(oneDay.items.every((g) => dateOf(g.splits[0].date) === yesterday)).toBe(true);
    expect(oneDay.items.some((g) => g.splits[0].description === 'Vstupenky na koncert')).toBe(true);
    const deposits = await ds.firefly.transactions(1, 'deposit');
    expect(deposits.items.length).toBeGreaterThan(0);
    expect(deposits.items.every((g) => g.splits[0].type === 'DEPOSIT')).toBe(true);
    const checking = (await ds.firefly.accounts('asset')).find((a) => a.name === DemoSeed.CHECKING)!;
    const page = await ds.firefly.accountTransactions(checking.id, 1);
    expect(page.items.every((g) => g.splits.some((s) => s.sourceId === checking.id || s.destinationId === checking.id))).toBe(true);
    expect((await rejection(ds.firefly.accountTransactions('999999', 1))).kind).toBe('notFound');
  });

  it('the summary is consistent with balances and budgets', async () => {
    const ds = demo();
    const summary = await ds.firefly.summary(MONTH_START, TODAY);
    const included = [...(await ds.firefly.accounts('asset')), ...(await ds.firefly.accounts('liabilities'))].filter(
      (a) => a.active && a.includeInNetWorth,
    );
    expect(new Set(summary.netWorth.map((x) => x.currency.code))).toEqual(new Set(['CZK', 'EUR']));
    for (const money of summary.netWorth) {
      const expected = included.filter((a) => a.currency.code === money.currency.code).reduce((s, a) => s.plus(a.balance), ZERO);
      same(expected, money.amount);
    }
    for (const list of [summary.balance, summary.spent, summary.earned, summary.billsPaid, summary.billsUnpaid, summary.leftToSpend]) {
      expect(list[0].currency.code).toBe('CZK');
    }
    expect(summary.spent[0].amount.lt(0)).toBe(true);
    expect(summary.earned[0].amount.gt(0)).toBe(true);
    for (const balance of summary.balance) {
      const earned = summary.earned.find((x) => x.currency.code === balance.currency.code)?.amount ?? ZERO;
      const spent = summary.spent.find((x) => x.currency.code === balance.currency.code)?.amount ?? ZERO;
      same(earned.plus(spent), balance.amount);
    }
    const budgets = await ds.firefly.budgets(MONTH_START, TODAY);
    const limits = budgets.flatMap((b) => b.limits).reduce((s, l) => s.plus(l.amount), ZERO);
    const budgeted = budgets.flatMap((b) => b.spent).filter((m) => m.currency.code === 'CZK').reduce((s, m) => s.plus(m.amount), ZERO);
    same(limits.minus(budgeted), summary.leftToSpend[0].amount);
  });

  it('income and expense history has two positive series without transfers', async () => {
    const ds = demo();
    const series = await ds.firefly.incomeExpenseHistory(HISTORY_START, TODAY, '1M');
    expect(series.map((s) => s.label)).toEqual(['earned', 'spent']);
    for (const line of series) {
      expect(line.points.map((p) => p.date)).toEqual(['2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', MONTH_START]);
      expect(line.points.every((p) => p.value.gt(0))).toBe(true);
    }
    const spentTotal = series[1].points.reduce((s, p) => s.plus(p.value), ZERO);
    const byCategory = await ds.firefly.expensesByCategory(HISTORY_START, TODAY);
    same(byCategory.reduce((s, x) => s.plus(x.amount), ZERO), spentTotal);
    expect(byCategory.some((x) => x.id === null && x.name === demoNoCategory())).toBe(true);
    const octoberDeposits = (await allTransactions(ds))
      .filter((g) => g.splits[0].type === 'DEPOSIT' && g.splits[0].date.slice(5, 7) === '10')
      .reduce((s, g) => s.plus(g.splits[0].amount), ZERO);
    same(octoberDeposits, series[0].points[2].value);
    const weekly = await ds.firefly.incomeExpenseHistory(MONTH_START, TODAY, '1W');
    expect(weekly[0].points[0].date).toBe(MONTH_START);
  });

  it('balance history ends at the current balance', async () => {
    const ds = demo();
    const assets = await ds.firefly.accounts('asset');
    const history = await ds.firefly.accountBalanceHistory(addDays(TODAY, -30), TODAY, '1D');
    expect(new Set(history.map((s) => s.id))).toEqual(new Set(assets.map((a) => a.id)));
    for (const s of history) {
      expect(s.points.length).toBe(31);
      same(assets.find((a) => a.id === s.id)!.balance, s.points[s.points.length - 1].value);
    }
    const mortgage = (await ds.firefly.accounts('liabilities')).find((a) => a.name === DemoSeed.MORTGAGE)!;
    const single = await ds.firefly.accountBalanceHistory('2026-09-01', TODAY, '1M', [mortgage.id]);
    expect(single.length).toBe(1);
    expect(single[0].points.length).toBe(4);
    same(mortgage.balance, single[0].points[3].value);
  });

  it('the entertainment budget is overspent this month', async () => {
    const ds = demo();
    const budgets = await ds.firefly.budgets(MONTH_START, MONTH_END);
    expect(budgets.map((b) => b.name)).toEqual(['Jídlo', 'Doprava', 'Zábava', 'Domácnost']);
    const fun = budgets.find((b) => b.name === DemoSeed.BUDGET_FUN)!;
    const limit = fun.limits[0];
    expect(fun.limits.length).toBe(1);
    expect([limit.start, limit.end]).toEqual([MONTH_START, MONTH_END]);
    same(2000, limit.amount);
    const spent = fun.spent.find((m) => m.currency.code === 'CZK')!.amount;
    expect(spent.gt(limit.amount)).toBe(true);
    same(spent, limit.spent);
    const page = await ds.firefly.budgetTransactions(fun.id, 1, MONTH_START, MONTH_END);
    same(spent, page.items.flatMap((g) => g.splits).filter((s) => s.budgetId === fun.id).reduce((s, x) => s.plus(x.amount), ZERO));
  });

  it('piggy bank amounts stay between zero and the target', async () => {
    const ds = demo();
    const piggyBanks = await ds.firefly.piggyBanks();
    expect(piggyBanks.map((p) => p.name)).toEqual(['Dovolená u moře', 'Nový notebook', 'Rezerva']);
    expect(piggyBanks[2].targetAmount).toBeNull();
    const holiday = piggyBanks[0];
    const target = holiday.targetAmount!;
    const accountId = holiday.accounts[0].accountId;
    const checking = (await ds.firefly.accounts('asset')).find((a) => a.name === DemoSeed.CHECKING)!;
    await rejection(ds.firefly.changePiggyBankAmount(holiday.id, accountId, target.minus(holiday.currentAmount).plus(1)));
    await rejection(ds.firefly.changePiggyBankAmount(holiday.id, accountId, holiday.currentAmount.neg().minus(1)));
    await rejection(ds.firefly.changePiggyBankAmount(holiday.id, checking.id, new Big(10)));
    expect((await rejection(ds.firefly.changePiggyBankAmount('999', accountId, new Big(10)))).kind).toBe('notFound');
    const added = await ds.firefly.changePiggyBankAmount(holiday.id, accountId, new Big(1500));
    same(holiday.currentAmount.plus(1500), added.currentAmount);
    same(target.minus(added.currentAmount), added.leftToSave);
    const full = await ds.firefly.changePiggyBankAmount(holiday.id, accountId, target.minus(added.currentAmount));
    expect(full.percentage).toBe(100);
    const empty = await ds.firefly.changePiggyBankAmount(holiday.id, accountId, full.currentAmount.neg());
    expect(empty.currentAmount.eq(0)).toBe(true);
    expect(empty.percentage).toBe(0);
  });

  it('subscriptions have pay dates and paid dates', async () => {
    const ds = demo();
    const subscriptions = await ds.firefly.subscriptions(MONTH_START, MONTH_END);
    expect(subscriptions.length).toBe(4);
    const gym = subscriptions.find((s) => s.name === 'Posilovna')!;
    expect(gym.payDates).toEqual([MONTH_START]);
    expect(gym.paidDates.map((p) => p.date)).toEqual([MONTH_START]);
    expect((await ds.firefly.transaction(gym.paidDates[0].transactionGroupId!)).splits[0].subscriptionId).toBe(gym.id);
    expect(gym.nextExpectedMatch).toBe('2027-01-01');
    const phone = subscriptions.find((s) => s.name === 'Mobilní tarif')!;
    expect(phone.payDates).toEqual(['2026-12-12']);
    expect(phone.paidDates).toEqual([]);
    expect(phone.nextExpectedMatch).toBe('2026-12-12');
    const insurance = subscriptions.find((s) => s.name === 'Pojištění auta')!;
    expect(insurance.repeatFrequency).toBe('yearly');
    expect(insurance.payDates).toEqual([]);
    const insuranceYear = (await ds.firefly.subscriptions(HISTORY_START, TODAY)).find((s) => s.name === 'Pojištění auta')!;
    expect(insuranceYear.payDates.length).toBe(1);
    expect(insuranceYear.paidDates.map((p) => p.date)).toEqual(insuranceYear.payDates);
    const summary = await ds.firefly.summary(MONTH_START, MONTH_END);
    same(-449, summary.billsUnpaid[0].amount);
    same(1149, summary.billsPaid[0].amount); // gym 890 + streaming 259
  });

  it('searches and autocompletes', async () => {
    const ds = demo();
    const groceries = await ds.firefly.searchTransactions('category:Potraviny', 1);
    expect(groceries.total).toBeGreaterThan(10);
    expect(groceries.items.every((g) => g.splits.some((s) => s.categoryName === 'Potraviny'))).toBe(true);
    const big = await ds.firefly.searchTransactions('amount_more:10000', 1);
    expect(big.items.length).toBeGreaterThan(0);
    expect(big.items.every((g) => g.splits.some((s) => s.amount.gt(10000)))).toBe(true);
    expect(big.items.some((g) => g.splits[0].description === 'Splátka hypotéky')).toBe(true);
    expect((await ds.firefly.searchTransactions('SUPERMARKET lípa', 1)).total).toBeGreaterThan(0);
    const quoted = await ds.firefly.searchTransactions('"Velký nákup"', 1);
    expect(quoted.total).toBeGreaterThan(0);
    expect(quoted.items.every((g) => g.splits.length > 1)).toBe(true);
    const loose = await ds.firefly.searchTransactions('has_no_category:true type:withdrawal', 1);
    expect(loose.total).toBeGreaterThan(0);
    expect(loose.items.every((g) => g.splits.some((s) => s.categoryId === null))).toBe(true);
    const holiday = await ds.firefly.searchTransactions('tag:dovolená', 1);
    expect(holiday.items.some((g) => g.splits[0].currency.code === 'EUR')).toBe(true);
    expect((await ds.firefly.searchTransactions('   ', 1)).total).toBe(0);
    expect((await ds.firefly.searchTransactions('amount:2,99 type:withdrawal', 1)).total).toBeGreaterThan(0);

    const assets = await ds.firefly.autocompleteAccounts('', ['Asset account']);
    expect(assets.length).toBe(5);
    expect(assets.every((a) => a.type === 'Asset account' && a.nameWithBalance != null)).toBe(true);
    expect((await ds.firefly.autocompleteAccounts('hypo', ['Asset account', 'Mortgage', 'Loan'])).map((a) => a.name)).toEqual([DemoSeed.MORTGAGE]);
    expect((await ds.firefly.autocompleteAccounts('', ['Expense account'])).length).toBeLessThanOrEqual(DEMO_AUTOCOMPLETE_LIMIT);
    expect((await ds.firefly.autocompleteCategories('ZÁBAV')).map((x) => x.name)).toEqual(['Zábava']);
    expect((await ds.firefly.autocompleteCategories('')).length).toBe(12);
    expect((await ds.firefly.autocompleteBudgets('dom')).map((x) => x.name)).toEqual(['Domácnost']);
    expect((await ds.firefly.autocompleteTags('PRÁ')).map((x) => x.name)).toEqual(['práce']);
    const descriptions = await ds.firefly.autocompleteDescriptions('tank');
    expect(descriptions.length).toBeGreaterThan(0);
    expect(new Set(descriptions.map((d) => d.name.toLowerCase())).size).toBe(descriptions.length);
  });
});

describe('demo language', () => {
  async function numbers(ds: DataSource): Promise<string[]> {
    const out: string[] = [];
    for (const a of (await ds.firefly.accounts('all')).sort((x, y) => Number(x.id) - Number(y.id))) out.push(`account ${a.id} ${a.type} ${a.currency.code} ${a.balance}`);
    for (const g of await allTransactions(ds)) {
      for (const s of g.splits) {
        out.push(`split ${g.id}/${s.journalId} ${s.type} ${s.date} ${s.amount} ${s.sourceId}>${s.destinationId} c${s.categoryId} b${s.budgetId} s${s.subscriptionId} ${s.tags.length}`);
      }
    }
    for (const r of await ds.management.rules()) {
      out.push(`rule ${r.id} matches ${(await ds.management.testRule(r.id, HISTORY_START, TODAY)).map((g) => g.id)}`);
    }
    for (const r of await ds.management.recurrences()) out.push(`recurrence ${r.id} ${r.repetitions.map((x) => x.occurrences)}`);
    const summary = await ds.firefly.summary(HISTORY_START, TODAY);
    out.push(`summary ${summary.spent.map((m) => m.amount)} ${summary.earned.map((m) => m.amount)} ${summary.netWorth.map((m) => m.amount)}`);
    return out;
  }

  it('English sample data has English texts and the same numbers as the Czech one', async () => {
    const czech = await numbers(demo());
    setLanguageForTests('en');
    const ds = demo();
    const english = await numbers(ds);
    expect(english).toEqual(czech);
    const assets = (await ds.firefly.accounts('asset')).map((a) => a.name);
    expect(assets).toContain('Checking account');
    const texts = (await allTransactions(ds)).flatMap((g) => g.splits.flatMap((s) => [s.description, s.categoryName, s.notes, ...s.tags]));
    expect(texts.filter((x) => x && /[áčďéěíňóřšťúůýž]/i.test(x))).toEqual([]);
    const recurrences = await ds.management.recurrences();
    const describe = (title: string) => recurrences.find((r) => r.title === title)!.repetitions[0].description;
    expect(describe(DemoSeed.RECURRENCE_PHONE)).toBe('Every month on day 12');
    expect(describe(DemoSeed.RECURRENCE_POCKET_MONEY)).toBe('Every week on Friday');
    expect((await ds.firefly.expensesByCategory(HISTORY_START, TODAY)).some((x) => x.id === null && x.name === 'No category')).toBe(true);
    expect((await rejection(ds.firefly.transaction('999999'))).message).toBe('Transaction 999999 does not exist.');
    setLanguageForTests('cs');
    expect((await rejection(demo().firefly.transaction('999999'))).message).toBe('Transakce 999999 neexistuje.');
  });
});
