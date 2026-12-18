/*
 * All transactions (Android: ui/transactions/TransactionsScreen.kt + TransactionsViewModel.kt): search (Firefly III
 * search syntax, debounced), type filter chips, an optional period, day sections with the day's net sum and infinite
 * scrolling. The FAB opens the editor; the overflow menu has "Exportovat (CSV, PDF)".
 *
 * The filters live in the URL (?q=, ?type=, ?period=), so going back from a detail restores them. On desktop the
 * list stays beside the open detail (MasterDetail), which keeps the filters while the URL is the detail's, and is a
 * table with sorting, inline edits and bulk actions (TransactionTable, web only); narrower it is the Android list.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Screen } from '@/ui/components/Screen';
import { useMasterSearchParams, useSelectedDetail } from '@/ui/components/MasterDetail';
import { Button, Fab, IconButton } from '@/ui/components/Buttons';
import { Chip } from '@/ui/components/Fields';
import { OverflowMenu } from '@/ui/components/Dialogs';
import { PeriodSelector } from '@/ui/components/PeriodSelector';
import { EmptyState, ErrorState, LoadingState } from '@/ui/components/States';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { TransactionListItem } from '@/ui/components/TransactionList';
import { errorMessage } from '@/ui/components/errors';
import { transactionListTypeLabel } from '@/ui/components/labels';
import { Icon } from '@/ui/Icon';
import { usePagedTransactions, useInView } from '@/app/data';
import { paths } from '@/app/paths';
import type { TransactionListType } from '@/domain/models';
import { type Period, parsePeriodParam, periodParam, thisMonth } from '@/domain/period';
import { formatDayHeader } from '@/format/date';
import { today } from '@/lib/dates';
import { t } from '@/i18n/i18n';
import { useIsDesktop } from '@/ui/useMediaQuery';
import { focusFirstRow, rowArrowKeys } from '@/ui/listKeys';
import { LIST_TYPES, buildSearchQuery, groupByDay, parseListType, type TransactionDay } from './transactionsList';
import { MAX_SORT_PAGES, TransactionTable } from './TransactionTable';

const SEARCH_DEBOUNCE_MS = 400;

export default function TransactionsScreen() {
  const navigate = useNavigate();
  const desktop = useIsDesktop();
  const [params, setParams] = useMasterSearchParams();
  const selected = useSelectedDetail();
  const query = (params.get('q') ?? '').trim();
  const type = parseListType(params.get('type'));
  const period = parsePeriodParam(params.get('period'));
  const periodKey = period ? periodParam(period) : '';

  // The search text lives here, so the field updates synchronously while typing; the URL gets it after a pause.
  const [queryText, setQueryText] = useState(() => params.get('q') ?? '');

  const updateParams = useCallback(
    (changes: Record<string, string | null>) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(changes)) {
            if (value) next.set(key, value);
            else next.delete(key);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  useEffect(() => {
    const trimmed = queryText.trim();
    if (trimmed === query) return;
    const timer = window.setTimeout(() => updateParams({ q: trimmed || null }), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [queryText, query, updateParams]);

  // The URL's query changed from outside (the command palette's "Show all results"): the field follows it.
  const urlQuery = useRef(query);
  useEffect(() => {
    if (urlQuery.current === query) return;
    urlQuery.current = query;
    setQueryText((text) => (text.trim() === query ? text : query));
  }, [query]);
  const rowsRef = useRef<HTMLDivElement>(null);

  const searchNow = () => updateParams({ q: queryText.trim() || null });
  const clearQuery = () => {
    setQueryText('');
    updateParams({ q: null });
  };
  const changeType = (next: TransactionListType) => updateParams({ type: next === 'all' ? null : next });
  const changePeriod = (next: Period | null) => updateParams({ period: next ? periodParam(next) : null });
  const clearFilters = () => updateParams({ type: null, period: null });

  const paged = usePagedTransactions(
    (source, page) =>
      query
        ? source.firefly.searchTransactions(buildSearchQuery(query, type, period), page)
        : source.firefly.transactions(page, type, period?.start ?? null, period?.end ?? null),
    [query, type, periodKey],
  );
  const days = useMemo(() => groupByDay(paged.items), [paged.items]);

  // New filters: back to the top (not on the first render, so going back keeps the browser's scroll position).
  const firstFilters = useRef(true);
  useEffect(() => {
    if (firstFilters.current) {
      firstFilters.current = false;
      return;
    }
    window.scrollTo(0, 0);
  }, [query, type, periodKey]);

  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Search and filters stay below the top bar; the day headers stick below them.
  const filtersRef = useRef<HTMLDivElement>(null);
  const [filtersHeight, setFiltersHeight] = useState(0);
  useLayoutEffect(() => {
    const el = filtersRef.current;
    if (!el) return;
    const update = () => setFiltersHeight(el.getBoundingClientRect().height);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const canLoadMore = paged.status === 'success' && paged.hasMore && !paged.loadingMore && !paged.moreError;
  const sentinel = useInView(paged.loadMore, canLoadMore);

  const mode = days.length > 0 ? 'content' : paged.status === 'loading' ? 'loading' : paged.status === 'error' ? 'error' : 'empty';
  const fabExtended = !scrolled;
  const periodSize = desktop ? 48 : 56;

  const periodButton = (
    <button
      type="button"
      className="lp-icon-btn"
      aria-pressed={period != null}
      aria-label={t('tx_period_filter')}
      title={t('tx_period_filter')}
      onClick={() => changePeriod(period ? null : thisMonth(today()))}
      style={{
        width: periodSize,
        height: periodSize,
        flex: `0 0 ${periodSize}px`,
        background: period ? 'var(--secondary-container)' : 'var(--surface-container-high)',
        color: period ? 'var(--on-secondary-container)' : 'var(--on-surface-variant)',
      }}
    >
      <Icon icon="CalendarMonth" />
    </button>
  );
  const chips = (
    <div className="lp-chips scroll" role="group" aria-label={t('common_transactions')} style={{ paddingTop: 8 }}>
      {LIST_TYPES.map((value) => (
        <Chip key={value} label={transactionListTypeLabel(value)} selected={value === type} onClick={() => changeType(value)} />
      ))}
    </div>
  );

  return (
    <Screen
      title={t('common_transactions')}
      wide={desktop}
      actions={<OverflowMenu items={[{ label: t('export_menu_action'), icon: 'FileDownload', onClick: () => navigate(paths.export()) }]} />}
      fab={<Fab amber label={fabExtended ? t('common_add') : t('tx_add')} to={paths.newTransaction()} extended={fabExtended} desktopHidden />}
    >
      <div
        ref={filtersRef}
        style={{
          position: 'sticky',
          top: 'var(--bar-height)',
          zIndex: 6,
          margin: '0 -16px',
          padding: '0 16px 4px',
          background: scrolled ? 'var(--surface-container)' : 'var(--surface)',
          transition: 'background-color 0.2s',
        }}
      >
        {desktop ? (
          // Desktop: the filters in one row above the table's header.
          <div className="tx-filters-desktop">
            <SearchBox value={queryText} onChange={setQueryText} onSearch={searchNow} onClear={clearQuery} onArrowDown={() => focusFirstRow(rowsRef.current)} />
            {periodButton}
            {chips}
          </div>
        ) : (
          <>
            <div className="row gap-8">
              <SearchBox value={queryText} onChange={setQueryText} onSearch={searchNow} onClear={clearQuery} onArrowDown={() => focusFirstRow(rowsRef.current)} />
              {periodButton}
            </div>
            {chips}
          </>
        )}
        {period ? (
          <div style={{ paddingTop: 4, maxWidth: desktop ? 460 : undefined }}>
            <PeriodSelector value={period} onChange={changePeriod} />
          </div>
        ) : null}
      </div>

      {/* ↑/↓ move between the rows (web only); Enter opens one. */}
      <div ref={rowsRef} className="tx-rows" onKeyDown={(e) => rowArrowKeys(e)}>
        {mode === 'loading' ? <LoadingState skeleton rows={10} /> : null}
        {mode === 'error' ? <ErrorState error={paged.error} onRetry={paged.reload} /> : null}
        {mode === 'empty' && !desktop ? (
          <TransactionsEmptyState
            isSearch={query !== ''}
            hasFilters={type !== 'all' || period != null}
            onClearQuery={clearQuery}
            onClearFilters={clearFilters}
            onAdd={() => navigate(paths.newTransaction())}
          />
        ) : null}
        {(mode === 'content' || mode === 'empty') && desktop ? (
          // The table stays mounted when a bulk delete empties it, so its result dialog stays open.
          <>
            <TransactionTable
              items={paged.items}
              hasMore={paged.hasMore}
              allPages={{
                page: paged.page,
                totalPages: paged.totalPages,
                loading: paged.loadingAll,
                failed: !!paged.moreError,
                load: () => paged.loadAll(MAX_SORT_PAGES),
                stop: paged.stopLoadingAll,
              }}
              filterKey={`${query}|${type}|${periodKey}`}
              current={selected}
              stickyTop={`calc(var(--bar-height) + ${filtersHeight}px)`}
              empty={
                <TransactionsEmptyState
                  isSearch={query !== ''}
                  hasFilters={type !== 'all' || period != null}
                  onClearQuery={clearQuery}
                  onClearFilters={clearFilters}
                  onAdd={() => navigate(paths.newTransaction())}
                />
              }
            />
            {mode === 'content' ? (
              <>
                <div ref={sentinel} />
                <ListFooter loadingMore={paged.loadingMore} moreError={paged.moreError} endReached={!paged.hasMore} onRetry={paged.loadMore} />
              </>
            ) : null}
          </>
        ) : null}
        {mode === 'content' && !desktop ? (
          <>
            {days.map((day) => (
              <section key={day.date}>
                <DayHeaderRow day={day} top={`calc(var(--bar-height) + ${filtersHeight}px)`} />
                <div className="lp-list">
                  {day.groups.map((group) => (
                    <TransactionListItem key={group.id} group={group} selected={group.id === selected} onClick={() => navigate(paths.transaction(group.id))} />
                  ))}
                </div>
              </section>
            ))}
            <div ref={sentinel} />
            <ListFooter loadingMore={paged.loadingMore} moreError={paged.moreError} endReached={!paged.hasMore} onRetry={paged.loadMore} />
          </>
        ) : null}
      </div>
    </Screen>
  );
}

