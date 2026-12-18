/*
 * The summary card and the expandable subscription rows (Android: ui/subscriptions/SubscriptionCards.kt).
 */
import type { CSSProperties } from 'react';
import type { PaidDate, Subscription } from '@/domain/models';
import type { LocalDate } from '@/lib/dates';
import { formatDate, formatDateLong, formatRelativeDays } from '@/format/date';
import { formatMaskedMoney, formatPercent } from '@/format/money';
import { t, tp } from '@/i18n/i18n';
import { Icon, type IconName } from '@/ui/Icon';
import { Button } from '@/ui/components/Buttons';
import { Card } from '@/ui/components/Cards';
import { MoneyText, useHideAmounts, useMoneyString } from '@/ui/components/Money';
import { BudgetProgressBar } from '@/ui/charts/Progress';
import { CHART_PALETTE } from '@/ui/charts/Charts';
import {
  type SubscriptionItem, type SubscriptionStatus, type SubscriptionsSummary, frequencyText, isDueSoon, isPlainMonthly, itemHasRange,
  paidFraction, stableColorIndex,
} from './subscriptionMath';
import { formatAmountRange, subscriptionFrequencyLabel, subscriptionSubtitle } from './subscriptionTexts';

// ---------------------------------------------------------------------------------------------------------------
// Summary

/**
 * Totals of the period for the main currency (expected, paid with a progress bar, remaining, overdue warning) and the
 * normalised monthly cost of all active subscriptions; other currencies follow as compact lines.
 */
export function SubscriptionsSummaryCard({ summaries }: { summaries: SubscriptionsSummary[] }) {
  const money = useMoneyString();
  const main = summaries[0];
  if (!main) return null;
  const fraction = paidFraction(main);
  return (
    <Card padding="none">
      <div style={{ padding: 20 }}>
        <div className="label-large on-surface-variant">{t('subs_summary_expected')}</div>
        <div style={{ marginTop: 4 }}>
          <MoneyText amount={main.expected} currency={main.currency} className="amount-large" />
        </div>
        {fraction !== null ? (
          <div style={{ marginTop: 14 }}>
            <BudgetProgressBar fraction={fraction} color="var(--income)" label={t('subs_summary_progress_description', formatPercent(Math.floor(fraction * 100)))} />
          </div>
        ) : null}
        <div className="row" style={{ gap: 16, marginTop: 14, alignItems: 'flex-start' }}>
          <SummaryFigure label={t('subs_summary_paid')} amount={main} kind="paid" dot="var(--income)" />
          <SummaryFigure label={t('subs_summary_remaining')} amount={main} kind="remaining" dot="var(--outline)" />
        </div>
        {main.overdueCount > 0 ? (
          <div className="row gap-8" style={{ marginTop: 12, color: 'var(--error)' }}>
            <Icon icon="ErrorOutline" size={18} />
            <span className="body-medium">{tp('subs_overdue_count', main.overdueCount)}</span>
          </div>
        ) : null}
        <hr className="lp-divider" style={{ margin: '16px 0' }} />
        <div className="row gap-12">
          <div className="grow">
            <div className="label-large on-surface-variant">{t('subs_summary_monthly')}</div>
            <div className="body-small on-surface-variant">{t('subs_summary_yearly', money(main.monthlyTotal.times(12), main.currency))}</div>
          </div>
          <MoneyText amount={main.monthlyTotal} currency={main.currency} className="amount-medium" />
        </div>
        {summaries.slice(1).map((other) => (
          <div key={other.currency.code} className="body-small on-surface-variant tnum" style={{ marginTop: 8 }}>
            {t('subs_summary_other_currency', other.currency.code, money(other.expected, other.currency), money(other.remaining, other.currency), money(other.monthlyTotal, other.currency))}
          </div>
        ))}
      </div>
    </Card>
  );
}

