import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FireflyError } from '@/domain/errors';
import type { DataSource } from '@/domain/repository';
import type { TransactionDraft } from '@/domain/models';
import { setLanguageForTests } from '@/i18n/i18n';
import { dateOf, addDays } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import { createRemoteDataSource } from './index';
import { FakeServer, fixtureResponse, json, noContent, testClient, type Recorded } from './__fixtures__/support';

let server: FakeServer;
let source: DataSource;
let changes: number;

beforeEach(() => {
  setLanguageForTests('cs');
  server = new FakeServer();
  server.install();
  source = createRemoteDataSource(testClient());
  changes = 0;
  source.changes.subscribe(() => changes++);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const date = '2026-12-10T14:35:00+01:00';
const simpleDraft = (type: TransactionDraft['type'] = 'WITHDRAWAL'): TransactionDraft => ({
  type,
  splits: [{ date, amount: new Big('123.45'), description: 'Pekárna', sourceId: '1', destinationName: 'Pekárna U Rohu' }],
});

async function rejection(promise: Promise<unknown>): Promise<FireflyError> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(FireflyError);
    return e as FireflyError;
  }
  throw new Error('No error');
}

const splitsOf = (r: Recorded) => (r.body as { transactions: Record<string, unknown>[] }).transactions;
const flagOf = (r: Recorded) => (r.body as Record<string, unknown>).error_if_duplicate_hash;

