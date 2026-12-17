/*
 * "Měsíční srovnání" (web only): categories, budgets, merchants or tags in rows, months in columns, with the average
 * and the sum, or with the change against the same month a year ago. Months above a row's average are tinted, so a big
 * row does not hide a small one that doubled. A cell shows its exact amount and leads to its transactions.
 *
 * The choice is in the URL, so coming back from the transactions finds the same table.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import type { Currency } from '@/domain/models';
import { periodParam } from '@/domain/period';
import { formatMonthShort, formatMonthYear } from '@/format/date';
import { formatNumber, formatPercent } from '@/format/money';
import { t } from '@/i18n/i18n';
import { addMonths, monthOf, yearMonthOf } from '@/lib/dates';
import { type Big, ZERO } from '@/lib/decimal';
import { downloadBlob } from '@/lib/download';
import { OmittedCurrenciesNote, useToday } from '@/screens/dashboard/DashboardCommon';
import { FIREFLY_CASH_ACCOUNT_NAME, currencyLabel, displayName } from '@/screens/insights/insightsBreakdown';
import { Button, IconButton } from '@/ui/components/Buttons';
import { InfoBanner } from '@/ui/components/Cards';
import { SegmentedButtons } from '@/ui/components/Fields';
import { MoneyText, useHideAmounts } from '@/ui/components/Money';
import { Screen } from '@/ui/components/Screen';
import { EmptyState, ErrorState, SkeletonList } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { useIsDesktop, useMediaQuery } from '@/ui/useMediaQuery';
import { loadMonths, type MonthlyCache, type MonthlyData } from './monthlyData';
import {
  averageOf, averageTint, countedMonths, changeOf, changeOfRange, changeTint, foldRows, historyValues, monthlyCsv, monthlyRows, monthsUntil, otherCurrencies,
  rowTotal, yearBefore, type Change, type Month, type MonthlyRow, type MonthlyRows, type Tint,
} from './monthlyLogic';
import './months.css';

const ROWS: readonly MonthlyRows[] = ['CATEGORIES', 'BUDGETS', 'MERCHANTS', 'TAGS'];
type View = 'amounts' | 'yoy';
const COUNTS = ['3', '6', '12'] as const;
type Count = (typeof COUNTS)[number];

const rowsLabel = (rows: MonthlyRows) =>
  t(rows === 'CATEGORIES' ? 'common_categories' : rows === 'BUDGETS' ? 'common_budgets' : rows === 'MERCHANTS' ? 'insights_mode_merchants' : 'common_tags');

function rowName(row: MonthlyRow, rows: MonthlyRows): string {
  return displayName(row.name, rows === 'MERCHANTS' && row.name.trim().toLowerCase() === FIREFLY_CASH_ACCOUNT_NAME.toLowerCase() ? 'CASH' : 'NORMAL');
}

const TINT_COLOR: Record<Tint['tone'], string> = { above: 'var(--secondary)', worse: 'var(--expense)', better: 'var(--income)' };
const tintStyle = (tint: Tint | null): CSSProperties | undefined =>
  tint ? { background: `color-mix(in srgb, ${TINT_COLOR[tint.tone]} ${Math.round(8 + tint.strength * 30)}%, transparent)` } : undefined;

function changeText(change: Change): string {
  if (change.kind === 'none') return '–';
  if (change.kind === 'new') return t('web_months_new');
  const percent = formatPercent(change.ratio * 100);
  return change.ratio > 0 && !percent.startsWith('0') ? `+${percent}` : percent;
}

export default function MonthlyScreen() {
  const navigate = useNavigate();
  const source = useData();
  const today = useToday();
  const narrow = useMediaQuery('(max-width: 599px)');
  const [params, setParams] = useSearchParams();
  const rowsKind = ROWS.find((r) => r === params.get('rows')) ?? 'CATEGORIES';
  const view: View = params.get('view') === 'yoy' ? 'yoy' : 'amounts';
  const count: Count = COUNTS.find((c) => c === params.get('months')) ?? (narrow ? '3' : '6');
  const thisMonth = yearMonthOf(today);
  const wanted = params.get('end');
  const end = wanted && /^\d{4}-(0[1-9]|1[0-2])$/.test(wanted) && wanted < thisMonth ? wanted : thisMonth;
  const months = useMemo(() => monthsUntil(`${end}-01`, Number(count), today), [end, count, today]);
  const [cell, setCell] = useState<{ key: string; month: string } | null>(null);
  const [all, setAll] = useState(false);

  const change = (values: Record<string, string | null>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [name, value] of Object.entries(values)) {
          if (value === null) next.delete(name);
          else next.set(name, value);
        }
        return next;
      },
      { replace: true },
    );
  const move = (step: number) => {
    const next = yearMonthOf(addMonths(`${end}-01`, step * Number(count)));
    setCell(null);
    change({ end: next >= thisMonth ? null : next });
  };

  // Subscribed before the loads below, so after a write they find the cache empty.
  const cache = useRef<MonthlyCache>(new Map());
  useEffect(() => {
    cache.current = new Map();
    return source.changes.subscribe(() => {
      cache.current = new Map();
    });
  }, [source]);

  const deps = [rowsKind, end, count, today];
  const current = useLoad((s) => loadMonths(s, cache.current, rowsKind, months), deps);
  // A year ago is as many requests again: only once it is shown.
  const comparing = view === 'yoy' || cell !== null;
  const earlier = useLoad((s) => (comparing ? loadMonths(s, cache.current, rowsKind, yearBefore(months)) : Promise.resolve(null)), [...deps, comparing]);

  // While another choice loads, the old table stays on screen, dimmed.
  const last = useRef<MonthlyData | null>(null);
  if (current.data) last.current = current.data;
  const data = current.data ?? (current.state.status === 'loading' ? last.current : null);
  const updating = !current.data && data !== null;
  const before = current.data && earlier.data ? earlier.data : null;

  const table = useMemo(() => (data ? buildTable(data, before) : null), [data, before]);

  const saveCsv = () => {
    if (!data || !table) return;
    const header = [rowsLabel(data.rows), ...data.months.map((m) => yearMonthOf(m.start)), t('web_months_average'), t('common_total')];
    const line = (name: string, values: Big[]) => ({ name, values: [...values, averageOf(values, table.counted) ?? ZERO, rowTotal({ values })] });
    const csv = monthlyCsv(header, [
      ...table.rows.filter((r) => rowTotal(r).gt(0)).map((r) => line(rowName(r, data.rows), r.values)),
      line(t('web_months_expenses'), table.expenses),
      line(t('web_months_income'), table.income),
      line(t('web_months_left'), table.left),
    ]);
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `lampyris-${data.months.map((m) => yearMonthOf(m.start)).filter((_, i, l) => i === 0 || i === l.length - 1).join('_')}.csv`);
  };

  return (
    <Screen
      title={t('web_months_title')}
      onBack={() => navigate(-1)}
      wide
      actions={<IconButton icon="FileDownload" label={t('web_months_csv')} tone="on-surface" disabled={!current.data} onClick={saveCsv} />}
    >
      <div className="stack gap-16" style={{ paddingTop: 8 }}>
        <div className="mon-controls">
          <SegmentedButtons<MonthlyRows>
            ariaLabel={t('web_months_rows')}
            value={rowsKind}
            onChange={(r) => {
              setCell(null);
              setAll(false);
              change({ rows: r === 'CATEGORIES' ? null : r });
            }}
            segments={ROWS.map((r) => ({ value: r, label: rowsLabel(r) }))}
          />
          <SegmentedButtons<View>
            ariaLabel={t('web_months_view')}
            value={view}
            onChange={(v) => change({ view: v === 'amounts' ? null : v })}
            segments={[
              { value: 'amounts', label: t('web_months_view_amounts') },
              { value: 'yoy', label: t('web_months_view_yoy') },
            ]}
          />
          <SegmentedButtons<Count>
            ariaLabel={t('web_months_count')}
            value={count}
            onChange={(c) => {
              setCell(null);
              change({ months: c });
            }}
            segments={(narrow || count === '3' ? COUNTS : COUNTS.slice(1)).map((c) => ({ value: c, label: t(c === '3' ? 'web_months_count_3' : c === '6' ? 'web_months_count_6' : 'web_months_count_12') }))}
          />
          <div className="lp-period mon-range">
            <IconButton icon="ChevronLeft" label={t('common_period_previous')} onClick={() => move(-1)} />
            <span className="grow title-small" style={{ textAlign: 'center' }} aria-live="polite">{`${formatMonthShort(months[0].start, true)} – ${formatMonthShort(months[months.length - 1].start, true)}`}</span>
            <IconButton icon="ChevronRight" label={t('common_period_next')} disabled={end === thisMonth} onClick={() => move(1)} />
          </div>
        </div>

        {current.state.status === 'error' ? (
          <ErrorState error={current.state.error} onRetry={() => current.reload()} />
        ) : !data || !table ? (
          <SkeletonList rows={8} />
        ) : table.empty ? (
          <EmptyState icon="BarChart" title={t('insights_empty_expenses_title')} message={t('insights_empty_expenses_message')} />
        ) : (
          <>
            {view === 'yoy' && earlier.state.status === 'error' ? (
              <InfoBanner tone="error" text={errorMessage(earlier.state.error)} action={<Button variant="text" onClick={() => earlier.reload()}>{t('common_retry')}</Button>} />
            ) : null}
            {view === 'yoy' && table.comparable && !table.comparable.includes(true) ? <InfoBanner text={t('web_months_no_year_ago')} /> : null}
            {data.rows === 'TAGS' ? <InfoBanner text={t('insights_tags_overlap')} /> : null}
            <div className={updating ? 'mon-dimmed' : undefined} aria-busy={updating || undefined}>
              <MonthlyTable data={data} table={table} view={view} all={all} onShowAll={() => setAll(true)} selected={cell} onSelect={(next) => setCell((c) => (c?.key === next.key && c.month === next.month ? null : next))} />
            </div>
            <Legend data={data} view={view} />
            {table.others.length > 0 ? <OmittedCurrenciesNote currencyCode={currencyLabel(data.primary)} textKey="insights_other_currencies" /> : null}
            {cell && !updating ? <CellDetail data={data} table={table} cell={cell} error={earlier.state.status === 'error' ? earlier.state.error : null} onRetry={() => earlier.reload()} onClose={() => setCell(null)} /> : null}
          </>
        )}
      </div>
    </Screen>
  );
}

interface Table {
  rows: MonthlyRow[];
  expenses: Big[];
  income: Big[];
  left: Big[];
  expensesBefore: Big[] | null;
  incomeBefore: Big[] | null;
  /** Months in the averages. */
  counted: boolean[];
  /** Months with data a year ago; null until that is loaded. */
  known: boolean[] | null;
  /** Those of them that are over and can be compared. */
  comparable: boolean[] | null;
  others: string[];
  empty: boolean;
}

