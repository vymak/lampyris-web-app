/*
 * The summary hero and one piggy bank card (Android: ui/piggybanks/PiggyBankCards.kt).
 */
import { Fragment, type ReactNode } from 'react';
import type { Currency } from '@/domain/models';
import type { LocalDate } from '@/lib/dates';
import { formatDate, formatRelativeDays } from '@/format/date';
import { formatPercent } from '@/format/money';
import { t, tp } from '@/i18n/i18n';
import { Icon, type IconName } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { CircleIcon, HeroCard } from '@/ui/components/Cards';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { BudgetProgressBar, ProgressRing } from '@/ui/charts/Progress';
import type { PiggyBankUi, PiggyBanksSummary } from './piggyBanks';

/** Colour of a reached goal (tertiary, as on Android). */
export const REACHED_COLOR = 'var(--tertiary)';

/** Hero card with the total saved and the progress towards all targets (one currency). */
export function PiggyBanksSummaryCard({ summary }: { summary: PiggyBanksSummary }) {
  const secondary = { opacity: 0.78 };
  const { fraction, savedTowardsTargets: towards, targetTotal } = summary;
  const percentText = fraction !== null ? formatPercent(Math.floor(fraction * 100)) : null;
  const countText = tp('piggy_count', summary.count);
  // "3 pokladničky · 2 s cílem": the goal progress counts only the piggy banks with a target.
  const withTargetText = fraction !== null && summary.withTargetCount < summary.count ? tp('piggy_summary_with_target', summary.withTargetCount) : null;
  const reachedText = summary.reachedCount > 0 ? tp('piggy_reached_count', summary.reachedCount) : null;
  return (
    <HeroCard>
      <div className="title-small" style={secondary}>{t('piggy_summary_saved')}</div>
      <div style={{ marginTop: 4 }}>
        <MoneyText amount={summary.saved} currency={summary.currency} className="amount-hero" />
      </div>
      {fraction !== null && towards && targetTotal && percentText ? (
        <>
          <div className="row" style={{ marginTop: 20 }}>
            <span className="label-large grow" style={secondary}>{t('piggy_summary_goals')}</span>
            <span className="label-large tnum">{percentText}</span>
          </div>
          <div style={{ marginTop: 8 }}>
            <BudgetProgressBar fraction={fraction} color="var(--primary)" label={t('piggy_summary_progress_description', percentText)} />
          </div>
          <div style={{ marginTop: 8 }}>
            <MoneyText amount={towards} currency={summary.currency} className="amount-small" />
            <span className="body-medium" style={secondary}> {t('piggy_amount_of')} </span>
            <MoneyText amount={targetTotal} currency={summary.currency} className="amount-small" style={secondary} />
          </div>
        </>
      ) : null}
      <div className="body-medium" style={{ ...secondary, marginTop: 16 }}>
        {[countText, withTargetText, reachedText].filter(Boolean).join(' · ')}
      </div>
      {summary.hasOtherCurrencies ? (
        <div className="body-small" style={{ ...secondary, marginTop: 4 }}>
          {t('piggy_summary_other_currencies')}
        </div>
      ) : null}
    </HeroCard>
  );
}

/** The progress ring with the percentage (a check when reached), or a savings icon without a target. */
export function ProgressIndicator({ item, size = 64 }: { item: PiggyBankUi; size?: number }) {
  if (item.fraction === null) {
    return <CircleIcon icon="Savings" size={size} background="var(--secondary-container)" color="var(--on-secondary-container)" />;
  }
  return (
    <ProgressRing
      fraction={item.fraction}
      size={size}
      stroke={Math.round((size * 7) / 64)}
      color={item.reached ? REACHED_COLOR : 'var(--primary)'}
      track={item.reached ? 'var(--tertiary-container)' : 'var(--surface-container-highest)'}
      label={item.reached ? t('piggy_goal_reached') : formatPercent(item.percent ?? 0)}
    >
      {item.reached ? (
        <Icon icon="Check" size={Math.round((size * 28) / 64)} style={{ color: REACHED_COLOR }} />
      ) : (
        <span className="label-large tnum" aria-hidden>
          {formatPercent(item.percent ?? 0)}
        </span>
      )}
    </ProgressRing>
  );
}

function DetailLine({ icon, children, color, maxLines = 2 }: { icon: IconName; children: ReactNode; color: string; maxLines?: number }) {
  return (
    <div className="row" style={{ gap: 10, color }}>
      <Icon icon={icon} size={18} />
      <span className="body-medium" style={{ display: '-webkit-box', WebkitLineClamp: maxLines, WebkitBoxOrient: 'vertical', overflow: 'hidden', whiteSpace: 'pre-line' }}>
        {children}
      </span>
    </div>
  );
}

