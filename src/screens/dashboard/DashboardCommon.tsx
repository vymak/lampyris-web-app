/*
 * Building blocks shared by the dashboard sections (Android: ui/dashboard/DashboardCommon.kt) and reused by the
 * statistics and spending calendar screens.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { LoadState } from '@/app/data';
import type { Currency } from '@/domain/models';
import type { DataSource } from '@/domain/repository';
import { isAbort } from '@/domain/errors';
import { t } from '@/i18n/i18n';
import { today as todayDate, type LocalDate } from '@/lib/dates';
import { Icon, type IconName } from '@/ui/Icon';
import { Button } from '@/ui/components/Buttons';
import { CircleIcon } from '@/ui/components/Cards';
import { errorIcon, errorMessage, errorTitle } from '@/ui/components/errors';
import './dashboard.css';

/** The primary currency, or null when it cannot be loaded (every section reports its own error). */
export async function primaryOrNull(source: DataSource): Promise<Currency | null> {
  try {
    return await source.firefly.primaryCurrency();
  } catch (e) {
    if (isAbort(e)) throw e;
    return null;
  }
}

/**
 * Today's date, moved on when the tab comes back on a new day (Android: the dashboard's onResumed), so the month and
 * "today" follow the calendar.
 */
export function useToday(): LocalDate {
  const [day, setDay] = useState(todayDate);
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === 'visible') setDay((prev) => (prev === todayDate() ? prev : todayDate()));
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, []);
  return day;
}

/** Calls [onVisible] once, when the returned ref's element first comes near the viewport. */
export function useOnceVisible<T extends Element>(onVisible: () => void) {
  const ref = useRef<T>(null);
  const callback = useRef(onVisible);
  callback.current = onVisible;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      callback.current();
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          callback.current();
        }
      },
      { rootMargin: '200px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return ref;
}

/** Loading, error or data of one section. */
export function SectionContent<T>({
  state,
  onRetry,
  loading,
  error,
  children,
}: {
  state: LoadState<T>;
  onRetry: () => void;
  loading: ReactNode;
  error?: (error: unknown) => ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (state.status === 'loading') return <>{loading}</>;
  if (state.status === 'error') return <>{error ? error(state.error) : <SectionError error={state.error} onRetry={onRetry} />}</>;
  return <>{children(state.data)}</>;
}

/** Compact error of one section: icon, title and message, and a "Zkusit znovu" button. */
export function SectionError({ error, onRetry, muted }: { error: unknown; onRetry: () => void; muted?: boolean }) {
  return (
    <div className="stack" role="alert">
      <div className="row gap-16">
        <CircleIcon icon={errorIcon(error)} size={40} background="var(--error-container)" color="var(--on-error-container)" />
        <div className="grow stack" style={{ gap: 2, minWidth: 0 }}>
          <span className="title-small ellipsis">{errorTitle(error)}</span>
          <span className={`body-small dash-clamp-3${muted ? '' : ' on-surface-variant'}`} style={muted ? { opacity: 0.78 } : undefined}>
            {errorMessage(error)}
          </span>
        </div>
      </div>
      <Button variant="text" icon="Refresh" onClick={onRetry} style={{ alignSelf: 'flex-end' }}>
        {t('common_retry')}
      </Button>
    </div>
  );
}

/** A short inline message of a section (empty data) with a tonal icon. */
export function SectionMessage({ icon, text }: { icon: IconName; text: string }) {
  return (
    <div className="row gap-16 dash-message">
      <CircleIcon icon={icon} size={40} />
      <span className="grow body-medium on-surface-variant">{text}</span>
    </div>
  );
}

/** "Jen v CZK; další měny vynechány": the chart and its total use one currency only. */
export function OmittedCurrenciesNote({ currencyCode, textKey = 'dashboard_categories_other_currencies' }: { currencyCode: string; textKey?: string }) {
  return (
    <div className="dash-note">
      <Icon icon="Info" size={16} />
      <span>{t(textKey, currencyCode)}</span>
    </div>
  );
}

/** A horizontal legend: coloured dot and label per series. */
export function InlineLegend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="dash-legend">
      {items.map((item) => (
        <span key={item.label} className="dash-legend-item">
          <span className="dash-legend-dot" style={{ background: item.color }} />
          {item.label}
        </span>
      ))}
    </div>
  );
}

/** Thin rounded bar filled to [share] (0..1). */
export function ShareBar({ share, color = 'var(--primary)' }: { share: number; color?: string }) {
  return (
    <div className="dash-share-bar" aria-hidden>
      <div style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%`, background: color }} />
    </div>
  );
}

/** Shimmering rows (title, bar, caption) used while a list-like card loads. */
export function SkeletonRows({ rows }: { rows: number }) {
  return (
    <div className="stack" style={{ gap: 20, padding: 16 }} aria-busy="true" aria-label={t('common_loading')}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="stack gap-8">
          <div className="lp-skeleton" style={{ width: i % 2 === 0 ? 140 : 110, height: 14, borderRadius: 6 }} />
          <div className="lp-skeleton" style={{ width: '100%', height: 10, borderRadius: 5 }} />
          <div className="lp-skeleton" style={{ width: 180, height: 12, borderRadius: 6 }} />
        </div>
      ))}
    </div>
  );
}
