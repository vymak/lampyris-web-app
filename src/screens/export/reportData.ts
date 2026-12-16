/*
 * The figures of the financial overview (PDF) of a period: totals compared with the period before, income and
 * expenses over time, where the money went, budgets and account balances, optionally every transaction. Amounts are in
 * the primary currency; totals in other currencies are listed beside it.
 */
import type { Account, Budget, ChartSeries, Currency, Money, NamedAmount, Summary, TransactionGroup, TransactionSplit } from '@/domain/models';
import { lengthInDays, shiftPeriod, type Period } from '@/domain/period';
import type { DataSource } from '@/domain/repository';
import { mergePage } from '@/domain/transactions';
import { addDays, maxDate, minDate, type LocalDate } from '@/lib/dates';
import { ZERO, type Big } from '@/lib/decimal';

/** Lines of a ranking before the rest is summed up. */
const RANKED = 8;
/** Pages (50 splits each) of the transaction list. */
const MAX_PAGES = 60;

export interface Figure {
  amount: Big;
  /** Totals in other currencies. */
  others: Money[];
  /** The same figure of the period before; null when the period is not over yet or there is nothing to compare. */
  before: Big | null;
}

export interface Ranked {
  name: string;
  amount: Big;
  /** 0..1 of all. */
  share: number;
  other?: boolean;
}

export interface BudgetLine {
  name: string;
  spent: Big;
  /** null = none, or one for another stretch of time than the report: their ratio would say nothing. */
  limit: Big | null;
  currency: Currency;
}

export interface AccountLine {
  account: Account;
  start: Big;
  end: Big;
}

export interface Report {
  period: Period;
  currency: Currency;
  income: Figure;
  expenses: Figure;
  balance: Figure;
  netWorth: Figure;
  flow: { date: LocalDate; income: Big; expenses: Big }[];
  flowUnit: 'day' | 'week' | 'month';
  /** Months in one bar (the server joins months in long periods). */
  flowMonths: number;
  categories: Ranked[];
  merchants: Ranked[];
  budgets: BudgetLine[];
  accounts: AccountLine[];
  /** The charts and rankings also have converted amounts of other currencies, which the totals do not. */
  mixed: boolean;
  /** The day the net worth and the account balances are of. */
  balancesAt: LocalDate;
  /** null = not asked for. */
  transactions: TransactionSplit[] | null;
  /** The list stops before the end of the period's transactions. */
  truncated: boolean;
}

const inCurrency = (list: readonly Money[], currency: Currency) => list.find((m) => m.currency.code === currency.code)?.amount ?? null;

export function figure(pick: (s: Summary) => Money[], now: Summary, before: Summary | null, currency: Currency): Figure {
  const list = pick(now);
  return {
    amount: inCurrency(list, currency) ?? ZERO,
    others: list.filter((m) => m.currency.code !== currency.code && !m.amount.eq(0)),
    before: before ? inCurrency(pick(before), currency) : null,
  };
}

/** The largest amounts in [currency], the rest as one line named [otherName]. */
export function ranked(items: readonly NamedAmount[], currency: Currency, otherName: string): Ranked[] {
  const own = items.filter((i) => i.currency.code === currency.code && i.amount.gt(0)).sort((a, b) => b.amount.cmp(a.amount));
  const total = own.reduce((s, i) => s.plus(i.amount), ZERO);
  if (total.eq(0)) return [];
  const share = (amount: Big) => Number(amount.div(total).toFixed(6));
  // One single line of "other" would only hide a name.
  const shown = own.length <= RANKED + 1 ? own : own.slice(0, RANKED);
  const rest = own.slice(shown.length).reduce((s, i) => s.plus(i.amount), ZERO);
  const lines: Ranked[] = shown.map((i) => ({ name: i.name, amount: i.amount, share: share(i.amount) }));
  if (rest.gt(0)) lines.push({ name: otherName, amount: rest, share: share(rest), other: true });
  return lines;
}

export function budgetLines(budgets: readonly Budget[], primary: Currency, period: Period): BudgetLine[] {
  return budgets
    .flatMap((b) => {
      const currencies = new Map([primary, ...b.limits.map((l) => l.currency), ...b.spent.map((m) => m.currency)].map((c) => [c.code, c]));
      return [...currencies.values()].map((currency) => {
        const limits = b.limits.filter((l) => l.currency.code === currency.code);
        const inside = limits.length > 0 && limits.every((l) => l.start >= period.start && l.end <= period.end);
        return {
          name: b.name,
          spent: (inCurrency(b.spent, currency) ?? ZERO).abs(),
          limit: inside ? limits.reduce((s, l) => s.plus(l.amount), ZERO) : null,
          currency,
        };
      });
    })
    .filter((b) => b.limit !== null || b.spent.gt(0));
}

