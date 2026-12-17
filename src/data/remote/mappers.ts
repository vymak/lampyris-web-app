/*
 * Pure mapping from API JSON to the domain model (Android: data/repository/Mappers.kt). Nothing here does I/O. Every
 * mapper is defensive: a missing or malformed optional value becomes null/empty/zero instead of failing the response.
 */
import { Big, ZERO, decimalOrNull } from '@/lib/decimal';
import { dateOf, type LocalDate } from '@/lib/dates';
import { mergePage } from '@/domain/transactions';
import {
  transactionTypeFromApi,
  type Account, type AccountSuggestion, type AccountType, type Budget, type BudgetLimit, type Category, type ChartPoint,
  type ChartSeries, type Currency, type Money, type NamedAmount, type Page, type PaidDate, type PiggyBank,
  type PiggyBankAccount, type Subscription, type Suggestion, type Summary, type Tag, type TransactionGroup,
  type TransactionSplit,
} from '@/domain/models';
import { bool, int, isObj, list, nonBlank, objects, str, stringMap, strings, text, type ListResponse, type Obj, type Resource } from './dto';
import { parseDateTime, parseLocalDate } from './apiDates';
import type { DateBucket } from './chartBuckets';

export const DEFAULT_DECIMALS = 2;
export const MAX_DECIMALS = 12;

/** Used only when the API sends no currency code at all (never observed). */
export const UNKNOWN_CURRENCY: Currency = Object.freeze({ id: '', code: '', symbol: '', decimals: DEFAULT_DECIMALS, name: '' });

const clampDecimals = (d: number) => Math.min(MAX_DECIMALS, Math.max(0, d));

/** Rounds a raw API amount (often 12 decimals) to the currency's decimals, half up. */
export function scaledTo(value: Big, decimals: number): Big {
  return value.round(clampDecimals(decimals), Big.roundHalfUp);
}

/** An API amount field ("12.50", 12.5) or null. */
export function amountOf(value: unknown): Big | null {
  return decimalOrNull(typeof value === 'number' ? String(value) : value);
}

const cmpBig = (a: Big, b: Big) => a.cmp(b);
const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------------------------------- Currencies

/** Builds a currency from the usual `currency_*` fields; null when there is no code. */
export function currencyOf(id: unknown, code: unknown, symbol: unknown, decimals: unknown, name: unknown): Currency | null {
  const currencyCode = text(code);
  if (!currencyCode) return null;
  return {
    id: str(id)?.trim() ?? '',
    code: currencyCode,
    symbol: nonBlank(symbol) ?? currencyCode,
    decimals: clampDecimals(int(decimals) ?? DEFAULT_DECIMALS),
    name: nonBlank(name) ?? currencyCode,
  };
}

/** A currency from the `<prefix>currency_*` fields of [o] ("" for the usual ones, "foreign_", "primary_", ...). */
export function currencyFields(o: Obj, prefix = ''): Currency | null {
  return currencyOf(
    o[`${prefix}currency_id`],
    o[`${prefix}currency_code`],
    o[`${prefix}currency_symbol`],
    o[`${prefix}currency_decimal_places`],
    o[`${prefix}currency_name`],
  );
}

/** Value identity of a currency (Kotlin data class equality). */
export function currencyKey(c: Currency): string {
  return JSON.stringify([c.id, c.code, c.symbol, c.decimals, c.name]);
}

/**
 * Resolves currencies of rows that carry only an id/code (insight, summary): the primary currency is returned as the
 * same object the app uses elsewhere; other currencies are built from whatever fields the row has.
 */
export class CurrencyResolver {
  constructor(private readonly primary: Currency | null) {}

  resolve(id: unknown, code: unknown, symbol?: unknown, decimals?: unknown, name?: unknown): Currency {
    const p = this.primary;
    const codeText = nonBlank(code);
    const idText = nonBlank(id);
    if (p) {
      const sameCode = codeText !== null && codeText.trim().toLowerCase() === p.code.toLowerCase();
      const sameId = codeText === null && idText !== null && idText.trim() === p.id;
      if (sameCode || sameId) return p;
    }
    return currencyOf(id, code, symbol, decimals, name) ?? (p && idText === null ? p : null) ?? UNKNOWN_CURRENCY;
  }

