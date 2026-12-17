/*
 * Budget planning (web only): budgets × months. The past months show what was spent against the limit; the limits of
 * the current and the coming months can be edited, filled from the month before or from the average spending, and are
 * compared with the expected income. Pure calculations, unit tested; loading is in planData.ts.
 */
import type { Budget, ChartSeries, Currency } from '@/domain/models';
import { type Period, monthPeriod } from '@/domain/period';
import { formatAmountPlain, formatNumber } from '@/format/money';
import { language } from '@/i18n/i18n';
import { addMonths, firstOfMonth, type LocalDate } from '@/lib/dates';
import { Big, ZERO, scaleOf, sum } from '@/lib/decimal';
import { type AmountInput, autoBudgetTypeFromApi, budgetPeriodFromApi, parseAmountInput } from '@/screens/budgets/budgetLimit';
import { budgetToRow, overlapDays, proratedLimit } from '@/screens/budgets/budgetModels';

/** Whole months before the current one: shown, and the base of both averages. */
export const FULL_MONTHS = 3;
/** Months that can be planned after the current one. */
export const MONTHS_AHEAD = 12;
/** Planned months shown side by side. */
export const WINDOW = 3;

/** What a budget did in a past (or the current) month, in the row's currency. */
export interface PlanPast {
  month: Period;
  spent: Big;
  limit: Big | null;
}

/**
 * The limit of one budget in one month.
 * - limit: the limit with exactly the month's dates ([amount] null = none), which can be edited. [auto]: what the
 *   budget's monthly auto-budget will set on the 1st when there is none (Firefly III keeps a limit that exists); null
 *   for the running month, whose 1st is over.
 * - covered: a limit with other dates (a quarter, a year) reaches into the month; [amount] is the month's share. A
 *   monthly limit on top would count twice, so it is only shown.
 */
export type PlanCell = { kind: 'limit'; amount: Big | null; auto: Big | null } | { kind: 'covered'; amount: Big };

export interface PlanRow {
  id: string;
  name: string;
  currency: Currency;
  past: PlanPast[];
  /** Average spending of the whole past months since the first one with any spending; null when nothing was spent. */
  average: Big | null;
  /** The auto-budget works out a month from the one before, so a changed limit has an effect on the next month too. */
  carriesOver: boolean;
  /** Planned limits in another currency than [currency], which are not shown. */
  otherCurrencies: boolean;
  /** By the first day of the month. */
  cells: Map<LocalDate, PlanCell>;
}

/** Texts typed over the stored limits, by [cellKey]. */
export type PlanEdits = ReadonlyMap<string, string>;

export const cellKey = (budgetId: string, month: Period) => `${budgetId}|${month.start}`;

/** The whole months before today's month and the current one, oldest first. */
export function pastMonths(today: LocalDate): Period[] {
  return Array.from({ length: FULL_MONTHS + 1 }, (_, i) => monthPeriod(addMonths(firstOfMonth(today), i - FULL_MONTHS)));
}

/** The months that can be planned: the current one and the next twelve. */
export function plannableMonths(today: LocalDate): Period[] {
  return Array.from({ length: MONTHS_AHEAD + 1 }, (_, i) => monthPeriod(addMonths(firstOfMonth(today), i)));
}

const isMonthlyAuto = (budget: Budget) =>
  budget.autoBudgetAmount !== null && autoBudgetTypeFromApi(budget.autoBudgetType) !== 'none' && budgetPeriodFromApi(budget.autoBudgetPeriod) === 'monthly';

function planCell(budget: Budget, currency: Currency, month: Period, today: LocalDate): PlanCell {
  const inCurrency = budget.limits.filter((l) => l.currency.code === currency.code && overlapDays(l, month) > 0);
  const exact = inCurrency.find((l) => l.start === month.start && l.end === month.end) ?? null;
  if (inCurrency.some((l) => l !== exact)) return { kind: 'covered', amount: sum(inCurrency.map((l) => proratedLimit(l, month))) };
  const automatic = isMonthlyAuto(budget) && month.start > today && (budget.autoBudgetCurrencyCode ?? currency.code) === currency.code;
  return { kind: 'limit', amount: exact?.amount ?? null, auto: automatic ? budget.autoBudgetAmount : null };
}

/**
 * One currency per budget, so a new limit does not land in another one than the budget is kept in: that of its planned
 * limits, else of its newest past ones, else of the auto-budget, else of the spending; the primary one whenever it is
 * among them, and without any of them. [past]: the same budget in the past months, oldest first.
 */
function rowCurrency(budget: Budget, past: readonly Budget[], primary: Currency): Currency {
  const spent = past.flatMap((b) => b.spent.filter((m) => !m.amount.eq(0)).map((m) => m.currency));
  const limited = past.map((b) => b.limits.map((l) => l.currency));
  const known = [...spent, ...limited.flat(), primary];
  const auto = known.filter((c) => c.code === budget.autoBudgetCurrencyCode).slice(0, 1);
  for (const currencies of [budget.limits.map((l) => l.currency), ...limited.reverse(), auto, spent]) {
    if (currencies.length > 0) return currencies.find((c) => c.code === primary.code) ?? currencies[0];
  }
  return primary;
}

