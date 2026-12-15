/*
 * Detail of one recurring transaction (Android: ui/recurrences/RecurrenceDetailScreen.kt + RecurrenceDetailViewModel.kt):
 * amount, accounts and classification, the schedule with its next occurrences, the end condition and the
 * transactions it already created (paged). Pausing/resuming, "Vytvořit teď" (the transaction of one occurrence right
 * away, after choosing the date and confirming) and deleting happen here; editing opens the editor (only for
 * recurrences with one schedule and one part, otherwise the app explains that they are edited in the web UI).
 */
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useData, useInView, useLoad, usePagedTransactions } from '@/app/data';
import { paths } from '@/app/paths';
import type { Recurrence, RecurrenceTransaction } from '@/domain/models';
import { formatDate, formatRelativeDays, weekdayName } from '@/format/date';
import { dayOfWeek, isValidLocalDate, today as todayDate, type LocalDate } from '@/lib/dates';
import { t } from '@/i18n/i18n';
import { Icon, type IconName } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { InfoBanner, SectionHeader } from '@/ui/components/Cards';
import { ConfirmDialog, Dialog, OverflowMenu } from '@/ui/components/Dialogs';
import { Switch, TextField } from '@/ui/components/Fields';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { usePaneExit } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { ErrorState, Skeleton } from '@/ui/components/States';
import { TransactionListItem } from '@/ui/components/TransactionList';
import { errorMessage } from '@/ui/components/errors';
import { transactionTypeIcon, transactionTypeLabel } from '@/ui/components/labels';
import { DetailCard, LabeledValue, PagingFooter, StatusPill, goBack, typeClass } from './RecurrenceComponents';
import {
  createdTransactionDates, defaultTriggerDate, isEditableInApp, recurrenceAmount, triggerDateIssue, upcomingOccurrences, type TriggerDateIssue,
} from './recurrenceLogic';
import { accountDisplayName, endConditionText, repetitionTextOf, weekendLabel } from './recurrenceTexts';
import './recurrences.css';

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default function RecurrenceDetailScreen() {
  const exit = usePaneExit();
  const { recurrenceId = '' } = useParams();
  const navigate = useNavigate();
  const source = useData();
  const snackbar = useSnackbar();
  const money = useMoneyString();
  const loaded = useLoad((s) => s.management.recurrence(recurrenceId), [recurrenceId]);
  const created = usePagedTransactions((s, page) => s.management.recurrenceTransactions(recurrenceId, page), [recurrenceId]);
  const moreRef = useInView(created.loadMore, created.status === 'success' && created.hasMore && !created.loadingMore && !created.moreError);

  // A local version (optimistic pause/resume, or the server's answer) until the next reload replaces [base].
  const [local, setLocal] = useState<{ base: Recurrence | undefined; value: Recurrence } | null>(null);
  const [savingActive, setSavingActive] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [triggering, setTriggering] = useState(false);
  // Dates triggered in this session that the server answered: the API keeps listing them, so the chooser skips them.
  const [triggeredDates, setTriggeredDates] = useState<Set<LocalDate>>(() => new Set());
  const [showDelete, setShowDelete] = useState(false);
  const [showWebOnly, setShowWebOnly] = useState(false);
  const [triggerStart, setTriggerStart] = useState<LocalDate | null>(null);
  const [triggerConfirm, setTriggerConfirm] = useState<LocalDate | null>(null);

  const recurrence = local && local.base === loaded.data ? local.value : loaded.data;
  const busy = savingActive || deleting || triggering;
  // Leaving during a delete or "Vytvořit teď" would hide the outcome of a request already on its way.
  const blockLeaving = deleting || triggering;
  const today = todayDate();
  const createdDates = createdTransactionDates(created.items);

  /** Pauses or resumes by sending only `active` (a full PUT would flatten multi-line notes). */
  const setActive = (active: boolean) => {
    const r = recurrence;
    if (!r || busy || r.active === active) return;
    const base = loaded.data;
    setLocal({ base, value: { ...r, active } });
    setSavingActive(true);
    source.management.setRecurrenceActive(r.id, active).then(
      (updated) => {
        setLocal({ base, value: updated });
        setSavingActive(false);
        snackbar.show(t(updated.active ? 'recur_activated' : 'recur_deactivated'));
      },
      (e) => {
        setLocal(null);
        setSavingActive(false);
        snackbar.show(errorMessage(e), { durationMs: 8000 });
      },
    );
  };

  /**
   * Creates the transaction of the occurrence on [date] now (only after the user confirmed it). One request at a time
   * and no automatic retry: concurrent triggers of one date could create two transactions.
   */
  const trigger = (date: LocalDate) => {
    if (busy || !recurrence) return;
    setTriggering(true);
    source.management.triggerRecurrence(recurrence.id, date).then(
      (groups) => {
        setTriggering(false);
        setTriggeredDates((prev) => new Set(prev).add(date));
        const group = groups[0];
        if (group) snackbar.show(t('recur_trigger_done'), { actionLabel: t('recur_trigger_open'), onAction: () => navigate(paths.transaction(group.id)) });
        else snackbar.show(t('recur_trigger_nothing'), { durationMs: 8000 });
        // A created transaction reloads both lists through the change event; latest_date may change regardless.
        loaded.reload(true);
      },
      (e) => {
        setTriggering(false);
        snackbar.show(errorMessage(e), { durationMs: 8000 });
        // The server may have stored the transaction before the error.
        loaded.reload(true);
      },
    );
  };

  /** Deletes the recurrence (only after the user confirmed it). Transactions it created stay. */
  const remove = () => {
    if (busy || !recurrence) return;
    setDeleting(true);
    source.management.deleteRecurrence(recurrence.id).then(
      // Beside the list (desktop) the pane clears.
      () => exit.deleted(paths.recurrences()),
      (e) => {
        setDeleting(false);
        snackbar.show(errorMessage(e), { durationMs: 8000 });
      },
    );
  };

  let content;
  if (!recurrence && loaded.state.status === 'error') {
    content = <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />;
  } else if (!recurrence) {
    content = (
      <div className="recur-detail" aria-busy="true" aria-label={t('common_loading')}>
        <Skeleton height={188} radius={20} />
        <Skeleton height={72} radius={16} />
        <Skeleton height={320} radius={16} />
      </div>
    );
  } else {
    const editable = isEditableInApp(recurrence);
    const upcoming = upcomingOccurrences(recurrence, today);
    content = (
      <div className="recur-detail">
        <HeaderCard recurrence={recurrence} />
        <section className="recur-card" style={{ flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 72 }}>
          <Icon icon={recurrence.active ? 'PlayCircle' : 'PauseCircle'} style={{ color: recurrence.active ? 'var(--primary)' : 'var(--on-surface-variant)' }} />
          <div className="grow stack">
            <span className="title-medium">{t('common_active')}</span>
            <span className="body-medium on-surface-variant">{t(recurrence.active ? 'recur_active_on' : 'recur_active_off')}</span>
          </div>
          {editable ? <Switch checked={recurrence.active} onChange={setActive} disabled={busy} label={t('common_active')} /> : null}
        </section>
        {!editable ? <InfoBanner text={t('recur_web_only')} /> : null}
        {recurrence.transactions.length > 1 ? <PartsCard recurrence={recurrence} /> : null}
        <DetailCard title={t('recur_section_schedule')}>
          {recurrence.repetitions.map((repetition, i) => (
            <div key={repetition.id ?? i}>
              <LabeledValue label={t('recur_field_repetition')} value={repetitionTextOf(repetition)} icon="EventRepeat" />
              <LabeledValue label={t('recur_field_weekend')} value={weekendLabel(repetition.weekend)} icon="Weekend" />
            </div>
          ))}
          <LabeledValue label={t('recur_field_first_date')} value={formatDate(recurrence.firstDate)} icon="Event" />
          <LabeledValue label={t('recur_section_end')} value={endConditionText(recurrence.repeatUntil, recurrence.nrOfRepetitions)} icon="SportsScore" />
          {recurrence.latestDate ? <LabeledValue label={t('recur_latest_date')} value={formatDate(recurrence.latestDate)} icon="History" /> : null}
          <LabeledValue label={t('recur_field_apply_rules')} value={t(recurrence.applyRules ? 'common_yes' : 'common_no')} icon="AutoFixHigh" />
          <hr className="recur-divider" style={{ margin: '8px 0' }} />
          <h3 className="title-small on-surface-variant" style={{ margin: 0 }}>
            {t('recur_next_occurrences')}
          </h3>
          {!recurrence.active ? (
            <p className="body-medium on-surface-variant" style={{ margin: '8px 0' }}>
              {t('recur_no_occurrences_inactive')}
            </p>
          ) : upcoming.length === 0 ? (
            <p className="body-medium on-surface-variant" style={{ margin: '8px 0' }}>
              {t('recur_no_occurrences')}
            </p>
          ) : (
            upcoming.map((date) => (
              <div key={date} className="recur-occurrence">
                <Icon icon="EventAvailable" size={20} style={{ color: 'var(--primary)' }} />
                <div className="grow stack">
                  <span className="body-large">{formatDate(date)}</span>
                  <span className="body-small on-surface-variant">{capitalize(weekdayName(dayOfWeek(date)))}</span>
                </div>
                <StatusPill text={formatRelativeDays(date, today)} variant="secondary" />
              </div>
            ))
          )}
          {/* Not for a paused recurrence: the server would create nothing. */}
          {recurrence.active ? (
            <>
              <div style={{ paddingTop: 8 }}>
                <Button variant="tonal" icon="AddTask" disabled={busy} onClick={() => setTriggerStart(defaultTriggerDate(recurrence, today, createdDates, triggeredDates))}>
                  {t('recur_trigger_action')}
                </Button>
              </div>
              <span className="body-small on-surface-variant">{t('recur_trigger_hint')}</span>
            </>
          ) : null}
        </DetailCard>
        {recurrence.notes?.trim() ? (
          <DetailCard title={t('common_notes')}>
            <span className="body-large" style={{ whiteSpace: 'pre-line' }}>
              {recurrence.notes}
            </span>
          </DetailCard>
        ) : null}
        <div className="recur-created-header">
          <SectionHeader title={t('recur_created_transactions')} />
        </div>
        {created.status === 'error' ? (
          <PagingFooter loading={false} error={created.error} onRetry={created.reload} />
        ) : created.status === 'success' && created.items.length === 0 && !created.hasMore ? (
          <div className="row gap-16" style={{ padding: '12px 4px' }}>
            <Icon icon="ReceiptLong" style={{ color: 'var(--on-surface-variant)' }} />
            <span className="body-medium on-surface-variant">{t('recur_created_empty')}</span>
          </div>
        ) : (
          <>
            {created.items.length > 0 ? (
              <div className="lp-list">
                {created.items.map((g) => (
                  <TransactionListItem key={g.id} group={g} showDate onClick={() => navigate(paths.transaction(g.id))} />
                ))}
              </div>
            ) : null}
            <PagingFooter loading={created.status === 'loading' || created.loadingMore} error={created.moreError} onRetry={created.loadMore} />
            <div ref={moreRef} />
          </>
        )}
      </div>
    );
  }

  const triggerDescription = recurrence ? (recurrence.transactions.length === 1 && recurrence.transactions[0].description.trim() ? recurrence.transactions[0].description : recurrence.title) : '';
  const amount = recurrence ? recurrenceAmount(recurrence) : null;

  return (
    <Screen
      title={recurrence?.title ?? t('recur_detail_title')}
      onBack={() => {
        if (!blockLeaving) goBack(navigate, paths.recurrences());
      }}
      actions={
        recurrence ? (
          <>
            <IconButton
              icon="Edit"
              label={t('common_edit')}
              tone="on-surface"
              disabled={busy}
              onClick={() => (isEditableInApp(recurrence) ? navigate(paths.editRecurrence(recurrence.id), { state: { fromDetail: true } }) : setShowWebOnly(true))}
            />
            <OverflowMenu items={[{ label: t('recur_delete'), icon: 'DeleteOutline', danger: true, disabled: busy, onClick: () => setShowDelete(true) }]} />
          </>
        ) : undefined
      }
    >
      <div className="recur-busy">{busy ? <div className="lp-linear-progress" /> : null}</div>
      {content}

      {showDelete && recurrence ? (
        <ConfirmDialog
          title={t('recur_delete_title')}
          text={t('recur_delete_text', recurrence.title)}
          confirmLabel={t('common_delete')}
          destructive
          icon="DeleteForever"
          onConfirm={() => {
            setShowDelete(false);
            remove();
          }}
          onDismiss={() => setShowDelete(false)}
        />
      ) : null}

      {triggerStart && recurrence ? (
        <TriggerDateDialog
          title={recurrence.title}
          latestDate={recurrence.latestDate}
          initialDate={triggerStart}
          today={today}
          issueOf={(date) => triggerDateIssue(recurrence, date, createdDates, triggeredDates)}
          onDismiss={() => setTriggerStart(null)}
          onContinue={(date) => {
            setTriggerStart(null);
            setTriggerConfirm(date);
          }}
        />
      ) : null}

      {triggerConfirm && recurrence && amount ? (
        <ConfirmDialog
          title={t('recur_trigger_confirm_title')}
          text={t('recur_trigger_confirm_text', triggerDescription, amount.currency ? money(amount.amount, amount.currency) : amount.amount.toString(), formatDate(triggerConfirm))}
          confirmLabel={t('recur_trigger_confirm')}
          icon="AddTask"
          onConfirm={() => {
            const date = triggerConfirm;
            setTriggerConfirm(null);
            trigger(date);
          }}
          onDismiss={() => setTriggerConfirm(null)}
        />
      ) : null}

      {showWebOnly ? (
        <Dialog
          icon="Info"
          title={t('recur_web_only_title')}
          onDismiss={() => setShowWebOnly(false)}
          narrow
          actions={
            <Button variant="text" onClick={() => setShowWebOnly(false)}>
              {t('common_ok')}
            </Button>
          }
        >
          {t('recur_web_only')}
        </Dialog>
      ) : null}
    </Screen>
  );
}

