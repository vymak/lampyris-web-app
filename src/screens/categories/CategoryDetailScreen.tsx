/*
 * Detail of one category in a period (Android: ui/categories/CategoryDetailScreen.kt): spent and earned, its group
 * and notes, the last six months as bars and the category's transactions (paged). The top bar edits the category
 * (bottom sheet; on desktop the editor screen in the pane) or deletes it after a confirmation (its transactions stay,
 * only without a category) and goes back (on desktop the pane clears).
 *
 * The period comes from ?period= (e.g. from the cash flow) and changes stay in the URL; default the current month.
 */
import { useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import type { Money, TransactionType } from '@/domain/models';
import { type LoadState, useData, useInView, useLoad, usePagedTransactions } from '@/app/data';
import { paths } from '@/app/paths';
import { FireflyError } from '@/domain/errors';
import { type Period, parsePeriodParam, periodParam, thisMonth } from '@/domain/period';
import { formatMaskedMoney, formatMoney, formatMoneyCompact } from '@/format/money';
import { formatMonthShort } from '@/format/date';
import { Big, toChartNumber } from '@/lib/decimal';
import { t } from '@/i18n/i18n';
import { Icon, type IconName } from '@/ui/Icon';
import { BarChart } from '@/ui/charts/Charts';
import { IconButton } from '@/ui/components/Buttons';
import { Card, SectionHeader, StatCard } from '@/ui/components/Cards';
import { MoneyText, useHideAmounts } from '@/ui/components/Money';
import { PeriodSelector } from '@/ui/components/PeriodSelector';
import { useMasterDetail, usePaneExit } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState, Skeleton, SkeletonList } from '@/ui/components/States';
import { DayGroupedTransactions } from '@/ui/components/TransactionList';
import { errorMessage } from '@/ui/components/errors';
import { CategoryEditorSheet, DeleteCategoryDialog } from './CategoryEditorSheet';
import { OtherCurrenciesText, PagingFooter, UpdatingIndicator } from './CategoryParts';
import {
  type CategoryDetailData, type CategoryHistory, buildCategoryHistory, categoryToDetail, detailToCategory, historyHasIncome, historyMonths, monthRange,
} from './categoryModels';