function buildTable(data: MonthlyData, before: MonthlyData | null): Table {
  const { primary, months } = data;
  const rows = monthlyRows(data.items, before?.items ?? null, primary);
  const expenses = historyValues(data.history, 'spent', months, primary);
  const income = historyValues(data.history, 'earned', months, primary);
  const expensesBefore = before ? historyValues(before.history, 'spent', before.months, primary) : null;
  const incomeBefore = before ? historyValues(before.history, 'earned', before.months, primary) : null;
  const known = before && expensesBefore && incomeBefore ? countedMonths(before.months, expensesBefore, incomeBefore) : null;
  return {
    rows,
    expenses,
    income,
    left: income.map((v, i) => v.minus(expenses[i])),
    expensesBefore,
    incomeBefore,
    counted: countedMonths(months, expenses, income),
    known,
    comparable: known ? months.map((m, i) => m.complete && known[i]) : null,
    others: otherCurrencies(data.items, primary),
    empty: rows.length === 0 && [...expenses, ...income].every((v) => v.eq(0)),
  };
}

/** A table amount in whole units; the currency is in the caption. */
function useCellText(): (amount: Big) => string {
  const hidden = useHideAmounts();
  return (amount) => (hidden ? '•••' : amount.eq(0) ? '–' : formatNumber(amount, 0));
}

