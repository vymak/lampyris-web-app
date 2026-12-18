/*
 * Top-level "Rozpočty" (Android: ui/budgets/BudgetsScreen.kt): the period (`?period=`), a summary of all limits
 * (budgeted, spent, left, per-day allowance), a collapsible donut of expenses by budget (including spending without a
 * budget) and the budgets with their progress. A row opens the budget's detail; its edit button (or "Nastavit limit")
 * opens the limit sheet for the selected period; the FAB creates a new budget.
 */
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { Currency } from '@/domain/models';
import { useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { type Period, parsePeriodParam, periodParam, samePeriod, thisMonth } from '@/domain/period';
import { formatMoneyCompact, formatMaskedMoney, formatPercent } from '@/format/money';
import { t } from '@/i18n/i18n';
import { today } from '@/lib/dates';
import { type Big, ZERO } from '@/lib/decimal';
import { Icon } from '@/ui/Icon';
import { CHART_OTHER, CHART_PALETTE, ChartLegend, DonutChart, shareFractions } from '@/ui/charts/Charts';
import { BudgetProgressBar, budgetProgressColor } from '@/ui/charts/Progress';
import { Button, Fab, IconButton } from '@/ui/components/Buttons';
import { HeroCard } from '@/ui/components/Cards';
import { MoneyText, useHideAmounts, useMoneyString } from '@/ui/components/Money';
import { PeriodSelector } from '@/ui/components/PeriodSelector';
import { Screen } from '@/ui/components/Screen';
import { useMasterSearchParams, useSelectedDetail } from '@/ui/components/MasterDetail';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState, Skeleton } from '@/ui/components/States';
import { BudgetLimitDialog } from './BudgetLimitDialog';
import { DaysLeftChip, OtherCurrenciesText, UpdatingIndicator } from './BudgetComponents';
import {
  type BudgetRow, type BudgetSlice, type BudgetTotals, type BudgetsData, assignSliceColors, budgetsDataEmpty, buildBudgetsData,
  otherLabelClashes, rowFraction, rowOverspent, rowRemaining, totalsFraction, totalsOverspent, totalsRemaining, totalsSpentAll,
} from './budgetModels';
import './budgets.css';

