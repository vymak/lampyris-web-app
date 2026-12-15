/*
 * The hero card (net worth with a 30-day trend) and the KPI tiles (Android: ui/dashboard/DashboardHero.kt).
 */
import type { LoadState } from '@/app/data';
import type { Money } from '@/domain/models';
import { formatMoneyOf } from '@/format/money';
import { t } from '@/i18n/i18n';
import { toChartNumber } from '@/lib/decimal';
import { Icon, type IconName } from '@/ui/Icon';
import { Sparkline } from '@/ui/charts/Charts';
import { HeroCard, StatCard } from '@/ui/components/Cards';
import { MoneyOf, MoneyText } from '@/ui/components/Money';
import { Skeleton } from '@/ui/components/States';
import { SectionContent, SectionError } from './DashboardCommon';
import { trendChange, wholeUnits, type BalanceTrend, type SummaryData } from './dashboardMappers';

/** The hero style fits about 13 characters on a phone; longer amounts get the large style. */
const HERO_MAX_CHARS = 13;
/** KPI values longer than this get the list style. */
const KPI_MAX_CHARS = 11;
const TREND_HEIGHT = 56;

/**
 * Net worth of the current month (primary currency large, other currencies smaller), a sparkline of the total asset
 * balance over the last 30 days and its change. The summary error is shown inside the card; a failed trend only hides
 * the sparkline.
 */
export function NetWorthHero({ summary, trend, onRetry }: { summary: LoadState<SummaryData>; trend: LoadState<BalanceTrend | null>; onRetry: () => void }) {
  const trendData = trend.status === 'success' && trend.data && trend.data.values.length >= 2 ? trend.data : null;
  return (
    <HeroCard className="dash-hero">
      <div className="label-large dash-muted">
        {t('common_net_worth')}
        <span className="body-small">{` · ${t('dashboard_net_worth_caption')}`}</span>
      </div>
      <div style={{ marginTop: 6 }}>
        <SectionContent
          state={summary}
          onRetry={onRetry}
          loading={<Skeleton width={220} height={36} radius={6} style={{ background: 'color-mix(in srgb, currentColor 12%, transparent)' }} />}
          error={(e) => (
            <div style={{ marginTop: 8 }}>
              <SectionError error={e} onRetry={onRetry} muted />
            </div>
          )}
        >
          {(data) => <NetWorthAmounts netWorth={data.netWorth} />}
        </SectionContent>
      </div>
      {trend.status === 'loading' ? (
        <Skeleton height={TREND_HEIGHT} radius={8} style={{ marginTop: 20, background: 'color-mix(in srgb, currentColor 12%, transparent)' }} />
      ) : null}
      {trendData ? <TrendBlock trend={trendData} /> : null}
    </HeroCard>
  );
}

function NetWorthAmounts({ netWorth }: { netWorth: Money[] }) {
  const main = netWorth[0];
  if (!main) return <div className="amount-hero">{t('dashboard_value_missing')}</div>;
  const style = formatMoneyOf(main).length > HERO_MAX_CHARS ? 'amount-large' : 'amount-hero';
  const others = netWorth.slice(1);
  return (
    <div className="stack">
      <MoneyOf money={main} className={style} />
      {others.length > 0 ? (
        <div className="row wrap" style={{ gap: 12, marginTop: 4 }}>
          {others.map((m) => (
            <MoneyOf key={m.currency.code} money={m} className="amount-small" style={{ opacity: 0.85 }} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function TrendBlock({ trend }: { trend: BalanceTrend }) {
  const change = trendChange(trend);
  const sign = change.gt(0) ? 1 : change.lt(0) ? -1 : 0;
  const color = sign > 0 ? 'var(--income)' : sign < 0 ? 'var(--expense)' : 'currentColor';
  const icon: IconName = sign > 0 ? 'TrendingUp' : sign < 0 ? 'TrendingDown' : 'TrendingFlat';
  return (
    <div>
      <div style={{ marginTop: 20 }}>
        {/* Decorative: the change next to it says the same in words. */}
        <Sparkline values={trend.values.map(toChartNumber)} color="var(--primary)" height={TREND_HEIGHT} />
      </div>
      <div className="row" style={{ marginTop: 12, gap: 8 }}>
        <span className="dash-trend-chip" style={{ color }}>
          <Icon icon={icon} size={18} />
          <MoneyText amount={change} currency={trend.currency} showPlusSign color={color} className="label-large" />
        </span>
        <span className="body-medium dash-muted">{t('dashboard_trend_period')}</span>
      </div>
    </div>
  );
}

interface Kpi {
  key: string;
  label: string;
  value: Money | null;
  icon: IconName;
  iconBackground: string;
  iconColor: string;
  valueColor?: string;
  onClick?: () => void;
  caption?: string;
}

/**
 * KPI tiles in a two-column grid: income, expenses, left to spend (only with budget limits) and unpaid subscriptions
 * (only when non-zero). Amounts in whole units so they fit the half-width tiles. Nothing is shown when the summary
 * failed (the hero shows that error).
 */
export function KpiGrid({ summary, onOpenSubscriptions }: { summary: LoadState<SummaryData>; onOpenSubscriptions: () => void }) {
  if (summary.status === 'error') return null;
  if (summary.status === 'loading') {
    return (
      <div className="grid-2 dash-kpi" aria-busy="true">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} height={112} radius={16} />
        ))}
      </div>
    );
  }
  const data = summary.data;
  const tiles: Kpi[] = [
    {
      key: 'earned', label: t('common_income'), value: data.earned, icon: 'TrendingUp',
      iconBackground: 'var(--income-container)', iconColor: 'var(--on-income-container)', valueColor: 'var(--income)',
    },
    {
      key: 'spent', label: t('common_expenses'), value: data.spent, icon: 'TrendingDown',
      iconBackground: 'var(--expense-container)', iconColor: 'var(--on-expense-container)', valueColor: 'var(--expense)',
    },
  ];
  if (data.leftToSpend) {
    tiles.push({
      key: 'left', label: t('common_left_to_spend'), value: data.leftToSpend, icon: 'Savings',
      iconBackground: 'var(--secondary-container)', iconColor: 'var(--on-secondary-container)',
      valueColor: data.leftToSpend.amount.lt(0) ? 'var(--expense)' : undefined, caption: t('dashboard_kpi_left_to_spend_caption'),
    });
  }
  if (data.unpaidBills) {
    tiles.push({
      key: 'unpaid', label: t('dashboard_kpi_unpaid_bills'), value: data.unpaidBills, icon: 'EventRepeat',
      iconBackground: 'var(--warning-container)', iconColor: 'var(--on-warning-container)', onClick: onOpenSubscriptions,
    });
  }
  return (
    <div className="grid-2 dash-kpi">
      {tiles.map((tile) => (
        <StatCard
          key={tile.key}
          label={tile.label}
          icon={tile.icon}
          iconBackground={tile.iconBackground}
          iconColor={tile.iconColor}
          onClick={tile.onClick}
          supporting={tile.caption ? <span className="ellipsis" style={{ display: 'block' }}>{tile.caption}</span> : undefined}
          value={tile.value ? <KpiValue money={tile.value} color={tile.valueColor} /> : t('dashboard_value_missing')}
        />
      ))}
    </div>
  );
}

function KpiValue({ money, color }: { money: Money; color?: string }) {
  const whole = wholeUnits(money);
  const style = formatMoneyOf(whole).length > KPI_MAX_CHARS ? 'amount-list' : 'amount-medium';
  return <MoneyOf money={whole} color={color} className={style} />;
}
