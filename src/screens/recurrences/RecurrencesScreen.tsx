/*
 * Recurring transactions ("Opakované transakce"), Android: ui/recurrences/RecurrencesScreen.kt: a monthly estimate of
 * the active ones, the active recurrences sorted by the next occurrence and the paused ones dimmed in their own
 * section. The FAB "Nová opakovaná" opens the editor; a row opens the detail. On desktop (web only) both open in the
 * pane beside the list (MasterDetail).
 */
import { useNavigate } from 'react-router';
import { useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import type { Currency, TransactionType } from '@/domain/models';
import { formatDateShort, formatRelativeDays } from '@/format/date';
import { today as todayDate, type LocalDate } from '@/lib/dates';
import type { Big } from '@/lib/decimal';
import { t, tp } from '@/i18n/i18n';
import { Icon, type IconName } from '@/ui/Icon';
import { Button, Fab } from '@/ui/components/Buttons';
import { SectionHeader } from '@/ui/components/Cards';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { useSelectedDetail } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { EmptyState, ErrorState, Skeleton } from '@/ui/components/States';
import { TransactionTypeIcon } from '@/ui/components/TransactionList';
import { goBack } from './RecurrenceComponents';
import { buildRecurrencesData, type RecurrenceItem, type RecurrenceMonthlyTotals } from './recurrenceLogic';
import { repetitionTextOf } from './recurrenceTexts';
import './recurrences.css';

export default function RecurrencesScreen() {
  const navigate = useNavigate();
  const selected = useSelectedDetail();
  const loaded = useLoad(async (source) => {
    // The primary currency is only the fallback and the order of the totals, so a failure is not fatal.
    const [primary, recurrences] = await Promise.all([source.firefly.primaryCurrency().catch(() => null), source.management.recurrences()]);
    return buildRecurrencesData(recurrences, todayDate(), primary);
  }, []);
  const data = loaded.data;
  const add = () => navigate(paths.newRecurrence());

  let content;
  if (loaded.state.status === 'error' && !data) {
    content = <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />;
  } else if (!data) {
    content = (
      <div className="recur-list" aria-busy="true" aria-label={t('common_loading')}>
        <Skeleton height={184} radius={16} />
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} height={88} radius={16} />
        ))}
      </div>
    );
  } else if (data.active.length === 0 && data.inactive.length === 0) {
    content = (
      <EmptyState
        icon="EventRepeat"
        title={t('recur_empty_title')}
        message={t('recur_empty_message')}
        action={
          <Button variant="tonal" icon="Add" onClick={add}>
            {t('recur_add')}
          </Button>
        }
      />
    );
  } else {
    content = (
      <div className="recur-list">
        <SummaryCard totals={data.totals} activeCount={data.active.filter((i) => !i.finished).length} />
        {data.active.length === 0 ? (
          <p className="body-large on-surface-variant" style={{ margin: 0, padding: '16px 4px' }}>
            {t('recur_no_active')}
          </p>
        ) : (
          <>
            <SectionHeader title={t('common_active')} />
            {data.active.map((item) => (
              <RecurrenceRow key={item.recurrence.id} item={item} today={data.today} selected={item.recurrence.id === selected} onClick={() => navigate(paths.recurrence(item.recurrence.id))} />
            ))}
          </>
        )}
        {data.inactive.length > 0 ? (
          <>
            <SectionHeader title={t('recur_section_inactive', data.inactive.length)} />
            {data.inactive.map((item) => (
              <RecurrenceRow key={item.recurrence.id} item={item} today={data.today} selected={item.recurrence.id === selected} onClick={() => navigate(paths.recurrence(item.recurrence.id))} />
            ))}
          </>
        ) : null}
      </div>
    );
  }

  return (
    <Screen title={t('recur_title')} onBack={() => goBack(navigate, paths.more())} fab={<Fab label={t('recur_add')} onClick={add} />}>
      {content}
    </Screen>
  );
}