function SearchBox({
  value,
  onChange,
  onSearch,
  onClear,
  onArrowDown,
}: {
  value: string;
  onChange: (v: string) => void;
  onSearch: () => void;
  onClear: () => void;
  /** ↓ in the field: to the first row (web only). */
  onArrowDown: () => boolean;
}) {
  const placeholder = t('tx_search_placeholder');
  return (
    <div className="lp-search" role="search">
      <Icon icon="Search" />
      <input
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        enterKeyHint="search"
        // "/" focuses it (keyboard shortcuts, src/screens/palette).
        data-list-search=""
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            onSearch();
            e.currentTarget.blur();
          } else if (e.key === 'ArrowDown' && !e.altKey && onArrowDown()) {
            e.preventDefault();
          }
        }}
      />
      {value ? <IconButton icon="Close" label={t('tx_clear_search')} onClick={onClear} /> : null}
    </div>
  );
}

/** "Dnes … -1 895,90 Kč": the day and its net sum, one amount per currency. */
function DayHeaderRow({ day, top }: { day: TransactionDay; top: string }) {
  const money = useMoneyString();
  const description = t('tx_day_net', day.net.map((m) => money(m.amount, m.currency, true)).join(', '));
  return (
    <div className="lp-day-header" style={{ top }}>
      <h2 className="lp-day-header-title" style={{ margin: 0 }}>
        {formatDayHeader(day.date, today())}
      </h2>
      {day.net.length > 0 ? (
        <span className="lp-day-header-total">
          <span className="sr-only">{description}</span>
          <span aria-hidden className="row" style={{ gap: 8 }}>
            {day.net.map((m) => (
              <MoneyText key={m.currency.code} amount={m.amount} currency={m.currency} colorBySign showPlusSign className="amount-small" />
            ))}
          </span>
        </span>
      ) : null}
    </div>
  );
}

