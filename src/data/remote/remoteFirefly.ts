/*
 * FireflyRepository over the Firefly III REST API v1 (Android: RemoteFireflyRepository.kt; verified against v6.7.15,
 * details in docs/API_NOTES.md of the Android repository).
 *
 * Transaction lists: Firefly III pages by SPLIT rows (ordered by date, split order, id), so a page may hold fewer
 * groups than the page size and the splits of one group can land on several, even non-adjacent pages. Copies of a
 * group inside one page are merged here; callers that append pages must MERGE groups across pages with mergePage
 * (domain/transactions.ts) and open details with transaction().
 */
import { bulkMayHaveChanged, planBulkChange, runBulk, type BulkChange, type BulkOptions, type BulkResult } from '@/domain/bulk';
import { FireflyError, isAbort, isFireflyError, writeOutcomeUnknown } from '@/domain/errors';
import type {
  Account, AccountListType, AccountSuggestion, Budget, Category, ChartPeriod, ChartSeries, Currency, NamedAmount, Page,
  PiggyBank, ServerInfo, Subscription, Suggestion, Summary, Tag, TransactionDraft, TransactionGroup, TransactionListType,
} from '@/domain/models';
import type { ChangeEmitter, FireflyRepository } from '@/domain/repository';
import { t } from '@/i18n/i18n';
import { addDays, today, type LocalDate } from '@/lib/dates';
import type { Big } from '@/lib/decimal';
import { objects, obj, singleResource, str, type Resource } from './dto';
import { planBuckets } from './chartBuckets';
import {
  CurrencyResolver, balanceSeries, budgetsOf, incomeExpenseSeries, insightRows, isSystemAccountType, namedAmounts,
  splitsBetween, summaryOf, toAccount, toAccountSuggestion, toCategory, toCurrency, toDescriptionSuggestion,
  toPiggyBank, toSubscription, toSuggestion, toTag, toTransactionGroup, toTransactionPage, withEndPoints,
  withInsightSums, type InsightRow,
} from './mappers';
import { AUTOCOMPLETE_LIMIT, PAGE_SIZE, mapLimit, notify, readOrNull, type Rest } from './rest';
import {
  createTransactionRequest, piggyBankAmountRequest, piggyBankRetryCheck, transactionPatchRequest, updateTransactionRequest,
  type TransactionWriteRequest,
} from './writeRequests';

/** Parallel requests for charts built from several calls. */
const CONCURRENCY = 4;
/** Limit of the unfiltered budget list (every active budget; the server accepts up to 131337). */
const ALL_BUDGETS_LIMIT = 1000;
/** Limit of the unfiltered category list (every category; the AI receipt prompt trims it itself). */
const ALL_CATEGORIES_LIMIT = 1000;
/** 422 of error_if_duplicate_hash: "Duplicate of transaction #N." (sprintf, not translated). */
const DUPLICATE_PATTERN = /Duplicate of transaction #(\d+)/;
/** Date window of DateRangeRequest (after:1970-01-02, before:2038-01-17), used for open-ended ranges. */
export const MIN_API_DATE: LocalDate = '1970-01-03';
export const MAX_API_DATE: LocalDate = '2038-01-16';

export function ordered(start: LocalDate, end: LocalDate): [LocalDate, LocalDate] {
  return end < start ? [end, start] : [start, end];
}

/**
 * Dates for endpoints validated by DateRangeRequest, where start must be STRICTLY before end (same day -> 422): when
 * end is not after start, end = start + 1 day. Both bounds are inclusive whole days, so every caller must drop the
 * data of that extra day again (see accountTransactions, budgets, categories, subscriptions).
 */
export function strictRange(start: LocalDate, end: LocalDate): [LocalDate, LocalDate] {
  return [start, end > start ? end : addDays(start, 1)];
}

/** Value identity of a draft (Big values as their text, null and missing alike), for the create retry. */
export function draftKey(value: unknown): string {
  // JSON.stringify applies Big.toJSON before the replacer, so amounts arrive here as strings.
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== null && x !== undefined);
      return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    return v;
  });
}

/** A create whose outcome is unknown: [body] (with error_if_duplicate_hash) is resent for the same draft. */
interface PendingCreate {
  key: string;
  body: TransactionWriteRequest;
}

export class RemoteFireflyRepository implements FireflyRepository {
  /** Cached for this server and token. */
  private primary: Currency | null = null;
  private pendingCreate: PendingCreate | null = null;

