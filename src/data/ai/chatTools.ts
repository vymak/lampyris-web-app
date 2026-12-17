/*
 * The chat's READ-ONLY tools over a DataSource (Android: FireflyChatTools.kt), server or demo. No tool writes.
 *
 * Data minimisation: results carry names, dates, amounts, currencies, types, categories, budgets and tags; never ids,
 * account numbers, IBANs or notes. Banks write account numbers into descriptions and into the names of the
 * counterparties they create, so every description and account name goes through privacyMask.maskAccounts (safe());
 * other numbers (variable symbols, order numbers) stay. Lists are capped (MAX_LIST); transaction lists are pages.
 */
import type { ChatTool, ChatToolbox, JsonObject } from '@/domain/ai';
import { FireflyError, isAbort } from '@/domain/errors';
import type { DataSource, FireflyRepository } from '@/domain/repository';
import {
  type Account, type AccountListType, type ChartPeriod, type Money, type NamedAmount, type Page, TRANSACTION_TYPE_API,
  type TransactionGroup, type TransactionListType, pageHasMore,
} from '@/domain/models';
import { isSplit } from '@/domain/transactions';
import type { Big } from '@/lib/decimal';
import { type LocalDate, addYears, dateOf, isValidLocalDate } from '@/lib/dates';
import { privacyMask } from './ruleSuggestions';

export const LIST_ACCOUNTS = 'list_accounts';
export const GET_SUMMARY = 'get_summary';
export const EXPENSES_BY_CATEGORY = 'get_expenses_by_category';
export const EXPENSES_BY_BUDGET = 'get_expenses_by_budget';
export const INCOME_EXPENSE_HISTORY = 'get_income_expense_history';
export const LIST_BUDGETS = 'list_budgets';
export const LIST_CATEGORIES = 'list_categories';
export const LIST_TRANSACTIONS = 'list_transactions';
export const SEARCH_TRANSACTIONS = 'search_transactions';
export const LIST_SUBSCRIPTIONS = 'list_subscriptions';
export const LIST_PIGGY_BANKS = 'list_piggy_banks';
export const LIST_TAGS = 'list_tags';

const MAX_LIST = 100;
const MAX_TAGS = 300;
const MAX_PAGE = 100;
const MAX_QUERY_LENGTH = 500;
const MAX_YEARS = 20;

/**
 * A word followed by ':' anywhere a Firefly III operator could start (the server matches operator names
 * case-insensitively, at the start of a term, after "-" or "("). Broader than the server on purpose.
 */
const OPERATOR = /(?<![A-Za-z0-9_])([A-Za-z_][A-Za-z0-9_]*):/g;

/** The operators the search description names for both data sources (`type` is the server's alias of transaction_type). */
const COMMON_OPERATORS = new Set([
  'type', 'transaction_type', 'amount_more', 'amount_less', 'amount_is', 'category_is', 'category_contains',
  'budget_is', 'tag_is', 'description_contains', 'date_after', 'date_before', 'date_on',
]);

/** The further operators the search description names for a server (names only, never numbers or notes). */
const SERVER_OPERATORS = new Set([
  'source_account_is', 'destination_account_is', 'account_contains', 'has_no_category', 'has_no_budget', 'has_any_tag', 'currency_is',
]);

class ToolArgumentError extends Error {}

function objectSchema(required: string[] = [], properties: JsonObject = {}): JsonObject {
  return { type: 'object', properties, ...(required.length ? { required } : {}) };
}

function periodSchema(required: string[] = ['start', 'end'], more: JsonObject = {}): JsonObject {
  return objectSchema(required, {
    start: { type: 'string', description: 'First day of the period, YYYY-MM-DD.' },
    end: { type: 'string', description: 'Last day of the period (inclusive), YYYY-MM-DD.' },
    ...more,
  });
}

const PAGE_PROPERTY: JsonObject = { page: { type: 'integer', description: 'Page number, starting at 1 (default 1).' } };

function searchSyntax(demo: boolean): string {
  const common =
    'Plain words search the description; use "quoted phrases" for spaces. All terms must match (AND, there is no OR). ' +
    'Operators: type:withdrawal|deposit|transfer, amount_more:100, amount_less:100, amount_is:100, ' +
    'category_is:"Name", category_contains:text, budget_is:"Name", tag_is:"Name", description_contains:text, ' +
    'date_after:YYYY-MM-DD, date_before:YYYY-MM-DD, date_on:YYYY-MM-DD (dates inclusive).';
  return demo
    ? `${common} Only these operators work in the demo mode.`
    : `${common} Also: source_account_is:"Name", destination_account_is:"Name", account_contains:text, ` +
        'has_no_category:true, has_no_budget:true, has_any_tag:true, currency_is:EUR; a leading - negates a term ' +
        '(-category_is:Rent).';
}

