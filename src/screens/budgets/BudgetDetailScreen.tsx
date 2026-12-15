/*
 * Detail of one budget in a period (Android: ui/budgets/BudgetDetailScreen.kt): progress against the limit,
 * statistics, the cumulative spending chart and the budget's transactions (paged). The period comes from `?period=`
 * (parsePeriodParam), else the current month. The top bar's edit action opens the editor (which also deletes the
 * budget); "Změnit částku" / "Nastavit limit" on the limit card opens the limit sheet for the shown period.
 */
import { useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import type { Page, TransactionGroup } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { mergePage } from '@/domain/transactions';
import { useInView, useLoad, usePagedTransactions, type LoadState } from '@/app/data';
import { paths } from '@/app/paths';
import { type Period, parsePeriodParam, periodParam, samePeriod, thisMonth } from '@/domain/period';
import { formatDate, formatDateShort } from '@/format/date';
import { formatMaskedMoney, formatMoney, formatMoneyCompact, formatPercent } from '@/format/money';
import { t } from '@/i18n/i18n';
import { today } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import type { IconName } from '@/ui/Icon';
import { LineChart } from '@/ui/charts/Charts';
import { ProgressRing, budgetProgressColor } from '@/ui/charts/Progress';
import { Button, IconButton } from '@/ui/components/Buttons';
import { HeroCard, SectionHeader, StatCard } from '@/ui/components/Cards';
import { MoneyText, useHideAmounts, useMoneyString } from '@/ui/components/Money';
import { PeriodSelector } from '@/ui/components/PeriodSelector';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState, Skeleton, SkeletonList } from '@/ui/components/States';
import { DayHeader, TransactionListItem } from '@/ui/components/TransactionList';
import { groupByDay } from '@/screens/accounts/accountsModel';
import { BudgetLimitDialog } from './BudgetLimitDialog';
import { DaysLeftChip, OtherCurrenciesText, UpdatingIndicator } from './BudgetComponents';
import {
  type BudgetRow, type BudgetStats, MAX_CHART_PAGES, type SpendingChart, budgetStats, budgetToRow, buildSpendingChart, rowFraction,
  rowOverspent, rowRemaining,
} from './budgetModels';
import type { Budget } from '@/domain/models';
import './budgets.css';

interface DetailData {
  period: Period;
  budget: Budget;
  row: BudgetRow;
  stats: BudgetStats;
}