  constructor(
    private readonly rest: Rest,
    private readonly changes: ChangeEmitter,
  ) {}

  private notifyChanged() {
    notify(this.changes);
  }

  // ---- Server ----

  async serverInfo(): Promise<ServerInfo> {
    const [about, user, currency] = await Promise.all([this.rest.get('about'), this.rest.get('about/user'), this.primaryOrNull()]);
    const data = obj(obj(about).data);
    return {
      version: str(data.version) ?? '',
      apiVersion: str(data.api_version) ?? '',
      userEmail: str(singleResource(user).attributes.email),
      primaryCurrency: currency,
    };
  }

  async primaryCurrency(): Promise<Currency> {
    if (this.primary) return this.primary;
    const currency = toCurrency(singleResource(await this.rest.get('currencies/primary')));
    if (!currency) throw new FireflyError('server', 'The primary currency has no code', 0);
    this.primary = currency;
    return currency;
  }

  /** The primary currency, or null when it cannot be loaded (used only to label rows without full currency data). */
  private async primaryOrNull(): Promise<Currency | null> {
    try {
      return await this.primaryCurrency();
    } catch (e) {
      if (isAbort(e)) throw e;
      return null;
    }
  }

  private async resolver(): Promise<CurrencyResolver> {
    return new CurrencyResolver(await this.primaryOrNull());
  }

  // ---- Accounts ----

  async accounts(type: AccountListType): Promise<Account[]> {
    // `type` is a single value (comma lists give 422); includes inactive accounts.
    const resources = await this.rest.allPages('accounts', { type });
    return resources.filter((r) => type !== 'all' || !isSystemAccountType(r.attributes.type)).map(toAccount);
  }

  async account(id: string): Promise<Account> {
    return toAccount(singleResource(await this.rest.get(`accounts/${id}`)));
  }

  /** Same paging caveat as transactions(); includes opening balances and reconciliations of the account. */
  async accountTransactions(accountId: string, page: number, start?: LocalDate | null, end?: LocalDate | null): Promise<Page<TransactionGroup>> {
    // The API needs start and end together and start strictly before end (DateRangeRequest); no `types` filter. A
    // missing bound is open-ended (the API's date window); a single day is requested as day..day+1 and the splits of
    // the extra day are dropped again.
    const bounds = start == null && end == null ? null : ordered(start ?? MIN_API_DATE, end ?? MAX_API_DATE);
    const range = bounds ? strictRange(bounds[0], bounds[1]) : null;
    const result = toTransactionPage(
      await this.rest.list(`accounts/${accountId}/transactions`, {
        page: Math.max(1, page),
        limit: PAGE_SIZE,
        start: range?.[0],
        end: range?.[1],
      }),
    );
    return bounds && bounds[0] === bounds[1] ? splitsBetween(result, bounds[0], bounds[1]) : result;
  }

  // ---- Transactions ----

  async transactions(page: number, type: TransactionListType = 'all', start?: LocalDate | null, end?: LocalDate | null): Promise<Page<TransactionGroup>> {
    // No `type` for ALL: the server default is withdrawal + deposit + transfer ("all" would add system types).
    return toTransactionPage(
      await this.rest.list('transactions', {
        page: Math.max(1, page),
        limit: PAGE_SIZE,
        start: start ?? undefined,
        end: end ?? undefined,
        type: type === 'all' ? undefined : type,
      }),
    );
  }

  /**
   * [query] is passed unchanged (Firefly III search syntax; results are not type-filtered). The server answers an
   * unparsable query (a stray operator or quote) with HTTP 500, reported as a validation error on "query".
   */
  async searchTransactions(query: string, page: number): Promise<Page<TransactionGroup>> {
    try {
      return toTransactionPage(await this.rest.list('search/transactions', { query, page: Math.max(1, page), limit: PAGE_SIZE }));
    } catch (e) {
      if (isFireflyError(e) && e.kind === 'server' && e.code === 500) {
        const message = t('data_search_query_error');
        throw FireflyError.validation(message, { query: [message] });
      }
      throw e;
    }
  }

  async transaction(id: string): Promise<TransactionGroup> {
    const group = toTransactionGroup(singleResource(await this.rest.get(`transactions/${id}`)));
    if (!group) throw new FireflyError('server', `Transaction ${id} has no readable split`, 0);
    return group;
  }

