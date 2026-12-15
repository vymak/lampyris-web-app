/*
 * Small building blocks shared by the recurrence screens (Android: ui/recurrences/RecurrenceComponents.kt).
 */
import type { ReactNode } from 'react';
import type { NavigateFunction } from 'react-router';
import type { TransactionType } from '@/domain/models';
import { t } from '@/i18n/i18n';
import { Icon, type IconName } from '@/ui/Icon';
import { Button } from '@/ui/components/Buttons';
import { errorMessage } from '@/ui/components/errors';

/** CSS modifier of the containers tinted by the transaction type. */
export function typeClass(type: TransactionType): string {
  switch (type) {
    case 'WITHDRAWAL': return 'withdrawal';
    case 'DEPOSIT': return 'deposit';
    case 'TRANSFER': return 'transfer';
    default: return 'other';
  }
}

/** A small tonal pill ("Pozastaveno", a category). */
export function StatusPill({ text, icon, variant }: { text: string; icon?: IconName; variant?: 'on-header' | 'secondary' }) {
  return (
    <span className={`recur-pill${variant ? ` ${variant}` : ''}`}>
      {icon ? <Icon icon={icon} size={14} /> : null}
      <span className="ellipsis">{text}</span>
    </span>
  );
}

/** A label above a value, with an optional leading icon, for detail cards. */
export function LabeledValue({ label, value, icon }: { label: string; value: string; icon?: IconName }) {
  return (
    <div className="recur-labeled">
      {icon ? <Icon icon={icon} /> : null}
      <div className="grow stack" style={{ minWidth: 0 }}>
        <span className="label-medium on-surface-variant">{label}</span>
        <span className="body-large" style={{ overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
          {value}
        </span>
      </div>
    </div>
  );
}

/** A rounded card on surfaceContainerLow with a small heading. */
export function DetailCard({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="recur-card">
      {title ? <h2 className="recur-card-title">{title}</h2> : null}
      {children}
    </section>
  );
}

/** Footer of a paged list: a spinner while loading, or an error with a retry button. */
export function PagingFooter({ loading, error, onRetry }: { loading: boolean; error: unknown; onRetry: () => void }) {
  if (!loading && !error) return null;
  return (
    <div className="recur-footer">
      {loading ? (
        <span className="lp-spinner" aria-label={t('common_loading')} />
      ) : (
        <>
          <span className="body-medium on-surface-variant" title={errorMessage(error)}>
            {t('recur_load_more_error')}
          </span>
          <Button variant="text" onClick={onRetry}>
            {t('common_retry')}
          </Button>
        </>
      )}
    </div>
  );
}

/** Back to the previous screen, or to [fallback] when the app was opened on this URL. */
export function goBack(navigate: NavigateFunction, fallback: string): void {
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
  if (idx > 0) navigate(-1);
  else navigate(fallback, { replace: true });
}
