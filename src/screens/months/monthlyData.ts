/*
 * Loads the months of the monthly comparison. The server has no table of this kind: every month is its own insight
 * request, so each (kind of rows, month) is kept until something is saved and moving in time or switching back asks
 * only for what is missing.
 */
import type { ChartSeries, Currency, NamedAmount } from '@/domain/models';
import type { DataSource } from '@/domain/repository';
import { mapLimit } from '@/data/remote/rest';
import type { Month, MonthlyRows } from './monthlyLogic';

export type MonthlyCache = Map<string, Promise<unknown>>;

/** Months loaded at a time (a month is up to five requests). */
const CONCURRENCY = 3;

function fetchMonth(source: DataSource, rows: MonthlyRows, month: Month): Promise<NamedAmount[]> {
  switch (rows) {
    case 'CATEGORIES':
      return source.firefly.expensesByCategory(month.start, month.end);
    case 'BUDGETS':
      return source.firefly.expensesByBudget(month.start, month.end);
    case 'MERCHANTS':
      return source.extras.expensesByCounterparty(month.start, month.end);
    case 'TAGS':
      return source.extras.expensesByTag(month.start, month.end);
  }
}

/** The kept answer, or a new one; a failed request is forgotten, so a retry asks again. */
function cached<T>(cache: MonthlyCache, key: string, load: () => Promise<T>): Promise<T> {
  const known = cache.get(key) as Promise<T> | undefined;
  if (known) return known;
  const loading = load();
  cache.set(key, loading);
  loading.catch(() => {
    if (cache.get(key) === loading) cache.delete(key);
  });
  return loading;
}

export interface MonthlyData {
  /** What was asked for: while another choice loads, the old table keeps its own headings. */
  rows: MonthlyRows;
  months: Month[];
  primary: Currency;
  items: NamedAmount[][];
  /** Income and expenses per month. */
  history: ChartSeries[];
}

export async function loadMonths(source: DataSource, cache: MonthlyCache, rows: MonthlyRows, months: Month[]): Promise<MonthlyData> {
  const [primary, loaded] = await Promise.all([
    source.firefly.primaryCurrency(),
    mapLimit(months, CONCURRENCY, (m) =>
      Promise.all([
        cached(cache, `${rows}|${m.start}`, () => fetchMonth(source, rows, m)),
        cached(cache, `history|${m.start}`, () => source.firefly.incomeExpenseHistory(m.start, m.end, '1M')),
      ]),
    ),
  ]);
  return { rows, months, primary, items: loaded.map(([items]) => items), history: loaded.flatMap(([, history]) => history) };
}