export default function BudgetsScreen() {
  const navigate = useNavigate();
  const snackbar = useSnackbar();
  const [params, setParams] = useMasterSearchParams();
  const selected = useSelectedDetail();
  const period = parsePeriodParam(params.get('period')) ?? thisMonth();
  const [showInactive, setShowInactive] = useState(false);
  const [chartExpanded, setChartExpanded] = useState(true);
  const [limitBudgetId, setLimitBudgetId] = useState<string | null>(null);

  const content = useLoad(
    async (s) => {
      const [budgets, primary, expenses] = await Promise.all([
        s.firefly.budgets(period.start, period.end),
        s.firefly.primaryCurrency(),
        // The donut is optional: when the insight endpoint fails, the budgets still show.
        s.firefly.expensesByBudget(period.start, period.end).catch(() => []),
      ]);
      const unique = [...new Map(budgets.map((b) => [b.id, b])).values()];
      return { period, data: buildBudgetsData(unique, primary, expenses, period, today()) };
    },
    [period.start, period.end],
  );

  // While another period loads, the old data stays on screen, dimmed (Android: isUpdating).
  const last = useRef<{ period: Period; data: BudgetsData } | null>(null);
  if (content.data) last.current = content.data;
  const shown = content.data ?? (content.state.status === 'loading' ? last.current : null);
  const updating = !content.data && !!shown && content.state.status === 'loading';

  const setPeriod = (p: Period) => {
    if (samePeriod(p, period)) return;
    setParams(samePeriod(p, thisMonth()) ? {} : { period: periodParam(p) }, { replace: true });
  };

  const data = shown?.data;
  const limitBudget = limitBudgetId && content.data ? content.data.data.budgetsById.get(limitBudgetId) : undefined;

  return (
    <Screen
      title={t('common_budgets')}
      actions={<IconButton icon="EditCalendar" label={t('web_plan_title')} tone="on-surface" onClick={() => navigate(paths.budgetPlan())} />}
      fab={<Fab label={t('budgets_add')} to={paths.newBudget()} />}
    >
      <PeriodSelector value={period} onChange={setPeriod} />
      <UpdatingIndicator visible={updating} />
      {data ? (
        <div className={updating ? 'lpb-dimmed' : undefined} style={{ paddingTop: 8 }}>
          <BudgetsList
            data={data}
            showInactive={showInactive}
            chartExpanded={chartExpanded}
            onToggleInactive={() => setShowInactive((v) => !v)}
            onToggleChart={() => setChartExpanded((v) => !v)}
            selected={selected}
            onOpen={(id) => navigate(paths.budget(id, samePeriod(period, thisMonth()) ? null : period))}
            onAdd={() => navigate(paths.newBudget())}
            // The rows show the old period while another one loads: no editing until it is there.
            onEditLimit={updating ? null : setLimitBudgetId}
          />
        </div>
      ) : content.state.status === 'error' ? (
        <ErrorState error={content.state.error} onRetry={() => content.reload()} />
      ) : (
        <BudgetsSkeleton />
      )}
      {limitBudget ? (
        <BudgetLimitDialog
          budget={limitBudget}
          start={period.start}
          end={period.end}
          onDismiss={() => setLimitBudgetId(null)}
          onSaved={() => {
            setLimitBudgetId(null);
            snackbar.show(t('budgets_limit_changed'));
          }}
        />
      ) : null}
    </Screen>
  );
}

function BudgetsList({
  data,
  showInactive,
  chartExpanded,
  onToggleInactive,
  onToggleChart,
  selected,
  onOpen,
  onAdd,
  onEditLimit,
}: {
  data: BudgetsData;
  showInactive: boolean;
  chartExpanded: boolean;
  onToggleInactive: () => void;
  onToggleChart: () => void;
  selected: string | null;
  onOpen: (id: string) => void;
  onAdd: () => void;
  onEditLimit: ((id: string) => void) | null;
}) {
  if (budgetsDataEmpty(data)) {
    return (
      <EmptyState
        icon="Savings"
        title={t('budgets_empty_title')}
        message={t('budgets_empty_message')}
        action={<Button variant="tonal" icon="Add" onClick={onAdd}>{t('budgets_add')}</Button>}
      />
    );
  }
  return (
    <>
      <BudgetSummaryCard totals={data.totals} />
      {data.slices.length > 0 ? (
        <div className="mt-16">
          <ExpensesByBudgetCard slices={data.slices} currency={data.slicesCurrency} expanded={chartExpanded} onToggle={onToggleChart} />
        </div>
      ) : null}
      {data.limited.length === 0 && data.unlimited.length === 0 ? (
        <p className="body-medium on-surface-variant" style={{ textAlign: 'center', margin: 0, padding: '32px 0 8px' }}>{t('budgets_no_active')}</p>
      ) : null}
      {data.limited.length > 0 ? (
        <section>
          <h2 className="lpb-section-title">{t('budgets_section_limited')}</h2>
          <div className="lpb-group">
            {data.limited.map((row) => (
              <LimitedBudgetRow key={row.id} row={row} selected={row.id === selected} onClick={() => onOpen(row.id)} onEditLimit={onEditLimit ? () => onEditLimit(row.id) : null} />
            ))}
          </div>
        </section>
      ) : null}
      {data.unlimited.length > 0 ? (
        <section>
          <h2 className="lpb-section-title">{t('budgets_section_unlimited')}</h2>
          <div className="lpb-group">
            {data.unlimited.map((row) => (
              <SimpleBudgetRow key={row.id} row={row} selected={row.id === selected} onClick={() => onOpen(row.id)} onSetLimit={onEditLimit ? () => onEditLimit(row.id) : null} />
            ))}
          </div>
        </section>
      ) : null}
      {data.inactive.length > 0 ? (
        <>
          <div className="row" style={{ justifyContent: 'center', paddingTop: 16 }}>
            <Button variant="text" icon={showInactive ? 'VisibilityOff' : 'Visibility'} onClick={onToggleInactive}>
              {showInactive ? t('budgets_hide_inactive') : t('budgets_show_inactive', data.inactive.length)}
            </Button>
          </div>
          {showInactive ? (
            <section>
              <h2 className="lpb-section-title">{t('common_inactive')}</h2>
              <div className="lpb-group">
                {data.inactive.map((row) => (
                  <SimpleBudgetRow key={row.id} row={row} inactive selected={row.id === selected} onClick={() => onOpen(row.id)} onSetLimit={null} />
                ))}
              </div>
            </section>
          ) : null}
        </>
      ) : null}
    </>
  );
}

