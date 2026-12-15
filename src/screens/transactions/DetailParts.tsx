/*
 * Building blocks of the transaction detail (Android: TransactionDetailScreen.kt — DetailHeader, SplitCard,
 * DetailRow, Pill, DetailSkeleton).
 */
import type { ReactNode } from 'react';
import type { TransactionGroup, TransactionSplit } from '@/domain/models';
import { groupDate, groupType, isSplit } from '@/domain/transactions';
import { Card, CircleIcon } from '@/ui/components/Cards';
import { MoneyText } from '@/ui/components/Money';
import { Skeleton } from '@/ui/components/States';
import { TransactionTypeIcon } from '@/ui/components/TransactionList';
import { accountIcon, accountTypeLabel } from '@/ui/components/labels';
import { Icon, type IconName } from '@/ui/Icon';
import { formatDateLongWithWeekday, formatTime } from '@/format/date';
import { dateOf } from '@/lib/dates';
import { t, tp } from '@/i18n/i18n';
import { accountKind, destinationLabelKey, isOpenableAccount, sourceLabelKey, titleOf, totalsByCurrency } from './detail';

/** A small, non-interactive tonal label (split count, tag, reconciled). */
export function Pill({ icon, text, background, color }: { icon?: IconName; text: string; background: string; color: string }) {
  return (
    <span
      className="label-large"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        minHeight: 32,
        padding: icon ? '0 14px 0 10px' : '0 14px',
        borderRadius: 'var(--shape-full)',
        background,
        color,
        maxWidth: '100%',
      }}
    >
      {icon ? <Icon icon={icon} size={18} /> : null}
      <span className="ellipsis">{text}</span>
    </span>
  );
}

const ReconciledPill = () => (
  <Pill icon="Verified" text={t('common_reconciled')} background="var(--income-container)" color="var(--on-income-container)" />
);

/** Icon, title, amount(s), date and the split or reconciled pill above the split cards. */
export function DetailHeader({ group }: { group: TransactionGroup }) {
  const totals = totalsByCurrency(group);
  const type = groupType(group);
  const date = groupDate(group);
  const dateLong = formatDateLongWithWeekday(dateOf(date));
  const time = formatTime(date);
  const dateText = time ? t('tx_detail_date_time', dateLong, time) : dateLong;
  return (
    <div className="stack" style={{ alignItems: 'center', textAlign: 'center', padding: '8px 0 12px' }}>
      <TransactionTypeIcon type={type} size={72} />
      <h2 className="title-large clamp-2" style={{ margin: '16px 0 0', overflowWrap: 'anywhere' }}>
        {titleOf(group)}
      </h2>
      <div className="stack" style={{ marginTop: 8, alignItems: 'center' }}>
        {totals.map((m, i) => (
          <MoneyText key={m.currency.code} amount={m.amount} currency={m.currency} type={type} className={i === 0 ? 'amount-hero' : 'amount-medium'} style={{ whiteSpace: 'normal' }} />
        ))}
      </div>
      <p className="body-medium on-surface-variant" style={{ margin: '8px 0 0' }}>{dateText}</p>
      {isSplit(group) ? (
        <div style={{ marginTop: 16 }}>
          <Pill
            icon="CallSplit"
            text={`${t('common_split_transaction')} · ${tp('common_splits_count', group.splits.length)}`}
            background="var(--secondary-container)"
            color="var(--on-secondary-container)"
          />
        </div>
      ) : group.splits[0].reconciled ? (
        <div style={{ marginTop: 16 }}>
          <ReconciledPill />
        </div>
      ) : null}
    </div>
  );
}

/**
 * A row of a split card: a tonal round icon, a small label and a value. A button with a chevron when [onClick] is set.
 */
export function DetailRow({
  icon,
  label,
  onClick,
  actionLabel,
  alignTop,
  iconBackground,
  iconColor,
  children,
}: {
  icon: IconName;
  label: string;
  onClick?: () => void;
  /** What a click does, for screen readers ("Otevřít účet"). */
  actionLabel?: string;
  alignTop?: boolean;
  iconBackground?: string;
  iconColor?: string;
  children: ReactNode;
}) {
  const content = (
    <>
      <CircleIcon icon={icon} size={40} background={iconBackground} color={iconColor} />
      <span className="lp-list-item-text" style={alignTop ? { paddingTop: 2 } : undefined}>
        <span className="label-medium on-surface-variant">{label}</span>
        <span className="body-large" style={{ marginTop: 2, overflowWrap: 'anywhere' }}>{children}</span>
      </span>
      {onClick ? <Icon icon="ChevronRight" style={{ color: 'var(--on-surface-variant)', alignSelf: 'center' }} /> : null}
    </>
  );
  const style = { padding: '10px 20px', gap: 16, minHeight: 56, alignItems: alignTop ? 'flex-start' : 'center', background: 'transparent', borderRadius: 0 } as const;
  if (onClick) {
    return (
      <button type="button" className="lp-list-item plain" style={style} onClick={onClick} title={actionLabel}>
        {content}
      </button>
    );
  }
  return (
    <div className="lp-list-item plain" style={style}>
      {content}
    </div>
  );
}

