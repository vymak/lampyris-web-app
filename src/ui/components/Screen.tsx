/*
 * A screen with its Material 3 top app bar (Android: each screen's own Scaffold + TopAppBar). Top-level screens
 * have no back arrow; detail screens pass onBack (the arrow) or onClose (the X of editors).
 */
import { useEffect, useState, type ReactNode } from 'react';
import { IconButton } from './Buttons';
import { t } from '@/i18n/i18n';

export interface ScreenProps {
  title: ReactNode;
  subtitle?: ReactNode;
  onBack?: () => void;
  /** Editors close with an X instead of the back arrow. */
  onClose?: () => void;
  actions?: ReactNode;
  /** The FAB, placed fixed at the bottom right. */
  fab?: ReactNode;
  /** Wider content column (dashboards, charts). */
  wide?: boolean;
  /** Content without the side padding (full-width lists). */
  flush?: boolean;
  children: ReactNode;
}

export function Screen({ title, subtitle, onBack, onClose, actions, fab, wide, flush, children }: ScreenProps) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (typeof title === 'string') document.title = `${title} · Lampyris`;
  }, [title]);

  return (
    <div className="lp-screen">
      <header className={`lp-topbar${scrolled ? ' scrolled' : ''}${wide ? ' wide' : ''}`}>
        <div className="lp-topbar-inner">
          {onBack ? <IconButton className="lp-topbar-nav" icon="ArrowBack" label={t('common_back')} tone="on-surface" onClick={onBack} /> : null}
          {onClose && !onBack ? <IconButton className="lp-topbar-nav" icon="Close" label={t('common_close')} tone="on-surface" onClick={onClose} /> : null}
          <div className="lp-topbar-title">
            <h1>{title}</h1>
            {subtitle ? <div className="lp-topbar-subtitle">{subtitle}</div> : null}
          </div>
          {actions ? <div className="lp-topbar-actions">{actions}</div> : null}
        </div>
      </header>
      <main className={`lp-content${wide ? ' wide' : ''}${flush ? ' flush' : ''}`}>{children}</main>
      {fab}
    </div>
  );
}