export default function CategoryDetailScreen() {
  const { categoryId = '' } = useParams();
  const navigate = useNavigate();
  const snackbar = useSnackbar();
  const { management } = useData();
  const [params, setParams] = useSearchParams();
  const period = parsePeriodParam(params.get('period')) ?? thisMonth();
  const setPeriod = (p: Period) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('period', periodParam(p));
        return next;
      },
      { replace: true },
    );

  const [editing, setEditing] = useState(false);
  const split = !!useMasterDetail()?.split;
  const exit = usePaneExit();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loaded = useLoad<CategoryDetailData>(
    async (source) => {
      const [categories, primary] = await Promise.all([source.firefly.categories(period.start, period.end), source.firefly.primaryCurrency()]);
      const category = categories.find((c) => c.id === categoryId);
      if (!category) throw FireflyError.notFound(`category ${categoryId}`);
      return categoryToDetail(category, primary);
    },
    [categoryId, period.start, period.end],
  );
  const last = useRef<CategoryDetailData | undefined>(undefined);
  if (loaded.data) last.current = loaded.data;
  const data = loaded.data ?? (loaded.state.status === 'loading' && last.current?.id === categoryId ? last.current : undefined);
  const updating = loaded.state.status === 'loading' && data !== undefined;

  // The last six months up to the period's last month; reused while that month stays the same.
  const lastMonth = period.end.slice(0, 7);
  const history = useLoad<CategoryHistory>(
    async (source) => {
      const months = historyMonths(period.end);
      const [perMonth, primary] = await Promise.all([
        Promise.all(months.map((m) => {
          const r = monthRange(m);
          return source.firefly.categories(r.start, r.end);
        })),
        source.firefly.primaryCurrency(),
      ]);
      return buildCategoryHistory(categoryId, months, perMonth, primary);
    },
    [categoryId, lastMonth],
  );

  const transactions = usePagedTransactions(
    (source, page) => source.firefly.categoryTransactions(categoryId, page, period.start, period.end),
    [categoryId, period.start, period.end],
  );
  const dimmed = updating || deleting;
  const moreRef = useInView(transactions.loadMore, transactions.status === 'success' && transactions.hasMore && !transactions.loadingMore && !transactions.moreError && !dimmed);

  const remove = async () => {
    if (deleting) return;
    setConfirmDelete(false);
    setDeleting(true);
    try {
      await management.deleteCategory(categoryId);
      exit.deleted(paths.categories());
    } catch (e) {
      setDeleting(false);
      snackbar.show(t('categories_delete_failed', errorMessage(e)));
    }
  };

  const actionsEnabled = data !== undefined && !deleting;
  return (
    <Screen
      title={data?.name ?? t('common_category')}
      onBack={() => {
        // Leaving during a delete would hide its result.
        if (!deleting) navigate(-1);
      }}
      actions={
        <>
          <IconButton
            icon="Edit"
            label={t('common_edit')}
            disabled={!actionsEnabled}
            onClick={() => (split ? navigate(paths.editCategory(categoryId), { state: { fromDetail: true } }) : setEditing(true))}
          />
          <IconButton icon="DeleteOutline" label={t('common_delete')} disabled={!actionsEnabled} onClick={() => setConfirmDelete(true)} />
        </>
      }
    >
      <PeriodSelector value={period} onChange={setPeriod} />
      <UpdatingIndicator visible={dimmed} />
      {data ? (
        <div className="stack" style={{ opacity: dimmed ? 0.5 : 1, transition: 'opacity 0.2s', paddingTop: 8, paddingBottom: 24 }}>
          <div className="grid-2">
            <TotalTile label={t('common_expenses')} money={data.spent} others={data.otherSpent} type="WITHDRAWAL" />
            <TotalTile label={t('common_income')} money={data.earned} others={data.otherEarned} type="DEPOSIT" />
          </div>
          {data.groupTitle !== null || data.notes !== null ? (
            <div style={{ marginTop: 12 }}>
              <CategoryInfoCard data={data} />
            </div>
          ) : null}
          <div style={{ marginTop: 12 }}>
            <HistoryCard state={history.state} />
          </div>
          <div style={{ paddingTop: 24 }}>
            <SectionHeader title={t('common_transactions')} />
          </div>
          {transactions.status === 'error' ? (
            <ErrorState error={transactions.error} onRetry={transactions.reload} />
          ) : transactions.status === 'loading' ? (
            <SkeletonList rows={4} />
          ) : transactions.items.length === 0 && !transactions.hasMore ? (
            <EmptyState icon="ReceiptLong" title={t('common_empty_transactions')} message={t('common_empty_transactions_message')} />
          ) : (
            <>
              <DayGroupedTransactions groups={transactions.items} onOpen={(id) => navigate(paths.transaction(id))} showDayTotals={false} />
              <div ref={moreRef} />
              <PagingFooter loading={transactions.loadingMore} error={transactions.moreError} onRetry={transactions.loadMore} />
            </>
          )}
        </div>
      ) : loaded.state.status === 'error' ? (
        <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />
      ) : (
        <DetailSkeleton />
      )}
      {editing && data ? (
        <CategoryEditorSheet
          category={detailToCategory(data)}
          onSaved={(saved) => {
            setEditing(false);
            snackbar.show(t('categories_updated', saved.name));
          }}
          onDismiss={() => setEditing(false)}
        />
      ) : null}
      {confirmDelete && data ? <DeleteCategoryDialog name={data.name} onConfirm={() => void remove()} onDismiss={() => setConfirmDelete(false)} /> : null}
    </Screen>
  );
}