export default function BudgetDetailScreen() {
  const { budgetId = '' } = useParams();
  const navigate = useNavigate();
  const snackbar = useSnackbar();
  const [params, setParams] = useSearchParams();
  const period = parsePeriodParam(params.get('period')) ?? thisMonth();
  const [showLimit, setShowLimit] = useState(false);

  const content = useLoad(
    async (s): Promise<DetailData> => {
      const [budgets, primary] = await Promise.all([s.firefly.budgets(period.start, period.end), s.firefly.primaryCurrency()]);
      const budget = budgets.find((b) => b.id === budgetId);
      if (!budget) throw FireflyError.notFound(`budget ${budgetId}`);
      const row = budgetToRow(budget, primary, period);
      return { period, budget, row, stats: budgetStats(row, period, today()) };
    },
    [budgetId, period.start, period.end],
  );
  const transactions = usePagedTransactions((s, page) => s.firefly.budgetTransactions(budgetId, page, period.start, period.end), [budgetId, period.start, period.end]);

  // While another period loads, the old data stays on screen, dimmed.
  const last = useRef<DetailData | null>(null);
  if (content.data) last.current = content.data;
  const data = content.data ?? (content.state.status === 'loading' ? last.current : null);
  const updating = !content.data && !!data;

  // The cumulative chart needs every transaction of the period (up to MAX_CHART_PAGES pages).
  const hasChart = !!content.data && content.data.stats.elapsedDays > 0;
  const chart = useLoad(
    async (s): Promise<{ key: string; chart: SpendingChart } | null> => {
      const d = content.data;
      if (!d || d.stats.elapsedDays <= 0) return null;
      let groups: TransactionGroup[] = [];
      let complete = true;
      for (let page = 1; ; page++) {
        const result: Page<TransactionGroup> = await s.firefly.budgetTransactions(budgetId, page, d.period.start, d.period.end);
        groups = mergePage(groups, result.items);
        if (result.currentPage >= result.totalPages || result.items.length === 0) break;
        if (page >= MAX_CHART_PAGES) {
          complete = false;
          break;
        }
      }
      return { key: periodParam(d.period), chart: buildSpendingChart(groups, budgetId, d.row, d.period, today(), complete) };
    },
    [budgetId, hasChart, content.data],
  );
  // Keep the old chart of the same period while it reloads after a change, so the card does not flash.
  const lastChart = useRef<{ key: string; chart: SpendingChart } | null>(null);
  if (chart.data) lastChart.current = chart.data;
  const chartState: LoadState<SpendingChart | null> =
    chart.state.status === 'error'
      ? chart.state
      : chart.data
        ? { status: 'success', data: chart.data.chart }
        : lastChart.current && lastChart.current.key === periodParam(period) && !updating
          ? { status: 'success', data: lastChart.current.chart }
          : { status: 'loading' };

  const setPeriod = (p: Period) => {
    if (samePeriod(p, period)) return;
    setParams(samePeriod(p, thisMonth()) ? {} : { period: periodParam(p) }, { replace: true });
  };

  return (
    <Screen
      title={content.data?.row.name ?? data?.row.name ?? t('common_budget')}
      onBack={() => navigate(-1)}
      actions={<IconButton icon="Edit" label={t('budgets_edit_budget')} tone="on-surface" disabled={!content.data} onClick={() => navigate(paths.editBudget(budgetId), { state: { fromDetail: true } })} />}
    >
      <PeriodSelector value={period} onChange={setPeriod} />
      <UpdatingIndicator visible={updating} />
      {data ? (
        <div className={`stack gap-12${updating ? ' lpb-dimmed' : ''}`} style={{ paddingTop: 8 }}>
          <BudgetProgressCard data={data} onEditLimit={updating ? null : () => setShowLimit(true)} />
          <BudgetStatsGrid row={data.row} stats={data.stats} />
          {data.stats.elapsedDays > 0 ? <SpendingChartCard chart={chartState} row={data.row} /> : null}
          <div>
            <SectionHeader title={t('common_transactions')} />
            <BudgetTransactions paged={transactions} dimmed={updating} onOpen={(id) => navigate(paths.transaction(id))} />
          </div>
        </div>
      ) : content.state.status === 'error' ? (
        <ErrorState error={content.state.error} onRetry={() => content.reload()} />
      ) : (
        <DetailSkeleton />
      )}
      {showLimit && content.data ? (
        <BudgetLimitDialog
          budget={content.data.budget}
          start={period.start}
          end={period.end}
          onDismiss={() => setShowLimit(false)}
          onSaved={() => {
            setShowLimit(false);
            snackbar.show(t('budgets_limit_changed'));
          }}
        />
      ) : null}
    </Screen>
  );
}

/**
 * Hero card: a ring with the used share of the limit, spent of limit and what is left (or the overspend), plus the
 * button that changes (or sets) the limit of the period.
 */