function declarations(demo: boolean): ChatTool[] {
  return [
    {
      name: LIST_ACCOUNTS,
      description:
        "Lists the user's accounts of one type with their CURRENT balance (today). asset = own bank accounts, cash, " +
        'savings; liabilities = loans, debts, mortgages (balance usually negative); expense = shops and payees ' +
        '(balance = all-time total paid to them); revenue = payers such as the employer (all-time total received). ' +
        'Expense and revenue lists are capped to the largest ones.',
      parameters: objectSchema(['type'], { type: { type: 'string', enum: ['asset', 'liabilities', 'expense', 'revenue'] } }),
    },
    {
      name: GET_SUMMARY,
      description:
        'Totals for a period: earned (income, positive), spent (expenses, negative), balance (earned + spent), ' +
        'subscriptions paid and still unpaid, left to spend from budgets, and the net worth at the end of the period. ' +
        'One entry per currency.',
      parameters: periodSchema(),
    },
    {
      name: EXPENSES_BY_CATEGORY,
      description: 'Expenses per category in a period, positive amounts, largest first (includes expenses without a category).',
      parameters: periodSchema(),
    },
    {
      name: EXPENSES_BY_BUDGET,
      description: 'Expenses per budget in a period, positive amounts, largest first (includes expenses without a budget).',
      parameters: periodSchema(),
    },
    {
      name: INCOME_EXPENSE_HISTORY,
      description:
        'Income (earned) and expenses (spent) per day, week, month, quarter or year in a period, for trends and ' +
        'comparisons. Transfers are not counted. Long ranges may be returned in coarser steps.',
      parameters: periodSchema(['start', 'end', 'step'], { step: { type: 'string', enum: ['day', 'week', 'month', 'quarter', 'year'] } }),
    },
    {
      name: LIST_BUDGETS,
      description: 'Budgets with the amount spent in a period and their limits (budgeted amounts) overlapping it.',
      parameters: periodSchema(),
    },
    { name: LIST_CATEGORIES, description: 'Categories with the amounts spent and earned in a period.', parameters: periodSchema() },
    {
      name: LIST_TRANSACTIONS,
      description:
        'Transactions in a period, newest first, one page at a time (has_more tells whether there is another page). ' +
        'Amounts are positive; type gives the direction.',
      parameters: periodSchema(['start', 'end'], {
        type: { type: 'string', enum: ['all', 'withdrawal', 'deposit', 'transfer'], description: 'Default all.' },
        ...PAGE_PROPERTY,
      }),
    },
    {
      name: SEARCH_TRANSACTIONS,
      description: `Searches transactions with the Firefly III search syntax, newest first, one page at a time. ${searchSyntax(demo)}`,
      parameters: objectSchema(['query'], {
        query: { type: 'string', description: 'The search query, e.g. type:withdrawal description_contains:albert date_after:2026-01-01' },
        ...PAGE_PROPERTY,
      }),
    },
    {
      name: LIST_SUBSCRIPTIONS,
      description:
        'Subscriptions (expected recurring payments such as rent, phone, streaming) with their amount range, ' +
        'frequency, expected pay dates and paid dates inside a period, and the next expected date.',
      parameters: periodSchema(),
    },
    {
      name: LIST_PIGGY_BANKS,
      description: 'Piggy banks (savings goals) with the target amount, the amount saved so far, what is left to save and the target date.',
      parameters: objectSchema(),
    },
    { name: LIST_TAGS, description: 'Names of all tags (use them with tag_is: in the search).', parameters: objectSchema() },
  ];
}

/** A fixed text per failure: messages are never passed on (they can carry the server's address or texts). */
function failureText(e: FireflyError): string {
  switch (e.kind) {
    case 'network':
      return 'The Firefly III server could not be reached (network error). Try again later.';
    case 'unauthorized':
      return "The Firefly III server refused the app's access token.";
    case 'forbidden':
    case 'proxyForbidden':
      return 'The Firefly III server does not allow this request.';
    case 'notFound':
      return 'The Firefly III server did not find the requested data.';
    case 'validation':
      return 'The Firefly III server rejected the request; for a search, the query could not be parsed.';
    case 'server':
      return `The Firefly III server answered with an error (HTTP ${e.code}).`;
    case 'notFireflyApi':
      return `The server did not answer as the Firefly III API (HTTP ${e.code}).`;
    case 'notConfigured':
      return 'The app is not connected to a Firefly III server.';
  }
}