function SummaryFigure({ label, amount, kind, dot }: { label: string; amount: SubscriptionsSummary; kind: 'paid' | 'remaining'; dot: string }) {
  return (
    <div className="grow" style={{ flexBasis: 0, minWidth: 0 }}>
      <div className="row" style={{ gap: 6 }}>
        <span style={{ width: 8, height: 8, borderRadius: 4, background: dot, flex: '0 0 auto' }} />
        <span className="label-medium on-surface-variant ellipsis">{label}</span>
      </div>
      <div style={{ marginTop: 2 }}>
        <MoneyText amount={kind === 'paid' ? amount.paid : amount.remaining} currency={amount.currency} className="amount-list" />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Row

/**
 * One subscription: letter avatar, name, frequency with the next date, amount (or min–max range) and a status chip.
 * Clicking expands the payments of the period (each opens its transaction), further details and an "Upravit" button.
 */
export function SubscriptionCard({
  item,
  expanded,
  today,
  onToggle,
  onOpenTransaction,
  onEdit,
  selected,
}: {
  item: SubscriptionItem;
  expanded: boolean;
  today: LocalDate;
  onToggle: () => void;
  onOpenTransaction: (transactionId: string) => void;
  onEdit?: () => void;
  /** Desktop (web only): its detail or editor is open beside the list. */
  selected?: boolean;
}) {
  const s = item.subscription;
  const inactive = item.status === 'INACTIVE';
  return (
    <div className="lp-card" aria-current={selected ? 'true' : undefined} style={{ background: 'var(--surface-container-low)' }}>
      <button
        type="button"
        data-row
        onClick={onToggle}
        aria-expanded={expanded}
        aria-label={`${s.name}, ${t(expanded ? 'common_collapse' : 'common_expand')}`}
        className="row"
        style={{ width: '100%', border: 0, background: 'none', color: 'inherit', cursor: 'pointer', textAlign: 'left', padding: '14px 12px 14px 16px', gap: 0, borderRadius: 'inherit' }}
      >
        <LetterAvatar name={s.name} muted={inactive} />
        <span className="grow stack" style={{ marginLeft: 14, minWidth: 0 }}>
          <span className="title-medium ellipsis" style={{ color: inactive ? 'var(--on-surface-variant)' : 'var(--on-surface)' }}>{s.name}</span>
          <span className="body-medium clamp-2" style={{ marginTop: 2, color: item.status === 'OVERDUE' ? 'var(--error)' : 'var(--on-surface-variant)' }}>
            {subscriptionSubtitle(item, today)}
          </span>
        </span>
        <span className="stack" style={{ alignItems: 'flex-end', marginLeft: 12, flex: '0 0 auto' }}>
          <SubscriptionAmount subscription={s} className="amount-list" color={inactive ? 'var(--on-surface-variant)' : undefined} />
          {!inactive ? (
            <span style={{ marginTop: 6 }}>
              <StatusChip status={item.status} dueSoon={isDueSoon(item, today)} />
            </span>
          ) : null}
        </span>
        <Icon icon="ExpandMore" style={{ marginLeft: 4, color: 'var(--on-surface-variant)', transform: expanded ? 'rotate(180deg)' : undefined, transition: 'transform 0.2s' }} />
      </button>
      {expanded ? <SubscriptionDetails item={item} today={today} onOpenTransaction={onOpenTransaction} onEdit={onEdit} /> : null}
    </div>
  );
}

export function LetterAvatar({ name, muted, size = 44 }: { name: string; muted: boolean; size?: number }) {
  const accent = muted ? 'var(--on-surface-variant)' : CHART_PALETTE[stableColorIndex(name, CHART_PALETTE.length)];
  const letter = [...name.trim()].find((c) => /[\p{L}\p{N}]/u.test(c))?.toUpperCase() ?? '?';
  return (
    <span
      aria-hidden
      className="title-medium"
      style={{ width: size, height: size, borderRadius: size / 2, flex: '0 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', color: accent, background: `color-mix(in srgb, ${accent} 16%, transparent)` }}
    >
      {letter}
    </span>
  );
}

/** The amount, or "449,00–520,00 Kč" when the minimum and maximum differ; masked while amounts are hidden. */
export function SubscriptionAmount({ subscription, className, color }: { subscription: Subscription; className?: string; color?: string }) {
  const hidden = useHideAmounts();
  if (subscription.amountMin.eq(subscription.amountMax)) {
    return <MoneyText amount={subscription.amountMax} currency={subscription.currency} className={className} color={color} />;
  }
  return (
    <span className={`tnum ${className ?? ''}`} style={{ color, whiteSpace: 'nowrap' }} aria-label={hidden ? t('common_hidden_amount') : undefined}>
      {hidden ? formatMaskedMoney(subscription.currency) : formatAmountRange(subscription.amountMin, subscription.amountMax, subscription.currency)}
    </span>
  );
}

const CHIP_STYLES: Record<SubscriptionStatus, { background: string; color: string; icon: IconName; label: string }> = {
  PAID: { background: 'var(--income-container)', color: 'var(--on-income-container)', icon: 'Check', label: 'subs_status_paid' },
  EXPECTED: { background: 'var(--secondary-container)', color: 'var(--on-secondary-container)', icon: 'Schedule', label: 'subs_status_expected' },
  OVERDUE: { background: 'var(--error-container)', color: 'var(--on-error-container)', icon: 'PriorityHigh', label: 'subs_status_overdue' },
  NOT_DUE: { background: 'var(--surface-container-highest)', color: 'var(--on-surface-variant)', icon: 'EventBusy', label: 'subs_status_not_due' },
  INACTIVE: { background: 'var(--surface-container-highest)', color: 'var(--on-surface-variant)', icon: 'EventBusy', label: 'common_inactive' },
};

/** The status of the period; an expected payment that is [dueSoon] uses the warning colours instead of neutral ones. */
export function StatusChip({ status, dueSoon }: { status: SubscriptionStatus; dueSoon: boolean }) {
  const base = CHIP_STYLES[status];
  const style: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '3px 10px 3px 6px',
    borderRadius: 999,
    background: status === 'EXPECTED' && dueSoon ? 'var(--warning-container)' : base.background,
    color: status === 'EXPECTED' && dueSoon ? 'var(--on-warning-container)' : base.color,
    whiteSpace: 'nowrap',
  };
  return (
    <span style={style} className="label-medium">
      <Icon icon={base.icon} size={14} />
      {t(base.label)}
    </span>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Expanded details

function SubscriptionDetails({ item, today, onOpenTransaction, onEdit }: { item: SubscriptionItem; today: LocalDate; onOpenTransaction: (id: string) => void; onEdit?: () => void }) {
  const money = useMoneyString();
  const s = item.subscription;
  const next = item.nextDate;
  const monthly = item.monthlyCost;
  return (
    <div style={{ padding: '0 16px 14px 16px' }}>
      <hr className="lp-divider" style={{ margin: '0 0 8px' }} />
      {item.paidDates.length ? (
        <>
          <DetailsHeader text={t('subs_paid_header')} />
          {item.paidDates.map((paid, i) => (
            <PaidDateRow key={`${paid.transactionJournalId ?? i}-${paid.date}`} paid={paid} onOpenTransaction={onOpenTransaction} />
          ))}
        </>
      ) : null}
      {item.unpaidDates.length ? (
        <>
          <DetailsHeader text={t('subs_expected_header')} />
          {item.unpaidDates.map((date) => (
            <ExpectedDateRow key={date} date={date} today={today} />
          ))}
        </>
      ) : null}
      {!item.paidDates.length && !item.unpaidDates.length && item.status !== 'INACTIVE' ? (
        <div className="body-medium on-surface-variant" style={{ padding: '8px 0' }}>
          {t('subs_nothing_in_period')}
        </div>
      ) : null}
      <div style={{ height: 4 }} />
      <FactRow label={t('subs_detail_frequency')} value={subscriptionFrequencyLabel(s)} />
      {next && !item.unpaidDates.length ? <FactRow label={t('subs_detail_next')} value={`${formatDate(next)} · ${formatRelativeDays(next, today)}`} /> : null}
      {itemHasRange(item) ? <FactRow label={t('subs_detail_average')} value={money(item.averageAmount, s.currency)} /> : null}
      {monthly && !isPlainMonthly(frequencyText(s.repeatFrequency, s.skip)) ? <FactRow label={t('subs_detail_monthly')} value={money(monthly, s.currency)} /> : null}
      {s.endDate ? <FactRow label={t('subs_detail_end')} value={formatDate(s.endDate)} /> : null}
      {s.notes?.trim() ? (
        <div className="row align-start" style={{ marginTop: 6, gap: 10, color: 'var(--on-surface-variant)' }}>
          <Icon icon="Notes" size={18} label={t('common_notes')} style={{ marginTop: 2 }} />
          <span className="body-medium" style={{ whiteSpace: 'pre-line' }}>{s.notes}</span>
        </div>
      ) : null}
      {onEdit ? (
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
          <Button variant="tonal" icon="Edit" onClick={onEdit} aria-label={t('subs_edit_description', s.name)}>
            {t('common_edit')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function DetailsHeader({ text }: { text: string }) {
  return (
    <div className="label-large on-surface-variant" style={{ padding: '8px 0 2px' }}>
      {text}
    </div>
  );
}

export function PaidDateRow({ paid, onOpenTransaction }: { paid: PaidDate; onOpenTransaction: (id: string) => void }) {
  const groupId = paid.transactionGroupId;
  const content = (
    <>
      <Icon icon="CheckCircle" size={20} style={{ color: 'var(--income)' }} />
      <span className="body-large grow" style={{ marginLeft: 12, textAlign: 'left' }}>{formatDateLong(paid.date)}</span>
      {groupId ? <Icon icon="ChevronRight" style={{ color: 'var(--on-surface-variant)' }} /> : null}
    </>
  );
  const style: CSSProperties = { minHeight: 48, padding: '0 4px', width: '100%', borderRadius: 'var(--shape-sm)' };
  return groupId ? (
    <button type="button" className="row" title={t('subs_open_transaction')} aria-label={`${formatDateLong(paid.date)}, ${t('subs_open_transaction')}`} onClick={() => onOpenTransaction(groupId)} style={{ ...style, border: 0, background: 'none', color: 'inherit', cursor: 'pointer' }}>
      {content}
    </button>
  ) : (
    <div className="row" style={style}>
      {content}
    </div>
  );
}

export function ExpectedDateRow({ date, today }: { date: LocalDate; today: LocalDate }) {
  const overdue = date < today;
  return (
    <div className="row" style={{ minHeight: 44, padding: '0 4px' }}>
      <Icon icon={overdue ? 'ErrorOutline' : 'Schedule'} size={20} style={{ color: overdue ? 'var(--error)' : 'var(--on-surface-variant)' }} />
      <span className="body-large grow" style={{ marginLeft: 12, color: overdue ? 'var(--error)' : 'var(--on-surface)' }}>{formatDateLong(date)}</span>
      <span className="body-small" style={{ color: overdue ? 'var(--error)' : 'var(--on-surface-variant)' }}>{formatRelativeDays(date, today)}</span>
    </div>
  );
}

export function FactRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="row" style={{ padding: '4px 4px', gap: 12 }}>
      <span className="body-medium on-surface-variant grow">{label}</span>
      <span className="amount-small" style={{ color: 'var(--on-surface)', textAlign: 'right' }}>{value}</span>
    </div>
  );
}