describe('RemoteFireflyRepository', () => {
  it('loads every page of the accounts through the proxy with the auth headers', async () => {
    server.enqueue(fixtureResponse('accounts_asset_page1.json'), fixtureResponse('accounts_asset_page2.json'));
    const accounts = await source.firefly.accounts('asset');
    expect(accounts.length).toBeGreaterThan(1);
    const first = server.take();
    expect(first.path).toBe('accounts');
    expect(first.query.get('type')).toBe('asset');
    expect(first.query.get('page')).toBe('1');
    expect(first.query.get('limit')).toBe('50');
    expect(first.headers.get('Authorization')).toBe('Bearer test-token');
    expect(first.headers.get('Accept')).toBe('application/json');
    expect(server.take().query.get('page')).toBe('2');
  });

  it('hides system accounts from all accounts', async () => {
    server.enqueue(fixtureResponse('accounts_all.json'));
    expect((await source.firefly.accounts('all')).map((a) => a.id)).toEqual(['1', '10', '11', '12', '16']);
  });

  it('maps HTTP errors to typed errors', async () => {
    server.enqueue(fixtureResponse('error_401.json', 401), fixtureResponse('error_404.json', 404), fixtureResponse('error_422_laravel.json', 422));
    expect((await rejection(source.firefly.account('1'))).kind).toBe('unauthorized');
    expect((await rejection(source.firefly.account('1'))).kind).toBe('notFound');
    const validation = await rejection(source.firefly.account('1'));
    expect(validation.kind).toBe('validation');
    expect(Object.keys(validation.fieldErrors).length).toBeGreaterThan(0);
  });

  it('finds the reconciliation account by its transactions, else by the longest account name in it', async () => {
    const accounts = (type: string, items: [id: string, name: string, currency: string][]) => json({
      data: items.map(([id, name, currency_code]) => ({ type: 'accounts', id, attributes: { name, type, currency_code, currency_id: '1', currency_decimal_places: 2, current_balance: '50007', virtual_balance: '50000.00', active: true } })),
      meta: { pagination: { total: items.length, count: items.length, per_page: 50, current_page: 1, total_pages: 1 } },
    });
    const corrections = (own: string) => json({ data: [{ type: 'transactions', id: '90', attributes: { transactions: [{ transaction_journal_id: '91', type: 'reconciliation', date: '2026-01-01T00:00:00+01:00', amount: '1', description: 'x', currency_code: 'CZK', source_id: own, destination_id: '7' }] } }] });
    const own: [string, string, string][] = [['1', 'Cash', 'CZK'], ['2', 'Cash EU', 'EUR'], ['3', 'Renamed', 'CZK']];
    const reconciliation: [string, string, string][] = [['7', 'Cash drawer reconciliation (CZK)', 'CZK'], ['8', 'Cash EU reconciliation (EUR)', 'EUR'], ['9', 'Cash reconciliation (CZK)', 'CZK']];
    const answer: typeof fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), 'http://x');
      if (url.pathname.endsWith('accounts/7/transactions')) return corrections('3'); // of an account renamed since
      if (/accounts\/[89]\/transactions$/.test(url.pathname)) return json({ data: [] });
      return url.searchParams.get('type') === 'asset' ? accounts('asset', own) : accounts('reconciliation', reconciliation);
    };
    vi.stubGlobal('fetch', answer);
    const assets = await source.firefly.accounts('asset');
    expect(assets[0].virtualBalance?.toFixed(2)).toBe('50000.00');
    const found: (string | null)[] = [];
    for (const a of assets) found.push(await source.firefly.reconciliationAccountId(a));
    expect(found).toEqual(['9', '8', '7']);
  });

  it('turns an unreadable answer into a server error', async () => {
    server.enqueue(json({ data: 'nonsense' }));
    const error = await rejection(source.firefly.account('1'));
    expect(error.kind).toBe('server');
  });

  it('omits the type for all transactions and dedupes groups of a page', async () => {
    server.enqueue(fixtureResponse('transactions_page.json'), fixtureResponse('transactions_page.json'));
    const page = await source.firefly.transactions(1, 'all', '2026-12-01', '2026-12-31');
    expect(page.items.map((g) => g.id)).toEqual(['501', '502', '503', '504']);
    const first = server.take();
    expect(first.path).toBe('transactions');
    expect(first.query.has('type')).toBe(false);
    expect(first.query.get('start')).toBe('2026-12-01');
    expect(first.query.get('end')).toBe('2026-12-31');
    await source.firefly.transactions(2, 'withdrawal');
    const second = server.take();
    expect(second.query.get('type')).toBe('withdrawal');
    expect(second.query.get('page')).toBe('2');
    expect(second.query.has('start')).toBe(false);
  });

  it('sends account transaction dates only as a strict pair and no type filter', async () => {
    for (let i = 0; i < 5; i++) server.enqueue(fixtureResponse('transactions_page.json'));
    await source.firefly.accountTransactions('1', 1, '2026-12-01', '2026-12-10');
    await source.firefly.accountTransactions('1', 2, '2026-12-01', null);
    await source.firefly.accountTransactions('1', 2, null, '2026-12-10');
    await source.firefly.accountTransactions('1', 1);
    const full = await source.firefly.accountTransactions('1', 1, null, null);

    const both = server.take();
    expect(both.path).toBe('accounts/1/transactions');
    expect([both.query.get('start'), both.query.get('end')]).toEqual(['2026-12-01', '2026-12-10']);
    expect(both.query.has('types') || both.query.has('type')).toBe(false);
    // A missing bound is open-ended (the API's date window), not "no filter at all".
    const fromOnly = server.take();
    expect([fromOnly.query.get('start'), fromOnly.query.get('end')]).toEqual(['2026-12-01', '2038-01-16']);
    const toOnly = server.take();
    expect([toOnly.query.get('start'), toOnly.query.get('end')]).toEqual(['1970-01-03', '2026-12-10']);
    const none = server.take();
    expect(none.query.has('start') || none.query.has('end')).toBe(false);
    server.take();

    // A single day is requested as day..day+1 and the splits of the next day are dropped again.
    const day = dateOf(full.items[0].splits[0].date);
    server.enqueue(fixtureResponse('transactions_page.json'));
    const sameDay = await source.firefly.accountTransactions('1', 1, day, day);
    const request = server.take();
    expect([request.query.get('start'), request.query.get('end')]).toEqual([day, addDays(day, 1)]);
    expect(sameDay.items.length).toBeGreaterThan(0);
    expect(sameDay.items.every((g) => g.splits.every((s) => dateOf(s.date) === day))).toBe(true);
  });

  it('passes the search query and maps a server error to an invalid query', async () => {
    server.enqueue(fixtureResponse('transactions_page.json'));
    const query = '"rohlík" amount_more:100';
    await source.firefly.searchTransactions(query, 1);
    const request = server.take();
    expect(request.path).toBe('search/transactions');
    expect(request.query.get('query')).toBe(query);

    server.enqueue(json({ message: 'Internal Firefly III Exception: parse', exception: 'UndisclosedException' }, 500));
    const error = await rejection(source.firefly.searchTransactions('amount_more:', 1));
    expect(error.kind).toBe('validation');
    expect(error.fieldErrors).toHaveProperty('query');
  });

  it('posts the documented create body and emits a change', async () => {
    server.enqueue(fixtureResponse('transaction_single.json'));
    const group = await source.firefly.createTransaction({
      type: 'WITHDRAWAL',
      groupTitle: '',
      splits: [
        { date, amount: new Big('300.00'), description: 'Jídlo', sourceId: '1', destinationName: 'Obchod', budgetId: '3', categoryName: 'Potraviny' },
        { date, amount: new Big('150.5'), description: 'Drogerie', sourceId: '1', destinationName: 'Obchod' },
      ],
    });
    expect(group.id).toBe('502');
    expect(group.splits).toHaveLength(2);
    const request = server.take();
    expect(request.method).toBe('POST');
    expect(request.path).toBe('transactions');
    expect(request.headers.get('Content-Type')).toBe('application/json');
    const body = request.body as Record<string, unknown>;
    expect(body.group_title).toBe('Jídlo');
    expect(body.error_if_duplicate_hash).toBe(false);
    const [first, second] = splitsOf(request);
    expect(first.amount).toBe('300');
    expect(first.budget_id).toBe('3');
    expect(first.date).toBe(date);
    expect('reconciled' in first || 'currency_code' in first).toBe(false);
    expect(second.amount).toBe('150.5');
    expect(changes).toBe(1);
  });

  it('resends the same body with duplicate detection after an unknown outcome', async () => {
    server.enqueue(json({ message: 'Internal Firefly III Exception: boom', exception: 'UndisclosedException' }, 500));
    expect((await rejection(source.firefly.createTransaction(simpleDraft()))).kind).toBe('server');
    const first = server.take();
    expect(flagOf(first)).toBe(false);
    expect(changes).toBe(1); // the lists show the transaction if it was stored after all

    // The first attempt was stored after all: the server reports the retry as its duplicate.
    server.enqueue(
      json({ message: 'Duplicate of transaction #502.', errors: { 'transactions.0.description': ['Duplicate of transaction #502.'] } }, 422),
      fixtureResponse('transaction_single.json'),
    );
    const group = await source.firefly.createTransaction(simpleDraft());
    expect(group.id).toBe('502');
    const retry = server.take();
    expect(flagOf(retry)).toBe(true);
    expect(splitsOf(retry)).toEqual(splitsOf(first));
    const get = server.take();
    expect([get.method, get.path]).toEqual(['GET', 'transactions/502']);
    expect(changes).toBe(2);

    // Resolved: the next identical create is a new, deliberate one.
    server.enqueue(fixtureResponse('transaction_single.json'));
    await source.firefly.createTransaction(simpleDraft());
    expect(flagOf(server.take())).toBe(false);
  });

  it('retries only the same draft and not after a definite rejection', async () => {
    server.enqueue(new Response('<html>Gateway Timeout</html>', { status: 504, headers: { 'Content-Type': 'text/html' } }));
    expect((await rejection(source.firefly.createTransaction(simpleDraft()))).kind).toBe('notFireflyApi');
    server.take();

    // Edited form = a different draft: a fresh create.
    server.enqueue(fixtureResponse('error_422_laravel.json', 422));
    const edited = simpleDraft();
    edited.splits[0].amount = new Big(124);
    await rejection(source.firefly.createTransaction(edited));
    expect(flagOf(server.take())).toBe(false);

    // The unchanged draft (a new but equal object) is resent with duplicate detection; a 4xx answer is definite.
    server.enqueue(fixtureResponse('error_422_laravel.json', 422));
    await rejection(source.firefly.createTransaction(simpleDraft()));
    expect(flagOf(server.take())).toBe(true);
    server.enqueue(fixtureResponse('transaction_single.json'));
    await source.firefly.createTransaction(simpleDraft());
    expect(flagOf(server.take())).toBe(false);
  });

  it('never sends a budget for a deposit', async () => {
    server.enqueue(fixtureResponse('transaction_single.json'));
    const draft = simpleDraft('DEPOSIT');
    draft.splits[0].budgetId = '3';
    await source.firefly.createTransaction(draft);
    const s = splitsOf(server.take())[0];
    expect(s.type).toBe('deposit');
    expect('budget_id' in s).toBe(false);
  });

  it('reports splits the server silently skipped on update', async () => {
    // transaction_single.json holds 2 splits; the draft sends 3 (one new split the server did not store).
    server.enqueue(fixtureResponse('transaction_single.json'));
    const s = { journalId: '902', date, amount: new Big(320), description: 'Jídlo', sourceId: '1', destinationId: '10' };
    const error = await rejection(
      source.firefly.updateTransaction('502', {
        type: 'WITHDRAWAL',
        groupTitle: 'Nákup',
        splits: [s, { ...s, journalId: '903' }, { ...s, journalId: null, destinationId: null, destinationName: 'Neznámý' }],
      }),
    );
    expect(error.fieldErrors).toHaveProperty('transactions');
    expect(error.message).toContain('2 z 3');
    expect(changes).toBe(1); // the rest was stored: screens must reload
    const request = server.take();
    expect([request.method, request.path]).toEqual(['PUT', 'transactions/502']);
  });

  it('deletes with 204 and the write headers and emits a change', async () => {
    server.enqueue(noContent());
    await source.firefly.deleteTransaction('502');
    const request = server.take();
    expect([request.method, request.path]).toEqual(['DELETE', 'transactions/502']);
    expect(request.headers.get('Content-Type')).toBe('application/json');
    expect(changes).toBe(1);
    server.enqueue(fixtureResponse('error_404.json', 404));
    expect((await rejection(source.firefly.deleteTransaction('502'))).kind).toBe('notFound');
  });

  it('accepts an empty summary and keeps signs', async () => {
    server.router = (r) => (r.path === 'currencies/primary' ? fixtureResponse('currency_primary.json') : undefined);
    server.enqueue(fixtureResponse('summary_empty.json'), fixtureResponse('summary_basic.json'));
    const empty = await source.firefly.summary('2026-12-01', '2026-12-31');
    expect(empty.spent).toEqual([]);
    const summary = await source.firefly.summary('2026-12-31', '2026-12-01');
    expect(summary.spent[0].amount.eq('-3250.50')).toBe(true);
    const request = server.requests.find((r) => r.path === 'summary/basic')!;
    expect([request.query.get('start'), request.query.get('end')]).toEqual(['2026-12-01', '2026-12-31']);
  });

  it('sends repeated accounts[] and adds the balance at the end when no step lands on it', async () => {
    server.enqueue(fixtureResponse('chart_account_overview.json'), (r) => {
      expect([r.query.get('start'), r.query.get('end'), r.query.get('period')]).toEqual(['2026-12-15', '2026-12-15', '1D']);
      return json([{ label: 'Běžný účet', currency_code: 'CZK', entries: { '2026-12-15T23:59:59+01:00': '999.5' } }, { label: 'Spořicí účet', currency_code: 'CZK', entries: [] }]);
    });
    const series = await source.firefly.accountBalanceHistory('2026-12-08', '2026-12-15', '1D', ['1', '2']);
    const chart = server.take();
    expect(chart.path).toBe('chart/account/overview');
    expect(chart.query.getAll('accounts[]')).toEqual(['1', '2']);
    expect(chart.query.has('preselected')).toBe(false);
    expect(series[0].points.at(-1)).toEqual({ date: '2026-12-15', value: new Big('999.5') });
    expect(series[1].points).toEqual([]);
  });

  it('does not call the chart without accounts', async () => {
    expect(await source.firefly.accountBalanceHistory('2026-12-01', '2026-12-31', '1D', [' '])).toEqual([]);
    expect(server.requests).toEqual([]);
  });

  it('builds income and expense history from insight totals per bucket', async () => {
    server.router = (r) => {
      if (r.path === 'currencies/primary') return fixtureResponse('currency_primary.json');
      if (r.path === 'insight/income/total') return json([{ difference: '1000', currency_id: '31', currency_code: 'CZK' }]);
      if (r.path === 'insight/expense/total') return json([{ difference: '-250.5', currency_id: '31', currency_code: 'CZK' }]);
      return undefined;
    };
    const series = await source.firefly.incomeExpenseHistory('2026-10-15', '2026-12-10', '1M');
    expect(series.map((s) => s.label)).toEqual(['earned', 'spent']);
    expect(series[0].points.map((p) => p.date)).toEqual(['2026-10-15', '2026-11-01', '2026-12-01']);
    expect(series[1].points.every((p) => p.value.eq('250.5'))).toBe(true);
    const totals = server.requests.filter((r) => r.path.startsWith('insight/'));
    expect(totals).toHaveLength(6);
    expect(totals.some((r) => r.query.get('start') === '2026-11-01' && r.query.get('end') === '2026-11-30')).toBe(true);
  });

  it('asks the budget insight for every budget so inactive ones are counted', async () => {
    server.router = (r) => {
      if (r.path === 'currencies/primary') return fixtureResponse('currency_primary.json');
      if (r.path === 'budgets') return fixtureResponse('budgets.json');
      if (r.path === 'insight/expense/budget') return json([{ id: '1', name: 'Domácnost', difference: '-100', currency_id: '31', currency_code: 'CZK' }]);
      if (r.path === 'insight/expense/no-budget') return json([{ difference: '-20', currency_id: '31', currency_code: 'CZK' }]);
      return undefined;
    };
    const result = await source.firefly.expensesByBudget('2026-12-01', '2026-12-31');
    expect(result.map((r) => [r.id, r.name, r.amount.toFixed(2)])).toEqual([['1', 'Domácnost', '100.00'], [null, 'Bez rozpočtu', '20.00']]);
    const insight = server.requests.find((r) => r.path === 'insight/expense/budget')!;
    expect(insight.query.getAll('budgets[]').length).toBeGreaterThan(2);
  });

  it('loads budgets with limits of a strict range', async () => {
    server.router = (r) => (r.path === 'budgets' ? fixtureResponse('budgets.json') : r.path === 'budget-limits' ? fixtureResponse('budget_limits.json') : undefined);
    const budgets = await source.firefly.budgets('2026-11-30', '2026-11-30');
    const limits = server.requests.find((r) => r.path === 'budget-limits')!;
    expect([limits.query.get('start'), limits.query.get('end')]).toEqual(['2026-11-30', '2026-12-01']);
    expect(budgets[0].limits.map((l) => l.id)).toEqual(['20']);
  });

  it('takes the category sums of a single day from insight rows of that day', async () => {
    server.router = (r) => {
      if (r.path === 'currencies/primary') return fixtureResponse('currency_primary.json');
      if (r.path === 'categories') return fixtureResponse('categories.json');
      if (r.path === 'insight/expense/category') return json([]);
      if (r.path === 'insight/income/category') return json([]);
      return undefined;
    };
    const categories = await source.firefly.categories('2026-12-05', '2026-12-05');
    expect(categories.every((c) => c.spent.length === 0 && c.earned.length === 0)).toBe(true);
    const list = server.requests.find((r) => r.path === 'categories')!;
    expect([list.query.get('start'), list.query.get('end')]).toEqual(['2026-12-05', '2026-12-06']);
    const insight = server.requests.find((r) => r.path === 'insight/expense/category')!;
    expect([insight.query.get('start'), insight.query.get('end')]).toEqual(['2026-12-05', '2026-12-05']);
  });

  it('puts every linked piggy bank account with the new absolute amount', async () => {
    server.enqueue(fixtureResponse('piggy_bank_single.json'), fixtureResponse('piggy_bank_single.json'));
    await source.firefly.changePiggyBankAmount('1', '2', new Big(500));
    expect(server.take().method).toBe('GET');
    const put = server.take();
    expect([put.method, put.path]).toEqual(['PUT', 'piggy-banks/1']);
    expect(put.body).toEqual({ accounts: [{ account_id: '1' }, { account_id: '2', current_amount: '5500.00' }] });
    expect(changes).toBe(1);
  });

  it('does not apply a piggy bank change twice after a lost answer', async () => {
    // The user started from 4500 on account 2 and added 500; the fresh read already shows 5000: stored before.
    server.enqueue(fixtureResponse('piggy_bank_single.json'));
    const result = await source.firefly.changePiggyBankAmount('1', '2', new Big(500), new Big(4500));
    expect(result.accounts[1].currentAmount.eq(5000)).toBe(true);
    expect(server.requests.map((r) => r.method)).toEqual(['GET']);
    expect(changes).toBe(1);
    // Changed by somebody else meanwhile: rejected without a write.
    server.enqueue(fixtureResponse('piggy_bank_single.json'));
    expect((await rejection(source.firefly.changePiggyBankAmount('1', '2', new Big(500), new Big(4000)))).kind).toBe('validation');
    // Over the target: rejected before any write.
    server.enqueue(fixtureResponse('piggy_bank_single.json'));
    expect((await rejection(source.firefly.changePiggyBankAmount('1', '2', new Big('13000.01')))).kind).toBe('validation');
    expect(server.requests.every((r) => r.method === 'GET')).toBe(true);
  });

  it('loads subscriptions with a strict range', async () => {
    server.enqueue(fixtureResponse('subscriptions.json'));
    await source.firefly.subscriptions('2026-12-02', '2026-12-02');
    const r = server.take();
    expect([r.path, r.query.get('start'), r.query.get('end')]).toEqual(['subscriptions', '2026-12-02', '2026-12-03']);
  });

  it('tolerates a missing primary currency in server info and caches it otherwise', async () => {
    server.router = (r) =>
      r.path === 'about' ? fixtureResponse('about.json') : r.path === 'about/user' ? fixtureResponse('about_user.json') : undefined;
    server.enqueue(fixtureResponse('error_404.json', 404), fixtureResponse('currency_primary.json'));
    const info = await source.firefly.serverInfo();
    expect(info.primaryCurrency).toBeNull();
    expect(info.version).not.toBe('');
    const again = await source.firefly.serverInfo();
    expect(again.primaryCurrency?.code).toBe('CZK');
    await source.firefly.primaryCurrency();
    expect(server.requests.filter((r) => r.path === 'currencies/primary')).toHaveLength(2);
  });

  it('autocompletes with account types joined without spaces and lists everything for a blank query', async () => {
    server.enqueue(fixtureResponse('autocomplete_accounts.json'), fixtureResponse('autocomplete_categories.json'), fixtureResponse('autocomplete_categories.json'), json([]), json([]));
    await source.firefly.autocompleteAccounts(' bě ', ['Asset account', ' Loan', 'Loan', '']);
    const accounts = server.take();
    expect(accounts.query.get('types')).toBe('Asset account,Loan');
    expect(accounts.query.get('query')).toBe('bě');
    expect(accounts.query.get('limit')).toBe('20');
    await source.firefly.autocompleteCategories('  ');
    expect(server.take().query.get('limit')).toBe('1000');
    await source.firefly.autocompleteCategories('jíd');
    expect(server.take().query.get('limit')).toBe('20');
    await source.firefly.autocompleteBudgets('');
    expect(server.take().query.get('limit')).toBe('1000');
    await source.firefly.autocompleteBudgets('x');
    expect(server.take().query.get('limit')).toBe('20');
  });

  it('gives unique description suggestions', async () => {
    server.enqueue(json([
      { id: '1', transaction_group_id: '10', name: 'Pekárna', description: 'Pekárna' },
      { id: '2', transaction_group_id: '11', name: 'Pekárna', description: 'Pekárna' },
      { id: '3', name: 'Lékárna' },
    ]));
    expect(await source.firefly.autocompleteDescriptions('ár')).toEqual([{ id: '10', name: 'Pekárna' }, { id: '3', name: 'Lékárna' }]);
  });
});
