/*
 * Read-only detail of one subscription (web only: on Android the expandable row holds everything). Amount, repeat
 * frequency, the status of this month (the same chip as the list), next payment, first and end date, group and notes;
 * then its payments: those of the last 12 months, newest first (each opens its transaction), and the ones expected in
 * the next months. The top bar edits (the editor returns here) or deletes after a confirmation. On desktop it opens in
 * the pane beside the list when a row is selected; narrower it is a page of its own (the command palette links to it).
 */
import { useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import { FireflyError } from '@/domain/errors';
import { today as todayDate, type LocalDate } from '@/lib/dates';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { formatDate, formatRelativeDays } from '@/format/date';
import { t } from '@/i18n/i18n';
import { Icon, type IconName } from '@/ui/Icon';
import { IconButton } from '@/ui/components/Buttons';
import { Card, SectionHeader } from '@/ui/components/Cards';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { MoneyText } from '@/ui/components/Money';
import { usePaneExit } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { ErrorState, Skeleton } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { ExpectedDateRow, LetterAvatar, PaidDateRow, StatusChip, SubscriptionAmount } from './SubscriptionCards';
import { type SubscriptionDetail, buildSubscriptionDetail, detailWindow } from './subscriptionDetail';
import { frequencyText, isDueSoon, isPlainMonthly, itemHasRange } from './subscriptionMath';
import { subscriptionFrequencyLabel } from './subscriptionTexts';

export default function SubscriptionDetailScreen() {
  const { subscriptionId = '' } = useParams();
  // Another subscription (the next row picked beside the list) starts with a fresh state.
  return <SubscriptionDetailView key={subscriptionId} subscriptionId={subscriptionId} />;
}

function SubscriptionDetailView({ subscriptionId }: { subscriptionId: string }) {
  const navigate = useNavigate();
  const exit = usePaneExit();
  const source = useData();
  const snackbar = useSnackbar();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);

  const loaded = useLoad(
    async (s) => {
      const today = todayDate();
      const window = detailWindow(today);
      const subscription = (await s.firefly.subscriptions(window.start, window.end)).find((x) => x.id === subscriptionId);
      if (!subscription) throw FireflyError.notFound(`subscription ${subscriptionId}`);
      return buildSubscriptionDetail(subscription, today);
    },
    [subscriptionId],
    // After its own delete a reload would only answer "not found".
    { skipReload: () => deletingRef.current },
  );
  const detail = loaded.data ?? null;
  const subscription = detail?.item.subscription ?? null;

  const remove = async () => {
    if (deletingRef.current || !subscription) return;
    deletingRef.current = true;
    setDeleting(true);
    try {
      await source.management.deleteSubscription(subscription.id);
      // Beside the list (desktop) the pane clears.
      exit.deleted(paths.subscriptions());
    } catch (e) {
      deletingRef.current = false;
      setDeleting(false);
      snackbar.show(errorMessage(e));
    }
  };

  const enabled = !!subscription && !deleting;
  return (
    <Screen
      title={subscription?.name ?? t('web_subs_detail_title')}
      onBack={deleting ? undefined : () => exit.close(paths.subscriptions())}
      actions={
        <>
          <IconButton
            icon="Edit"
            label={t('common_edit')}
            tone="on-surface"
            disabled={!enabled}
            onClick={() => navigate(paths.editSubscription(subscriptionId), { state: { fromDetail: true } })}
          />
          <IconButton icon="DeleteOutline" label={t('subs_editor_delete')} tone="on-surface" disabled={!enabled} onClick={() => setConfirmDelete(true)} />
        </>
      }
    >
      {loaded.state.status === 'loading' && !detail ? (
        <div className="stack gap-16" aria-busy="true" aria-label={t('common_loading')} style={{ paddingTop: 8 }}>
          <Skeleton height={168} radius={28} />
          <Skeleton height={280} radius={16} />
          <Skeleton height={200} radius={16} />
        </div>
      ) : loaded.state.status === 'error' && !detail ? (
        <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />
      ) : detail ? (
        <div className="stack gap-16" style={{ paddingTop: 8, paddingBottom: 32, opacity: deleting ? 0.5 : 1, transition: 'opacity 0.2s' }}>
          <SubscriptionDetailContent detail={detail} today={todayDate()} onOpenTransaction={(id) => navigate(paths.transaction(id))} />
        </div>
      ) : null}

      {confirmDelete && subscription ? (
        <ConfirmDialog
          title={t('subs_editor_delete_title')}
          text={t('subs_editor_delete_text', subscription.name.trim())}
          confirmLabel={t('common_delete')}
          destructive
          icon="DeleteOutline"
          onConfirm={() => {
            setConfirmDelete(false);
            void remove();
          }}
          onDismiss={() => setConfirmDelete(false)}
        />
      ) : null}
    </Screen>
  );
}