function MonthlyTable({ data, table, view, all, onShowAll, selected, onSelect }: {
  data: MonthlyData;
  table: Table;
  view: View;
  all: boolean;
  onShowAll: () => void;
  selected: { key: string; month: string } | null;
  onSelect: (cell: { key: string; month: string }) => void;
}) {
  const cellText = useCellText();
  const { months, primary } = data;
  const { counted, comparable } = table;
  const amounts = view === 'amounts';
  // A row that only cost something a year ago belongs to the comparison.
  const rows = amounts ? table.rows.filter((r) => rowTotal(r).gt(0)) : table.rows;
  const { shown, rest } = foldRows(rows, all ? rows.length : undefined);

  /** The cells of a row: its amounts with average and sum, or the changes with the one of the whole range. */
  const cells = (values: Big[], before: Big[] | null, moreIsBetter: boolean, options: { key?: string; name: string; tinted?: boolean }) => {
    const average = averageOf(values, counted);
    const content = months.map((month, i) => {
      const compared = before && comparable?.[i] ? changeOf(values[i], before[i]) : null;
      const text = amounts ? cellText(values[i]) : month.complete && !comparable ? '…' : compared ? changeText(compared) : '–';
      const tint = amounts ? (options.tinted && counted[i] ? averageTint(values[i], average) : null) : compared ? changeTint(compared, moreIsBetter) : null;
      // Nothing to look at behind an empty cell.
      const key = values[i].gt(0) || before?.[i].gt(0) ? options.key : undefined;
      return (
        <td key={month.start}>
          {key ? (
            <button type="button" className="mon-cell" style={tintStyle(tint)} aria-pressed={selected?.key === key && selected.month === month.start} aria-label={`${options.name}, ${formatMonthYear(month.start)}: ${text}`} onClick={() => onSelect({ key, month: month.start })}>
              {text}
            </button>
          ) : (
            <span className="mon-cell" style={tintStyle(tint)}>{text}</span>
          )}
        </td>
      );
    });
    if (!amounts) {
      return [...content, <td key="range" className="mon-sum"><span className="mon-cell">{before && comparable ? changeText(changeOfRange(values, before, comparable)) : '…'}</span></td>];
    }
    return [
      ...content,
      <td key="average" className="mon-sum"><span className="mon-cell">{average ? cellText(average) : '–'}</span></td>,
      <td key="sum" className="mon-sum mon-total"><span className="mon-cell">{cellText(rowTotal({ values }))}</span></td>,
    ];
  };

  return (
    <div className="mon-scroll">
      <table className="mon-table">
        <caption className="body-small">{amounts ? t('web_months_caption', primary.symbol || primary.code) : t('web_months_caption_yoy')}</caption>
        <thead>
          <tr>
            <th scope="col">{rowsLabel(data.rows)}</th>
            {months.map((m, i) => (
              <th key={m.start} scope="col">
                {formatMonthShort(m.start, i === 0 || monthOf(m.start) === 1)}
                {m.complete ? '' : ' *'}
              </th>
            ))}
            {amounts ? (
              <>
                <th scope="col">{t('web_months_average')}</th>
                <th scope="col" className="mon-total">{t('common_total')}</th>
              </>
            ) : (
              <th scope="col">{t('web_months_range')}</th>
            )}
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => {
            const name = rowName(row, data.rows);
            return (
              <tr key={row.key}>
                <th scope="row"><span className="mon-name" title={name}>{name}</span></th>
                {cells(row.values, row.before, false, { key: row.key, name, tinted: true })}
              </tr>
            );
          })}
          {rest ? (
            <tr>
              <th scope="row">
                <button type="button" className="mon-rest" onClick={onShowAll}>{t('web_months_rest', rest.count)}</button>
              </th>
              {cells(rest.values, rest.before, false, { name: t('common_other') })}
            </tr>
          ) : null}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">{t('web_months_expenses')}</th>
            {cells(table.expenses, table.expensesBefore, false, { name: t('web_months_expenses') })}
          </tr>
          <tr>
            <th scope="row">{t('web_months_income')}</th>
            {cells(table.income, table.incomeBefore, true, { name: t('web_months_income') })}
          </tr>
          {amounts ? (
            <tr>
              <th scope="row">{t('web_months_left')}</th>
              {cells(table.left, null, true, { name: t('web_months_left') })}
            </tr>
          ) : null}
        </tfoot>
      </table>
    </div>
  );
}