  /**
   * A first attempt sends error_if_duplicate_hash=false (two real identical purchases are allowed). When it fails in a
   * way that may have stored it anyway (writeOutcomeUnknown: timeout while rules run, connection reset, proxy
   * 502/504, 5xx), the exact body is kept, and saving the SAME draft again resends that body (same date string, so
   * the same hash) with error_if_duplicate_hash=true. The server's 422 "Duplicate of transaction #N." then means the
   * first attempt was stored: group N is returned as the result. A changed draft is a new create.
   */
  async createTransaction(draft: TransactionDraft): Promise<TransactionGroup> {
    const key = draftKey(draft);
    const pending = this.pendingCreate?.key === key ? this.pendingCreate : null;
    const body = pending?.body ?? createTransactionRequest(draft, this.rest.clock.now());
    try {
      const response = await this.rest.post('transactions', body);
      this.pendingCreate = null;
      this.notifyChanged();
      const group = toTransactionGroup(singleResource(response));
      if (!group) throw new FireflyError('server', 'Stored transaction has no split', 0);
      return group;
    } catch (e) {
      if (!isFireflyError(e)) throw e;
      const duplicateOf = pending && e.kind === 'validation' ? duplicateGroupId(e) : null;
      if (duplicateOf) {
        // The first attempt was stored as group N. The pending body is kept until N could be read, so a failing read
        // followed by another Save still cannot create a duplicate.
        try {
          const stored = await this.transaction(duplicateOf);
          this.pendingCreate = null;
          this.notifyChanged();
          return stored;
        } catch (readError) {
          if (isFireflyError(readError) && readError.kind === 'notFound') {
            // The duplicate was deleted meanwhile (the hash lookup includes deleted ones): create it anew.
            this.pendingCreate = null;
            return this.createTransaction(draft);
          }
          throw readError;
        }
      }
      if (writeOutcomeUnknown(e)) {
        this.pendingCreate = { key, body: { ...body, error_if_duplicate_hash: true } };
        // The lists show the transaction if it was stored after all.
        this.notifyChanged();
      } else if (pending && e.kind === 'validation') {
        this.pendingCreate = null;
      }
      throw e;
    }
  }

  /**
   * On PUT the server silently skips a NEW split (no journal id) that fails its account checks and still answers 200,
   * so the stored split count is compared with the draft: fewer splits are reported as a validation error on
   * "transactions" (the rest of the update is stored; saving again is safe). Splits not listed are DELETED.
   */
  async updateTransaction(id: string, draft: TransactionDraft): Promise<TransactionGroup> {
    const body = updateTransactionRequest(draft, this.rest.clock.now());
    const response = await this.rest.put(`transactions/${id}`, body);
    this.notifyChanged();
    const group = toTransactionGroup(singleResource(response));
    if (!group) throw new FireflyError('server', 'Updated transaction has no split', 0);
    if (group.splits.length < draft.splits.length) {
      const message = t('data_tx_splits_not_saved', group.splits.length, draft.splits.length);
      throw FireflyError.validation(message, { transactions: [message] });
    }
    return group;
  }

  async deleteTransaction(id: string): Promise<void> {
    await this.rest.del(`transactions/${id}`);
    this.notifyChanged();
  }

  /**
   * One GET and (when something changes) one PUT per group: the fresh read gives the journal ids every split needs
   * and the current tags the tag changes start from. See transactionPatchRequest for the body.
   */
  async updateTransactions(ids: string[], change: BulkChange, options?: BulkOptions): Promise<BulkResult> {
    const result = await runBulk(
      ids,
      async (id) => {
        const group = await this.transaction(id);
        const plan = planBulkChange(group, change);
        if (plan.status === 'unchanged') return { status: 'unchanged' };
        if (plan.status === 'skipped') return { status: 'skipped', reason: plan.reason };
        const updated = toTransactionGroup(singleResource(await this.rest.put(`transactions/${id}`, transactionPatchRequest(group, plan.patches))));
        if (!updated) throw new FireflyError('server', 'Updated transaction has no split', 0);
        if (updated.splits.length < group.splits.length) {
          const message = t('data_tx_splits_not_saved', updated.splits.length, group.splits.length);
          throw FireflyError.validation(message, { transactions: [message] });
        }
        return { status: 'done', group: updated };
      },
      options,
    );
    if (bulkMayHaveChanged(result)) this.notifyChanged();
    return result;
  }