function BudgetProgressCard({ data, onEditLimit }: { data: DetailData; onEditLimit: (() => void) | null }) {
  const money = useMoneyString();
  const { row, stats } = data;
  const limit = row.limit;
  const overspent = rowOverspent(row);
  const fraction = rowFraction(row);
  return (
    <HeroCard>
      {limit ? (
        <>
          <div className="row" style={{ gap: 20 }}>
            <ProgressRing
              fraction={fraction}
              size={112}
              stroke={12}
              color={budgetProgressColor(fraction)}
              track="color-mix(in srgb, currentColor 14%, transparent)"
              label={t(overspent ? 'budgets_ring_overspent' : 'budgets_ring_spent', Math.round(fraction * 100))}
            >
              <span className="title-large tnum" aria-hidden>{formatPercent(fraction * 100)}</span>
            </ProgressRing>
            <div className="grow stack" style={{ minWidth: 0 }}>
              <span className="label-large lpb-muted">{t('common_spent')}</span>
              <MoneyText amount={row.spent} currency={row.currency} className="amount-large" />
              <span className="body-medium tnum lpb-muted">{t('budgets_detail_of_limit', money(limit, row.currency))}</span>
              <span className="label-large" style={{ marginTop: 12, color: overspent ? 'var(--expense)' : undefined, opacity: overspent ? 1 : 0.78 }}>
                {t(overspent ? 'common_overspent' : 'common_left')}
              </span>
              {/* Under the "Překročeno" label without a minus sign (as on the dashboard). */}
              <MoneyText amount={overspent ? rowRemaining(row)!.abs() : rowRemaining(row)!} currency={row.currency} className="title-medium" color={overspent ? 'var(--expense)' : undefined} />
            </div>
          </div>
          {stats.daysLeft !== null ? (
            <div style={{ marginTop: 16 }}>
              <DaysLeftChip daysLeft={stats.daysLeft} perDay={stats.perDayLeft} currency={row.currency} />
            </div>
          ) : null}
        </>
      ) : (
        <>
          <div className="label-large lpb-muted">{t('common_spent')}</div>
          <MoneyText amount={row.spent} currency={row.currency} className="amount-hero" style={{ display: 'block', marginTop: 4 }} />
          <div className="body-medium lpb-muted" style={{ marginTop: 12 }}>{t('budgets_detail_no_limit')}</div>
        </>
      )}
      <OtherCurrenciesText items={row.otherSpent} className="lpb-muted" style={{ marginTop: 12 }} />
      {onEditLimit ? (
        data.budget.active ? (
          <Button variant="tonal" className="lpb-on-hero" icon={limit ? 'Edit' : 'Add'} style={{ marginTop: 16 }} onClick={onEditLimit}>
            {t(limit ? 'budgets_change_amount' : 'budgets_set_limit')}
          </Button>
        ) : (
          <div className="body-small lpb-muted" style={{ marginTop: 16 }}>{t('budgets_detail_inactive_note')}</div>
        )
      ) : null}
    </HeroCard>
  );
}

interface Tile {
  label: string;
  icon: IconName;
  amount: Big;
  color?: string;
  supporting?: string;
  supportingColor?: string;
}

/** Limit, left, daily average and projection as KPI tiles, two per row. */
function BudgetStatsGrid({ row, stats }: { row: BudgetRow; stats: BudgetStats }) {
  const money = useMoneyString();
  const overspent = rowOverspent(row);
  const remainingRaw = rowRemaining(row);
  const tiles: Tile[] = [];
  if (row.limit) tiles.push({ label: t('budgets_detail_limit'), icon: 'Flag', amount: row.limit });
  if (remainingRaw) {
    tiles.push({
      label: t(overspent ? 'common_overspent' : 'common_left'),
      icon: 'Savings',
      amount: overspent ? remainingRaw.abs() : remainingRaw,
      color: overspent ? 'var(--expense)' : undefined,
    });
  }
  if (stats.dailyAverage) tiles.push({ label: t('budgets_detail_daily_average'), icon: 'Today', amount: stats.dailyAverage });
  if (stats.projection) {
    const over = row.limit ? stats.projection.minus(row.limit) : null;
    const isOver = !!over && over.gt(0);
    tiles.push({
      label: t('budgets_detail_projection'),
      icon: 'TrendingUp',
      amount: stats.projection,
      color: isOver ? 'var(--expense)' : undefined,
      supporting: over === null ? undefined : isOver ? t('budgets_projection_over', money(over, row.currency)) : t('budgets_projection_within'),
      supportingColor: isOver ? 'var(--expense)' : undefined,
    });
  }
  if (tiles.length === 0) return null;
  return (
    <div className="grid-2">
      {tiles.map((tile) => (
        <StatCard
          key={tile.label}
          label={tile.label}
          icon={tile.icon}
          value={<MoneyText amount={tile.amount} currency={row.currency} color={tile.color} />}
          supporting={tile.supporting ? <span style={{ color: tile.supportingColor }}>{tile.supporting}</span> : undefined}
        />
      ))}
    </div>
  );
}

