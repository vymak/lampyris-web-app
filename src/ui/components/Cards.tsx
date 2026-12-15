/*
 * Cards and small building blocks (Android: ui/components/Cards.kt): Card, HeroCard, StatCard, CircleIcon,
 * SectionHeader, InfoBanner, Badge.
 */
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { Icon, type IconName } from '../Icon';
import { t } from '@/i18n/i18n';

function clickProps(onClick?: () => void) {
  if (!onClick) return {};
  return {
    role: 'button',
    tabIndex: 0,
    onClick,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onClick();
      }
    },
  };
}

export interface CardProps {
  children: ReactNode;
  onClick?: () => void;
  padding?: 'none' | 'normal' | 'large';
  xl?: boolean;
  className?: string;
  style?: CSSProperties;
  ariaLabel?: string;
}

/** Surface container card, 16 px corners, 1 px border in the dark theme. */
export function Card({ children, onClick, padding = 'normal', xl, className, style, ariaLabel }: CardProps) {
  const classes = ['lp-card', padding === 'normal' ? 'pad' : padding === 'large' ? 'pad-lg' : '', xl ? 'xl' : '', onClick ? 'clickable' : '', className ?? '']
    .filter(Boolean)
    .join(' ');
  return (
    <div className={classes} style={style} aria-label={ariaLabel} {...clickProps(onClick)}>
      {children}
    </div>
  );
}

/** The dashboard hero (net worth): gradient from primary to tertiary container with a cyan glow. */
export function HeroCard({ children, onClick, className }: { children: ReactNode; onClick?: () => void; className?: string }) {
  return (
    <div className={`lp-hero${onClick ? ' clickable' : ''} ${className ?? ''}`} {...clickProps(onClick)}>
      {children}
    </div>
  );
}

export interface CircleIconProps {
  icon: IconName;
  size?: number;
  background?: string;
  color?: string;
  label?: string;
  className?: string;
}

export function CircleIcon({ icon, size = 40, background, color, label, className }: CircleIconProps) {
  return (
    <span className={`lp-circle-icon ${className ?? ''}`} style={{ width: size, height: size, background, color }}>
      <Icon icon={icon} size={Math.round(size * 0.55)} label={label} />
    </span>
  );
}

export interface StatCardProps {
  label: string;
  value: ReactNode;
  icon: IconName;
  iconBackground?: string;
  iconColor?: string;
  supporting?: ReactNode;
  onClick?: () => void;
}

/** A KPI tile: icon circle and label on top, the value below. */
export function StatCard({ label, value, icon, iconBackground, iconColor, supporting, onClick }: StatCardProps) {
  return (
    <Card padding="none" onClick={onClick}>
      <div className="lp-stat">
        <div className="lp-stat-head">
          <CircleIcon icon={icon} size={44} background={iconBackground} color={iconColor} />
          <span className="lp-stat-label ellipsis">{label}</span>
        </div>
        <div className="amount-medium ellipsis">{value}</div>
        {supporting ? <div className="lp-stat-supporting">{supporting}</div> : null}
      </div>
    </Card>
  );
}

/** Section title with an optional action ("Vše ›"). */
export function SectionHeader({ title, actionLabel, onAction, trailing }: { title: string; actionLabel?: string; onAction?: () => void; trailing?: ReactNode }) {
  return (
    <div className="lp-section-header">
      <h2>{title}</h2>
      {actionLabel && onAction ? (
        <button type="button" className="lp-btn text" onClick={onAction} style={{ paddingRight: 4 }}>
          {actionLabel}
          <Icon icon="ChevronRight" size={20} />
        </button>
      ) : (
        trailing
      )}
    </div>
  );
}

export type BannerTone = 'info' | 'success' | 'warning' | 'error';

const BANNER_ICONS: Record<BannerTone, IconName> = { info: 'Info', success: 'CheckCircle', warning: 'WarningAmber', error: 'ErrorOutline' };

export function InfoBanner({ text, title, icon, tone = 'info', action, className }: { text: ReactNode; title?: string; icon?: IconName; tone?: BannerTone; action?: ReactNode; className?: string }) {
  return (
    <div className={`lp-banner ${tone} ${className ?? ''}`} role={tone === 'error' ? 'alert' : undefined}>
      <Icon icon={icon ?? BANNER_ICONS[tone]} size={20} style={{ marginTop: 2 }} />
      <div className="grow">
        {title ? <div className="lp-banner-title">{title}</div> : null}
        <div className="lp-banner-text">{text}</div>
        {action ? <div className="mt-8">{action}</div> : null}
      </div>
    </div>
  );
}

export function Badge({ children, tone }: { children: ReactNode; tone?: 'warning' | 'error' | 'success' }) {
  return <span className={`lp-badge ${tone ?? ''}`}>{children}</span>;
}

/** "Rozdělená · 3" badge of split transactions. */
export function SplitBadge({ count }: { count: number }) {
  return (
    <span className="lp-badge" title={t('common_split_transaction')}>
      <Icon icon="CallSplit" size={12} />
      {count}
    </span>
  );
}