  /** True when the row (by code, or by id without a code) is in the primary currency. */
  isPrimary(id: unknown, code: unknown): boolean {
    return this.primary !== null && this.resolve(id, code) === this.primary;
  }
}

/** The primary currency of GET currencies/primary (read `primary`, not the legacy `native`/`default`). */
export function toCurrency(r: Resource): Currency | null {
  const a = r.attributes;
  return currencyOf(r.id, a.code, a.symbol, a.decimal_places, a.name);
}

// ------------------------------------------------------------------------------------------------------ Accounts

/** Maps the short account type of /accounts (and, defensively, the full names of splits) to AccountType. */
export function accountTypeOf(raw: unknown): AccountType {
  switch (str(raw)?.trim().toLowerCase()) {
    case 'asset': case 'asset account': case 'default': case 'default account':
      return 'ASSET';
    case 'expense': case 'expense account': case 'beneficiary account':
      return 'EXPENSE';
    case 'revenue': case 'revenue account':
      return 'REVENUE';
    case 'liabilities': case 'liability': case 'loan': case 'debt': case 'mortgage': case 'credit card': case 'creditcard':
      return 'LIABILITY';
    case 'cash': case 'cash account':
      return 'CASH';
    case 'initial-balance': case 'initial balance': case 'initial balance account':
      return 'INITIAL_BALANCE';
    case 'reconciliation': case 'reconciliation account':
      return 'RECONCILIATION';
    default:
      return 'OTHER'; // import, liability credit (""), unknown
  }
}

/** System accounts hidden from the "all accounts" list: initial balance, reconciliation and import accounts. */
export function isSystemAccountType(raw: unknown): boolean {
  const type = str(raw)?.trim().toLowerCase();
  const mapped = accountTypeOf(raw);
  return type === 'import' || type === 'import account' || mapped === 'INITIAL_BALANCE' || mapped === 'RECONCILIATION';
}

/**
 * `type` is the SHORT type of the account list ("" for liability-credit accounts); `current_balance` is in the
 * account currency; `pc_*` fields are null unless the user enabled conversion to the primary currency.
 */
export function toAccount(r: Resource): Account {
  const a = r.attributes;
  const currency = currencyFields(a) ?? currencyFields(a, 'primary_') ?? UNKNOWN_CURRENCY;
  const primaryDecimals = int(a.primary_currency_decimal_places) ?? currency.decimals;
  const balanceInPrimary = amountOf(a.pc_current_balance);
  return {
    id: r.id,
    name: str(a.name) ?? '',
    type: accountTypeOf(a.type),
    role: nonBlank(a.account_role),
    currency,
    balance: scaledTo(amountOf(a.current_balance) ?? ZERO, currency.decimals),
    virtualBalance: scaledTo(amountOf(a.virtual_balance) ?? ZERO, currency.decimals),
    balanceInPrimary: balanceInPrimary ? scaledTo(balanceInPrimary, primaryDecimals) : null,
    active: bool(a.active) ?? true,
    includeInNetWorth: bool(a.include_net_worth) ?? true,
    accountNumber: nonBlank(a.account_number),
    iban: nonBlank(a.iban),
    liabilityType: nonBlank(a.liability_type),
    liabilityDirection: nonBlank(a.liability_direction),
    notes: nonBlank(a.notes),
    lastActivity: parseDateTime(a.last_activity),
    order: int(a.order),
    groupTitle: nonBlank(a.object_group_title),
    groupId: nonBlank(a.object_group_id),
  };
}

// -------------------------------------------------------------------------------------------------- Transactions

/**
 * One split as the API returns it (`amount` always positive with 12 decimals; `bill_*` and `subscription_*` carry
 * the same values). A split without a readable date is dropped (the domain needs one); a missing amount is zero.
 */