  async deleteTransactions(ids: string[], options?: BulkOptions): Promise<BulkResult> {
    const result = await runBulk(
      ids,
      async (id) => {
        try {
          await this.rest.del(`transactions/${id}`);
          return { status: 'done' };
        } catch (e) {
          if (isFireflyError(e) && e.kind === 'notFound') return { status: 'skipped', reason: 'alreadyDeleted' };
          throw e;
        }
      },
      options,
    );
    if (bulkMayHaveChanged(result)) this.notifyChanged();
    return result;
  }

  /**
   * Whose account it is say its transactions: the server creates it with the first correction, between the two
   * accounts. The name ("<account> reconciliation (CZK)", in the language and with the account's name of that moment)
   * only decides where to look first, and for an account whose corrections were all deleted.
   */
  async reconciliationAccountId(account: Account): Promise<string | null> {
    const [resources, assets] = await Promise.all([this.rest.allPages('accounts', { type: 'reconciliation' }), this.accounts('asset')]);
    const isNamedAfter = (name: string) => {
      // "Cash" is also in the name of the one of "Cash EU": the longest account name in it counts.
      const owner = assets.filter((a) => name.includes(a.name)).sort((a, b) => b.name.length - a.name.length)[0];
      return owner?.id === account.id;
    };
    const candidates = resources
      .filter((r) => str(r.attributes.currency_code) === account.currency.code)
      .map((r) => ({ id: r.id, named: isNamedAfter(str(r.attributes.name) ?? '') }))
      .sort((a, b) => Number(b.named) - Number(a.named));
    for (const { id, named } of candidates) {
      const page = toTransactionPage(await this.rest.list(`accounts/${id}/transactions`, { page: 1, limit: 1 }));
      const splits = page.items.flatMap((g) => g.splits);
      if (splits.length === 0 ? named : splits.some((x) => x.sourceId === account.id || x.destinationId === account.id)) return id;
    }
    return null;
  }

  // ---- Dashboard ----

  async summary(start: LocalDate, end: LocalDate): Promise<Summary> {
    const [from, to] = ordered(start, end); // start == end is allowed here
    const [element, resolver] = await Promise.all([this.rest.get('summary/basic', { start: from, end: to }), this.resolver()]);
    return summaryOf(element, resolver);
  }

  async accountBalanceHistory(start: LocalDate, end: LocalDate, period: ChartPeriod, accountIds?: string[] | null): Promise<ChartSeries[]> {
    const [from, to] = ordered(start, end);
    let ids: string[];
    let namesById = new Map<string, string>();
    if (accountIds == null) {
      const assets = (await this.accounts('asset')).filter((a) => a.active);
      ids = assets.map((a) => a.id);
      namesById = new Map(assets.map((a) => [a.id, a.name]));
    } else {
      ids = [...new Set(accountIds.filter((id) => id.trim() !== ''))];
    }
    // Never call the chart without accounts[]: it would fall back to the user's frontpage preference. `preselected`
    // is never sent (`preselected=empty` gives 422).
    if (ids.length === 0) return [];
    const datasets = await this.rest.get('chart/account/overview', { start: from, end: to, period, 'accounts[]': ids });
    if (namesById.size === 0 && ids.length > 1 && objects(datasets).length !== ids.length) {
      // Some ids were skipped by the server, so the order no longer matches: match datasets by name.
      namesById = await this.accountNames(ids);
    }
    const series = balanceSeries(datasets, ids, namesById);
    // The server samples at start + n * period and includes `to` only when a step lands on it: add the balance at
    // `to` (a one-day request, start == end is allowed) so the last point is always the balance at the end.
    if (!series.some((s) => s.points.length > 0 && s.points[s.points.length - 1].date < to)) return series;
    const endDatasets = await this.rest.get('chart/account/overview', { start: to, end: to, period: '1D', 'accounts[]': ids });
    return withEndPoints(series, balanceSeries(endDatasets, ids, namesById), to);
  }

  private async accountNames(ids: string[]): Promise<Map<string, string>> {
    const names = await mapLimit(ids, CONCURRENCY, (id) =>
      readOrNull(async () => [id, str(singleResource(await this.rest.get(`accounts/${id}`)).attributes.name) ?? ''] as const),
    );
    return new Map(names.filter((n): n is readonly [string, string] => n !== null));
  }