/** The hero summary: what is left of all limits, budgeted vs spent, the total progress and the daily allowance. */
function BudgetSummaryCard({ totals }: { totals: BudgetTotals }) {
  const money = useMoneyString();
  const currency = totals.currency;
  if (!totals.hasLimits) {
    return (
      <HeroCard>
        <div className="label-large lpb-muted">{t('common_spent')}</div>
        <MoneyText amount={totalsSpentAll(totals)} currency={currency} className="amount-hero" style={{ display: 'block', marginTop: 4 }} />
        <div className="body-medium lpb-muted" style={{ marginTop: 12 }}>{t('budgets_no_limits_note')}</div>
      </HeroCard>
    );
  }
  const overspent = totalsOverspent(totals);
  const remaining = totalsRemaining(totals);
  const fraction = totalsFraction(totals);
  return (
    <HeroCard>
      <div className="label-large lpb-muted">{t(overspent ? 'common_overspent' : 'common_left')}</div>
      {/* Under the "Překročeno" label without a minus sign (as on the dashboard). */}
      <MoneyText amount={overspent ? remaining.abs() : remaining} currency={currency} color={overspent ? 'var(--expense)' : undefined} className="amount-hero" style={{ display: 'block', marginTop: 4 }} />
      <div style={{ marginTop: 20 }}>
        <BudgetProgressBar fraction={fraction} height={12} label={formatPercent(fraction * 100)} />
      </div>
      <div className="row" style={{ marginTop: 16, alignItems: 'flex-start' }}>
        <SummaryFigure label={t('budgets_budgeted')} amount={<MoneyText amount={totals.budgeted} currency={currency} className="amount-medium" />} />
        <SummaryFigure label={t('common_spent')} amount={<MoneyText amount={totals.spent} currency={currency} className="amount-medium" />} end />
      </div>
      {totals.daysLeft !== null ? (
        <div style={{ marginTop: 16 }}>
          <DaysLeftChip daysLeft={totals.daysLeft} perDay={totals.perDayLeft} currency={currency} />
        </div>
      ) : null}
      {totals.spentWithoutLimit.gt(0) ? (
        <div className="body-small lpb-muted" style={{ marginTop: 12 }}>{t('budgets_unlimited_note', money(totals.spentWithoutLimit, currency))}</div>
      ) : null}
    </HeroCard>
  );
}

function SummaryFigure({ label, amount, end }: { label: string; amount: React.ReactNode; end?: boolean }) {
  return (
    <div className="grow stack" style={{ alignItems: end ? 'flex-end' : 'flex-start', minWidth: 0 }}>
      <span className="label-medium lpb-muted">{label}</span>
      <span style={{ marginTop: 2 }}>{amount}</span>
    </div>
  );
}

