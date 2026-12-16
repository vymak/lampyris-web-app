/*
 * "Statistiky" (Android: ui/insights/InsightsScreen.kt + InsightsViewModel.kt): where the money of a period went and
 * came from, by merchant (expense account), by tag or by income source (revenue account). Merchants and income sources
 * are drawn as a donut (top 6 + Ostatní) with a full ranking below; tapping one opens its account. Tags overlap, so they
 * are ranked with bars only, plus the untagged rest. Only the primary currency is shown; other currencies are named.
 *
 * Only the selected mode for the selected period is loaded (each call makes the server walk every transaction of the
 * range); results are cached per (mode, period) until something is saved, and the old breakdown stays on screen
 * (dimmed) while another one loads.
 *
 * On a desktop (web only) the chart and the ranking stay on the left and the transactions are on the right
 * (InsightTransactions): a click on a slice or a row narrows them. The mode, the period and the selection are in the
 * URL, so coming back from a transaction finds them as they were.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import type { Currency, NamedAmount } from '@/domain/models';
import { isAbort } from '@/domain/errors';
import { type Period, parsePeriodParam, periodParam, thisMonth } from '@/domain/period';
import type { DataSource } from '@/domain/repository';
import { formatMaskedMoney, formatMoneyCompact } from '@/format/money';
import { t, tp } from '@/i18n/i18n';
import { Big, toChartNumber } from '@/lib/decimal';
import { Icon, type IconName } from '@/ui/Icon';
import { CHART_OTHER, CHART_PALETTE, ChartLegend, DonutChart } from '@/ui/charts/Charts';
import { Card, InfoBanner } from '@/ui/components/Cards';
import { SegmentedButtons } from '@/ui/components/Fields';
import { MoneyText, useHideAmounts, useMoneyString } from '@/ui/components/Money';
import { PeriodSelector } from '@/ui/components/PeriodSelector';
import { Screen } from '@/ui/components/Screen';
import { EmptyState, ErrorState, Skeleton, SkeletonList } from '@/ui/components/States';
import { useIsDesktop } from '@/ui/useMediaQuery';
import { OmittedCurrenciesNote, ShareBar, primaryOrNull } from '@/screens/dashboard/DashboardCommon';
import {
  assignSliceColors, breakdownIsEmpty, currencyLabel, displayName, formatShare, insightsBreakdown, opensAccount, otherSliceLabel, shareFractions,
  type InsightRow, type InsightsBreakdown, type InsightsMode,
} from './insightsBreakdown';
import { InsightTransactions } from './InsightTransactions';
import { keyOfSlice, rowKey, selectionOf, sliceOf } from './insightsTransactions';

const MODES: readonly InsightsMode[] = ['MERCHANTS', 'TAGS', 'INCOME'];
/** Breakdowns kept for instant switching (3 modes x a few periods). */
const CACHE_SIZE = 12;
/** Amounts from this size on are shown compactly in the donut hole ("125 tis. Kč"). */
const COMPACT_FROM = new Big(100_000);
const DONUT_SIZE = 200;
const DESKTOP_DONUT_SIZE = 300;

/** The selection beside the chart (desktop); without it the rows open their accounts. */
interface Selecting {
  key: string | null;
  onSelect: (key: string | null) => void;
}

type Content = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'success'; data: InsightsBreakdown; key: string };

async function fetchItems(source: DataSource, mode: InsightsMode, p: Period): Promise<NamedAmount[]> {
  switch (mode) {
    case 'MERCHANTS':
      return source.extras.expensesByCounterparty(p.start, p.end);
    case 'TAGS':
      return source.extras.expensesByTag(p.start, p.end);
    case 'INCOME':
      return source.extras.incomeByRevenue(p.start, p.end);
  }
}