function Legend({ data, view }: { data: MonthlyData; view: View }) {
  const items: [Tint['tone'], string][] = view === 'amounts' ? [['above', t('web_months_legend_above')]] : [['worse', t('web_months_legend_worse')], ['better', t('web_months_legend_better')]];
  return (
    <div className="mon-legend body-small on-surface-variant">
      {items.map(([tone, label]) => (
        <span key={tone}>
          <span className="mon-swatch" style={tintStyle({ tone, strength: 0.8 })} aria-hidden />
          {label}
        </span>
      ))}
      {data.months.some((m) => !m.complete) ? <span>{t('web_months_legend_running')}</span> : null}
    </div>
  );
}

/** Where the transactions of a cell are. */
function useTransactionsPath(): (data: MonthlyData, row: MonthlyRow, month: Month) => string {
  const desktop = useIsDesktop();
  const server = useData().mode === 'server';
  return (data, row, month) => {
    // Without a category (budget) there is no page of its own; the demo does not know the search operator.
    const without = (operator: string) => {
      const query = new URLSearchParams({ type: 'withdrawal', period: periodParam(month), ...(server ? { q: `${operator}:true` } : {}) });
      return `${paths.transactions()}?${query.toString()}`;
    };
    switch (data.rows) {
      case 'CATEGORIES':
        return row.id !== null ? paths.category(row.id, month) : without('has_no_category');
      case 'BUDGETS':
        return row.id !== null ? paths.budget(row.id, month) : without('has_no_budget');
      case 'MERCHANTS':
        // The statistics have the transactions beside the chart only on a desktop.
        return desktop || row.id === null ? paths.insights({ mode: 'MERCHANTS', period: month, selected: row.key }) : paths.account(row.id);
      case 'TAGS':
        return desktop || row.id === null ? paths.insights({ mode: 'TAGS', period: month, selected: row.id !== null ? row.key : 'untagged' }) : paths.tag(row.id);
    }
  };
}

