/*
 * Loading, error and empty states (Android: ui/components/States.kt).
 */
import type { CSSProperties, ReactNode } from 'react';
import { Icon, type IconName } from '../Icon';
import { Button } from './Buttons';
import { errorIcon, errorMessage, errorTitle } from './errors';
import { t } from '@/i18n/i18n';

export function Skeleton({ height = 16, width = '100%', radius, style }: { height?: number | string; width?: number | string; radius?: number; style?: CSSProperties }) {
  return <div className="lp-skeleton" style={{ height, width, borderRadius: radius, ...style }} aria-hidden />;
}

/** Placeholder rows while a list loads. */
export function SkeletonList({ rows = 8 }: { rows?: number }) {
  return (
    <div className="stack gap-8" aria-busy="true" aria-label={t('common_loading')} style={{ paddingTop: 8 }}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="row gap-16" style={{ padding: '12px 16px' }}>
          <Skeleton width={40} height={40} radius={20} />
          <div className="grow stack gap-8">
            <Skeleton height={14} width="60%" />
            <Skeleton height={12} width="40%" />
          </div>
          <Skeleton height={16} width={72} />
        </div>
      ))}
    </div>
  );
}

export function LoadingState({ skeleton = false, rows = 8 }: { skeleton?: boolean; rows?: number }) {
  if (skeleton) return <SkeletonList rows={rows} />;
  return (
    <div className="lp-state" aria-busy="true">
      <div className="lp-spinner" />
      <span className="sr-only">{t('common_loading')}</span>
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div className="lp-state" role="alert">
      <div className="lp-state-icon error">
        <Icon icon={errorIcon(error)} size={36} />
      </div>
      <h3>{errorTitle(error)}</h3>
      <p style={{ whiteSpace: 'pre-line' }}>{errorMessage(error)}</p>
      {onRetry ? (
        <Button variant="tonal" icon="Refresh" onClick={onRetry} className="mt-8">
          {t('common_retry')}
        </Button>
      ) : null}
    </div>
  );
}

export function EmptyState({ icon, title, message, action }: { icon: IconName; title: string; message?: ReactNode; action?: ReactNode }) {
  return (
    <div className="lp-state">
      <div className="lp-state-icon">
        <Icon icon={icon} size={36} />
      </div>
      <h3>{title}</h3>
      {message ? <p>{message}</p> : null}
      {action ? <div className="mt-8">{action}</div> : null}
    </div>
  );
}