/**
 * Monthly estimate of the active recurrences in the main (primary) currency: expenses and income normalised to one
 * month by their schedule; other currencies follow as compact lines.
 */
function SummaryCard({ totals, activeCount }: { totals: RecurrenceMonthlyTotals[]; activeCount: number }) {
  const money = useMoneyString();
  const main = totals[0];
  return (
    <section className="recur-summary">
      <div className="row">
        <div className="grow stack">
          <span className="label-large on-surface-variant">{t('recur_summary_title')}</span>
          <span className="title-medium">{tp('recur_active_count', activeCount)}</span>
        </div>
        <Icon icon="EventRepeat" style={{ color: 'var(--primary)' }} />
      </div>
      {main ? (
        <div className="recur-summary-figures">
          <SummaryFigure label={t('recur_summary_expenses')} amount={main.expenses} currency={main.currency} type="WITHDRAWAL" dot="var(--expense)" />
          <SummaryFigure label={t('recur_summary_income')} amount={main.income} currency={main.currency} type="DEPOSIT" dot="var(--income)" />
        </div>
      ) : null}
      {totals.slice(1).map((other) => (
        <span key={other.currency.code} className="body-small on-surface-variant tnum" style={{ marginTop: 8 }}>
          {t('recur_summary_other_currency', other.currency.code, money(other.expenses, other.currency), money(other.income, other.currency))}
        </span>
      ))}
      <hr className="recur-divider" />
      <span className="body-small on-surface-variant">{t('recur_summary_hint')}</span>
    </section>
  );
}

function SummaryFigure({ label, amount, currency, type, dot }: { label: string; amount: Big; currency: Currency; type: TransactionType; dot: string }) {
  return (
    <div className="stack" style={{ gap: 2 }}>
      <span className="row" style={{ gap: 6 }}>
        <span className="recur-dot" style={{ background: dot }} />
        <span className="label-medium on-surface-variant ellipsis">{label}</span>
      </span>
      <MoneyText amount={amount} currency={currency} type={amount.eq(0) ? null : type} className="amount-medium" />
    </div>
  );
}

/** One recurrence: type icon, title, schedule, next occurrence and the amount in the type's colour. */
function RecurrenceRow({ item, today, selected, onClick }: { item: RecurrenceItem; today: LocalDate; selected: boolean; onClick: () => void }) {
  const r = item.recurrence;
  const dimmed = !r.active || item.finished;
  const first = r.repetitions[0];
  const schedule = first ? repetitionTextOf(first) : null;
  const extra = Math.max(r.repetitions.length - 1, 0);
  let status: { icon: IconName; text: string };
  if (!r.active) status = { icon: 'PauseCircle', text: t('recur_paused') };
  else if (item.finished) status = { icon: 'TaskAlt', text: t('recur_finished') };
  else if (item.nextDate) status = { icon: 'Schedule', text: t('recur_next_occurrence', formatRelativeDays(item.nextDate, today), formatDateShort(item.nextDate)) };
  else status = { icon: 'Schedule', text: t('recur_no_upcoming') };
  return (
    <button type="button" data-row className={`recur-row${dimmed ? ' dimmed' : ''}`} aria-current={selected ? 'true' : undefined} onClick={onClick} aria-label={`${r.title}, ${t('common_open_detail')}`}>
      <span className="recur-row-content">
        <TransactionTypeIcon type={r.type} />
        <span className="recur-row-text">
          <span className="title-medium ellipsis">{r.title}</span>
          {schedule ? <span className="body-medium on-surface-variant ellipsis">{extra > 0 ? t('recur_schedule_more', schedule, extra) : schedule}</span> : null}
          <span className="recur-status">
            <Icon icon={status.icon} size={14} />
            <span>{status.text}</span>
          </span>
        </span>
        <MoneyText amount={item.amount} currency={item.currency} type={r.type} className="amount-list" />
      </span>
    </button>
  );
}