/** A Big as a plain decimal string without trailing zeros ("12.5", "1000"). */
const plain = (value: Big) => value.toFixed();

const moneyJson = (money: Money): JsonObject => ({ amount: plain(money.amount), currency: money.currency.code });

/** A description or an account name as it may leave the device: without IBANs and account numbers. */
const safe = (text: string) => privacyMask.maskAccounts(text);
/** The value of a listed key; "constructor" and the like, which every object has, are not listed. */
const own = <T>(map: Record<string, T>, key: string): T | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);

const errorResult = (message: string): JsonObject => ({ error: message });

function stringArg(args: JsonObject, key: string): string | null {
  const value = args[key];
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

function dateArg(args: JsonObject, key: string): LocalDate {
  const value = stringArg(args, key);
  if (value === null) throw new ToolArgumentError(`${key} is missing (YYYY-MM-DD).`);
  const head = value.slice(0, 10);
  if (!isValidLocalDate(head)) throw new ToolArgumentError(`${key} is not a date YYYY-MM-DD: ${value}`);
  return head;
}

function pageArg(args: JsonObject): number {
  const value = args.page;
  if (value === undefined || value === null) return 1;
  let page: number;
  if (typeof value === 'number') page = Math.trunc(value);
  else if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) page = Math.trunc(Number(value));
  else throw new ToolArgumentError('page must be a number.');
  if (page < 1 || page > MAX_PAGE) throw new ToolArgumentError(`page must be between 1 and ${MAX_PAGE}.`);
  return page;
}

/** The read-only tools of the chat over [source]. In demo mode the search describes only what the demo understands. */
export class FireflyChatTools implements ChatToolbox {
  readonly tools: ChatTool[];
  private readonly repository: FireflyRepository;

  constructor(repository: FireflyRepository, private readonly demo = false) {
    this.repository = repository;
    this.tools = declarations(demo);
  }

  async call(name: string, args: JsonObject): Promise<JsonObject> {
    try {
      switch (name) {
        case LIST_ACCOUNTS:
          return await this.listAccounts(args);
        case GET_SUMMARY:
          return await this.withPeriod(args, (s, e) => this.summary(s, e));
        case EXPENSES_BY_CATEGORY:
          return await this.withPeriod(args, async (s, e) => namedAmounts(await this.repository.expensesByCategory(s, e)));
        case EXPENSES_BY_BUDGET:
          return await this.withPeriod(args, async (s, e) => namedAmounts(await this.repository.expensesByBudget(s, e)));
        case INCOME_EXPENSE_HISTORY:
          return await this.withPeriod(args, (s, e) => this.history(s, e, stringArg(args, 'step')));
        case LIST_BUDGETS:
          return await this.withPeriod(args, (s, e) => this.budgets(s, e));
        case LIST_CATEGORIES:
          return await this.withPeriod(args, (s, e) => this.categories(s, e));
        case LIST_TRANSACTIONS:
          return await this.withPeriod(args, (s, e) => this.listTransactions(s, e, args));
        case SEARCH_TRANSACTIONS:
          return await this.searchTransactions(args);
        case LIST_SUBSCRIPTIONS:
          return await this.withPeriod(args, (s, e) => this.subscriptions(s, e));
        case LIST_PIGGY_BANKS:
          return await this.piggyBanks();
        case LIST_TAGS:
          return await this.tags();
        default:
          return errorResult(`Unknown tool ${name}.`);
      }
    } catch (e) {
      if (isAbort(e)) throw e;
      if (e instanceof ToolArgumentError) return errorResult(e.message);
      if (e instanceof FireflyError) return errorResult(failureText(e));
      return errorResult('Reading the data failed.');
    }
  }

  private async withPeriod(args: JsonObject, block: (start: LocalDate, end: LocalDate) => Promise<JsonObject>): Promise<JsonObject> {
    const start = dateArg(args, 'start');
    const end = dateArg(args, 'end');
    if (end < start) throw new ToolArgumentError('end is before start.');
    if (addYears(start, MAX_YEARS) < end) throw new ToolArgumentError(`The period is longer than ${MAX_YEARS} years.`);
    return block(start, end);
  }