function CellDetail({ data, table, cell, error, onRetry, onClose }: {
  data: MonthlyData;
  table: Table;
  cell: { key: string; month: string };
  /** Why there is no year ago. */
  error: unknown;
  onRetry: () => void;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const transactionsPath = useTransactionsPath();
  const index = data.months.findIndex((m) => m.start === cell.month);
  const row = table.rows.find((r) => r.key === cell.key);
  if (!row || index < 0) return null;
  const month = data.months[index];
  const currency: Currency = data.primary;
  const earlier = row.before?.[index];
  return (
    <section className="mon-detail" aria-label={t('web_months_detail')}>
      <div className="grow stack" style={{ minWidth: 0 }}>
        <span className="title-medium ellipsis">{`${rowName(row, data.rows)}, ${formatMonthYear(month.start)}`}</span>
        <span className="body-small on-surface-variant">
          {error ? (
            errorMessage(error)
          ) : earlier && table.known && !table.known[index] ? (
            t('web_months_no_year_ago_month')
          ) : earlier ? (
            <>
              {t('web_months_year_ago')} <MoneyText amount={earlier} currency={currency} />
              {month.complete ? (earlier.eq(0) ? null : ` · ${changeText(changeOf(row.values[index], earlier))}`) : ` (${t('web_months_whole_month')})`}
            </>
          ) : (
            '…'
          )}
        </span>
      </div>
      <MoneyText amount={row.values[index]} currency={currency} className="title-large" />
      {error ? <Button variant="text" onClick={onRetry}>{t('common_retry')}</Button> : null}
      {/* An amount that is only from a year ago has no transactions in this month. */}
      {row.values[index].gt(0) ? (
        <Button variant="tonal" icon="ReceiptLong" onClick={() => navigate(transactionsPath(data, row, month))}>{t('web_months_transactions')}</Button>
      ) : null}
      <IconButton icon="Close" label={t('common_close')} onClick={onClose} />
    </section>
  );
}
