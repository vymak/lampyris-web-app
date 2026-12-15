/*
 * Material icon by its Compose name: <Icon icon="ReceiptLong" /> is Icons.Rounded.ReceiptLong,
 * <Icon icon="Outlined.Dashboard" /> is Icons.Outlined.Dashboard. To use a new icon, add it to tools/icons.txt and
 * run `node tools/gen-icons.mjs`.
 */
import type { CSSProperties } from 'react';
import { ICONS, type IconName } from './icons.generated';

export type { IconName };

/** Icons that Compose draws mirrored in right-to-left layouts (Icons.AutoMirrored). */
const AUTO_MIRRORED = new Set<IconName>(['ArrowBack', 'ArrowForward', 'CallSplit', 'Login', 'Logout', 'Notes', 'ReceiptLong', 'Send', 'ShortText', 'TrendingDown', 'TrendingFlat', 'TrendingUp', 'Undo', 'KeyboardArrowLeft', 'KeyboardArrowRight', 'Outlined.ReceiptLong']);

export interface IconProps {
  icon: IconName;
  size?: number;
  className?: string;
  style?: CSSProperties;
  /** Accessible label; omit for decorative icons (the default). */
  label?: string;
}

export function Icon({ icon, size = 24, className, style, label }: IconProps) {
  const mirrored = AUTO_MIRRORED.has(icon) ? ' lp-icon-mirror' : '';
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      className={`lp-icon${mirrored}${className ? ` ${className}` : ''}`}
      style={{ flex: '0 0 auto', ...style }}
      aria-hidden={label ? undefined : true}
      role={label ? 'img' : undefined}
      aria-label={label}
      dangerouslySetInnerHTML={{ __html: ICONS[icon] }}
    />
  );
}