/**
 * The active budgets in the user's order. [planned]: the budgets with every limit of [months]; [past]: the budgets of
 * each past month with the spending of that month, the last one being the current month.
 */
export function planRows(planned: Budget[], months: Period[], past: { month: Period; budgets: Budget[] }[], primary: Currency, today: LocalDate): PlanRow[] {
  // Months before anything was spent in any budget are from before the user started, not months without spending.
  const started = past.find(({ budgets }) => budgets.some((b) => b.spent.some((m) => !m.amount.eq(0))))?.month.start ?? null;
  return planned
    .filter((b) => b.active)
    .map((budget) => {
      const currency = rowCurrency(budget, past.flatMap(({ budgets }) => budgets.filter((b) => b.id === budget.id)), primary);
      const history = past.map(({ month, budgets }) => {
        const then = budgets.find((b) => b.id === budget.id);
        const own = then ? { ...then, limits: then.limits.filter((l) => l.currency.code === currency.code), spent: then.spent.filter((m) => m.currency.code === currency.code) } : null;
        const row = own ? budgetToRow(own, currency, month) : null;
        return { month, spent: row?.spent ?? ZERO, limit: row?.limit ?? null };
      });
      const whole = history.filter((h) => h.month.end < today && started !== null && h.month.start >= started);
      const spent = sum(whole.map((h) => h.spent));
      return {
        order: budget.order ?? Number.MAX_SAFE_INTEGER,
        row: {
          id: budget.id,
          name: budget.name,
          currency,
          past: history,
          average: whole.length > 0 && spent.gt(0) ? spent.div(whole.length) : null,
          carriesOver: isMonthlyAuto(budget) && autoBudgetTypeFromApi(budget.autoBudgetType) !== 'reset',
          otherCurrencies: budget.limits.some((l) => l.currency.code !== currency.code),
          cells: new Map(months.map((m) => [m.start, planCell(budget, currency, m, today)])),
        },
      };
    })
    .sort((a, b) => a.order - b.order || a.row.name.localeCompare(b.row.name))
    .map((r) => r.row);
}

/** The limit a cell ends up with: the typed one, else the stored one. [problem] says why a typed text is no limit. */
export interface CellValue {
  amount: Big | null;
  changed: boolean;
  problem: AmountInput | null;
}

export function cellValue(row: PlanRow, month: Period, edits: PlanEdits): CellValue {
  const cell = row.cells.get(month.start);
  if (!cell) return { amount: null, changed: false, problem: null };
  if (cell.kind === 'covered') return { amount: cell.amount, changed: false, problem: null };
  const text = edits.get(cellKey(row.id, month));
  if (text === undefined) return { amount: cell.amount, changed: false, problem: null };
  const input = parseAmountInput(text, row.currency.decimals);
  if (input.kind === 'blank') return { amount: null, changed: cell.amount !== null, problem: null };
  if (input.kind !== 'valid') return { amount: cell.amount, changed: true, problem: input };
  return { amount: input.amount, changed: !cell.amount || !cell.amount.eq(input.amount), problem: null };
}

/** The limit that will hold in the month: without one, what the auto-budget sets. */
export function expectedLimit(row: PlanRow, month: Period, edits: PlanEdits): Big | null {
  const { amount } = cellValue(row, month, edits);
  if (amount) return amount;
  const cell = row.cells.get(month.start);
  return cell?.kind === 'limit' ? cell.auto : null;
}

export interface PlanChange {
  key: string;
  budgetId: string;
  budgetName: string;
  month: Period;
  currency: Currency;
  from: Big | null;
  /** null = the limit is removed. */
  to: Big | null;
  /** What the auto-budget sets instead of a removed limit. */
  auto: Big | null;
}

/** What saving writes, by month and then in the order of the rows; cells with a problem are left out. */
export function planChanges(rows: readonly PlanRow[], months: readonly Period[], edits: PlanEdits): PlanChange[] {
  return months.flatMap((month) =>
    rows.flatMap((row) => {
      const cell = row.cells.get(month.start);
      const value = cellValue(row, month, edits);
      if (cell?.kind !== 'limit' || !value.changed || value.problem) return [];
      return [{ key: cellKey(row.id, month), budgetId: row.id, budgetName: row.name, month, currency: row.currency, from: cell.amount, to: value.amount, auto: cell.auto }];
    }),
  );
}

/**
 * The changes whose limit is not what the table shows any more: [fresh] are the budgets with their limits read right
 * before saving. Writing them would silently undo what was changed elsewhere.
 */