function AccountRow({ label, name, id, typeName, onOpenAccount }: { label: string; name: string | null; id: string | null; typeName: string | null; onOpenAccount: (id: string) => void }) {
  const kind = accountKind(typeName);
  const displayName = kind.type === 'CASH' ? accountTypeLabel('CASH') : name?.trim() ? name : t('common_unknown');
  const openableId = id && isOpenableAccount(kind.type) ? id : null;
  const liability = kind.type === 'LIABILITY';
  return (
    <DetailRow
      icon={accountIcon(kind.type, null, kind.liabilityType)}
      label={label}
      onClick={openableId ? () => onOpenAccount(openableId) : undefined}
      actionLabel={t('tx_detail_open_account')}
      iconBackground={liability ? 'var(--tertiary-container)' : undefined}
      iconColor={liability ? 'var(--on-tertiary-container)' : undefined}
    >
      <span className="clamp-2">{displayName}</span>
    </DetailRow>
  );
}

export interface DetailNavigation {
  onOpenAccount: (id: string) => void;
  onOpenCategory: (id: string) => void;
  onOpenBudget: (id: string) => void;
}

/** One split: accounts, category, budget, subscription, foreign amount, tags, notes. */
export function SplitCard({ split, index, count, navigation }: { split: TransactionSplit; index: number; count: number; navigation: DetailNavigation }) {
  const tags = split.tags.filter((tag) => tag.trim());
  const foreign = split.foreignAmount && split.foreignCurrency && !split.foreignAmount.eq(0) ? { amount: split.foreignAmount, currency: split.foreignCurrency } : null;
  const categoryId = split.categoryId;
  const budgetId = split.budgetId;
  return (
    <Card padding="none">
      <div style={{ padding: '8px 0' }}>
        {count > 1 ? (
          <>
            <div style={{ padding: '12px 20px 4px' }}>
              <div className="row gap-12">
                <div className="grow stack" style={{ minWidth: 0 }}>
                  <span className="label-large c-primary">{t('tx_detail_split_part', index + 1, count)}</span>
                  <span className="title-medium clamp-2" style={{ marginTop: 2, overflowWrap: 'anywhere' }}>
                    {split.description.trim() || t('tx_detail_no_description')}
                  </span>
                </div>
                <MoneyText amount={split.amount} currency={split.currency} type={split.type} className="amount-list" />
              </div>
              {split.reconciled ? (
                <div style={{ marginTop: 8 }}>
                  <ReconciledPill />
                </div>
              ) : null}
            </div>
            <hr className="lp-divider" style={{ margin: '8px 20px' }} />
          </>
        ) : null}
        <AccountRow
          label={t(sourceLabelKey(split.type))}
          name={split.sourceName}
          id={split.sourceId}
          typeName={split.sourceType}
          onOpenAccount={navigation.onOpenAccount}
        />
        <AccountRow
          label={t(destinationLabelKey(split.type))}
          name={split.destinationName}
          id={split.destinationId}
          typeName={split.destinationType}
          onOpenAccount={navigation.onOpenAccount}
        />
        {split.categoryName?.trim() ? (
          <DetailRow
            icon="Category"
            label={t('common_category')}
            onClick={categoryId ? () => navigation.onOpenCategory(categoryId) : undefined}
            actionLabel={t('tx_detail_open_category')}
          >
            {split.categoryName}
          </DetailRow>
        ) : null}
        {split.budgetName?.trim() ? (
          <DetailRow
            icon="DonutLarge"
            label={t('common_budget')}
            onClick={budgetId ? () => navigation.onOpenBudget(budgetId) : undefined}
            actionLabel={t('tx_detail_open_budget')}
          >
            {split.budgetName}
          </DetailRow>
        ) : null}
        {split.subscriptionName?.trim() ? (
          <DetailRow icon="EventRepeat" label={t('tx_detail_subscription')}>
            {split.subscriptionName}
          </DetailRow>
        ) : null}
        {foreign ? (
          <DetailRow icon="CurrencyExchange" label={t('common_foreign_amount')}>
            <MoneyText amount={foreign.amount} currency={foreign.currency} type={split.type} color="var(--on-surface)" />
          </DetailRow>
        ) : null}
        {tags.length > 0 ? (
          <DetailRow icon="Sell" label={t('common_tags')} alignTop>
            <span className="row wrap" style={{ gap: 8, paddingTop: 6 }}>
              {tags.map((tag) => (
                <Pill key={tag} text={tag} background="var(--surface-container-highest)" color="var(--on-surface)" />
              ))}
            </span>
          </DetailRow>
        ) : null}
        {split.notes?.trim() ? (
          <DetailRow icon="Notes" label={t('common_notes')} alignTop>
            <span style={{ whiteSpace: 'pre-wrap', userSelect: 'text' }}>{split.notes.trim()}</span>
          </DetailRow>
        ) : null}
      </div>
    </Card>
  );
}

/** Placeholder in the shape of the header and one split card. */
export function DetailSkeleton() {
  return (
    <div className="stack" style={{ alignItems: 'center', padding: '16px 0' }} aria-busy="true" aria-label={t('common_loading')}>
      <Skeleton width={72} height={72} radius={36} />
      <Skeleton width="50%" height={22} style={{ marginTop: 20 }} />
      <Skeleton width="60%" height={40} style={{ marginTop: 14 }} />
      <Skeleton width="40%" height={16} style={{ marginTop: 14 }} />
      <Skeleton width="100%" height={280} radius={16} style={{ marginTop: 32 }} />
    </div>
  );
}
