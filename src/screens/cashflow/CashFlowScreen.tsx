/*
 * "Peněžní tok" (Android: ui/cashflow/CashFlowScreen.kt + CashFlowViewModel.kt): the river of one period. Income
 * (merged from its sources) flows down and splits into what was saved, spent (expandable by budget or by category),
 * is still planned (subscriptions) and is left in budgets; a deficit flows in when the outflows are larger. Clicking a
 * stream shows its detail; budgets, categories and income sources open their own screens (budgets and categories in
 * the same period). Only the primary currency is shown.
 *
 * Rivers are cached per period (the last 6), so switching back is instant; while another period loads, the old river
 * stays on screen dimmed. A write anywhere drops the cache and reloads the visible river silently.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import type { DataSource } from '@/domain/repository';
import { type Period, parsePeriodParam, periodParam, thisMonth } from '@/domain/period';
import { type LocalDate, today as todayDate } from '@/lib/dates';
import type { Big } from '@/lib/decimal';
import type { Currency } from '@/domain/models';
import { formatDateShort } from '@/format/date';
import { t, tp } from '@/i18n/i18n';
import { Screen } from '@/ui/components/Screen';
import { useIsDesktop } from '@/ui/useMediaQuery';
import { PeriodSelector } from '@/ui/components/PeriodSelector';
import { Card, InfoBanner } from '@/ui/components/Cards';
import { Button } from '@/ui/components/Buttons';
import { EmptyState, ErrorState, Skeleton } from '@/ui/components/States';
import { MoneyText, useHideAmounts, useMoneyString } from '@/ui/components/Money';
import { Icon } from '@/ui/Icon';
import { RiverFlowChart } from './RiverFlowChart';
import { formatShare, riverLooks, riverStreams, riverValueText, shareOf, type RiverLooks } from './cashFlowLooks';
import {
  type CashFlowBreakdown, type CashFlowData, type CashFlowStream, type PlannedPayment, breakdownChildren, buildCashFlowRiver,
  cashFlowPhase, cashFlowTotal, currencyLabel, emptyCashFlow, expandedKeyOf, isCashFlowEmpty, streamsByKey,
} from './cashFlowModels';

/** Rivers kept for instant switching between periods. */
const CACHE_SIZE = 6;

const BREAKDOWNS: { value: CashFlowBreakdown; param: string }[] = [
  { value: 'SUMMARY', param: 'summary' },
  { value: 'BUDGETS', param: 'budgets' },
  { value: 'CATEGORIES', param: 'categories' },
];

/** A failure of an optional part becomes null (the river is marked incomplete). */
const optional = <T,>(promise: Promise<T>): Promise<T | null> => promise.then((v) => v, () => null);

/**
 * Loads the river of period: the income/expense totals (required) and, in parallel, the income sources, both
 * spending breakdowns, the budgets and, for the current period, the subscriptions (each optional). A future period
 * loads nothing.
 */
async function fetchCashFlow(source: DataSource, period: Period, today: LocalDate): Promise<CashFlowData> {
  const phase = cashFlowPhase(period, today);
  if (phase === 'FUTURE') return emptyCashFlow(period, phase, await optional(source.firefly.primaryCurrency()));
  const { start, end } = period;
  const [primary, history, income, byBudget, byCategory, budgets, subscriptions] = await Promise.all([
    optional(source.firefly.primaryCurrency()),
    source.firefly.incomeExpenseHistory(start, end, '1Y'),
    optional(source.extras.incomeByRevenue(start, end)),
    optional(source.firefly.expensesByBudget(start, end)),
    optional(source.firefly.expensesByCategory(start, end)),
    optional(source.firefly.budgets(start, end)),
    phase === 'CURRENT' ? optional(source.firefly.subscriptions(start, end)) : Promise.resolve(null),
  ]);
  return buildCashFlowRiver(
    { period, primary, history, incomeBySource: income, expensesByBudget: byBudget, expensesByCategory: byCategory, budgets, subscriptions },
    today,
  );
}

interface CashFlowState {
  status: 'loading' | 'success' | 'error';
  data: CashFlowData | null;
  error: unknown;
  /** Another period is loading while the old river is shown. */
  updating: boolean;
}