export function changedElsewhere(changes: readonly PlanChange[], fresh: readonly Budget[], today: LocalDate): PlanChange[] {
  return changes.filter((change) => {
    const budget = fresh.find((b) => b.id === change.budgetId && b.active);
    const cell = budget ? planCell(budget, change.currency, change.month, today) : null;
    if (cell?.kind !== 'limit') return true;
    return cell.amount === null || change.from === null ? cell.amount !== change.from : !cell.amount.eq(change.from);
  });
}

/** The first typed text that is no limit. */
export function planProblem(rows: readonly PlanRow[], months: readonly Period[], edits: PlanEdits): { row: PlanRow; month: Period; problem: AmountInput } | null {
  for (const month of months) {
    for (const row of rows) {
      const { problem } = cellValue(row, month, edits);
      if (problem) return { row, month, problem };
    }
  }
  return null;
}

/** The limits of a month in the primary currency; other currencies are never added up. */
export function plannedTotal(rows: readonly PlanRow[], month: Period, edits: PlanEdits, primary: Currency): Big {
  return sum(rows.filter((r) => r.currency.code === primary.code).map((r) => expectedLimit(r, month, edits) ?? ZERO));
}

/** A round limit that covers [amount]: up to whole hundreds from a thousand, tens from a hundred, else to units. */
export function roundUpLimit(amount: Big): Big {
  const step = amount.gte(1000) ? 100 : amount.gte(100) ? 10 : 1;
  return amount.div(step).round(0, Big.roundUp).times(step);
}

export type FillSource = 'previous' | 'average';

/**
 * New limits for [month], as amounts by cell key: those of the month before (also typed ones), or the rounded average
 * spending. A budget without either keeps what it has; so does one whose limit would stay the same. Copying leaves out
 * months the auto-budget will set: a limit there would stop it from adding what was left.
 */
export function fillMonth(rows: readonly PlanRow[], months: readonly Period[], edits: PlanEdits, month: Period, from: FillSource): Map<string, Big> {
  const result = new Map<string, Big>();
  const index = months.findIndex((m) => m.start === month.start);
  for (const row of rows) {
    const cell = row.cells.get(month.start);
    if (cell?.kind !== 'limit') continue;
    if (from === 'previous' && cell.auto && !cellValue(row, month, edits).amount) continue;
    const amount =
      from === 'average'
        ? row.average && roundUpLimit(row.average)
        : index > 0
          ? expectedLimit(row, months[index - 1], edits)
          : (row.past[row.past.length - 2]?.limit ?? null);
    if (!amount || !amount.gt(0)) continue;
    const now = cellValue(row, month, edits);
    if (!now.problem && now.amount?.eq(amount)) continue;
    result.set(cellKey(row.id, month), amount);
  }
  return result;
}

/** The rows with the limits [stored] (by cell key, null = removed) since they were loaded. */
export function withStored(rows: PlanRow[], months: readonly Period[], stored: ReadonlyMap<string, Big | null>): PlanRow[] {
  if (stored.size === 0) return rows;
  return rows.map((row) => {
    const cells = new Map(row.cells);
    for (const month of months) {
      const amount = stored.get(cellKey(row.id, month));
      const cell = cells.get(month.start);
      if (amount !== undefined && cell?.kind === 'limit') cells.set(month.start, { ...cell, amount });
    }
    return { ...row, cells };
  });
}

/** Without the texts that say what is stored already (after saving, or typed back). */
export function pruneEdits(rows: readonly PlanRow[], months: readonly Period[], edits: PlanEdits): PlanEdits {
  const open = new Set<string>();
  for (const month of months) for (const row of rows) if (cellValue(row, month, edits).changed) open.add(cellKey(row.id, month));
  const kept = [...edits].filter(([key]) => open.has(key));
  return kept.length === edits.size ? edits : new Map(kept);
}

/**
 * Average monthly income of [months] from FireflyRepository.incomeExpenseHistory, in the primary currency and whole
 * units. Months before the first income do not count (a server in its first months); null without any income.
 */
export function averageIncome(history: readonly ChartSeries[], months: readonly Period[], primary: Currency): Big | null {
  const series = history.find((s) => s.label === 'earned' && s.currency.code === primary.code);
  if (!series) return null;
  const values = months.map((m) => sum(series.points.filter((p) => p.date >= m.start && p.date <= m.end).map((p) => p.value)));
  const first = values.findIndex((v) => v.gt(0));
  if (first < 0) return null;
  const counted = values.slice(first);
  return sum(counted).div(counted.length).round(0, Big.roundHalfUp);
}

/**
 * A limit in its field, without needless decimals. Grouped only with the no-break spaces of Czech, which reading back
 * ignores: in English "9,500" with its last digit deleted would be 9.50, and "1,234" a fraction with more decimals.
 */
export function limitText(amount: Big, currency: Currency): string {
  if (currency.decimals > 2 || language() !== 'cs') return formatAmountPlain(amount, currency.decimals);
  return formatNumber(amount, scaleOf(amount) === 0 ? 0 : currency.decimals);
}
