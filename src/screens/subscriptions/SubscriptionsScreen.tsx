/*
 * Subscriptions ("Pravidelné platby", Firefly III subscriptions, formerly bills) for a period (Android:
 * ui/subscriptions/SubscriptionsScreen.kt): what is expected, paid and remaining, the normalised monthly cost, and a
 * list sorted by the next payment. Expanding a row shows the payments of the period (clicking one opens its
 * transaction) and an "Upravit" button; the FAB creates a new one.
 *
 * Desktop (web only): details and editors open in the pane beside the list (MasterDetail). A click on a row opens its
 * read-only detail there and expands the row (its payments stay in the list); a second click on the open row
 * collapses it. The row's "Upravit" button opens the editor.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { type Period, parsePeriodParam, periodParam, thisMonth } from '@/domain/period';
import { today as todayDate } from '@/lib/dates';
import { t } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { Button, Fab } from '@/ui/components/Buttons';
import { SectionHeader } from '@/ui/components/Cards';
import { PeriodSelector } from '@/ui/components/PeriodSelector';
import { useMasterDetail, useMasterSearchParams, useSelectedDetail } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { EmptyState, ErrorState, Skeleton } from '@/ui/components/States';
import { buildSubscriptionsData } from './subscriptionMath';
import { SubscriptionCard, SubscriptionsSummaryCard } from './SubscriptionCards';

export default function SubscriptionsScreen() {
  const navigate = useNavigate();
  const [params, setParams] = useMasterSearchParams();
  const split = !!useMasterDetail()?.split;
  const selected = useSelectedDetail();
  const period: Period = parsePeriodParam(params.get('period')) ?? thisMonth();
  const setPeriod = (p: Period) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('period', periodParam(p));
        return next;
      },
      { replace: true },
    );
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showInactive, setShowInactive] = useState(false);

  const loaded = useLoad(async (source) => {
    // The primary currency only orders the per-currency totals, so a failure is not fatal.
    const primary = source.firefly.primaryCurrency().catch(() => null);
    const subscriptions = await source.firefly.subscriptions(period.start, period.end);
    return buildSubscriptionsData(subscriptions, period, todayDate(), await primary);
  }, [period.start, period.end]);

  const toggle = (id: string) => {
    if (split && id !== selected) {
      // Desktop: the row's detail opens beside the list and the row shows its payments.
      navigate(paths.subscription(id));
      setExpanded((prev) => new Set(prev).add(id));
      return;
    }
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const add = () => navigate(paths.newSubscription());
  const openTransaction = (id: string) => navigate(paths.transaction(id));
  const edit = (id: string) => navigate(paths.editSubscription(id));

  const state = loaded.state;
  return (
    <Screen title={t('subs_title')} onBack={() => navigate(-1)} fab={<Fab label={t('subs_add')} onClick={add} />}>
      <PeriodSelector value={period} onChange={setPeriod} />
      <div className="stack" style={{ gap: 10, paddingTop: 8, paddingBottom: 96 }}>
        {state.status === 'loading' ? (
          <div className="stack" style={{ gap: 10 }} aria-busy="true" aria-label={t('common_loading')}>
            <Skeleton height={232} radius={16} />
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} height={84} radius={16} />
            ))}
          </div>
        ) : state.status === 'error' ? (
          <ErrorState error={state.error} onRetry={() => loaded.reload()} />
        ) : state.data.active.length === 0 && state.data.inactive.length === 0 ? (
          <EmptyState
            icon="EventRepeat"
            title={t('subs_empty_title')}
            message={t('subs_empty_message')}
            action={
              <Button variant="tonal" icon="Add" onClick={add}>
                {t('subs_add')}
              </Button>
            }
          />
        ) : (
          <>
            {state.data.summaries.length ? <SubscriptionsSummaryCard summaries={state.data.summaries} /> : null}
            {state.data.active.length === 0 ? (
              <p className="body-large on-surface-variant" style={{ margin: 0, padding: '16px 4px' }}>
                {t('subs_no_active')}
              </p>
            ) : (
              <>
                <div style={{ padding: '8px 4px 0' }}>
                  <SectionHeader title={t('common_active')} />
                </div>
                {state.data.active.map((item) => (
                  <SubscriptionCard
                    key={item.subscription.id}
                    item={item}
                    expanded={expanded.has(item.subscription.id)}
                    today={state.data.today}
                    onToggle={() => toggle(item.subscription.id)}
                    onOpenTransaction={openTransaction}
                    onEdit={() => edit(item.subscription.id)}
                    selected={item.subscription.id === selected}
                  />
                ))}
              </>
            )}
            {state.data.inactive.length ? (
              <>
                <button
                  type="button"
                  className="row"
                  aria-expanded={showInactive}
                  title={t(showInactive ? 'common_collapse' : 'common_expand')}
                  onClick={() => setShowInactive((v) => !v)}
                  style={{ marginTop: 8, minHeight: 48, padding: '8px 4px', border: 0, background: 'none', color: 'inherit', cursor: 'pointer', borderRadius: 'var(--shape-md)', width: '100%', textAlign: 'left' }}
                >
                  <h2 className="title-medium grow" style={{ margin: 0 }}>
                    {t('subs_inactive_header', state.data.inactive.length)}
                  </h2>
                  <Icon icon="ExpandMore" style={{ color: 'var(--on-surface-variant)', transform: showInactive ? 'rotate(180deg)' : undefined, transition: 'transform 0.2s' }} />
                </button>
                {showInactive
                  ? state.data.inactive.map((item) => (
                      <SubscriptionCard
                        key={item.subscription.id}
                        item={item}
                        expanded={expanded.has(item.subscription.id)}
                        today={state.data.today}
                        onToggle={() => toggle(item.subscription.id)}
                        onOpenTransaction={openTransaction}
                        onEdit={() => edit(item.subscription.id)}
                        selected={item.subscription.id === selected}
                      />
                    ))
                  : null}
              </>
            ) : null}
          </>
        )}
      </div>
    </Screen>
  );
}
