/*
 * The right pane of the statistics on a desktop (web only): what is selected in the chart with its amount and share,
 * and its transactions. "Zobrazit vše" drops the selection; a merchant, source or tag opens its own page.
 */
import { useNavigate } from 'react-router';
import { useInView, usePagedTransactions } from '@/app/data';
import { paths } from '@/app/paths';
import { type Period, periodLabel, periodParam } from '@/domain/period';
import { t } from '@/i18n/i18n';
import { Button } from '@/ui/components/Buttons';
import { MoneyText } from '@/ui/components/Money';
import { EmptyState, ErrorState, SkeletonList } from '@/ui/components/States';
import { DayGroupedTransactions } from '@/ui/components/TransactionList';
import { PagingFooter } from '@/screens/categories/CategoryParts';
import { displayName, formatShare, opensAccount, otherSliceLabel, shareFractions, type InsightsBreakdown } from './insightsBreakdown';
import { loadInsightTransactions, sliceOf, type InsightSelection } from './insightsTransactions';
import { toChartNumber } from '@/lib/decimal';

export function InsightTransactions({ breakdown, selection, period, onClear }: { breakdown: InsightsBreakdown; selection: InsightSelection; period: Period; onClear: () => void }) {
  const navigate = useNavigate();
  const { mode, currency } = breakdown;
  const selectionKey = selection.kind === 'row' ? selection.key : selection.kind;
  const list = usePagedTransactions((s, page) => loadInsightTransactions(s, page, mode, selection, period), [mode, selectionKey, periodParam(period)]);
  const moreRef = useInView(list.loadMore, list.status === 'success' && list.hasMore && !list.loadingMore && !list.moreError);

  const row = selection.kind === 'row' ? selection.row : null;
  const slice = sliceOf(breakdown, selection);
  const title =
    selection.kind === 'all'
      ? t(mode === 'INCOME' ? 'web_insights_all_income' : 'web_insights_all_expenses')
      : row
        ? displayName(row.name, row.kind)
        : otherSliceLabel(breakdown.slices.filter((s) => !s.isOther).map((s) => displayName(s.name, s.kind)));
  // Tags overlap: their sum would count a transaction more than once.
  const amount = selection.kind === 'all' ? (mode === 'TAGS' ? null : breakdown.total) : row ? row.amount : selection.kind === 'other' ? selection.amount : null;
  const share =
    mode === 'TAGS' || selection.kind === 'all' ? null : row ? row.share : slice !== null ? shareFractions(breakdown.slices.map((s) => toChartNumber(s.amount)))[slice] : null;
  const open = row && mode === 'TAGS' && row.id !== null ? () => navigate(paths.tag(row.id!)) : row && opensAccount(row, mode) ? () => navigate(paths.account(row.id!)) : null;

  return (
    <section aria-label={t('web_insights_transactions')}>
      <header className="ins-tx-head">
        <div className="grow stack" style={{ minWidth: 0 }}>
          <h2 className="title-large ellipsis" style={{ margin: 0 }} title={title}>{title}</h2>
          <span className="body-small on-surface-variant">{[periodLabel(period), share !== null ? t('web_insights_share', formatShare(share)) : null].filter(Boolean).join(' · ')}</span>
        </div>
        {amount && currency ? <MoneyText amount={amount} currency={currency} className="title-large" /> : null}
      </header>
      {selection.kind !== 'all' ? (
        <div className="row gap-8" style={{ flexWrap: 'wrap', paddingBottom: 4 }}>
          <Button variant="tonal" icon="Close" onClick={onClear}>{t('web_insights_show_all')}</Button>
          {open ? <Button variant="text" icon="OpenInNew" onClick={open}>{t(mode === 'TAGS' ? 'web_insights_open_tag' : 'insights_open_account')}</Button> : null}
        </div>
      ) : null}
      {list.status === 'loading' ? (
        <SkeletonList rows={8} />
      ) : list.status === 'error' ? (
        <ErrorState error={list.error} onRetry={list.reload} />
      ) : list.items.length === 0 && !list.hasMore ? (
        <EmptyState icon="ReceiptLong" title={t('common_empty_transactions')} message="" />
      ) : (
        <>
          <DayGroupedTransactions groups={list.items} onOpen={(id) => navigate(paths.transaction(id))} />
          <div ref={moreRef} />
          {/* Pages without a match: the list is still looking. */}
          <PagingFooter loading={list.loadingMore || (list.items.length === 0 && !list.moreError)} error={list.moreError} onRetry={list.loadMore} />
        </>
      )}
    </section>
  );
}