export function toSplit(s: Obj): TransactionSplit | null {
  const date = parseDateTime(s.date);
  if (!date) return null;
  const currency = currencyFields(s) ?? UNKNOWN_CURRENCY;
  const foreignCurrency = currencyFields(s, 'foreign_');
  const foreignRaw = amountOf(s.foreign_amount)?.abs() ?? null;
  const foreign = foreignRaw && foreignCurrency ? scaledTo(foreignRaw, foreignCurrency.decimals) : foreignRaw;
  return {
    journalId: str(s.transaction_journal_id) ?? '',
    type: transactionTypeFromApi(str(s.type)),
    date,
    amount: scaledTo(amountOf(s.amount)?.abs() ?? ZERO, currency.decimals),
    currency,
    foreignAmount: foreign,
    foreignCurrency,
    description: str(s.description) ?? '',
    sourceId: nonBlank(s.source_id),
    sourceName: str(s.source_name),
    sourceType: str(s.source_type),
    destinationId: nonBlank(s.destination_id),
    destinationName: str(s.destination_name),
    destinationType: str(s.destination_type),
    categoryId: nonBlank(s.category_id),
    categoryName: nonBlank(s.category_name),
    budgetId: nonBlank(s.budget_id),
    budgetName: nonBlank(s.budget_name),
    subscriptionId: nonBlank(str(s.subscription_id) ?? str(s.bill_id)),
    subscriptionName: nonBlank(str(s.subscription_name) ?? str(s.bill_name)),
    tags: strings(s.tags).filter((t) => t.trim() !== ''),
    notes: nonBlank(s.notes),
    reconciled: bool(s.reconciled) ?? false,
    hasAttachments: bool(s.has_attachments) ?? false,
    order: int(s.order) ?? 0,
    externalId: nonBlank(s.external_id),
  };
}

/** A transaction GROUP (the resource id is the group id); null when the group has no readable split. */
export function toTransactionGroup(r: Resource): TransactionGroup | null {
  const splits = objects(r.attributes.transactions).map(toSplit).filter((s): s is TransactionSplit => s !== null);
  if (splits.length === 0) return null;
  return { id: r.id, title: nonBlank(r.attributes.group_title), splits };
}

/**
 * Merges groups that occur more than once in one page. Firefly III pages by SPLIT rows, so one split group can also
 * show up on other pages with other subsets of its splits: callers that append pages must merge them the same way
 * with mergePage and load the full group with GET transactions/{id}.
 */
export function mergeGroups(groups: TransactionGroup[]): TransactionGroup[] {
  return mergePage([], groups);
}

export function toTransactionPage(response: ListResponse): Page<TransactionGroup> {
  const p = response.pagination;
  return {
    items: mergeGroups(response.data.map(toTransactionGroup).filter((g): g is TransactionGroup => g !== null)),
    currentPage: Math.max(1, p.currentPage),
    totalPages: Math.max(0, p.totalPages),
    total: Math.max(0, p.total),
  };
}

/**
 * Keeps only the splits dated (server-side calendar day) inside [from]..[to] and drops groups left without a split.
 * Used where the API needs a wider range than the caller asked for (start strictly before end).
 */
export function splitsBetween(page: Page<TransactionGroup>, from: LocalDate, to: LocalDate): Page<TransactionGroup> {
  const items = page.items.flatMap((group) => {
    const kept = group.splits.filter((s) => dateOf(s.date) >= from && dateOf(s.date) <= to);
    if (kept.length === 0) return [];
    return [kept.length === group.splits.length ? group : { ...group, splits: kept }];
  });
  return { ...page, items };
}

// ------------------------------------------------------------------------------------------------------- Summary

/**
 * GET summary/basic: an object keyed by "<kind>-in-<CODE>" (or `[]`). Signs are kept as the server sends them (spent
 * and bills-unpaid negative, earned and bills-paid positive). Unknown keys are ignored. A "left-to-spend" entry
 * flagged `no_available_budgets: true` is the server's fallback when there are no budget limits: its value is the
 * plain (negative) spent amount, not budgeted minus spent, so it is dropped and leftToSpend stays empty.
 */
export function summaryOf(element: unknown, resolver: CurrencyResolver): Summary {
  const summary: Summary = { balance: [], spent: [], earned: [], billsPaid: [], billsUnpaid: [], leftToSpend: [], netWorth: [] };
  const entries = isObj(element) ? Object.entries(element) : [];
  for (const [key, value] of entries) {
    if (!isObj(value)) continue;
    const amount = amountOf(value.monetary_value);
    if (!amount) continue;
    const afterIn = key.includes('-in-') ? key.slice(key.indexOf('-in-') + 4) : '';
    const code = nonBlank(value.currency_code) ?? nonBlank(afterIn);
    const currency = resolver.resolve(value.currency_id, code, value.currency_symbol, value.currency_decimal_places);
    const money: Money = { amount: scaledTo(amount, currency.decimals), currency };
    if (key.startsWith('balance-in-')) summary.balance.push(money);
    else if (key.startsWith('spent-in-')) summary.spent.push(money);
    else if (key.startsWith('earned-in-')) summary.earned.push(money);
    else if (key.startsWith('bills-paid-in-')) summary.billsPaid.push(money);
    else if (key.startsWith('bills-unpaid-in-')) summary.billsUnpaid.push(money);
    else if (key.startsWith('left-to-spend-in-')) {
      if (bool(value.no_available_budgets) !== true) summary.leftToSpend.push(money);
    } else if (key.startsWith('net-worth-in-')) summary.netWorth.push(money);
  }
  return summary;
}