/** "Průběh čerpání": cumulative spending per day with the limit as a flat line. */
function SpendingChartCard({ chart, row }: { chart: LoadState<SpendingChart | null>; row: BudgetRow }) {
  const hidden = useHideAmounts();
  const spentLabel = t('common_spent');
  const limitLabel = t('budgets_detail_limit');
  const message = (text: string) => <p className="body-medium on-surface-variant" style={{ margin: 0, padding: '8px 20px' }}>{text}</p>;
  let body;
  if (chart.status === 'loading' || (chart.status === 'success' && chart.data === null)) {
    body = (
      <div style={{ padding: '0 20px' }}>
        <Skeleton height={200} radius={12} />
      </div>
    );
  } else if (chart.status === 'error') {
    body = message(t('budgets_detail_chart_error'));
  } else if (!chart.data!.complete) {
    body = message(t('budgets_detail_chart_too_many'));
  } else {
    const data = chart.data!;
    const limit = data.limit;
    const series = [{ label: spentLabel, color: 'var(--primary)', values: data.cumulative }];
    if (limit !== null) series.push({ label: limitLabel, color: 'var(--error)', values: data.dates.map(() => limit) });
    body = (
      <>
        <div style={{ padding: '0 12px' }}>
          <LineChart
            series={series}
            xLabels={(i) => formatDateShort(data.dates[i])}
            tooltipXLabel={(i) => formatDate(data.dates[i])}
            yLabelFormatter={(v) => (hidden ? '' : formatMoneyCompact(v))}
            tooltipFormatter={(v) => (hidden ? formatMaskedMoney(row.currency) : Number.isFinite(v) ? formatMoney(new Big(v), row.currency) : '–')}
            showArea={limit === null}
            height={200}
          />
        </div>
        {limit !== null ? (
          <div className="lpb-legend body-medium">
            <span className="row gap-8"><span className="lpb-legend-dot" style={{ background: 'var(--primary)' }} />{spentLabel}</span>
            <span className="row gap-8"><span className="lpb-legend-dot" style={{ background: 'var(--error)' }} />{limitLabel}</span>
          </div>
        ) : null}
      </>
    );
  }
  return (
    <section className="lpb-chart-card" style={{ padding: '20px 0 16px' }}>
      <h2 className="title-medium" style={{ margin: '0 0 16px', padding: '0 20px' }}>{t('budgets_detail_chart_title')}</h2>
      {body}
    </section>
  );
}

function BudgetTransactions({ paged, dimmed, onOpen }: { paged: ReturnType<typeof usePagedTransactions>; dimmed: boolean; onOpen: (id: string) => void }) {
  const sentinel = useInView(paged.loadMore, !dimmed && paged.status === 'success' && paged.hasMore && !paged.loadingMore && !paged.moreError);
  if (paged.status === 'loading') return <SkeletonList rows={5} />;
  if (paged.status === 'error') return <ErrorState error={paged.error} onRetry={paged.reload} />;
  if (paged.items.length === 0) {
    return <EmptyState icon="ReceiptLong" title={t('common_empty_transactions')} message={t('common_empty_transactions_message')} />;
  }
  return (
    <div>
      {groupByDay(paged.items).map((day) => (
        <div key={day.date}>
          <DayHeader date={day.date} />
          <div className="lp-list">
            {day.items.map((g) => (
              <TransactionListItem key={g.id} group={g} onClick={() => onOpen(g.id)} />
            ))}
          </div>
        </div>
      ))}
      {paged.loadingMore || paged.moreError ? (
        <div className="stack" style={{ alignItems: 'center', padding: 16, minHeight: 72, justifyContent: 'center' }}>
          {paged.loadingMore ? (
            <div className="lp-spinner" aria-label={t('common_loading')} />
          ) : (
            <>
              <span className="body-medium on-surface-variant">{t('budgets_load_more_error')}</span>
              <Button variant="text" onClick={paged.loadMore}>{t('common_retry')}</Button>
            </>
          )}
        </div>
      ) : null}
      <div ref={sentinel} style={{ height: 1 }} />
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div className="stack gap-12" style={{ paddingTop: 8 }} aria-busy="true" aria-label={t('common_loading')}>
      <Skeleton height={200} radius={28} />
      <div className="grid-2">
        <Skeleton height={112} radius={16} />
        <Skeleton height={112} radius={16} />
      </div>
      <SkeletonList rows={4} />
    </div>
  );
}