/** Collapsible card with a small donut of expenses by budget and its legend; click a slice to see its amount. */
function ExpensesByBudgetCard({ slices, currency, expanded, onToggle }: { slices: BudgetSlice[]; currency: Currency; expanded: boolean; onToggle: () => void }) {
  const hidden = useHideAmounts();
  const [selected, setSelected] = useState<number | null>(null);
  const realNames = slices.filter((s) => !s.isOther).map((s) => s.name);
  const otherLabel = otherLabelClashes(t('common_other'), realNames) ? t('charts_other_combined') : t('common_other');
  const colors = assignSliceColors(slices.map((s) => s.name), slices.map((s) => s.isOther), CHART_PALETTE, CHART_OTHER);
  const labels = slices.map((s) => (s.isOther ? otherLabel : s.name));
  const shares = shareFractions(slices.map((s) => Number(s.amount.toString())));
  const total = slices.reduce((acc, s) => acc.plus(s.amount), ZERO);
  const compact = (amount: Big) => (hidden ? formatMaskedMoney(null) : formatMoneyCompact(amount));
  const sel = selected !== null && selected < slices.length ? selected : null;
  return (
    <section className="lpb-chart-card">
      <button type="button" className="lpb-chart-toggle" aria-expanded={expanded} aria-label={`${t('budgets_chart_title')}, ${t(expanded ? 'common_collapse' : 'common_expand')}`} onClick={onToggle}>
        <Icon icon="DonutLarge" size={20} style={{ color: 'var(--primary)' }} />
        <span className="title-medium grow ellipsis">{t('budgets_chart_title')}</span>
        {!expanded ? <MoneyText amount={total} currency={currency} className="body-medium" color="var(--on-surface-variant)" /> : null}
        <Icon icon="ExpandMore" className={`lpb-chevron${expanded ? ' open' : ''}`} />
      </button>
      {expanded ? (
        <div className="row gap-16" style={{ padding: '4px 12px 20px 20px', alignItems: 'center' }}>
          <DonutChart
            slices={slices.map((s, i) => ({ label: labels[i], value: Number(s.amount.toString()), color: colors[i] }))}
            size={136}
            thickness={18}
            selectedIndex={sel}
            onSliceSelected={setSelected}
            center={(i) => (
              <>
                <span className="title-small tnum">{compact(i !== null ? slices[i].amount : total)}</span>
                <span className="label-small on-surface-variant ellipsis" style={{ maxWidth: '100%' }}>{i !== null ? labels[i] : t('common_total')}</span>
              </>
            )}
          />
          <div className="grow" style={{ minWidth: 0 }}>
            <ChartLegend
              items={labels.map((label, i) => ({ label, color: colors[i], share: shares[i] }))}
              selectedIndex={sel}
              onItemClick={(i) => setSelected(sel === i ? null : i)}
            />
          </div>
        </div>
      ) : null}
    </section>
  );
}

/**
 * A budget with a limit: name, what is left, the progress bar, "spent of limit" and the percentage. [onEditLimit]
 * adds an edit button that changes the limit of the shown period.
 */