// --------------------------------------------------------------------------------------------- Charts, insights

/** A row of the insight endpoints: group rows have id and name, total rows neither; no symbol or decimals. */
export interface InsightRow {
  id: string | null;
  name: string | null;
  /** Decimal string: negative for expense endpoints, positive for income endpoints. */
  difference: string | null;
  currencyId: string | null;
  currencyCode: string | null;
}

/** A bare JSON array of insight rows (malformed elements skipped). */
export function insightRows(element: unknown): InsightRow[] {
  return objects(element).map((o) => ({
    id: str(o.id),
    name: str(o.name),
    difference: str(o.difference),
    currencyId: str(o.currency_id),
    currencyCode: str(o.currency_code),
  }));
}

/** Entries of a line chart ({ATOM datetime: value}) as points sorted by date; the date is the key's first 10 chars. */
export function chartPoints(entries: [string, string][], decimals: number): ChartPoint[] {
  const points = entries.flatMap(([key, value]) => {
    const date = parseLocalDate(key);
    const amount = amountOf(value);
    return date && amount ? [{ date, value: scaledTo(amount, decimals) }] : [];
  });
  points.sort((a, b) => cmpStr(a.date, b.date));
  const seen = new Set<string>();
  return points.filter((p) => (seen.has(p.date) ? false : (seen.add(p.date), true)));
}

/**
 * Maps chart/account/overview datasets (a bare array, one per account, with only the account NAME as label) to
 * series with the account id: one requested id -> that id; otherwise a unique known name (from [namesById]) -> its
 * id; otherwise, when the server returned one dataset per requested id, the request order (the server keeps it).
 */
export function balanceSeries(datasets: unknown, requestedIds: string[], namesById: Map<string, string>): ChartSeries[] {
  const sets = objects(datasets);
  const idsByName = new Map<string, string[]>();
  for (const [id, name] of namesById) idsByName.set(name, [...(idsByName.get(name) ?? []), id]);
  return sets.map((dataset, index) => {
    const label = str(dataset.label) ?? '';
    const byName = idsByName.get(label);
    const id =
      requestedIds.length === 1 ? requestedIds[0]
        : byName && byName.length === 1 ? byName[0]
          : sets.length === requestedIds.length ? requestedIds[index]
            : null;
    const currency = currencyFields(dataset) ?? UNKNOWN_CURRENCY;
    return { label, currency, points: chartPoints(stringMap(dataset.entries), currency.decimals), id };
  });
}

/**
 * chart/account/overview samples at start + n * period and includes [end] only when a step lands on it. This appends
 * the balance at [end] (from a one-day request, [endSeries]) to every series whose last point lies before [end].
 * Series are matched by account id, else by a unique label; a series without a match is left unchanged.
 */
export function withEndPoints(series: ChartSeries[], endSeries: ChartSeries[], end: LocalDate): ChartSeries[] {
  return series.map((line) => {
    const last = line.points.at(-1);
    if (!last || last.date >= end) return line;
    const byLabel = endSeries.filter((s) => s.label === line.label);
    const match =
      endSeries.find((s) => line.id !== null && s.id === line.id) ??
      (byLabel.length === 1 && (byLabel[0].id === null || line.id === null) ? byLabel[0] : undefined);
    const point = match?.points.findLast((p) => p.date === end);
    return point ? { ...line, points: [...line.points, point] } : line;
  });
}

export const SERIES_EARNED = 'earned';
export const SERIES_SPENT = 'spent';

/**
 * Income vs expense per bucket from insight/income/total and insight/expense/total. [totals] has one (income rows,
 * expense rows) pair per bucket. The first "earned"/"spent" pair is in the main currency: the primary currency when
 * any row is in it, otherwise the currency with the largest absolute totals. Rows in other currencies are not
 * dropped: each further currency gets its own pair after the main one, ordered by code. Values are positive; missing
 * rows count as zero.
 */
