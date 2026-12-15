import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Link } from 'react-router';
import { Icon, type IconName } from '../Icon';

export type ButtonVariant = 'filled' | 'tonal' | 'outlined' | 'text' | 'danger' | 'danger-text';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  icon?: IconName;
  block?: boolean;
  large?: boolean;
  /** Shows a small spinner instead of the icon and disables the button. */
  busy?: boolean;
}

/** Material 3 button: filled (default), tonal, outlined, text; danger variants for destructive actions. */
export function Button({ variant = 'filled', icon, block, large, busy, className, children, disabled, type = 'button', ...rest }: ButtonProps) {
  const classes = ['lp-btn', variant, icon || busy ? 'has-icon' : '', block ? 'block' : '', large ? 'large' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <button type={type} className={classes} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy ? <span className="lp-spinner small" aria-hidden /> : icon ? <Icon icon={icon} size={18} /> : null}
      {children}
    </button>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName;
  /** Accessible label (content description); also the tooltip. */
  label: string;
  tone?: 'default' | 'on-surface' | 'filled-tonal';
  size?: number;
}

export function IconButton({ icon, label, tone = 'default', size = 24, className, type = 'button', ...rest }: IconButtonProps) {
  const toneClass = tone === 'default' ? '' : tone;
  return (
    <button type={type} className={`lp-icon-btn ${toneClass} ${className ?? ''}`} aria-label={label} title={label} {...rest}>
      <Icon icon={icon} size={size} />
    </button>
  );
}

/**
 * Extended FAB. [amber] is the Amber Gold of the new-transaction FABs ("Přidat"); other screens' FABs use the
 * default primary container, as on Android. Pass [to] for a link or [onClick].
 */
export function Fab({
  icon = 'Add',
  label,
  to,
  onClick,
  extended = true,
  amber = false,
  desktopHidden = false,
}: {
  icon?: IconName;
  label: string;
  to?: string;
  onClick?: () => void;
  extended?: boolean;
  amber?: boolean;
  /** Hidden on desktop width, where the side menu's "new transaction" button does the same (web only). */
  desktopHidden?: boolean;
}) {
  const content: ReactNode = (
    <>
      <Icon icon={icon} />
      {extended ? <span>{label}</span> : null}
    </>
  );
  const className = `lp-fab${amber ? ' amber' : ''}${extended ? '' : ' small-only'}${desktopHidden ? ' desktop-hidden' : ''}`;
  if (to) {
    return (
      <Link to={to} className={className} aria-label={extended ? undefined : label}>
        {content}
      </Link>
    );
  }
  return (
    <button type="button" className={className} onClick={onClick} aria-label={extended ? undefined : label}>
      {content}
    </button>
  );
}