  /**
   * Pure income vs expense (no transfers): insight totals per calendar bucket. chart/balance/balance is not used: it
   * counts transfers and reconciliations, and its 3M/6M buckets are broken in 6.7.15.
   */
  async incomeExpenseHistory(start: LocalDate, end: LocalDate, period: ChartPeriod): Promise<ChartSeries[]> {
    const buckets = planBuckets(start, end, period);
    const calls = buckets.flatMap((b) => [
      { path: 'insight/income/total', start: b.start, end: b.end },
      { path: 'insight/expense/total', start: b.start, end: b.end },
    ]);
    const rows = await mapLimit(calls, CONCURRENCY, async (c) => insightRows(await this.rest.get(c.path, { start: c.start, end: c.end })));
    const totals = buckets.map((_, i) => [rows[2 * i], rows[2 * i + 1]] as [InsightRow[], InsightRow[]]);
    const primary = await this.primaryOrNull();
    return incomeExpenseSeries(buckets, totals, new CurrencyResolver(primary), primary);
  }

  async expensesByCategory(start: LocalDate, end: LocalDate): Promise<NamedAmount[]> {
    const [from, to] = ordered(start, end);
    const [rows, none, resolver] = await Promise.all([
      this.insight('insight/expense/category', from, to),
      this.insight('insight/expense/no-category', from, to),
      this.resolver(),
    ]);
    return namedAmounts(rows, none, t('data_no_category'), resolver);
  }

  async expensesByBudget(start: LocalDate, end: LocalDate): Promise<NamedAmount[]> {
    const [from, to] = ordered(start, end);
    const rows = async () => {
      // Without budgets[] the server counts only ACTIVE budgets, and no-budget only withdrawals without any budget:
      // spending on inactive budgets would be in neither row. So ask for every budget explicitly.
      const budgetIds = (await this.rest.allPages('budgets')).map((r) => r.id);
      return insightRows(
        await this.rest.get('insight/expense/budget', { start: from, end: to, 'budgets[]': budgetIds.length ? budgetIds : undefined }),
      );
    };
    const [named, none, resolver] = await Promise.all([rows(), this.insight('insight/expense/no-budget', from, to), this.resolver()]);
    return namedAmounts(named, none, t('data_no_budget'), resolver);
  }

  private async insight(path: string, start: LocalDate, end: LocalDate): Promise<InsightRow[]> {
    return insightRows(await this.rest.get(path, { start, end }));
  }

  // ---- Budgets, categories ----

  async budgets(start: LocalDate, end: LocalDate): Promise<Budget[]> {
    const [from, to] = ordered(start, end);
    const [limitStart, limitEnd] = strictRange(from, to);
    const [budgets, limits] = await Promise.all([
      // With both dates `spent` is filled (negative sums); includes inactive budgets.
      this.rest.allPages('budgets', { start: from, end: to }),
      // Limits of ACTIVE budgets overlapping the range; start must be strictly before end.
      this.rest.allPages('budget-limits', { start: limitStart, end: limitEnd }),
    ]);
    // The limit range may be one day wider than asked: keep only overlapping limits.
    return budgetsOf(budgets, limits, from, to);
  }

  async budgetTransactions(budgetId: string, page: number, start: LocalDate, end: LocalDate): Promise<Page<TransactionGroup>> {
    const [from, to] = ordered(start, end);
    return toTransactionPage(await this.rest.list(`budgets/${budgetId}/transactions`, { start: from, end: to, page: Math.max(1, page), limit: PAGE_SIZE }));
  }

  async categories(start: LocalDate, end: LocalDate): Promise<Category[]> {
    const [from, to] = ordered(start, end);
    const [rangeStart, rangeEnd] = strictRange(from, to);
    const list = async () => (await this.rest.allPages('categories', { start: rangeStart, end: rangeEnd })).map(toCategory);
    if (from !== to) return list();
    // A single day: the category list needs start < end, so its sums would include the next day. Spent and earned of
    // the day come from the insight endpoints instead (start == end is allowed there).
    const [categories, expenses, income, resolver] = await Promise.all([
      list(),
      this.insight('insight/expense/category', from, to),
      this.insight('insight/income/category', from, to),
      this.resolver(),
    ]);
    return withInsightSums(categories, expenses, income, resolver);
  }

  async categoryTransactions(categoryId: string, page: number, start: LocalDate, end: LocalDate): Promise<Page<TransactionGroup>> {
    const [from, to] = ordered(start, end);
    return toTransactionPage(
      await this.rest.list(`categories/${categoryId}/transactions`, { start: from, end: to, page: Math.max(1, page), limit: PAGE_SIZE }),
    );
  }