export function incomeExpenseSeries(
  buckets: DateBucket[],
  totals: [InsightRow[], InsightRow[]][],
  resolver: CurrencyResolver,
  primary: Currency | null,
): ChartSeries[] {
  const allRows = totals.flatMap(([income, expense]) => [...income, ...expense]);
  let main: Currency;
  if (allRows.some((r) => resolver.isPrimary(r.currencyId, r.currencyCode))) {
    main = primary ?? UNKNOWN_CURRENCY;
  } else if (allRows.length > 0) {
    const groups = new Map<string, InsightRow[]>();
    for (const r of allRows) {
      const key = nonBlank(r.currencyCode) ?? r.currencyId ?? '';
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    let largest: InsightRow | null = null;
    let largestSum: Big | null = null;
    for (const rows of groups.values()) {
      const sum = rows.reduce((acc, r) => acc.plus(amountOf(r.difference)?.abs() ?? ZERO), ZERO);
      if (largestSum === null || sum.gt(largestSum)) {
        largestSum = sum;
        largest = rows[0];
      }
    }
    main = resolver.resolve(largest?.currencyId, largest?.currencyCode);
  } else {
    main = primary ?? UNKNOWN_CURRENCY;
  }

  const isIn = (row: InsightRow, currency: Currency) => {
    const code = nonBlank(row.currencyCode);
    return code !== null && currency.code !== ''
      ? code.toLowerCase() === currency.code.toLowerCase()
      : (row.currencyId ?? '') === currency.id;
  };
  const total = (rows: InsightRow[], currency: Currency) =>
    scaledTo(
      rows.filter((r) => isIn(r, currency)).reduce((acc, r) => acc.plus(amountOf(r.difference) ?? ZERO), ZERO).abs(),
      currency.decimals,
    );
  const pair = (currency: Currency): ChartSeries[] => [
    { label: SERIES_EARNED, currency, id: null, points: buckets.map((b, i) => ({ date: b.start, value: total(totals[i]?.[0] ?? [], currency) })) },
    { label: SERIES_SPENT, currency, id: null, points: buckets.map((b, i) => ({ date: b.start, value: total(totals[i]?.[1] ?? [], currency) })) },
  ];

  const otherGroups = new Map<string, InsightRow[]>();
  for (const r of allRows.filter((row) => !isIn(row, main))) {
    const key = text(r.currencyCode)?.toUpperCase() ?? `#${r.currencyId ?? ''}`;
    otherGroups.set(key, [...(otherGroups.get(key) ?? []), r]);
  }
  const others = new Map<string, Currency>();
  for (const rows of otherGroups.values()) {
    const currency = resolver.resolve(rows[0].currencyId, rows[0].currencyCode);
    if (currencyKey(currency) !== currencyKey(main) && !others.has(currencyKey(currency))) others.set(currencyKey(currency), currency);
  }
  const sortedOthers = [...others.values()].sort((a, b) => cmpStr(a.code, b.code));
  return [...pair(main), ...sortedOthers.flatMap(pair)];
}

/**
 * Expense rows (insight/expense/category or /budget, negative) plus the "without category/budget" totals (named
 * [noneName], id null) as positive amounts, zero rows dropped, largest first. Currencies stay separate.
 */
export function namedAmounts(rows: InsightRow[], noneRows: InsightRow[], noneName: string, resolver: CurrencyResolver): NamedAmount[] {
  const named = rows.flatMap((row) => {
    const currency = resolver.resolve(row.currencyId, row.currencyCode);
    const amount = amountOf(row.difference);
    return amount ? [{ id: nonBlank(row.id), name: row.name ?? '', amount: scaledTo(amount.abs(), currency.decimals), currency }] : [];
  });
  const noneByCurrency = new Map<string, { currency: Currency; sum: Big }>();
  for (const row of noneRows) {
    const currency = resolver.resolve(row.currencyId, row.currencyCode);
    const key = currencyKey(currency);
    const entry = noneByCurrency.get(key) ?? { currency, sum: ZERO };
    noneByCurrency.set(key, { currency: entry.currency, sum: entry.sum.plus(amountOf(row.difference) ?? ZERO) });
  }
  const none = [...noneByCurrency.values()].map(({ currency, sum }) => ({
    id: null,
    name: noneName,
    amount: scaledTo(sum.abs(), currency.decimals),
    currency,
  }));
  return [...named, ...none].filter((n) => !n.amount.eq(0)).sort((a, b) => cmpBig(b.amount, a.amount));
}

// ------------------------------------------------------------------------------------------ Budgets, categories

/** Sum entries of budgets and categories (spent negative, earned positive) as positive money per currency. */
export function sumEntriesToMoney(entries: unknown): Money[] {
  const byCode = new Map<string, { currency: Currency; total: Big }>();
  for (const entry of objects(entries)) {
    const currency = currencyFields(entry);
    const amount = amountOf(entry.sum);
    if (!currency || !amount) continue;
    const existing = byCode.get(currency.code);
    byCode.set(currency.code, { currency: existing?.currency ?? currency, total: (existing?.total ?? ZERO).plus(amount) });
  }
  return [...byCode.values()].map(({ currency, total }) => ({ amount: scaledTo(total.abs(), currency.decimals), currency }));
}

/**
 * A budget limit; start/end are ATOM datetimes (end at 23:59:59). `spent` covers the limit's own period and currency:
 * v6.7.15 always computes it, so `[]` = nothing spent (zero); only a missing field means "not reported" (null).
 */
export function toBudgetLimit(r: Resource): BudgetLimit | null {
  const a = r.attributes;
  const budgetId = nonBlank(a.budget_id);
  const start = parseLocalDate(a.start);
  const end = parseLocalDate(a.end);
  if (!budgetId || !start || !end) return null;
  const currency = currencyFields(a) ?? UNKNOWN_CURRENCY;
  const spent =
    a.spent === undefined || a.spent === null
      ? null
      : scaledTo(
          objects(a.spent)
            .filter((row) => {
              const code = nonBlank(row.currency_code);
              return code === null || code.toLowerCase() === currency.code.toLowerCase();
            })
            .reduce((acc, row) => acc.plus(amountOf(row.sum) ?? ZERO), ZERO)
            .abs(),
          currency.decimals,
        );
  return {
    id: r.id,
    budgetId,
    start,
    end,
    amount: scaledTo(amountOf(a.amount) ?? ZERO, currency.decimals),
    currency,
    spent,
    period: nonBlank(a.period),
  };
}

/**
 * Budgets with their spent amounts, merged with the limits (by budget id, sorted by start). When [from] and [to] are
 * given, only limits overlapping [from]..[to] are kept (the limit request may have used a wider range).
 */
export function budgetsOf(budgets: Resource[], limits: Resource[], from?: LocalDate | null, to?: LocalDate | null): Budget[] {
  const byBudget = new Map<string, BudgetLimit[]>();
  for (const limit of limits.map(toBudgetLimit)) {
    if (!limit) continue;
    if ((to != null && limit.start > to) || (from != null && limit.end < from)) continue;
    byBudget.set(limit.budgetId, [...(byBudget.get(limit.budgetId) ?? []), limit]);
  }
  return budgets.map((r) => {
    const a = r.attributes;
    const autoDecimals = int(a.currency_decimal_places) ?? int(a.primary_currency_decimal_places) ?? DEFAULT_DECIMALS;
    const autoAmount = amountOf(a.auto_budget_amount);
    return {
      id: r.id,
      name: str(a.name) ?? '',
      active: bool(a.active) ?? true,
      spent: sumEntriesToMoney(a.spent),
      limits: [...(byBudget.get(r.id) ?? [])].sort((x, y) => cmpStr(x.start, y.start)),
      autoBudgetType: nonBlank(a.auto_budget_type),
      autoBudgetAmount: autoAmount ? scaledTo(autoAmount, autoDecimals) : null,
      autoBudgetPeriod: nonBlank(a.auto_budget_period),
      // The server fills a budget's currency from its auto-budget only.
      ...(autoAmount ? { autoBudgetCurrencyCode: nonBlank(a.currency_code) } : {}),
      notes: nonBlank(a.notes),
      order: int(a.order),
    };
  });
}

/** spent (negative) and earned (positive) are empty without both dates in the request. */
export function toCategory(r: Resource): Category {
  const a = r.attributes;
  return {
    id: r.id,
    name: str(a.name) ?? '',
    spent: sumEntriesToMoney(a.spent),
    earned: sumEntriesToMoney(a.earned),
    notes: nonBlank(a.notes),
    groupId: nonBlank(a.object_group_id),
    groupTitle: nonBlank(a.object_group_title),
  };
}

/**
 * Replaces spent and earned of [categories] with the sums of insight/expense/category ([expenseRows], negative) and
 * insight/income/category ([incomeRows], positive) rows of the same category id, as positive money per currency.
 * Used for a single day, which the category list cannot be asked for (it needs start strictly before end).
 * Currencies come from the categories' own entries when known (full symbol and decimals), else from [resolver].
 */
export function withInsightSums(categories: Category[], expenseRows: InsightRow[], incomeRows: InsightRow[], resolver: CurrencyResolver): Category[] {
  const known = new Map<string, Currency>();
  for (const m of categories.flatMap((c) => [...c.spent, ...c.earned])) {
    if (m.currency.code) known.set(m.currency.code.toUpperCase(), m.currency);
  }
  const currencyOfRow = (row: InsightRow) =>
    known.get(row.currencyCode?.trim().toUpperCase() ?? '\u0000') ?? resolver.resolve(row.currencyId, row.currencyCode);
  const sums = (rows: InsightRow[]) => {
    const byCategory = new Map<string, Map<string, { currency: Currency; sum: Big }>>();
    for (const row of rows) {
      const id = text(row.id);
      if (!id) continue;
      const currency = currencyOfRow(row);
      const perCurrency = byCategory.get(id) ?? new Map<string, { currency: Currency; sum: Big }>();
      const key = currencyKey(currency);
      const entry = perCurrency.get(key) ?? { currency, sum: ZERO };
      perCurrency.set(key, { currency: entry.currency, sum: entry.sum.plus(amountOf(row.difference) ?? ZERO) });
      byCategory.set(id, perCurrency);
    }
    const result = new Map<string, Money[]>();
    for (const [id, perCurrency] of byCategory) {
      result.set(
        id,
        [...perCurrency.values()]
          .map(({ currency, sum }) => ({ amount: scaledTo(sum.abs(), currency.decimals), currency }))
          .filter((m) => !m.amount.eq(0)),
      );
    }
    return result;
  };
  const spent = sums(expenseRows);
  const earned = sums(incomeRows);
  return categories.map((c) => ({ ...c, spent: spent.get(c.id) ?? [], earned: earned.get(c.id) ?? [] }));
}

// ------------------------------------------------------------------------- Piggy banks, subscriptions, tags

/**
 * Since 6.2.0 a piggy bank can span several accounts, each with its own saved amount. The server stores "no target"
 * as 0 and returns null: both mean no target. `left_to_save` has 12 unrounded decimals.
 */
export function toPiggyBank(r: Resource): PiggyBank {
  const a = r.attributes;
  const currency = currencyFields(a) ?? UNKNOWN_CURRENCY;
  const decimals = currency.decimals;
  const accounts: PiggyBankAccount[] = objects(a.accounts).flatMap((account) => {
    const accountId = nonBlank(account.account_id);
    if (!accountId) return [];
    return [{ accountId, accountName: str(account.name) ?? '', currentAmount: scaledTo(amountOf(account.current_amount) ?? ZERO, decimals) }];
  });
  const rawTarget = amountOf(a.target_amount);
  const target = rawTarget && rawTarget.gt(0) ? scaledTo(rawTarget, decimals) : null;
  const rawCurrent = amountOf(a.current_amount);
  const current = rawCurrent ? scaledTo(rawCurrent, decimals) : accounts.reduce((acc, x) => acc.plus(x.currentAmount), ZERO);
  const rawLeft = amountOf(a.left_to_save);
  const leftToSave = target === null ? null : rawLeft ? scaledTo(rawLeft, decimals) : maxBig(target.minus(current), ZERO);
  let percentage: number | null = null;
  if (target !== null) {
    const p = str(a.percentage)?.trim();
    const fromServer = p ? Number(p) : NaN;
    const value = Number.isFinite(fromServer) ? fromServer : Number(current.times(100).div(target).round(4, Big.roundHalfUp).toString());
    percentage = Math.min(100, Math.max(0, value));
  }
  return {
    id: r.id,
    name: str(a.name) ?? '',
    currency,
    targetAmount: target,
    currentAmount: current,
    leftToSave,
    percentage,
    startDate: parseLocalDate(a.start_date),
    targetDate: parseLocalDate(a.target_date),
    accounts,
    groupTitle: nonBlank(a.object_group_title),
    notes: nonBlank(a.notes),
    active: bool(a.active) ?? true,
    order: int(a.order),
    groupId: nonBlank(a.object_group_id),
  };
}

const maxBig = (a: Big, b: Big) => (a.gte(b) ? a : b);

/**
 * [start]..[end] is the period the user asked for (the request may have used a wider range): pay dates and paid
 * dates outside it are dropped (the server adds the next expected date after the period). nextExpectedMatch is the
 * server's value when it lies inside the period (the server itself only reports one inside the requested range), or
 * else the first pay date on or after [today] (which may lie after the period).
 */
export function toSubscription(r: Resource, start: LocalDate, end: LocalDate, today: LocalDate): Subscription {
  const a = r.attributes;
  const currency = currencyFields(a) ?? UNKNOWN_CURRENCY;
  const payDates = [...new Set(list(a.pay_dates).map(parseLocalDate).filter((d): d is string => d !== null))].sort(cmpStr);
  const amountMin = scaledTo(amountOf(a.amount_min) ?? ZERO, currency.decimals);
  const amountMax = amountOf(a.amount_max);
  const inPeriod = (date: LocalDate) => date >= start && date <= end;
  const paidDates: PaidDate[] = objects(a.paid_dates)
    .flatMap((paid) => {
      const date = parseLocalDate(paid.date);
      if (!date || !inPeriod(date)) return [];
      return [{ transactionGroupId: nonBlank(paid.transaction_group_id), transactionJournalId: nonBlank(paid.transaction_journal_id), date }];
    })
    .sort((x, y) => cmpStr(x.date, y.date));
  const serverNext = parseLocalDate(a.next_expected_match);
  return {
    id: r.id,
    name: str(a.name) ?? '',
    currency,
    amountMin,
    amountMax: amountMax ? scaledTo(amountMax, currency.decimals) : amountMin,
    date: parseLocalDate(a.date),
    endDate: parseLocalDate(a.end_date),
    repeatFrequency: str(a.repeat_freq) ?? '',
    skip: int(a.skip) ?? 0,
    active: bool(a.active) ?? true,
    payDates: payDates.filter(inPeriod),
    paidDates,
    nextExpectedMatch: (serverNext && inPeriod(serverNext) ? serverNext : null) ?? payDates.find((d) => d >= today) ?? null,
    notes: nonBlank(a.notes),
    groupTitle: nonBlank(a.object_group_title),
    groupId: nonBlank(a.object_group_id),
  };
}

/** A tag; `date` is "YYYY-MM-DD" or null. */
export function toTag(r: Resource): Tag {
  const a = r.attributes;
  return { id: r.id, name: str(a.tag) ?? '', description: nonBlank(a.description), date: parseLocalDate(a.date) };
}

// -------------------------------------------------------------------------------------------------- Autocomplete

/**
 * Item of GET autocomplete/accounts: `type` is the full type ("Asset account"); `account_currency_*` is the account's
 * own currency, `currency_*` falls back to the primary one; `name_with_balance` is formatted by the server.
 */
export function toAccountSuggestion(o: Obj): AccountSuggestion | null {
  const id = nonBlank(o.id);
  if (!id) return null;
  return {
    id,
    name: str(o.name) ?? '',
    nameWithBalance: nonBlank(o.name_with_balance),
    type: str(o.type) ?? '',
    currency: currencyFields(o, 'account_') ?? currencyFields(o),
  };
}

/** Categories, budgets and tags: `{id, name}` (tags also carry `tag`). */
export function toSuggestion(o: Obj): Suggestion | null {
  const name = nonBlank(o.name) ?? nonBlank(o.tag);
  return name ? { id: nonBlank(o.id), name } : null;
}

/** Earlier transaction descriptions; the id is the transaction GROUP id (falls back to the journal id). */
export function toDescriptionSuggestion(o: Obj): Suggestion | null {
  const name = nonBlank(o.description) ?? nonBlank(o.name);
  return name ? { id: nonBlank(str(o.transaction_group_id) ?? str(o.id)), name } : null;
}