/** Type, amount, own description, accounts and classification on a container tinted by the transaction type. */
function HeaderCard({ recurrence }: { recurrence: Recurrence }) {
  const type = recurrence.type;
  const amount = recurrenceAmount(recurrence);
  const tx = recurrence.transactions[0];
  return (
    <section className={`recur-header ${typeClass(type)}`}>
      <div className="row" style={{ gap: 6 }}>
        <Icon icon={transactionTypeIcon(type)} size={18} />
        <span className="label-large grow">{transactionTypeLabel(type)}</span>
        {!recurrence.active ? <StatusPill text={t('recur_paused')} icon="PauseCircle" /> : null}
      </div>
      {amount.currency ? <MoneyText amount={amount.amount} currency={amount.currency} type={type} color="inherit" className="amount-hero" /> : null}
      {recurrence.description?.trim() ? <span className="body-medium">{recurrence.description}</span> : null}
      {tx ? (
        <>
          <AccountsLine tx={tx} />
          {tx.description !== recurrence.title ? (
            <span className="body-medium" style={{ opacity: 0.85 }}>
              {t('recur_tx_description_value', tx.description)}
            </span>
          ) : null}
          <ClassificationChips tx={tx} />
        </>
      ) : null}
    </section>
  );
}

function AccountsLine({ tx }: { tx: RecurrenceTransaction }) {
  return (
    <div className="recur-accounts">
      <span>{accountDisplayName(tx.sourceName)}</span>
      <Icon icon="ArrowForward" size={18} label={t('recur_to')} />
      <span>{accountDisplayName(tx.destinationName)}</span>
    </div>
  );
}