  // ---- Piggy banks ----

  async piggyBanks(): Promise<PiggyBank[]> {
    return (await this.rest.allPages('piggy-banks')).map(toPiggyBank);
  }

  /**
   * Read-modify-write: the server takes the NEW ABSOLUTE amount, so it is computed from a fresh read. With
   * [expectedCurrent] a retry after a lost answer does not apply [delta] twice.
   */
  async changePiggyBankAmount(piggyBankId: string, accountId: string, delta: Big, expectedCurrent?: Big | null): Promise<PiggyBank> {
    const current = toPiggyBank(singleResource(await this.rest.get(`piggy-banks/${piggyBankId}`)));
    if (piggyBankRetryCheck(current, accountId, delta, expectedCurrent) === 'alreadyApplied') {
      this.notifyChanged();
      return current;
    }
    const body = piggyBankAmountRequest(current, accountId, delta); // validates locally
    if (delta.eq(0)) return current;
    const response = await this.rest.put(`piggy-banks/${piggyBankId}`, body);
    this.notifyChanged();
    return toPiggyBank(singleResource(response));
  }

  // ---- Subscriptions, tags ----

  async subscriptions(start: LocalDate, end: LocalDate): Promise<Subscription[]> {
    const [from, to] = ordered(start, end);
    // A single day is requested as day..day+1; toSubscription drops dates outside from..to again.
    const [rangeStart, rangeEnd] = strictRange(from, to);
    const now = today();
    return (await this.rest.allPages('subscriptions', { start: rangeStart, end: rangeEnd })).map((r: Resource) => toSubscription(r, from, to, now));
  }

  async tags(): Promise<Tag[]> {
    return (await this.rest.allPages('tags')).map(toTag);
  }

  // ---- Autocomplete (bare JSON arrays) ----

  async autocompleteAccounts(query: string, types: string[]): Promise<AccountSuggestion[]> {
    // Comma-joined WITHOUT spaces: the server splits on "," and does not trim (" Loan" gives 422).
    const typesParam = [...new Set(types.map((x) => x.trim()).filter((x) => x !== ''))].join(',') || undefined;
    const items = await this.rest.get('autocomplete/accounts', { query: query.trim(), types: typesParam, limit: AUTOCOMPLETE_LIMIT });
    return objects(items).map(toAccountSuggestion).filter((s): s is AccountSuggestion => s !== null);
  }

  /** A blank query lists every category (pickers and the AI receipt prompt need the whole list). */
  async autocompleteCategories(query: string): Promise<Suggestion[]> {
    const q = query.trim();
    return suggestions(await this.rest.get('autocomplete/categories', { query: q, limit: q ? AUTOCOMPLETE_LIMIT : ALL_CATEGORIES_LIMIT }));
  }

  /** A blank query lists every ACTIVE budget. */
  async autocompleteBudgets(query: string): Promise<Suggestion[]> {
    const q = query.trim();
    return suggestions(await this.rest.get('autocomplete/budgets', { query: q, limit: q ? AUTOCOMPLETE_LIMIT : ALL_BUDGETS_LIMIT }));
  }

  async autocompleteTags(query: string): Promise<Suggestion[]> {
    return suggestions(await this.rest.get('autocomplete/tags', { query: query.trim(), limit: AUTOCOMPLETE_LIMIT }));
  }

  async autocompleteDescriptions(query: string): Promise<Suggestion[]> {
    const items = await this.rest.get('autocomplete/transactions', { query: query.trim(), limit: AUTOCOMPLETE_LIMIT });
    const seen = new Set<string>();
    return objects(items)
      .map(toDescriptionSuggestion)
      .filter((s): s is Suggestion => s !== null && !seen.has(s.name) && (seen.add(s.name), true));
  }
}

function suggestions(items: unknown): Suggestion[] {
  return objects(items).map(toSuggestion).filter((s): s is Suggestion => s !== null);
}

/** Group id of a 422 "Duplicate of transaction #N." (untranslated server text), or null. */
function duplicateGroupId(e: FireflyError): string | null {
  for (const message of [e.message, ...Object.values(e.fieldErrors).flat()]) {
    const m = DUPLICATE_PATTERN.exec(message);
    if (m) return m[1];
  }
  return null;
}