function useCashFlow(period: Period) {
  const source = useData();
  const cache = useRef(new Map<string, CashFlowData>());
  const seq = useRef(0);
  const [state, setState] = useState<CashFlowState>({ status: 'loading', data: null, error: null, updating: false });
  const key = periodParam(period);
  const periodRef = useRef(period);
  periodRef.current = period;

  const load = useCallback(
    (mode: 'initial' | 'update' | 'silent') => {
      const n = ++seq.current;
      const p = periodRef.current;
      const k = periodParam(p);
      if (mode === 'initial') setState({ status: 'loading', data: null, error: null, updating: false });
      else if (mode === 'update') setState((s) => (s.status === 'success' ? { ...s, updating: true } : { status: 'loading', data: null, error: null, updating: false }));
      fetchCashFlow(source, p, todayDate()).then(
        (data) => {
          if (n !== seq.current) return;
          cache.current.delete(k);
          cache.current.set(k, data);
          while (cache.current.size > CACHE_SIZE) cache.current.delete(cache.current.keys().next().value!);
          setState({ status: 'success', data, error: null, updating: false });
        },
        (error) => {
          if (n !== seq.current) return;
          // A failed silent reload keeps the river of this period on screen.
          setState((s) =>
            mode === 'silent' && s.status === 'success' && s.data && periodParam(s.data.period) === k
              ? { ...s, updating: false }
              : { status: 'error', data: null, error, updating: false },
          );
        },
      );
    },
    [source],
  );

  useEffect(() => {
    const cached = cache.current.get(key);
    if (cached) {
      seq.current++;
      // Most recently used last.
      cache.current.delete(key);
      cache.current.set(key, cached);
      setState({ status: 'success', data: cached, error: null, updating: false });
    } else {
      load('update');
    }
  }, [key, load]);

  useEffect(
    () =>
      source.changes.subscribe(() => {
        cache.current.clear();
        load('silent');
      }),
    [source, load],
  );

  return { ...state, retry: () => load('initial') };
}

export default function CashFlowScreen() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const period = useMemo(() => parsePeriodParam(params.get('period')) ?? thisMonth(), [params]);
  const breakdown = BREAKDOWNS.find((b) => b.param === params.get('breakdown'))?.value ?? 'BUDGETS';
  const state = useCashFlow(period);
  const desktop = useIsDesktop();

  const setParam = (name: string, value: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set(name, value);
        return next;
      },
      { replace: true },
    );

  const periodSelector = <PeriodSelector value={period} onChange={(p) => setParam('period', periodParam(p))} />;
  return (
    <Screen title={t('common_cash_flow')} onBack={() => navigate(-1)} wide={desktop}>
      {desktop && state.status === 'success' ? null : periodSelector}
      <div style={{ height: 4, marginTop: desktop ? 0 : 4 }}>{state.updating ? <div className="lp-linear-progress" aria-hidden /> : null}</div>
      {state.status === 'loading' ? <CashFlowSkeleton /> : null}
      {state.status === 'error' ? <ErrorState error={state.error} onRetry={state.retry} /> : null}
      {state.status === 'success' && state.data ? (
        <CashFlowList
          data={state.data}
          breakdown={breakdown}
          dimmed={state.updating}
          desktop={desktop}
          periodSelector={periodSelector}
          onBreakdownChange={(b) => setParam('breakdown', BREAKDOWNS.find((x) => x.value === b)!.param)}
        />
      ) : null}
    </Screen>
  );
}

/** What clicking a stream (or a row) opens, or null. */
function useOpenTarget(data: CashFlowData) {
  const navigate = useNavigate();
  return (stream: CashFlowStream): (() => void) | null => {
    const id = stream.targetId;
    switch (stream.kind) {
      case 'BUDGET': return id ? () => navigate(paths.budget(id, data.period)) : null;
      case 'CATEGORY': return id ? () => navigate(paths.category(id, data.period)) : null;
      case 'SOURCE': return id ? () => navigate(paths.account(id)) : null;
      case 'PLANNED': return () => navigate(paths.subscriptions());
      case 'LEFT': return () => navigate(paths.budgets());
      default: return null;
    }
  };
}