function ListFooter({ loadingMore, moreError, endReached, onRetry }: { loadingMore: boolean; moreError: unknown; endReached: boolean; onRetry: () => void }) {
  if (loadingMore) {
    return (
      <div className="row" style={{ justifyContent: 'center', padding: '20px 0' }} aria-busy="true">
        <span className="lp-spinner" style={{ width: 28, height: 28, borderWidth: 3 }} />
        <span className="sr-only">{t('common_loading')}</span>
      </div>
    );
  }
  if (moreError) {
    return (
      <div
        className="row gap-12"
        role="alert"
        style={{ margin: '8px 0', padding: '12px 8px 12px 16px', borderRadius: 'var(--shape-lg)', background: 'var(--error-container)', color: 'var(--on-error-container)' }}
      >
        <Icon icon="ErrorOutline" />
        <div className="grow stack" style={{ minWidth: 0 }}>
          <span className="title-small">{t('tx_load_more_error')}</span>
          <span className="body-small clamp-2">{errorMessage(moreError)}</span>
        </div>
        <Button variant="text" onClick={onRetry} style={{ color: 'inherit' }}>
          {t('common_retry')}
        </Button>
      </div>
    );
  }
  if (endReached) {
    return (
      <p className="label-medium on-surface-variant" style={{ textAlign: 'center', margin: 0, padding: '16px 0' }}>
        {t('tx_end_of_list')}
      </p>
    );
  }
  return null;
}

function TransactionsEmptyState({
  isSearch,
  hasFilters,
  onClearQuery,
  onClearFilters,
  onAdd,
}: {
  isSearch: boolean;
  hasFilters: boolean;
  onClearQuery: () => void;
  onClearFilters: () => void;
  onAdd: () => void;
}) {
  if (isSearch) {
    return (
      <EmptyState
        icon="SearchOff"
        title={t('common_empty_search')}
        message={t('common_empty_search_message')}
        action={<Button variant="tonal" onClick={onClearQuery}>{t('tx_clear_search')}</Button>}
      />
    );
  }
  if (hasFilters) {
    return (
      <EmptyState
        icon="FilterAltOff"
        title={t('common_empty_transactions')}
        message={t('tx_empty_filtered_message')}
        action={<Button variant="tonal" onClick={onClearFilters}>{t('tx_clear_filters')}</Button>}
      />
    );
  }
  return (
    <EmptyState
      icon="ReceiptLong"
      title={t('tx_empty_title')}
      message={t('tx_empty_message')}
      action={<Button variant="tonal" icon="Add" onClick={onAdd}>{t('tx_add')}</Button>}
    />
  );
}
