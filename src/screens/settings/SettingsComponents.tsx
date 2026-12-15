/*
 * Grouped-list building blocks shared by the Settings and About screens (Android: ui/settings/SettingsComponents.kt):
 * a section title above a rounded card, and list rows with a tonal icon.
 */
import type { CSSProperties, ReactNode } from 'react';
import type { IconName } from '@/ui/Icon';
import { CircleIcon } from '@/ui/components/Cards';
import { Switch } from '@/ui/components/Fields';

/** A titled group of rows: the title (a heading) above a large rounded card. */
export function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="stack">
      <h2 className="title-small" style={{ margin: 0, padding: '0 16px 8px', color: 'var(--primary)' }}>
        {title}
      </h2>
      <div className="lp-card flat" style={{ padding: '4px 0', overflow: 'hidden' }}>
        {children}
      </div>
    </section>
  );
}

export interface SettingsItemProps {
  title: string;
  icon: IconName;
  supporting?: ReactNode;
  /** Makes the row a button. */
  onClick?: () => void;
  /** Makes the row a link opening in a new tab (external pages). */
  href?: string;
  /** Accessible name of the action when it differs from the title. */
  actionLabel?: string;
  enabled?: boolean;
  titleColor?: string;
  iconBackground?: string;
  iconColor?: string;
  trailing?: ReactNode;
}

/** One row of a SettingsSection: tonal icon, title, optional supporting text and trailing content. */
export function SettingsItem({
  title, icon, supporting, onClick, href, actionLabel, enabled = true, titleColor, iconBackground = 'var(--secondary-container)',
  iconColor = 'var(--on-secondary-container)', trailing,
}: SettingsItemProps) {
  const content = (
    <>
      <CircleIcon
        icon={icon}
        size={40}
        background={enabled ? iconBackground : 'color-mix(in srgb, var(--on-surface) 8%, transparent)'}
        color={enabled ? iconColor : 'color-mix(in srgb, var(--on-surface) 38%, transparent)'}
      />
      <span className="lp-list-item-text" style={enabled ? undefined : { opacity: 0.38 }}>
        <span className="lp-list-item-headline" style={{ whiteSpace: 'normal', color: titleColor }}>{title}</span>
        {supporting ? <span className="lp-list-item-supporting" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{supporting}</span> : null}
      </span>
      {trailing ? <span className="row" style={{ color: 'var(--on-surface-variant)', flex: '0 0 auto' }}>{trailing}</span> : null}
    </>
  );
  const style: CSSProperties = { borderRadius: 0 };
  if (href && enabled) {
    return (
      <a className="lp-list-item plain" style={style} href={href} target="_blank" rel="noreferrer noopener" aria-label={actionLabel}>
        {content}
      </a>
    );
  }
  if (onClick) {
    return (
      <button type="button" className="lp-list-item plain" style={style} onClick={onClick} disabled={!enabled} aria-label={actionLabel}>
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

/** A row with a switch; the whole row toggles. */
export function SettingsSwitchItem({ title, icon, supporting, checked, onChange, enabled = true }: { title: string; icon: IconName; supporting?: ReactNode; checked: boolean; onChange: (v: boolean) => void; enabled?: boolean }) {
  return (
    <label className="lp-list-item plain" style={{ borderRadius: 0, cursor: enabled ? 'pointer' : 'default' }}>
      <CircleIcon icon={icon} size={40} background="var(--secondary-container)" color="var(--on-secondary-container)" />
      <span className="lp-list-item-text" style={enabled ? undefined : { opacity: 0.38 }}>
        <span className="lp-list-item-headline" style={{ whiteSpace: 'normal' }}>{title}</span>
        {supporting ? <span className="lp-list-item-supporting" style={{ whiteSpace: 'normal' }}>{supporting}</span> : null}
      </span>
      <Switch checked={checked} onChange={onChange} disabled={!enabled} label={title} />
    </label>
  );
}

/** A radio option row: the whole row is the target (at least 56 px). */
export function RadioRow({ name, selected, onSelect, children }: { name: string; selected: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <label className="row gap-12" style={{ minHeight: 56, padding: '0 4px', borderRadius: 'var(--shape-md)', cursor: 'pointer', color: 'var(--on-surface)' }}>
      <input type="radio" className="lp-radio" name={name} checked={selected} onChange={onSelect} onClick={selected ? onSelect : undefined} />
      {children}
    </label>
  );
}