export const flowPeriod = (p: Period): { api: '1D' | '1W' | '1M'; unit: Report['flowUnit'] } => {
  const days = lengthInDays(p);
  return days <= 16 ? { api: '1D', unit: 'day' } : days <= 100 ? { api: '1W', unit: 'week' } : { api: '1M', unit: 'month' };
};

/** The first income/expense pair (the main currency) as one line per bucket. */
export function flowOf(series: readonly ChartSeries[], currency: Currency): Report['flow'] {
  const of = (label: string) => series.find((s) => s.label === label && s.currency.code === currency.code)?.points ?? [];
  const spent = new Map(of('spent').map((p) => [p.date, p.value]));
  return of('earned').map((p) => ({ date: p.date, income: p.value.abs(), expenses: (spent.get(p.date) ?? ZERO).abs() }));
}

/** Calendar months from one bar to the next. */
export function monthsPerBar(flow: Report['flow']): number {
  if (flow.length < 2) return 1;
  // Not the first one: the period may start inside its bucket.
  const [a, b] = flow.length > 2 ? [flow[1], flow[2]] : flow;
  const of = (date: LocalDate) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
  return Math.max(1, of(b.date) - of(a.date));
}

export async function loadReport(source: DataSource, period: Period, today: LocalDate, options: { transactions: boolean; otherName: string }): Promise<Report> {
  const f = source.firefly;
  const currency = await f.primaryCurrency();
  const before = shiftPeriod(period, -1);
  const unit = flowPeriod(period);
  // Balances "at the end" of a running month are today's.
  const balancesAt = maxDate(minDate(period.end, today), period.start);
  const [assets, liabilities] = await Promise.all([f.accounts('asset'), f.accounts('liabilities')]);
  const accounts = [...assets, ...liabilities].filter((a) => a.active);
  const [now, then, worth, series, categories, merchants, budgets, history] = await Promise.all([
    f.summary(period.start, period.end),
    // Half a month against a whole one would say nothing.
    period.end <= today ? f.summary(before.start, before.end) : null,
    // The server counts the net worth at the last day asked for, payments entered ahead included.
    balancesAt < period.end ? f.summary(period.start, balancesAt) : null,
    f.incomeExpenseHistory(period.start, period.end, unit.api),
    f.expensesByCategory(period.start, period.end),
    source.extras.expensesByCounterparty(period.start, period.end),
    f.budgets(period.start, period.end),
    accounts.length > 0 ? f.accountBalanceHistory(addDays(period.start, -1), balancesAt, '1M', accounts.map((a) => a.id)) : [],
  ]);

  let transactions: TransactionSplit[] | null = null;
  let truncated = false;
  if (options.transactions) {
    let groups: TransactionGroup[] = [];
    for (let page = 1; ; page++) {
      const result = await f.transactions(page, 'all', period.start, period.end);
      groups = mergePage(groups, result.items);
      if (result.items.length === 0 || result.currentPage >= result.totalPages) break;
      if (page === MAX_PAGES) {
        truncated = true;
        break;
      }
    }
    transactions = groups.flatMap((g) => g.splits);
  }

  const expenses = figure((s) => s.spent.map((m) => ({ ...m, amount: m.amount.abs() })), now, then, currency);
  const flow = flowOf(series, currency);
  const rankedCategories = ranked(categories, currency, options.otherName);
  const rankedMerchants = ranked(merchants, currency, options.otherName);
  const more = (amounts: Big[]) => amounts.reduce((s, a) => s.plus(a), ZERO).gt(expenses.amount);

  return {
    period,
    currency,
    income: figure((s) => s.earned, now, then, currency),
    expenses,
    balance: figure((s) => s.balance, now, then, currency),
    netWorth: figure((s) => s.netWorth, worth ?? now, null, currency),
    flow,
    flowUnit: unit.unit,
    flowMonths: monthsPerBar(flow),
    mixed: more(flow.map((x) => x.expenses)) || more(rankedCategories.map((x) => x.amount)) || more(rankedMerchants.map((x) => x.amount)),
    categories: rankedCategories,
    merchants: rankedMerchants,
    budgets: budgetLines(budgets, currency, period),
    accounts: accounts.flatMap((account) => {
      const points = history.find((s) => s.id === account.id)?.points ?? [];
      return points.length > 0 ? [{ account, start: points[0].value, end: points[points.length - 1].value }] : [];
    }),
    balancesAt,
    transactions,
    truncated,
  };
}