/** A KPI tile: expenses (red) or income (green) of the category; a zero amount stays neutral. */
function TotalTile({ label, money, others, type }: { label: string; money: Money; others: Money[]; type: TransactionType }) {
  const expense = type === 'WITHDRAWAL';
  return (
    <StatCard
      label={label}
      value={<MoneyText amount={money.amount} currency={money.currency} type={money.amount.eq(0) ? null : type} />}
      icon={expense ? 'TrendingDown' : 'TrendingUp'}
      iconBackground={expense ? 'var(--expense-container)' : 'var(--income-container)'}
      iconColor={expense ? 'var(--on-expense-container)' : 'var(--on-income-container)'}
      supporting={others.length > 0 ? <OtherCurrenciesText items={others} /> : undefined}
    />
  );
}

/** The category's object group and notes (only what is set). */
function CategoryInfoCard({ data }: { data: CategoryDetailData }) {
  return (
    <Card padding="none" xl>
      <div className="stack" style={{ padding: '16px 20px', gap: 14 }}>
        {data.groupTitle !== null ? <InfoLine icon="Workspaces" label={t('categories_detail_group')} value={data.groupTitle} /> : null}
        {data.notes !== null ? <InfoLine icon="Notes" label={t('common_notes')} value={data.notes} /> : null}
      </div>
    </Card>
  );
}

function InfoLine({ icon, label, value }: { icon: IconName; label: string; value: string }) {
  return (
    <div className="row gap-16 align-start">
      <Icon icon={icon} size={20} style={{ color: 'var(--primary)', marginTop: 2 }} />
      <div className="grow stack" style={{ minWidth: 0 }}>
        <span className="label-medium on-surface-variant">{label}</span>
        <span className="body-medium" style={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{value}</span>
      </div>
    </div>
  );
}

/** "Posledních 6 měsíců": monthly expenses (and income, when there was any) of the category as bars. */
function HistoryCard({ state }: { state: LoadState<CategoryHistory> }) {
  const hidden = useHideAmounts();
  const expensesLabel = t('common_expenses');
  const incomeLabel = t('common_income');
  let body;
  if (state.status === 'loading') {
    body = <Skeleton height={200} />;
  } else if (state.status === 'error') {
    body = <p className="body-medium on-surface-variant" style={{ margin: 0, padding: '8px 0' }}>{t('categories_detail_history_error')}</p>;
  } else {
    const data = state.data;
    const income = historyHasIncome(data);
    const groups = data.months.map((m, i) => ({
      label: formatMonthShort(m),
      values: income ? [toChartNumber(data.spent[i]), toChartNumber(data.earned[i])] : [toChartNumber(data.spent[i])],
    }));
    const colors = income ? ['var(--expense)', 'var(--income)'] : ['var(--expense)'];
    const labels = income ? [expensesLabel, incomeLabel] : [expensesLabel];
    body = (
      <>
        <BarChart
          groups={groups}
          seriesColors={colors}
          seriesLabels={labels}
          height={200}
          yLabelFormatter={(v) => (hidden ? '' : formatMoneyCompact(v))}
          tooltipFormatter={(v) => (hidden ? formatMaskedMoney(data.currency) : Number.isFinite(v) ? formatMoney(new Big(v), data.currency) : '–')}
        />
        {income ? (
          <div className="row gap-16 mt-8" style={{ flexWrap: 'wrap' }}>
            {labels.map((label, i) => (
              <span key={label} className="row gap-8 body-medium">
                <span style={{ width: 10, height: 10, borderRadius: 5, background: colors[i] }} />
                {label}
              </span>
            ))}
          </div>
        ) : null}
      </>
    );
  }
  return (
    <Card padding="none" xl>
      <div className="stack" style={{ padding: '20px 20px 16px' }}>
        <span className="title-medium">{t('categories_detail_history_title')}</span>
        <div style={{ marginTop: 16 }}>{body}</div>
      </div>
    </Card>
  );
}

function DetailSkeleton() {
  return (
    <div className="stack gap-12" style={{ paddingTop: 8 }} aria-busy="true" aria-label={t('common_loading')}>
      <div className="grid-2">
        <Skeleton height={112} radius={16} />
        <Skeleton height={112} radius={16} />
      </div>
      <Skeleton height={260} radius={28} />
      <SkeletonList rows={4} />
    </div>
  );
}