  private async listAccounts(args: JsonObject): Promise<JsonObject> {
    const types: Record<string, AccountListType> = { asset: 'asset', liabilities: 'liabilities', liability: 'liabilities', expense: 'expense', revenue: 'revenue' };
    const type = own(types, stringArg(args, 'type') ?? '');
    if (!type) throw new ToolArgumentError('type must be one of asset, liabilities, expense, revenue.');
    const all = await this.repository.accounts(type);
    const counterparties = type === 'expense' || type === 'revenue';
    const shown = counterparties
      ? [...all].sort((a, b) => b.balance.abs().cmp(a.balance.abs())).slice(0, MAX_LIST)
      : [...all].sort(ownAccountOrder);
    return {
      total_count: all.length,
      accounts: shown.map((account) => {
        const result: JsonObject = { name: safe(account.name) };
        if (account.role?.trim()) result.role = account.role;
        if (account.liabilityType?.trim()) result.liability_type = account.liabilityType;
        result.balance = plain(account.balance);
        result.currency = account.currency.code;
        result.active = account.active;
        if (!counterparties) result.include_in_net_worth = account.includeInNetWorth;
        if (account.lastActivity) result.last_activity = dateOf(account.lastActivity);
        return result;
      }),
    };
  }

  private async summary(start: LocalDate, end: LocalDate): Promise<JsonObject> {
    const summary = await this.repository.summary(start, end);
    return {
      earned: summary.earned.map(moneyJson),
      spent: summary.spent.map(moneyJson),
      balance: summary.balance.map(moneyJson),
      subscriptions_paid: summary.billsPaid.map(moneyJson),
      subscriptions_unpaid: summary.billsUnpaid.map(moneyJson),
      left_to_spend: summary.leftToSpend.map(moneyJson),
      net_worth: summary.netWorth.map(moneyJson),
    };
  }

  private async history(start: LocalDate, end: LocalDate, step: string | null): Promise<JsonObject> {
    const periods: Record<string, ChartPeriod> = { day: '1D', week: '1W', month: '1M', quarter: '3M', year: '1Y' };
    const period = own(periods, step ?? 'month');
    if (!period) throw new ToolArgumentError('step must be one of day, week, month, quarter, year.');
    const series = await this.repository.incomeExpenseHistory(start, end, period);
    return {
      series: series.map((line) => ({
        label: line.label,
        currency: line.currency.code,
        points: line.points.map((point) => ({ from: point.date, amount: plain(point.value) })),
      })),
    };
  }

  private async budgets(start: LocalDate, end: LocalDate): Promise<JsonObject> {
    const budgets = await this.repository.budgets(start, end);
    return {
      budgets: budgets.slice(0, MAX_LIST).map((budget) => {
        const result: JsonObject = {
          name: budget.name,
          active: budget.active,
          spent: budget.spent.map(moneyJson),
          limits: budget.limits.map((limit) => ({
            start: limit.start,
            end: limit.end,
            amount: plain(limit.amount),
            currency: limit.currency.code,
            ...(limit.spent !== null ? { spent: plain(limit.spent) } : {}),
          })),
        };
        if (budget.autoBudgetType?.trim()) result.auto_budget = budget.autoBudgetType;
        return result;
      }),
    };
  }

  private async categories(start: LocalDate, end: LocalDate): Promise<JsonObject> {
    const categories = await this.repository.categories(start, end);
    return {
      total_count: categories.length,
      categories: categories.slice(0, MAX_LIST).map((category) => ({
        name: category.name,
        spent: category.spent.map(moneyJson),
        earned: category.earned.map(moneyJson),
      })),
    };
  }

  private async listTransactions(start: LocalDate, end: LocalDate, args: JsonObject): Promise<JsonObject> {
    const types: Record<string, TransactionListType> = { all: 'all', withdrawal: 'withdrawal', deposit: 'deposit', transfer: 'transfer' };
    const type = own(types, stringArg(args, 'type') ?? 'all');
    if (!type) throw new ToolArgumentError('type must be one of all, withdrawal, deposit, transfer.');
    return transactionPage(await this.repository.transactions(pageArg(args), type, start, end));
  }