function CashFlowList({ data, breakdown, dimmed, desktop, periodSelector, onBreakdownChange }: { desktop: boolean; periodSelector: ReactNode; data: CashFlowData; breakdown: CashFlowBreakdown; dimmed: boolean; onBreakdownChange: (b: CashFlowBreakdown) => void }) {
  const looks = useMemo(() => riverLooks(data), [data]);
  const streams = useMemo(() => streamsByKey(data, breakdown), [data, breakdown]);
  const [selected, setSelected] = useState<string | null>(null);
  const chartRef = useRef<HTMLDivElement>(null);
  const periodKey = periodParam(data.period);
  // A new period starts without a selection; a selection that is no longer shown (other breakdown) is dropped.
  useEffect(() => setSelected(null), [periodKey]);
  useEffect(() => {
    if (selected !== null && !streams.has(selected)) setSelected(null);
  }, [streams, selected]);
  const openTarget = useOpenTarget(data);
  const navigate = useNavigate();
  // A row without its own screen selects the stream; its detail shows under the chart, so bring the chart into view.
  const selectFromList = (key: string) => {
    setSelected(key);
    chartRef.current?.scrollIntoView({ behavior: 'smooth', block: desktop ? 'nearest' : 'center' });
  };

  const style: CSSProperties = { opacity: dimmed ? 0.5 : 1, transition: 'opacity 0.2s', paddingTop: 8 };
  if (data.phase === 'FUTURE' || isCashFlowEmpty(data)) {
    const future = data.phase === 'FUTURE';
    return (
      <div style={style}>
        {desktop ? periodSelector : null}
        <EmptyState
          icon="Waves"
          title={t(future ? 'cashflow_future_title' : 'cashflow_empty_title')}
          message={t(future ? 'cashflow_future_message' : 'cashflow_empty_message')}
        />
      </div>
    );
  }
  const sectionProps = { data, looks, openTarget, onSelect: selectFromList };
  const chart = (
    <>
      <CashFlowHero data={data} />
      <BreakdownSelector data={data} breakdown={breakdown} onChange={onBreakdownChange} />
      <div ref={chartRef}>
        <RiverCard
          data={data}
          looks={looks}
          breakdown={breakdown}
          selected={selected}
          onSelected={setSelected}
          stream={selected !== null ? (streams.get(selected) ?? null) : null}
          openTarget={openTarget}
        />
      </div>
      <Notes data={data} />
    </>
  );
  const lists = (
    <>
      <Section title={t('cashflow_section_sources')} streams={data.sources} {...sectionProps} />
      <Section title={t('cashflow_section_outflows')} streams={data.outflows} {...sectionProps} />
      {breakdown === 'BUDGETS' && data.byBudget ? <Section title={t('cashflow_section_by_budget')} streams={data.byBudget} {...sectionProps} /> : null}
      {breakdown === 'CATEGORIES' && data.byCategory ? <Section title={t('cashflow_section_by_category')} streams={data.byCategory} {...sectionProps} /> : null}
      {data.plannedPayments.length > 0 ? (
        <>
          <SectionTitle text={t('cashflow_section_planned')} />
          <div className="lp-list">
            {data.plannedPayments.map((p) => (
              <PlannedRow key={p.subscriptionId} payment={p} currency={data.currency} onClick={() => navigate(paths.subscriptions())} />
            ))}
          </div>
        </>
      ) : null}
    </>
  );
  // Desktop (web only): the river keeps its place and the lists stand beside it.
  return desktop ? (
    <div style={style} className="lp-split">
      <div className="lp-split-main">
        {periodSelector}
        {chart}
      </div>
      <div className="lp-split-list">{lists}</div>
    </div>
  ) : (
    <div style={style}>
      {chart}
      {lists}
    </div>
  );
}

/** The headline: what is left in budgets (current period with limits), or what was saved / is missing. */
function CashFlowHero({ data }: { data: CashFlowData }) {
  const moneyString = useMoneyString();
  const current = data.phase === 'CURRENT';
  let label: string;
  let amount: Big;
  let color: string;
  let plus = false;
  if (current && data.hasLimits) {
    label = t('cashflow_left');
    amount = data.left;
    color = 'var(--on-surface)';
  } else if (data.deficit.gt(0)) {
    label = t(current ? 'cashflow_not_covered' : 'cashflow_deficit');
    amount = data.deficit.neg();
    color = current ? 'var(--on-surface)' : 'var(--expense)';
  } else {
    label = t(current ? 'cashflow_projected' : 'cashflow_saved');
    amount = data.saved;
    color = 'var(--income)';
    plus = true;
  }
  return (
    <div className="stack center" style={{ alignItems: 'center', paddingTop: 8 }}>
      <span className="title-small on-surface-variant">{label}</span>
      <MoneyText amount={amount} currency={data.currency} className="amount-hero" color={color} showPlusSign={plus} />
      <span className="body-medium tnum on-surface-variant" style={{ marginTop: 4 }}>
        {t('cashflow_hero_summary', moneyString(data.income, data.currency), moneyString(data.spent, data.currency))}
      </span>
      {current && data.hasLimits ? <DaysLeftChip daysLeft={data.daysLeft} perDay={data.perDayLeft} currency={data.currency} /> : null}
      {data.overspentTotal.gt(0) ? (
        <span className="body-small tnum" style={{ color: 'var(--expense)', marginTop: 6 }}>
          {t('cashflow_overspent_note', moneyString(data.overspentTotal, data.currency))}
        </span>
      ) : null}
    </div>
  );
}