function SubscriptionDetailContent({ detail, today, onOpenTransaction }: { detail: SubscriptionDetail; today: LocalDate; onOpenTransaction: (transactionId: string) => void }) {
  const { item, window, paid, upcoming } = detail;
  const s = item.subscription;
  const inactive = item.status === 'INACTIVE';
  const next = item.nextDate;
  const monthly = item.monthlyCost;
  const group = s.groupTitle?.trim() || null;
  const notes = s.notes?.trim() ? s.notes : null;

  return (
    <>
      <Card xl padding="large">
        <div className="row" style={{ gap: 16 }}>
          <LetterAvatar name={s.name} muted={inactive} size={56} />
          <div className="grow stack" style={{ minWidth: 0, gap: 4 }}>
            <span className="title-large" style={{ overflowWrap: 'anywhere', color: inactive ? 'var(--on-surface-variant)' : undefined }}>{s.name}</span>
            <span className="body-medium on-surface-variant">{subscriptionFrequencyLabel(s)}</span>
          </div>
        </div>
        <div className="row gap-12" style={{ marginTop: 20, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="grow">
            <SubscriptionAmount subscription={s} className="amount-large" color={inactive ? 'var(--on-surface-variant)' : undefined} />
          </span>
          <StatusChip status={item.status} dueSoon={isDueSoon(item, today)} />
        </div>
      </Card>

      <section>
        <SectionHeader title={t('accounts_detail_info')} />
        <div className="lp-list">
          <Fact icon="EventRepeat" label={t('subs_detail_frequency')} value={subscriptionFrequencyLabel(s)} />
          {next ? (
            <Fact
              icon="Event"
              label={t('subs_detail_next')}
              value={`${formatDate(next)} · ${formatRelativeDays(next, today)}`}
              color={item.status === 'OVERDUE' && next < today ? 'var(--error)' : undefined}
            />
          ) : null}
          {itemHasRange(item) ? <Fact icon="Payments" label={t('subs_detail_average')} value={<MoneyText amount={item.averageAmount} currency={s.currency} />} /> : null}
          {monthly && !isPlainMonthly(frequencyText(s.repeatFrequency, s.skip)) ? (
            <Fact icon="CalendarMonth" label={t('subs_detail_monthly')} value={<MoneyText amount={monthly} currency={s.currency} />} />
          ) : null}
          {s.date ? <Fact icon="Today" label={t('subs_editor_first_date')} value={formatDate(s.date)} /> : null}
          <Fact icon="SportsScore" label={t('subs_detail_end')} value={s.endDate ? formatDate(s.endDate) : t('subs_editor_end_date_none')} />
          {group ? <Fact icon="Workspaces" label={t('categories_detail_group')} value={group} /> : null}
          {notes ? <Fact icon="Notes" label={t('common_notes')} value={notes} multiline /> : null}
        </div>
      </section>

      <section>
        <SectionHeader title={t('web_subs_payments')} />
        <Card padding="none">
          <div style={{ padding: '8px 16px 12px' }}>
            {!inactive ? (
              <>
                <SubHeader text={t('web_subs_upcoming_until', formatDate(window.end))} />
                {upcoming.length ? (
                  upcoming.map((date) => <ExpectedDateRow key={date} date={date} today={today} />)
                ) : (
                  <Empty text={t('web_subs_no_upcoming', formatDate(window.end))} />
                )}
                <hr className="lp-divider" style={{ margin: '8px 0' }} />
              </>
            ) : null}
            <SubHeader text={t('web_subs_paid_since', formatDate(window.start))} />
            {paid.length ? (
              paid.map((p, i) => <PaidDateRow key={`${p.transactionJournalId ?? i}-${p.date}`} paid={p} onOpenTransaction={onOpenTransaction} />)
            ) : (
              <Empty text={t('web_subs_no_paid', formatDate(window.start))} />
            )}
          </div>
        </Card>
      </section>
    </>
  );
}

function SubHeader({ text }: { text: string }) {
  return (
    <h3 className="label-large on-surface-variant" style={{ margin: 0, padding: '8px 0 2px' }}>
      {text}
    </h3>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="body-medium on-surface-variant" style={{ padding: '8px 4px' }}>
      {text}
    </div>
  );
}

/** A label above its value in a list row, with a leading icon. */
function Fact({ icon, label, value, color, multiline }: { icon: IconName; label: string; value: ReactNode; color?: string; multiline?: boolean }) {
  return (
    <div className="lp-list-item" style={multiline ? { alignItems: 'flex-start' } : undefined}>
      <Icon icon={icon} style={{ color: color ?? 'var(--on-surface-variant)', marginTop: multiline ? 2 : undefined }} />
      <span className="lp-list-item-text">
        <span className="lp-list-item-overline">{label}</span>
        <span className="body-large" style={{ color, whiteSpace: multiline ? 'pre-line' : undefined, overflowWrap: 'anywhere' }}>
          {value}
        </span>
      </span>
    </div>
  );
}
