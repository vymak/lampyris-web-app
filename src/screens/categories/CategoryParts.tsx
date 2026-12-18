/*
 * Building blocks of the category screens (Android: CategoriesScreen.kt rows, ui/budgets/BudgetComponents.kt
 * groupedShape, OtherCurrenciesText, UpdatingIndicator, PagingFooter).
 */
import type { CSSProperties } from 'react';
import type { Money } from '@/domain/models';
import { t } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { Button } from '@/ui/components/Buttons';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { type CategoryRow, formatShare, initialOf } from './categoryModels';

/** Gap between the rows of a grouped list. */
export const GROUP_GAP = 3;

/** Corners of row [index] of [count]: 24 px outside, 6 px between rows (Material 3 expressive list). */
export function groupedRadius(index: number, count: number): CSSProperties {
  const top = index === 0 ? 24 : 6;
  const bottom = index === count - 1 ? 24 : 6;
  return { borderRadius: `${top}px ${top}px ${bottom}px ${bottom}px` };
}

/** "Další měny: 50,00 € · 12,00 $"; nothing when there are no other currencies. */
export function OtherCurrenciesText({ items, style }: { items: Money[]; style?: CSSProperties }) {
  const money = useMoneyString();
  if (items.length === 0) return null;
  return <div className="body-small on-surface-variant" style={style}>{t('budgets_other_currencies', items.map((m) => money(m.amount, m.currency)).join(' · '))}</div>;
}

/** Round avatar with the first letter of [name] (decorative). */
export function InitialAvatar({ name, color, size = 40, textColor }: { name: string; color: string; size?: number; textColor?: string }) {
  return (
    <span
      aria-hidden
      className="title-medium"
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: color,
        // The chart colours are all dark enough for white text (as the Android luminance check gives).
        color: textColor ?? '#fff',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: '0 0 auto',
        fontWeight: 600,
      }}
    >
      {initialOf(name)}
    </span>
  );
}

/** Thin rounded bar filled to [share] (0..1) in [color]. */
export function ShareBar({ share, color }: { share: number; color: string }) {
  return (
    <div className="grow" style={{ height: 6, borderRadius: 3, background: 'var(--surface-container-highest)', overflow: 'hidden' }}>
      <div style={{ height: '100%', width: `${Math.max(0, Math.min(1, share)) * 100}%`, borderRadius: 3, background: color, transition: 'width 0.3s ease-out' }} />
    </div>
  );
}

/** A ranked category: avatar in its chart colour, name, amount, a share bar and the share in percent. */
export function CategoryRankRow({ row, color, index, count, onClick, selected }: { row: CategoryRow; color: string; index: number; count: number; onClick: () => void; selected?: boolean }) {
  return (
    <button type="button" data-row className="lp-list-item" aria-current={selected ? 'true' : undefined} onClick={onClick} style={{ ...groupedRadius(index, count), padding: '14px 20px 14px 16px', alignItems: 'center' }}>
      <InitialAvatar name={row.name} color={color} />
      <span className="grow stack" style={{ minWidth: 0 }}>
        <span className="row gap-12">
          <span className="grow ellipsis body-large">{row.name}</span>
          <MoneyText amount={row.amount} currency={row.currency} className="amount-list" />
        </span>
        <span className="row gap-12" style={{ marginTop: 8 }}>
          <ShareBar share={row.share} color={color} />
          <span className="label-medium on-surface-variant tnum" style={{ minWidth: 40, textAlign: 'right' }}>{formatShare(row.share)}</span>
        </span>
        <OtherCurrenciesText items={row.otherCurrencies} style={{ marginTop: 4 }} />
      </span>
    </button>
  );
}

/** A category without activity in the period: dimmed name and a chevron. */
export function InactiveCategoryRow({ row, index, count, onClick, selected }: { row: CategoryRow; index: number; count: number; onClick: () => void; selected?: boolean }) {
  return (
    <button type="button" data-row className="lp-list-item" aria-current={selected ? 'true' : undefined} onClick={onClick} style={{ ...groupedRadius(index, count), minHeight: 56, padding: '8px 12px 8px 16px' }}>
      <span className="row gap-16 grow" style={{ opacity: 0.6, minWidth: 0 }}>
        <InitialAvatar name={row.name} color="var(--secondary-container)" textColor="var(--on-secondary-container)" size={32} />
        <span className="grow ellipsis body-large">{row.name}</span>
        <Icon icon="ChevronRight" style={{ color: 'var(--on-surface-variant)' }} />
      </span>
    </button>
  );
}

/** A thin indeterminate progress bar under the period selector while another period loads. */
export function UpdatingIndicator({ visible }: { visible: boolean }) {
  return <div style={{ height: 4, padding: '0 24px' }}>{visible ? <div className="lp-linear-progress" role="progressbar" aria-label={t('common_loading')} /> : null}</div>;
}

/** Footer of a paged list: a spinner while loading, or an error with a retry button. */
export function PagingFooter({ loading, error, onRetry }: { loading: boolean; error: unknown; onRetry: () => void }) {
  if (!loading && !error) return null;
  return (
    <div className="stack center" style={{ minHeight: 72, padding: 16, alignItems: 'center', justifyContent: 'center' }}>
      {loading ? (
        <div className="lp-spinner small" aria-label={t('common_loading')} />
      ) : (
        <>
          <p className="body-medium on-surface-variant" style={{ margin: 0, textAlign: 'center' }}>{t('budgets_load_more_error')}</p>
          <Button variant="text" onClick={onRetry}>{t('common_retry')}</Button>
        </>
      )}
    </div>
  );
}