/** "Zbývá 21 dní, tj. 476 Kč na den" in a tonal pill (or "Limit je vyčerpaný…"). */
function DaysLeftChip({ daysLeft, perDay, currency }: { daysLeft: number | null; perDay: Big | null; currency: Currency }) {
  const moneyString = useMoneyString();
  if (daysLeft === null || daysLeft <= 0) return null;
  const text = perDay ? tp('budgets_days_left_per_day', daysLeft, daysLeft, moneyString(perDay, currency)) : tp('budgets_days_left_exhausted', daysLeft, daysLeft);
  return (
    <span
      className="row gap-8 body-medium"
      style={{ marginTop: 8, padding: '8px 12px', borderRadius: 'var(--shape-md)', background: 'color-mix(in srgb, var(--on-surface) 8%, transparent)' }}
    >
      <Icon icon="Schedule" size={18} />
      {text}
    </span>
  );
}

/** "Souhrn / Rozpočty / Kategorie": how the spent stream is expanded. */
function BreakdownSelector({ data, breakdown, onChange }: { data: CashFlowData; breakdown: CashFlowBreakdown; onChange: (b: CashFlowBreakdown) => void }) {
  const spent = data.spent.gt(0);
  const options: { value: CashFlowBreakdown; label: string; enabled: boolean }[] = [
    { value: 'SUMMARY', label: t('cashflow_breakdown_summary'), enabled: true },
    { value: 'BUDGETS', label: t('common_budgets'), enabled: spent && data.byBudget !== null },
    { value: 'CATEGORIES', label: t('common_categories'), enabled: spent && data.byCategory !== null },
  ];
  return (
    <div className="lp-segmented" role="group" aria-label={t('cashflow_breakdown_label')} style={{ marginTop: 16, marginBottom: 8 }}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className="lp-segment"
          aria-pressed={breakdown === o.value}
          disabled={!o.enabled}
          style={o.enabled ? undefined : { opacity: 0.38, cursor: 'default' }}
          onClick={() => onChange(o.value)}
        >
          <span className="ellipsis">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/** The chart in a card, with the detail of the selected stream (or a hint) under it. */
function RiverCard(props: {
  data: CashFlowData;
  looks: RiverLooks;
  breakdown: CashFlowBreakdown;
  selected: string | null;
  onSelected: (key: string | null) => void;
  stream: CashFlowStream | null;
  openTarget: (s: CashFlowStream) => (() => void) | null;
}) {
  const { data, looks, breakdown, selected, onSelected, stream, openTarget } = props;
  const hidden = useHideAmounts();
  const moneyString = useMoneyString();
  const { sources, outflows } = useMemo(() => riverStreams(data, looks, breakdown, hidden), [data, looks, breakdown, hidden]);
  const children = breakdownChildren(data, breakdown) ?? [];
  const description = t(
    'charts_river_content_description',
    [...data.sources, ...data.outflows, ...children].map((s) => t('cashflow_a11y_stream', looks.nameOf(s.key), moneyString(s.amount, data.currency))).join(', '),
  );
  const unavailable = breakdown !== 'SUMMARY' && breakdownChildren(data, breakdown) === null;
  return (
    <Card xl padding="none" style={{ padding: '16px 8px 12px' }}>
      <RiverFlowChart
        sources={sources}
        outflows={outflows}
        trunkColor={looks.trunk}
        contentDescription={description}
        trunkLabel={t('common_income')}
        trunkValueText={riverValueText(data, hidden)(data.income)}
        expandedKey={expandedKeyOf(data, breakdown)}
        selectedKey={selected}
        onStreamSelected={onSelected}
        revealKey={periodParam(data.period)}
      />
      {unavailable ? (
        <p className="body-small on-surface-variant center" style={{ margin: 0, padding: '4px 12px' }}>
          {t('cashflow_breakdown_unavailable')}
        </p>
      ) : null}
      {stream ? (
        <StreamDetail key={stream.key} stream={stream} data={data} looks={looks} action={openTarget(stream)} />
      ) : (
        <p className="body-small on-surface-variant center" style={{ margin: 0, paddingTop: 4 }}>
          {t('cashflow_tap_hint')}
        </p>
      )}
    </Card>
  );
}

function ColorDot({ color, size = 12 }: { color: string; size?: number }) {
  return <span aria-hidden style={{ width: size, height: size, borderRadius: '50%', background: color, flex: '0 0 auto', display: 'inline-block' }} />;
}

const ACTION_LABELS: Partial<Record<CashFlowStream['kind'], string>> = {
  BUDGET: 'cashflow_show_transactions',
  CATEGORY: 'cashflow_show_transactions',
  SOURCE: 'cashflow_open_account',
  PLANNED: 'cashflow_open_subscriptions',
  LEFT: 'cashflow_open_budgets',
};

/** The selected stream: colour, name, amount, share of the income, a supporting line and its action. */
function StreamDetail({ stream, data, looks, action }: { stream: CashFlowStream; data: CashFlowData; looks: RiverLooks; action: (() => void) | null }) {
  const moneyString = useMoneyString();
  const past = data.phase === 'PAST';
  let supporting: string | null = null;
  switch (stream.kind) {
    case 'BUDGET': {
      const lines = [
        stream.limit ? t('cashflow_limit_of', moneyString(stream.limit, data.currency)) : null,
        stream.overspent ? t('cashflow_overspent_by', moneyString(stream.overspent, data.currency)) : null,
      ].filter((x): x is string => x !== null);
      supporting = lines.length ? lines.join(' · ') : null;
      break;
    }
    case 'PLANNED': {
      const count = data.plannedPayments.reduce((a, p) => a + p.dates.length, 0);
      supporting = `${tp('cashflow_planned_count', count, count, formatDateShort(data.period.end))} · ${t('cashflow_planned_explanation')}`;
      break;
    }
    case 'LEFT': {
      const count = data.budgetsLeft.length;
      supporting = `${tp('common_budgets_count', count, count)} · ${t('cashflow_left_explanation')}`;
      break;
    }
    case 'SAVED':
      supporting = t(past ? 'cashflow_saved_explanation' : 'cashflow_projected_explanation');
      break;
    case 'DEFICIT':
      supporting = t(past ? 'cashflow_deficit_explanation' : 'cashflow_not_covered_explanation');
      break;
    case 'OTHER_SOURCE':
    case 'OTHER_CHILD':
      supporting = stream.members.slice(0, 4).map((m) => looks.nameOf(m.key)).join(', ') || null;
      break;
    default:
      break;
  }
  const labelKey = ACTION_LABELS[stream.kind];
  return (
    <div className="stack" style={{ padding: '8px 12px 0', animation: 'lp-fade 0.2s ease-out' }} aria-live="polite">
      <div className="row gap-12">
        <ColorDot color={looks.colorOf(stream.key)} />
        <span className="title-medium grow ellipsis">{looks.nameOf(stream.key)}</span>
        <MoneyText amount={stream.amount} currency={data.currency} className="amount-list" />
      </div>
      {data.income.gt(0) ? (
        <span className="body-small tnum on-surface-variant" style={{ paddingLeft: 24, paddingTop: 2 }}>
          {t('cashflow_share_of_income', formatShare(shareOf(stream.amount, data.income)))}
        </span>
      ) : null}
      {supporting ? (
        <span className="body-small on-surface-variant" style={{ paddingLeft: 24, paddingTop: 2 }}>
          {supporting}
        </span>
      ) : null}
      {action && labelKey ? (
        <Button variant="text" onClick={action} style={{ alignSelf: 'flex-end' }}>
          {t(labelKey)}
          <Icon icon="ArrowForward" size={18} />
        </Button>
      ) : null}
    </div>
  );
}

/** Incomplete data, the planned/budget overlap and other currencies. */
function Notes({ data }: { data: CashFlowData }) {
  return (
    <>
      {data.incomplete ? <InfoBanner tone="warning" text={t('cashflow_incomplete')} className="mt-16" /> : null}
      {data.planned.gt(0) && data.left.gt(0) ? <NoteLine text={t('cashflow_planned_overlap_note')} /> : null}
      {data.omittedCurrencies.length > 0 ? <NoteLine text={t('insights_other_currencies', currencyLabel(data.currency))} /> : null}
    </>
  );
}

function NoteLine({ text }: { text: string }) {
  return (
    <div className="row gap-8 body-small on-surface-variant" style={{ paddingTop: 12, paddingLeft: 4, paddingRight: 4 }}>
      <Icon icon="Info" size={16} />
      <span>{text}</span>
    </div>
  );
}

function SectionTitle({ text }: { text: ReactNode }) {
  return (
    <h2 className="title-medium ellipsis" style={{ margin: 0, padding: '24px 4px 8px' }}>
      {text}
    </h2>
  );
}

function Section(props: {
  title: string;
  streams: CashFlowStream[];
  data: CashFlowData;
  looks: RiverLooks;
  openTarget: (s: CashFlowStream) => (() => void) | null;
  onSelect: (key: string) => void;
}) {
  const { title, streams, data, looks, openTarget, onSelect } = props;
  if (streams.length === 0) return null;
  // Folded rows are listed right after their "Ostatní" row, indented.
  const rows = streams.flatMap((s) => [{ stream: s, member: false }, ...s.members.map((m) => ({ stream: m, member: true }))]);
  return (
    <>
      <SectionTitle text={title} />
      <div className="lp-list">
        {rows.map(({ stream, member }) => (
          <StreamRow key={stream.key} stream={stream} data={data} looks={looks} indented={member} onClick={openTarget(stream) ?? (() => onSelect(stream.key))} />
        ))}
      </div>
    </>
  );
}

/** One stream: colour dot, name, amount and its share of the river as a bar. */
function StreamRow({ stream, data, looks, indented, onClick }: { stream: CashFlowStream; data: CashFlowData; looks: RiverLooks; indented: boolean; onClick: () => void }) {
  const share = shareOf(stream.amount, cashFlowTotal(data));
  const color = looks.colorOf(stream.key);
  return (
    <button type="button" className="lp-list-item" onClick={onClick} style={{ paddingLeft: indented ? 40 : 16, paddingRight: 20, gap: 14 }}>
      <ColorDot color={color} size={indented ? 8 : 12} />
      <span className="grow stack">
        <span className="row gap-12">
          <span className={`${indented ? 'body-medium' : 'body-large'} grow ellipsis`}>{looks.nameOf(stream.key)}</span>
          <MoneyText amount={stream.amount} currency={data.currency} className="amount-list" />
        </span>
        <span className="row gap-12" style={{ marginTop: 6 }}>
          <span className="grow" style={{ height: 6, borderRadius: 3, background: 'var(--surface-container-highest)', overflow: 'hidden' }}>
            <span style={{ display: 'block', height: '100%', width: `${Math.min(Math.max(share, 0), 1) * 100}%`, borderRadius: 3, background: color, transition: 'width 0.4s ease-out' }} />
          </span>
          <span className="label-medium on-surface-variant" style={{ minWidth: 40, textAlign: 'right' }}>
            {formatShare(share)}
          </span>
        </span>
      </span>
    </button>
  );
}

function PlannedRow({ payment, currency, onClick }: { payment: PlannedPayment; currency: Currency; onClick: () => void }) {
  return (
    <button type="button" className="lp-list-item" onClick={onClick} style={{ paddingRight: 20 }}>
      <span className="lp-list-item-text">
        <span className="lp-list-item-headline">{payment.name}</span>
        <span className="body-small on-surface-variant ellipsis">{payment.dates.map(formatDateShort).join(', ')}</span>
      </span>
      <MoneyText amount={payment.amount} currency={currency} className="amount-list" />
    </button>
  );
}

function CashFlowSkeleton() {
  return (
    <div className="stack gap-12" style={{ alignItems: 'center', padding: '16px 0' }} aria-busy="true" aria-label={t('common_loading')}>
      <Skeleton width={140} height={16} />
      <Skeleton width={220} height={40} />
      <div style={{ height: 8 }} />
      <Skeleton height={40} radius={20} />
      <Skeleton height={460} radius={20} />
    </div>
  );
}