  private async searchTransactions(args: JsonObject): Promise<JsonObject> {
    const query = stringArg(args, 'query') ?? '';
    if (!query) throw new ToolArgumentError('query must not be empty.');
    if (query.length > MAX_QUERY_LENGTH) throw new ToolArgumentError(`query is longer than ${MAX_QUERY_LENGTH} characters.`);
    // Only the documented operators: others (notes_contains:, account_nr_is:, external_id: ...) would let the model
    // probe the notes and account numbers that the results leave out.
    const allowed = this.demo ? COMMON_OPERATORS : new Set([...COMMON_OPERATORS, ...SERVER_OPERATORS]);
    const refused = [...new Set([...query.matchAll(OPERATOR)].map((m) => m[1].toLowerCase()).filter((op) => !allowed.has(op)))];
    if (refused.length) {
      throw new ToolArgumentError(`Operator not allowed: ${refused.join(', ')}. Allowed: ${[...allowed].sort().join(', ')}.`);
    }
    return transactionPage(await this.repository.searchTransactions(query, pageArg(args)));
  }

  private async subscriptions(start: LocalDate, end: LocalDate): Promise<JsonObject> {
    const subscriptions = await this.repository.subscriptions(start, end);
    return {
      subscriptions: subscriptions.slice(0, MAX_LIST).map((sub) => {
        const result: JsonObject = {
          name: sub.name,
          amount_min: plain(sub.amountMin),
          amount_max: plain(sub.amountMax),
          currency: sub.currency.code,
          repeat_frequency: sub.repeatFrequency,
        };
        if (sub.skip > 0) result.skip = sub.skip;
        result.active = sub.active;
        if (sub.endDate) result.end_date = sub.endDate;
        result.expected_in_period = [...sub.payDates];
        result.paid_in_period = sub.paidDates.map((p) => p.date);
        if (sub.nextExpectedMatch) result.next_expected = sub.nextExpectedMatch;
        return result;
      }),
    };
  }

  private async piggyBanks(): Promise<JsonObject> {
    const piggyBanks = await this.repository.piggyBanks();
    return {
      piggy_banks: piggyBanks.slice(0, MAX_LIST).map((piggy) => {
        const result: JsonObject = { name: piggy.name, currency: piggy.currency.code };
        if (piggy.targetAmount !== null) result.target = plain(piggy.targetAmount);
        result.saved = plain(piggy.currentAmount);
        if (piggy.leftToSave !== null) result.left_to_save = plain(piggy.leftToSave);
        if (piggy.targetDate) result.target_date = piggy.targetDate;
        result.active = piggy.active;
        result.accounts = piggy.accounts.map((a) => safe(a.accountName));
        return result;
      }),
    };
  }

  private async tags(): Promise<JsonObject> {
    const tags = await this.repository.tags();
    return { total_count: tags.length, tags: tags.slice(0, MAX_TAGS).map((tag) => tag.name) };
  }
}

/** Own accounts: active first, then by their order, then by name (Android: compareBy !active, order, name). */
function ownAccountOrder(a: Account, b: Account): number {
  if (a.active !== b.active) return a.active ? -1 : 1;
  const oa = a.order ?? Number.MAX_SAFE_INTEGER;
  const ob = b.order ?? Number.MAX_SAFE_INTEGER;
  if (oa !== ob) return oa - ob;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function namedAmounts(items: NamedAmount[]): JsonObject {
  return { items: items.slice(0, MAX_LIST).map((item) => ({ name: item.name, amount: plain(item.amount), currency: item.currency.code })) };
}

function transactionPage(page: Page<TransactionGroup>): JsonObject {
  return {
    page: page.currentPage,
    total_pages: page.totalPages,
    has_more: pageHasMore(page),
    transactions: page.items.flatMap((group) =>
      group.splits.map((split) => {
        const result: JsonObject = {
          date: dateOf(split.date),
          type: TRANSACTION_TYPE_API[split.type] || 'other',
          description: safe(split.description),
        };
        if (isSplit(group) && group.title?.trim()) result.split_of = safe(group.title);
        result.amount = plain(split.amount);
        result.currency = split.currency.code;
        if (split.foreignAmount !== null && split.foreignCurrency !== null) {
          result.foreign_amount = plain(split.foreignAmount);
          result.foreign_currency = split.foreignCurrency.code;
        }
        if (split.sourceName !== null) result.from = safe(split.sourceName);
        if (split.destinationName !== null) result.to = safe(split.destinationName);
        if (split.categoryName !== null) result.category = split.categoryName;
        if (split.budgetName !== null) result.budget = split.budgetName;
        if (split.tags.length) result.tags = [...split.tags];
        return result;
      }),
    ),
  };
}

/** The read-only chat toolbox over the data source of the current connection (demo-aware search description). */
export function createFireflyChatToolbox(source: DataSource): ChatToolbox {
  return new FireflyChatTools(source.firefly, source.mode === 'demo');
}