function Details({ item, today, currency }: { item: PiggyBankUi; today: LocalDate; currency: Currency }) {
  const money = useMoneyString();
  const piggy = item.piggyBank;
  const variant = 'var(--on-surface-variant)';
  const lines: ReactNode[] = [];
  const targetDate = piggy.targetDate;
  if (targetDate && !item.reached && item.fraction !== null) {
    lines.push(
      <DetailLine icon="Event" color={item.targetDatePassed ? 'var(--warning)' : variant}>
        {t('piggy_target_date', formatDate(targetDate), formatRelativeDays(targetDate, today))}
      </DetailLine>,
    );
  }
  if (item.monthlyNeeded) {
    lines.push(
      <DetailLine icon="TrendingUp" color="var(--on-surface)">
        {t('piggy_save_monthly', money(item.monthlyNeeded, currency))}
      </DetailLine>,
    );
  } else if (item.leftToSave && item.leftToSave.gt(0)) {
    lines.push(
      <DetailLine icon="Flag" color={variant}>
        {t('piggy_left_to_save', money(item.leftToSave, currency))}
      </DetailLine>,
    );
  }
  if (piggy.accounts.length === 1) {
    lines.push(
      <DetailLine icon="AccountBalance" color={variant}>
        {piggy.accounts[0].accountName}
      </DetailLine>,
    );
  } else if (piggy.accounts.length > 1) {
    lines.push(
      <div className="row align-start" style={{ gap: 10, color: variant }}>
        <Icon icon="AccountBalance" size={18} style={{ marginTop: 1 }} />
        <div className="grow stack" style={{ gap: 2, minWidth: 0 }}>
          {piggy.accounts.map((a) => (
            <div key={a.accountId} className="row gap-8">
              <span className="body-medium grow ellipsis">{a.accountName}</span>
              <MoneyText amount={a.currentAmount} currency={currency} className="amount-small" color={variant} />
            </div>
          ))}
        </div>
      </div>,
    );
  }
  if (piggy.notes?.trim()) {
    lines.push(
      <DetailLine icon="Notes" color={variant} maxLines={3}>
        {piggy.notes}
      </DetailLine>,
    );
  }
  if (lines.length === 0) return null;
  return (
    <div className="stack gap-8" style={{ marginTop: 16, padding: '12px 14px', borderRadius: 'var(--shape-md)', background: 'var(--surface-container-high)' }}>
      {lines.map((line, i) => (
        <Fragment key={i}>{line}</Fragment>
      ))}
    </div>
  );
}

/**
 * One piggy bank: progress ring (or a savings icon without a target), name, saved of target, target date with the
 * monthly amount needed, linked accounts, notes and the add/withdraw actions (only those that can succeed).
 *
 * Desktop (web only): [onOpen] makes a click anywhere on the card (outside its buttons) open its detail beside the
 * list; for the keyboard the name becomes that button (the row of the list's arrow keys). [selected] highlights the
 * card whose detail or editor is open.
 */
export function PiggyBankCard({
  item, today, onAdd, onWithdraw, onEdit, onOpen, selected,
}: { item: PiggyBankUi; today: LocalDate; onAdd: () => void; onWithdraw: () => void; onEdit?: () => void; onOpen?: () => void; selected?: boolean }) {
  const piggy = item.piggyBank;
  const currency = piggy.currency;
  const target = piggy.targetAmount && piggy.targetAmount.gt(0) ? piggy.targetAmount : null;
  const variant = 'var(--on-surface-variant)';
  return (
    <div
      className={`lp-card${onOpen ? ' clickable' : ''}`}
      aria-current={selected ? 'true' : undefined}
      onClick={
        onOpen
          ? (e) => {
              // The card's own buttons (add, withdraw, edit) keep their action.
              if (!(e.target as HTMLElement).closest('button, a')) onOpen();
            }
          : undefined
      }
    >
      <div style={{ padding: 20 }}>
        <div className="row" style={{ gap: 16 }}>
          <ProgressIndicator item={item} />
          <div className="grow" style={{ minWidth: 0 }}>
            {onOpen ? (
              <button
                type="button"
                data-row
                className="title-medium clamp-2"
                aria-label={`${piggy.name}, ${t('common_open_detail')}`}
                onClick={onOpen}
                style={{ border: 0, padding: 0, margin: 0, background: 'none', color: 'inherit', fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer', borderRadius: 4 }}
              >
                {piggy.name}
              </button>
            ) : (
              <div className="title-medium clamp-2">{piggy.name}</div>
            )}
            <div style={{ marginTop: 4 }}>
              {target ? (
                <>
                  <MoneyText amount={piggy.currentAmount} currency={currency} className="amount-list" color={item.reached ? REACHED_COLOR : undefined} />
                  <span className="body-medium" style={{ color: variant }}> {t('piggy_amount_of')} </span>
                  <MoneyText amount={target} currency={currency} className="amount-small" color={variant} />
                </>
              ) : (
                <>
                  <MoneyText amount={piggy.currentAmount} currency={currency} className="amount-list" />
                  <div className="body-small" style={{ color: variant }}>{t('piggy_no_target')}</div>
                </>
              )}
            </div>
            {item.reached ? (
              <div className="row label-large" style={{ gap: 6, marginTop: 6, color: REACHED_COLOR }}>
                <Icon icon="Celebration" size={16} />
                {t('piggy_goal_reached')}
              </div>
            ) : null}
          </div>
          {onEdit ? (
            <IconButton icon="Edit" label={t('piggy_edit_description', piggy.name)} onClick={onEdit} style={{ alignSelf: 'flex-start', margin: '-8px -8px 0 0', color: variant }} />
          ) : null}
        </div>
        <Details item={item} today={today} currency={currency} />
        {item.canAdd || item.canWithdraw ? (
          <div className="row gap-8" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
            {item.canWithdraw ? (
              <Button variant="outlined" icon="Remove" onClick={onWithdraw} aria-label={t('piggy_withdraw_description', piggy.name)}>
                {t('piggy_withdraw')}
              </Button>
            ) : null}
            {item.canAdd ? (
              <Button variant="tonal" icon="Add" onClick={onAdd} aria-label={t('piggy_add_description', piggy.name)}>
                {t('common_add')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
