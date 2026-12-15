/*
 * "Tempo výdajů" (Android: ui/dashboard/DashboardPace.kt): this month's cumulative spending against last month's by
 * the same day, with "Bez předplatného" when some payments are linked to subscriptions; "Kalendář" opens the spending
 * calendar.
 */
import type { Ref } from 'react';
import type { LoadState } from '@/app/data';
import { formatDateShort } from '@/format/date';
import { formatMaskedMoney, formatMoney } from '@/format/money';
import { t } from '@/i18n/i18n';
import { toChartNumber } from '@/lib/decimal';
import { LineChart } from '@/ui/charts/Charts';
import { Card, SectionHeader } from '@/ui/components/Cards';
import { Chip } from '@/ui/components/Fields';
import { useHideAmounts } from '@/ui/components/Money';
import { Skeleton } from '@/ui/components/States';
import { dayOfMonth, monthLength } from '@/screens/spending/spendingDays';
import { paceDelta, type SpendingPace, type SpendingPaceData } from '@/screens/spending/spendingPace';
import { InlineLegend, OmittedCurrenciesNote, SectionContent, SectionMessage } from './DashboardCommon';
import { useChartFormatters } from './DashboardSections';

const PACE_CHART_HEIGHT = 180;
const LAST_MONTH_COLOR = 'color-mix(in srgb, var(--on-surface-variant) 60%, transparent)';

export function SpendingPaceSection({ state, excludeSubscriptions, onExcludeSubscriptionsChange, onRetry, onOpenCalendar, sectionRef }: {
  state: LoadState<SpendingPaceData | null>;
  excludeSubscriptions: boolean;
  onExcludeSubscriptionsChange: (exclude: boolean) => void;
  onRetry: () => void;
  onOpenCalendar: () => void;
  /** The card loads only once it comes into view (it pages through two months of expenses). */
  sectionRef?: Ref<HTMLElement>;
}) {
  return (
    <section className="dash-section" ref={sectionRef}>
      <SectionHeader title={t('spending_pace_title')} actionLabel={t('spending_pace_calendar')} onAction={onOpenCalendar} />
      <Card className="dash-card">
        <SectionContent state={state} onRetry={onRetry} loading={<Skeleton height={PACE_CHART_HEIGHT} radius={12} />}>
          {(data) => {
            if (data === null) return <SectionMessage icon="Timeline" text={t('spending_pace_empty')} />;
            const exclude = excludeSubscriptions && data.hasSubscriptionPayments;
            return (
              <PaceContent
                pace={exclude ? data.withoutSubscriptions : data.all}
                complete={data.complete}
                showChip={data.hasSubscriptionPayments}
                excludeSubscriptions={exclude}
                onExcludeSubscriptionsChange={onExcludeSubscriptionsChange}
              />
            );
          }}
        </SectionContent>
      </Card>
    </section>
  );
}

function PaceContent({ pace, complete, showChip, excludeSubscriptions, onExcludeSubscriptionsChange }: {
  pace: SpendingPace;
  complete: boolean;
  showChip: boolean;
  excludeSubscriptions: boolean;
  onExcludeSubscriptionsChange: (exclude: boolean) => void;
}) {
  const hidden = useHideAmounts();
  const fmt = useChartFormatters(pace.currency);
  const thisMonth = t('spending_pace_this_month');
  const lastMonth = t('spending_pace_last_month');
  const days = monthLength(pace.month);
  return (
    <div className="stack">
      <div className="title-small">{paceSentence(pace, hidden)}</div>
      <div style={{ marginTop: 12 }}>
        <LineChart
          series={[
            { label: lastMonth, color: LAST_MONTH_COLOR, values: pace.previous.map(toChartNumber) },
            { label: thisMonth, color: 'var(--expense)', values: pace.current.map((v) => (v === null ? Number.NaN : toChartNumber(v))) },
          ]}
          xLabels={(i) => formatDateShort(dayOfMonth(pace.month, Math.min(i + 1, days)))}
          yLabelFormatter={fmt.yLabel}
          tooltipFormatter={fmt.tooltip}
          showArea={false}
          height={PACE_CHART_HEIGHT}
        />
      </div>
      <div style={{ marginTop: 8 }}>
        <InlineLegend items={[{ label: thisMonth, color: 'var(--expense)' }, { label: lastMonth, color: LAST_MONTH_COLOR }]} />
      </div>
      {showChip ? (
        <div style={{ marginTop: 8 }}>
          <Chip label={t('spending_pace_without_subscriptions')} selected={excludeSubscriptions} onClick={() => onExcludeSubscriptionsChange(!excludeSubscriptions)} />
        </div>
      ) : null}
      <div className="body-small on-surface-variant" style={{ marginTop: 4 }}>{t('spending_pace_note')}</div>
      {!complete ? <div className="body-small on-surface-variant">{t('spending_incomplete')}</div> : null}
      {pace.omittedCurrencies.length > 0 && pace.currency ? <OmittedCurrenciesNote currencyCode={pace.currency.code} /> : null}
    </div>
  );
}

/** "O 1 234 Kč víc než ke stejnému dni minulý měsíc"; with hidden amounts the amount is masked. */
function paceSentence(pace: SpendingPace, hidden: boolean): string {
  const delta = paceDelta(pace);
  const currency = pace.currency;
  if (delta.eq(0) || !currency) return t('spending_pace_same');
  const amount = hidden ? formatMaskedMoney(currency) : formatMoney(delta.abs(), currency);
  return t(delta.gt(0) ? 'spending_pace_more' : 'spending_pace_less', amount);
}