function ClassificationChips({ tx }: { tx: RecurrenceTransaction }) {
  const chips: { icon: IconName; text: string }[] = [];
  if (tx.categoryName?.trim()) chips.push({ icon: 'Category', text: tx.categoryName });
  if (tx.budgetName?.trim()) chips.push({ icon: 'DonutLarge', text: tx.budgetName });
  if (tx.subscriptionName?.trim()) chips.push({ icon: 'EventRepeat', text: tx.subscriptionName });
  for (const tag of tx.tags.filter((x) => x.trim())) chips.push({ icon: 'Sell', text: tag });
  if (chips.length === 0) return null;
  return (
    <div className="row wrap" style={{ gap: '6px 8px', paddingTop: 4 }}>
      {chips.map((c, i) => (
        <StatusPill key={`${c.icon}-${c.text}-${i}`} text={c.text} icon={c.icon} variant="on-header" />
      ))}
    </div>
  );
}

/** The parts (transactions) of a split recurrence, read-only. */
function PartsCard({ recurrence }: { recurrence: Recurrence }) {
  return (
    <DetailCard title={t('recur_parts')}>
      {recurrence.transactions.map((tx, i) => (
        <div key={tx.id ?? i}>
          {i > 0 ? <hr className="recur-divider" style={{ margin: 0 }} /> : null}
          <div className="row gap-12" style={{ padding: '8px 0' }}>
            <div className="grow stack" style={{ minWidth: 0 }}>
              <span className="body-large ellipsis">{tx.description}</span>
              <span className="body-small on-surface-variant ellipsis">{t('recur_from_to', accountDisplayName(tx.sourceName), accountDisplayName(tx.destinationName))}</span>
            </div>
            {tx.currency ? <MoneyText amount={tx.amount} currency={tx.currency} type={recurrence.type} className="amount-list" /> : null}
          </div>
        </div>
      ))}
    </DetailCard>
  );
}