export default function InsightsScreen() {
  const navigate = useNavigate();
  const source = useData();
  const desktop = useIsDesktop();
  const [params, setParams] = useSearchParams();
  const period = parsePeriodParam(params.get('period')) ?? thisMonth();
  const mode = MODES.find((m) => m === params.get('mode')) ?? 'MERCHANTS';
  const selectedKey = params.get('sel');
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
  // The same merchant may be compared across periods; another mode has other rows.
  const setPeriod = (p: Period) => change({ period: periodParam(p) });
  const setMode = (m: InsightsMode) => change({ mode: m, sel: null });
  const select = (next: string | null) => {
    change({ sel: next });
    // The list starts at its top.
    if (window.scrollY > 0) window.scrollTo({ top: 0 });
  };
  const [content, setContent] = useState<Content>({ status: 'loading' });
  const contentRef = useRef(content);
  contentRef.current = content;
  const [updating, setUpdating] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const cache = useRef(new Map<string, InsightsBreakdown>());
  const shownKey = useRef<string | null>(null);
  const seq = useRef(0);
  const [changeCount, setChangeCount] = useState(0);

  // A write anywhere drops the cache and reloads the visible breakdown silently.
  useEffect(
    () =>
      source.changes.subscribe(() => {
        cache.current.clear();
        setChangeCount((n) => n + 1);
      }),
    [source],
  );

  const key = `${mode}:${periodParam(period)}`;
  useEffect(() => {
    const n = ++seq.current;
    const cached = cache.current.get(key);
    if (cached) {
      shownKey.current = key;
      setContent({ status: 'success', data: cached, key });
      setUpdating(false);
      return;
    }
    const silent = changeCount > 0 && shownKey.current === key;
    if (!silent) {
      if (contentRef.current.status === 'success') setUpdating(true);
      else setContent({ status: 'loading' });
    }
    Promise.all([fetchItems(source, mode, period), primaryOrNull(source)]).then(
      ([items, primary]) => {
        if (n !== seq.current) return;
        const breakdown = insightsBreakdown(mode, items, primary);
        cache.current.set(key, breakdown);
        while (cache.current.size > CACHE_SIZE) cache.current.delete(cache.current.keys().next().value!);
        shownKey.current = key;
        setContent({ status: 'success', data: breakdown, key });
        setUpdating(false);
      },
      (error) => {
        if (n !== seq.current || isAbort(error)) return;
        setUpdating(false);
        // A failed silent reload keeps the data of this same period and mode.
        setContent((prev) => (silent && prev.status === 'success' && shownKey.current === key ? prev : { status: 'error', error }));
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, key, retryCount, changeCount]);

  const current = content.status === 'success' && content.key === key ? content.data : null;
  const selection = current ? selectionOf(current, selectedKey) : null;
  const chart = (
    <>
      <div className="ins-controls">
        <PeriodSelector value={period} onChange={setPeriod} />
        <SegmentedButtons<InsightsMode>
          ariaLabel={t('insights_title')}
          value={mode}
          onChange={setMode}
          segments={[
            { value: 'MERCHANTS', label: t('insights_mode_merchants') },
            { value: 'TAGS', label: t('insights_mode_tags') },
            { value: 'INCOME', label: t('insights_mode_income') },
          ]}
        />
      </div>
      {updating ? <div className="lp-linear-progress" style={{ marginTop: 4 }} role="progressbar" aria-label={t('common_loading')} /> : null}
      <div className={`ins-content${updating ? ' dimmed' : ''}`} style={{ paddingBottom: 24 }}>
        {content.status === 'loading' ? (
          <InsightsSkeleton />
        ) : content.status === 'error' ? (
          <ErrorState
            error={content.error}
            onRetry={() => {
              shownKey.current = null;
              setRetryCount((c) => c + 1);
            }}
          />
        ) : (
          <InsightsList
            breakdown={content.data}
            onOpenAccount={(id) => navigate(paths.account(id))}
            selecting={desktop ? { key: selection && selection.kind !== 'all' ? selectedKey : null, onSelect: select } : null}
          />
        )}
      </div>
    </>
  );

  return (
    <Screen title={t('insights_title')} onBack={() => navigate(-1)} wide={desktop}>
      {desktop ? (
        <div className="lp-split">
          <div className="lp-split-main">{chart}</div>
          <div className="lp-split-list">
            {current && selection ? (
              breakdownIsEmpty(current) ? null : <InsightTransactions breakdown={current} selection={selection} period={period} onClear={() => select(null)} />
            ) : content.status === 'error' ? null : (
              <SkeletonList rows={8} />
            )}
          </div>
        </div>
      ) : (
        chart
      )}
    </Screen>
  );
}

function InsightsList({ breakdown, onOpenAccount, selecting }: { breakdown: InsightsBreakdown; onOpenAccount: (id: string) => void; selecting: Selecting | null }) {
  const currency = breakdown.currency;
  if (breakdownIsEmpty(breakdown) || !currency) return <InsightsEmptyState mode={breakdown.mode} />;
  return (
    <div className="stack">
      {breakdown.mode === 'TAGS' ? <TagItems breakdown={breakdown} currency={currency} selecting={selecting} /> : <RankingItems breakdown={breakdown} currency={currency} onOpenAccount={onOpenAccount} selecting={selecting} />}
      {breakdown.omittedCurrencies.length > 0 ? (
        <div style={{ paddingTop: 4 }}>
          <OmittedCurrenciesNote currencyCode={currencyLabel(currency)} textKey="insights_other_currencies" />
        </div>
      ) : null}
    </div>
  );
}

function InsightsEmptyState({ mode }: { mode: InsightsMode }) {
  const [icon, title, message]: [IconName, string, string] =
    mode === 'MERCHANTS'
      ? ['Storefront', 'insights_empty_expenses_title', 'insights_empty_expenses_message']
      : mode === 'TAGS'
        ? ['Sell', 'insights_empty_expenses_title', 'insights_empty_expenses_message']
        : ['Payments', 'insights_empty_income_title', 'insights_empty_income_message'];
  return <EmptyState icon={icon} title={t(title)} message={t(message)} />;
}

const rowSelection = (row: InsightRow, selecting: Selecting | null) => (selecting ? { pressed: selecting.key === rowKey(row) } : {});
const toggle = (row: InsightRow, selecting: Selecting) => () => selecting.onSelect(selecting.key === rowKey(row) ? null : rowKey(row));

/** Merchants or income sources: donut card, then every row with its share; rows of an account open it. */
function RankingItems({ breakdown, currency, onOpenAccount, selecting }: { breakdown: InsightsBreakdown; currency: Currency; onOpenAccount: (id: string) => void; selecting: Selecting | null }) {
  const sliceColors = useMemo(
    () => assignSliceColors(breakdown.slices.map((s) => s.name), breakdown.slices.map((s) => s.isOther), CHART_PALETTE, CHART_OTHER),
    [breakdown],
  );
  const count = breakdown.rows.length;
  const income = breakdown.mode === 'INCOME';
  return (
    <>
      <RankingDonutCard breakdown={breakdown} currency={currency} colors={sliceColors} selecting={selecting} />
      <RowsHeader
        title={t(income ? 'insights_list_income' : 'insights_list_merchants')}
        count={tp(income ? 'insights_sources_count' : 'insights_merchants_count', count)}
      />
      <div className="ins-rows">
        {breakdown.rows.map((row, index) => {
          const color = row.sliceIndex !== null ? (sliceColors[row.sliceIndex] ?? CHART_OTHER) : CHART_OTHER;
          return (
            <InsightRankRow
              key={row.id ?? `n${index}`}
              row={row}
              currency={currency}
              avatar={<RowAvatar row={row} background={color} color="#fff" />}
              barColor={color}
              showShare
              {...rowSelection(row, selecting)}
              onClick={selecting ? toggle(row, selecting) : opensAccount(row, breakdown.mode) ? () => onOpenAccount(row.id!) : undefined}
            />
          );
        })}
      </div>
    </>
  );
}

/** Tags: an overlap note, every tag with a bar relative to the largest one, then the untagged rest. */
function TagItems({ breakdown, currency, selecting }: { breakdown: InsightsBreakdown; currency: Currency; selecting: Selecting | null }) {
  const count = breakdown.rows.length;
  const untagged = breakdown.untagged;
  return (
    <>
      <InfoBanner className="mt-8" text={t('insights_tags_overlap')} />
      <RowsHeader title={t('insights_list_tags')} count={count > 0 ? tp('insights_tags_count', count) : null} />
      {count === 0 ? <p className="body-medium on-surface-variant" style={{ margin: 0, padding: '8px 4px' }}>{t('insights_no_tags_used')}</p> : null}
      {count > 0 ? (
        <div className="ins-rows">
          {breakdown.rows.map((row, index) => (
            <InsightRankRow
              key={row.id ?? `n${index}`}
              row={row}
              currency={currency}
              avatar={<RowAvatar row={row} background="var(--secondary-container)" color="var(--on-secondary-container)" icon="Sell" />}
              barColor="var(--primary)"
              showShare={false}
              {...rowSelection(row, selecting)}
              onClick={selecting ? toggle(row, selecting) : undefined}
            />
          ))}
        </div>
      ) : null}
      {untagged ? (
        <InsightRankRow
          single
          row={untagged}
          currency={currency}
          avatar={<RowAvatar row={untagged} background="var(--surface-container-highest)" color="var(--on-surface-variant)" icon="LabelOff" />}
          barColor={CHART_OTHER}
          showShare={false}
          {...rowSelection(untagged, selecting)}
          onClick={selecting ? toggle(untagged, selecting) : undefined}
        />
      ) : null}
    </>
  );
}

/** Donut of merchants or income sources with the total (or the selected slice) in the hole and a selectable legend. */
function RankingDonutCard({ breakdown, currency, colors, selecting }: { breakdown: InsightsBreakdown; currency: Currency; colors: string[]; selecting: Selecting | null }) {
  const money = useMoneyString();
  const [touched, setTouched] = useState<number | null>(null);
  useEffect(() => setTouched(null), [breakdown]);
  const selected = selecting ? sliceOf(breakdown, selectionOf(breakdown, selecting.key)) : touched;
  const setSelected = (i: number | null) => (selecting ? selecting.onSelect(keyOfSlice(breakdown, i)) : setTouched(i));
  const slices = breakdown.slices;
  const otherLabel = otherSliceLabel(slices.filter((s) => !s.isOther).map((s) => displayName(s.name, s.kind)));
  const labels = slices.map((s) => (s.isOther ? otherLabel : displayName(s.name, s.kind)));
  const values = slices.map((s) => toChartNumber(s.amount));
  const shares = useMemo(() => shareFractions(slices.map((s) => toChartNumber(s.amount))), [slices]);
  const index = selected !== null && selected < slices.length ? selected : null;
  const totalLabel = t(breakdown.mode === 'INCOME' ? 'common_earned' : 'common_spent');
  return (
    <Card xl className="ins-donut-card">
      <DonutChart
        slices={slices.map((_, i) => ({ label: labels[i], value: values[i], color: colors[i] ?? CHART_OTHER }))}
        size={selecting ? DESKTOP_DONUT_SIZE : DONUT_SIZE}
        thickness={selecting ? 38 : 26}
        selectedIndex={index}
        onSliceSelected={setSelected}
        center={() => (
          <DonutCenter
            label={index !== null ? labels[index] : totalLabel}
            amount={index !== null ? slices[index].amount : breakdown.total}
            currency={currency}
            share={index !== null ? shares[index] : null}
          />
        )}
      />
      {/* Beside the transactions the ranking right below is the legend. */}
      {selecting ? null : (
        <div style={{ width: '100%', marginTop: 20 }}>
          <ChartLegend
            items={slices.map((s, i) => ({ label: labels[i], color: colors[i] ?? CHART_OTHER, valueText: money(s.amount, currency), share: shares[i] }))}
            selectedIndex={index}
            onItemClick={(i) => setSelected(index === i ? null : i)}
          />
        </div>
      )}
    </Card>
  );
}

function DonutCenter({ label, amount, currency, share }: { label: string; amount: Big; currency: Currency; share: number | null }) {
  const hidden = useHideAmounts();
  return (
    <div className="stack" style={{ alignItems: 'center', maxWidth: '100%' }}>
      <span className="label-medium on-surface-variant ellipsis" style={{ maxWidth: '100%' }}>{label}</span>
      {amount.abs().gte(COMPACT_FROM) ? (
        <span className="amount-list" style={{ whiteSpace: 'nowrap' }}>{hidden ? formatMaskedMoney(currency) : formatMoneyCompact(amount, currency)}</span>
      ) : (
        <MoneyText amount={amount} currency={currency} className="amount-list" />
      )}
      {share !== null ? <span className="label-medium on-surface-variant tnum">{formatShare(share)}</span> : null}
    </div>
  );
}

/** Title of the ranking and the number of its rows. */
function RowsHeader({ title, count }: { title: string; count: string | null }) {
  return (
    <div className="ins-rows-header">
      <h2>{title}</h2>
      {count ? <span className="label-medium on-surface-variant tnum">{count}</span> : null}
    </div>
  );
}

/**
 * A ranked row: avatar, name, amount and a bar (the share of the total for merchants and income, relative to the
 * largest tag for tags) with the share in percent when [showShare]. Clickable only with [onClick].
 */
function InsightRankRow({ row, currency, avatar, barColor, showShare, onClick, single, pressed }: {
  row: InsightRow;
  currency: Currency;
  avatar: ReactNode;
  barColor: string;
  showShare: boolean;
  onClick?: () => void;
  single?: boolean;
  /** Selects the transactions beside the chart instead of opening the account. */
  pressed?: boolean;
}) {
  const name = displayName(row.name, row.kind);
  const inner = (
    <>
      {avatar}
      <span className="grow stack" style={{ minWidth: 0 }}>
        <span className="row gap-12">
          <span className="grow body-large ellipsis">{name}</span>
          <MoneyText amount={row.amount} currency={currency} className="amount-list" />
        </span>
        <span className="row gap-12" style={{ marginTop: 8 }}>
          <span className="grow">
            <ShareBar share={row.share} color={barColor} />
          </span>
          {showShare ? <span className="label-medium on-surface-variant tnum" style={{ minWidth: 40, textAlign: 'right' }}>{formatShare(row.share)}</span> : null}
        </span>
      </span>
    </>
  );
  const className = `ins-row${single ? ' single' : ''}`;
  return onClick ? (
    <button type="button" className={className} onClick={onClick} aria-pressed={pressed} title={pressed === undefined ? t('insights_open_account') : undefined}>
      {inner}
    </button>
  ) : (
    <div className={className}>{inner}</div>
  );
}

/** Leading avatar of a row (decorative): [icon] when given, a wallet for the cash account, else the first letter. */
function RowAvatar({ row, background, color, icon }: { row: InsightRow; background: string; color: string; icon?: IconName }) {
  const shown: IconName | null = icon ?? (row.kind === 'CASH' ? 'Payments' : null);
  const initial = row.name.trim().charAt(0).toLocaleUpperCase() || '?';
  return (
    <span className="ins-avatar" style={{ background, color }} aria-hidden>
      {shown ? <Icon icon={shown} size={20} /> : initial}
    </span>
  );
}

function InsightsSkeleton() {
  return (
    <div className="stack" style={{ gap: 3, paddingTop: 16 }} aria-busy="true" aria-label={t('common_loading')}>
      <Skeleton height={360} radius={28} />
      <div style={{ height: 56 }} />
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} height={76} radius={i === 0 ? 24 : 6} />
      ))}
    </div>
  );
}
