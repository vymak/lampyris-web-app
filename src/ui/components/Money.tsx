/*
 * Amounts (Android: MoneyText.kt). Hide amounts (Settings / the eye on the dashboard) masks every amount.
 */
import type { CSSProperties } from 'react';
import type { Big } from '@/lib/decimal';
import type { Currency, Money, TransactionType } from '@/domain/models';
import { formatMaskedMoney, formatMoney } from '@/format/money';
import { useSettings } from '@/data/settings';
import { t } from '@/i18n/i18n';

export function useHideAmounts(): boolean {
  return useSettings().hideAmounts;
}

const TYPE_COLOR: Partial<Record<TransactionType, string>> = {
  WITHDRAWAL: 'var(--expense)',
  DEPOSIT: 'var(--income)',
  TRANSFER: 'var(--transfer)',
};

/** Color of a transaction type (finance.forType). */
export function colorForType(type: TransactionType): string {
  return TYPE_COLOR[type] ?? 'var(--neutral)';
}

export function containerForType(type: TransactionType): { background: string; color: string } {
  switch (type) {
    case 'WITHDRAWAL':
      return { background: 'var(--expense-container)', color: 'var(--on-expense-container)' };
    case 'DEPOSIT':
      return { background: 'var(--income-container)', color: 'var(--on-income-container)' };
    case 'TRANSFER':
      return { background: 'var(--transfer-container)', color: 'var(--on-transfer-container)' };
    default:
      return { background: 'var(--neutral-container)', color: 'var(--on-neutral-container)' };
  }
}

export interface MoneyTextProps {
  amount: Big;
  currency: Currency;
  /** Expense coral for negative, income mint for positive. */
  colorBySign?: boolean;
  showPlusSign?: boolean;
  /** Withdrawal: "-x" in coral; deposit: "+x" in mint; transfer: as is in cyan; other types neutral. */
  type?: TransactionType | null;
  color?: string;
  className?: string;
  style?: CSSProperties;
}

/** Formats [amount] for display with sign and colour rules; the text form is moneyString(). */
export function resolveMoney(amount: Big, type: TransactionType | null | undefined, showPlusSign: boolean, colorBySign: boolean) {
  let display = amount;
  let plus = showPlusSign;
  let color: string | undefined;
  switch (type) {
    case 'WITHDRAWAL':
      display = amount.abs().neg();
      plus = false;
      color = 'var(--expense)';
      break;
    case 'DEPOSIT':
      display = amount.abs();
      plus = true;
      color = 'var(--income)';
      break;
    case 'TRANSFER':
      color = 'var(--transfer)';
      break;
    case null:
    case undefined:
      if (colorBySign) color = amount.lt(0) ? 'var(--expense)' : amount.gt(0) ? 'var(--income)' : undefined;
      break;
    default:
      color = 'var(--neutral)';
  }
  return { display, plus, color };
}

export function MoneyText({ amount, currency, colorBySign = false, showPlusSign = false, type, color, className, style }: MoneyTextProps) {
  const hidden = useHideAmounts();
  const r = resolveMoney(amount, type, showPlusSign, colorBySign);
  const text = hidden ? formatMaskedMoney(currency) : formatMoney(r.display, currency, r.plus);
  return (
    <span className={`tnum ${className ?? ''}`} style={{ color: color ?? r.color, whiteSpace: 'nowrap', ...style }} aria-label={hidden ? t('common_hidden_amount') : undefined}>
      {text}
    </span>
  );
}

export function MoneyOf({ money, ...rest }: Omit<MoneyTextProps, 'amount' | 'currency'> & { money: Money }) {
  return <MoneyText amount={money.amount} currency={money.currency} {...rest} />;
}

/** Amounts in several currencies joined with " · ". */
export function MoneyList({ items, ...rest }: Omit<MoneyTextProps, 'amount' | 'currency'> & { items: Money[] }) {
  return (
    <>
      {items.map((m, i) => (
        <span key={m.currency.code}>
          {i > 0 ? ' · ' : null}
          <MoneyText amount={m.amount} currency={m.currency} {...rest} />
        </span>
      ))}
    </>
  );
}

/** The text of an amount, respecting Hide amounts. */
export function useMoneyString(): (amount: Big, currency: Currency, showPlusSign?: boolean) => string {
  const hidden = useHideAmounts();
  return (amount, currency, showPlusSign = false) => (hidden ? formatMaskedMoney(currency) : formatMoney(amount, currency, showPlusSign));
}