const ISSUE_KEYS: Record<TriggerDateIssue, string> = {
  INACTIVE: 'recur_trigger_issue_inactive',
  BEFORE_FIRST_DATE: 'recur_trigger_issue_before_first',
  ALREADY_PROCESSED: 'recur_trigger_issue_processed',
  AFTER_END: 'recur_trigger_issue_after_end',
  NOT_SCHEDULED: 'recur_trigger_issue_not_scheduled',
  ALREADY_CREATED: 'recur_trigger_issue_created',
};

/**
 * First step of "Vytvořit teď": the occurrence date (changeable) and a warning when the server will most likely create
 * nothing for it. Continue leads to the confirmation.
 */
function TriggerDateDialog({
  title,
  latestDate,
  initialDate,
  today,
  issueOf,
  onDismiss,
  onContinue,
}: {
  title: string;
  latestDate: LocalDate | null;
  initialDate: LocalDate;
  today: LocalDate;
  issueOf: (date: LocalDate) => TriggerDateIssue | null;
  onDismiss: () => void;
  onContinue: (date: LocalDate) => void;
}) {
  const [date, setDate] = useState(initialDate);
  const valid = isValidLocalDate(date);
  const issue = valid ? issueOf(date) : null;
  const issueText =
    issue === 'ALREADY_PROCESSED' ? (latestDate ? t('recur_trigger_issue_processed', formatDate(latestDate)) : t('recur_trigger_issue_not_scheduled')) : issue ? t(ISSUE_KEYS[issue]) : null;
  const kind = date < today ? 'recur_trigger_kind_past' : date === today ? 'recur_trigger_kind_today' : 'recur_trigger_kind_upcoming';
  return (
    <Dialog
      icon="AddTask"
      title={t('recur_trigger_dialog_title')}
      onDismiss={onDismiss}
      narrow
      actions={
        <>
          <Button variant="text" onClick={onDismiss} data-skip-focus>
            {t('common_cancel')}
          </Button>
          <Button variant="text" disabled={!valid} onClick={() => onContinue(date)}>
            {t('recur_trigger_continue')}
          </Button>
        </>
      }
    >
      <div className="stack gap-12">
        <span className="body-medium">{t('recur_trigger_dialog_text', title)}</span>
        <TextField
          type="date"
          label={t('recur_trigger_field_date')}
          value={date}
          onChange={setDate}
          leadingIcon="EditCalendar"
          labelBackground="var(--surface-container-high)"
          aria-label={t('recur_trigger_change_date')}
          supportingText={valid ? `${t('recur_trigger_date_value', formatDate(date), weekdayName(dayOfWeek(date)))} · ${t(kind)}` : undefined}
        />
        {issueText ? (
          <div className="recur-issue" role="status">
            <Icon icon="WarningAmber" size={20} />
            <span className="body-medium">{issueText}</span>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
