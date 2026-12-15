/*
 * Transaction rows and day headers (Android: ui/components/TransactionListItem.kt), plus a day-grouped list.
 */
import { Fragment } from 'react';
import type { TransactionGroup, TransactionType } from '@/domain/models';
import { counterpartyText, displayTitle, groupSignedAmount, isSplit, totalAmount } from '@/domain/transactions';
import { dateOf, today, type LocalDate } from '@/lib/dates';
import { ZERO } from '@/lib/decimal';
import { formatDateShort, formatDayHeader } from '@/format/date';
import { t } from '@/i18n/i18n';
import { CircleIcon, SplitBadge } from './Cards';
import { MoneyText, colorForType, containerForType } from './Money';
import { transactionTypeIcon, transactionTypeLabel } from './labels';
import type { ReactNode } from 'react';

export function TransactionTypeIcon({ type, size = 40 }: { type: TransactionType; size?: number }) {
  const c = containerForType(type);
  return <CircleIcon icon={transactionTypeIcon(type)} size={size} background={c.background} color={c.color} label={transactionTypeLabel(type)} />;
}

export interface TransactionListItemProps {
  group: TransactionGroup;
  onClick: () => void;
  /** Account whose view the amount shows (signed, + for money in). */
  perspectiveAccountId?: string | null;
  showDate?: boolean;
  /** Its detail is open beside the list (desktop). */
  selected?: boolean;
}

export function TransactionListItem({ group, onClick, perspectiveAccountId, showDate, selected }: TransactionListItemProps) {
  const first = group.splits[0];
  const type = first.type;
  const counterparty = counterpartyText(first, perspectiveAccountId);
  const categories = [...new Set(group.splits.map((s) => s.categoryName).filter((c): c is string => !!c && !!c.trim()))];
  const categoryText = categories.length > 1 ? t('common_multiple_categories') : (categories[0] ?? null);
  const supporting = [counterparty, categoryText, showDate ? formatDateShort(dateOf(first.date)) : null].filter(Boolean).join(' · ');
  const foreign = first.foreignAmount && first.foreignCurrency && !first.foreignAmount.eq(0) ? first : null;

  return (
    <button
      type="button"
      className="lp-list-item"
      onClick={onClick}
      aria-label={`${displayTitle(group)}, ${t('common_open_detail')}`}
      aria-current={selected ? 'true' : undefined}
    >
      <TransactionTypeIcon type={type} />
      <span className="lp-list-item-text">
        <span className="lp-list-item-headline">{displayTitle(group)}</span>
        {supporting ? <span className="lp-list-item-supporting">{supporting}</span> : null}
      </span>
      <span className="lp-list-item-trailing" style={{ gap: 4 }}>
        {perspectiveAccountId ? (
          <MoneyText amount={groupSignedAmount(group, perspectiveAccountId)} currency={first.currency} showPlusSign color={colorForType(type)} className="amount-list" />
        ) : (
          <MoneyText amount={totalAmount(group)} currency={first.currency} type={type} className="amount-list" />
        )}
        {isSplit(group) ? (
          <SplitBadge count={group.splits.length} />
        ) : foreign ? (
          <MoneyText amount={foreign.foreignAmount!} currency={foreign.foreignCurrency!} className="label-medium" color="var(--on-surface-variant)" />
        ) : null}
      </span>
    </button>
  );
}

export function DayHeader({ date, trailing }: { date: LocalDate; trailing?: ReactNode }) {
  return (
    <div className="lp-day-header">
      <span className="lp-day-header-title">{formatDayHeader(date, today())}</span>
      {trailing ? <span className="lp-day-header-total">{trailing}</span> : null}
    </div>
  );
}

/**
 * Transactions grouped by day with a header per day and the day's total (sum of signed amounts in the first
 * transaction's currency), as the Android transaction list shows it.
 */
export function DayGroupedTransactions({
  groups,
  onOpen,
  perspectiveAccountId,
  showDayTotals = true,
}: {
  groups: TransactionGroup[];
  onOpen: (id: string) => void;
  perspectiveAccountId?: string | null;
  showDayTotals?: boolean;
}) {
  const days: { date: LocalDate; items: TransactionGroup[] }[] = [];
  for (const g of groups) {
    const d = dateOf(g.splits[0].date);
    const last = days[days.length - 1];
    if (last && last.date === d) last.items.push(g);
    else days.push({ date: d, items: [g] });
  }
  return (
    <>
      {days.map((day) => {
        const currency = day.items[0].splits[0].currency;
        const total = day.items
          .filter((g) => g.splits[0].currency.code === currency.code)
          .reduce((acc, g) => acc.plus(groupSignedAmount(g, perspectiveAccountId)), ZERO);
        return (
          <Fragment key={day.date}>
            <DayHeader
              date={day.date}
              trailing={showDayTotals ? <MoneyText amount={total} currency={currency} colorBySign showPlusSign={false} /> : undefined}
            />
            <div className="lp-list">
              {day.items.map((g) => (
                <TransactionListItem key={g.id} group={g} perspectiveAccountId={perspectiveAccountId} onClick={() => onOpen(g.id)} />
              ))}
            </div>
          </Fragment>
        );
      })}
    </>
  );
}