function LimitedBudgetRow({ row, selected, onClick, onEditLimit }: { row: BudgetRow; selected: boolean; onClick: () => void; onEditLimit: (() => void) | null }) {
  const money = useMoneyString();
  const overspent = rowOverspent(row);
  const fraction = rowFraction(row);
  const remainingRaw = rowRemaining(row);
  // Under the "Překročeno" label the overspent amount is shown without a minus sign (as on the dashboard).
  const remaining = remainingRaw ? (overspent ? remainingRaw.abs() : remainingRaw) : null;
  const percent = formatPercent(fraction * 100);
  return (
    <div className="lpb-row lpb-row-limited" role="button" tabIndex={0} data-row aria-current={selected ? 'true' : undefined} onClick={onClick} onKeyDown={activateOnKey(onClick)}>
      <div className="row gap-12">
        <span className="title-medium grow ellipsis">{row.name}</span>
        <div className="stack" style={{ alignItems: 'flex-end' }}>
          {remaining ? <MoneyText amount={remaining} currency={row.currency} color={overspent ? 'var(--expense)' : undefined} className="amount-list" /> : null}
          <span className="label-small" style={{ color: overspent ? 'var(--expense)' : 'var(--on-surface-variant)' }}>{t(overspent ? 'common_overspent' : 'common_left')}</span>
        </div>
        {onEditLimit ? (
          <IconButton
            icon="Edit"
            label={t('budgets_edit_limit_description', row.name)}
            style={{ marginRight: -8 }}
            onClick={(e) => {
              e.stopPropagation();
              onEditLimit();
            }}
          />
        ) : null}
      </div>
      <div style={{ marginTop: 12 }}>
        <BudgetProgressBar fraction={fraction} height={8} color={budgetProgressColor(fraction)} label={percent} />
      </div>
      <div className="row gap-12" style={{ marginTop: 10 }}>
        <span className="body-medium tnum on-surface-variant grow ellipsis">{t('budgets_spent_of_limit', money(row.spent, row.currency), money(row.limit ?? ZERO, row.currency))}</span>
        <span className="label-large tnum" aria-hidden style={{ color: overspent ? 'var(--expense)' : 'var(--on-surface-variant)' }}>{percent}</span>
      </div>
      <OtherCurrenciesText items={row.otherSpent} style={{ marginTop: 6 }} />
    </div>
  );
}

/**
 * A budget without a limit (or an inactive one): name and the amount spent in the period. [onSetLimit] adds a
 * "Nastavit limit" chip that sets a limit for the shown period.
 */
function SimpleBudgetRow({ row, selected, onClick, onSetLimit, inactive }: { row: BudgetRow; selected: boolean; onClick: () => void; onSetLimit: (() => void) | null; inactive?: boolean }) {
  return (
    <div
      className={`lpb-row lpb-row-simple${onSetLimit ? ' with-chip' : ''}${inactive ? ' inactive' : ''}`}
      role="button"
      tabIndex={0}
      data-row
      aria-current={selected ? 'true' : undefined}
      onClick={onClick}
      onKeyDown={activateOnKey(onClick)}
    >
      <div className="lpb-row-body row gap-12">
        <div className="grow stack" style={{ minWidth: 0 }}>
          <span className="body-large ellipsis">{row.name}</span>
          {inactive ? <span className="label-medium on-surface-variant">{t('common_inactive')}</span> : null}
          <OtherCurrenciesText items={row.otherSpent} />
        </div>
        <MoneyText amount={row.spent} currency={row.currency} className="amount-list" />
        <Icon icon="ChevronRight" style={{ color: 'var(--on-surface-variant)' }} />
      </div>
      {onSetLimit ? (
        <button
          type="button"
          className="lp-chip has-icon assist"
          style={{ marginTop: 4 }}
          aria-label={t('budgets_set_limit_description', row.name)}
          onClick={(e) => {
            e.stopPropagation();
            onSetLimit();
          }}
        >
          <Icon icon="Add" size={18} />
          {t('budgets_set_limit')}
        </button>
      ) : null}
    </div>
  );
}

/** Enter or Space on a row that is a div with role=button (it holds other buttons). */
function activateOnKey(onClick: () => void) {
  return (e: React.KeyboardEvent) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
      e.preventDefault();
      onClick();
    }
  };
}

/** Placeholders shaped like the summary card and a few budget rows. */
function BudgetsSkeleton() {
  return (
    <div className="stack gap-4" style={{ paddingTop: 8 }} aria-busy="true" aria-label={t('common_loading')}>
      <Skeleton height={216} radius={28} />
      <Skeleton height={56} radius={28} style={{ marginTop: 12 }} />
      <div style={{ height: 44 }} />
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} height={108} radius={i === 0 || i === 3 ? 24 : 6} />
      ))}
    </div>
  );
}
