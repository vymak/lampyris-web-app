/*
 * Small building blocks shared by the budget screens (Android: ui/budgets/BudgetComponents.kt).
 */
import type { Currency, Money } from '@/domain/models';
import { tp, t } from '@/i18n/i18n';
import type { Big } from '@/lib/decimal';
import { Icon } from '@/ui/Icon';
import { useMoneyString } from '@/ui/components/Money';

/** A thin indeterminate progress bar under the period selector while another period loads. */
export function UpdatingIndicator({ visible }: { visible: boolean }) {
  return <div className="lpb-updating">{visible ? <div className="lp-linear-progress" role="progressbar" aria-label={t('common_loading')} /> : null}</div>;
}

/**
 * "Zbývá 21 dní, tj. 476 Kč na den" in a tonal pill (or "Limit je vyčerpaný…" when nothing is left). Shown only while
 * the period contains today.
 */
export function DaysLeftChip({ daysLeft, perDay, currency }: { daysLeft: number | null; perDay: Big | null; currency: Currency }) {
  const money = useMoneyString();
  if (daysLeft === null || daysLeft <= 0) return null;
  const text = perDay ? tp('budgets_days_left_per_day', daysLeft, daysLeft, money(perDay, currency)) : tp('budgets_days_left_exhausted', daysLeft, daysLeft);
  return (
    <div className="lpb-days-left">
      <Icon icon="Schedule" size={18} />
      <span>{text}</span>
    </div>
  );
}

/** "Další měny: 50,00 € · 12,00 $" for spending outside the main currency; nothing when there is none. */
export function OtherCurrenciesText({ items, className, style }: { items: Money[]; className?: string; style?: React.CSSProperties }) {
  const money = useMoneyString();
  if (items.length === 0) return null;
  return (
    <div className={`body-small ${className ?? 'on-surface-variant'}`} style={style}>
      {t('budgets_other_currencies', items.map((m) => money(m.amount, m.currency)).join(' · '))}
    </div>
  );
}
