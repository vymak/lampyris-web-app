/*
 * Dialogs, bottom sheets and menus (Android: ui/components/Dialogs.kt). Like the Android ones they never close
 * themselves: the caller keeps the open flag and clears it in onDismiss / onConfirm.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from '../Icon';
import { Button, IconButton } from './Buttons';
import { t } from '@/i18n/i18n';

function useEscape(onEscape: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onEscape();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onEscape]);
}

function useBodyLock() {
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);
}

/**
 * A dialog or sheet without a title prop draws its own heading inside (Android: a sheet's custom header). It is named
 * by that heading (the first h1–h3, or an element marked data-dialog-title), so a screen reader announces more than
 * "dialog". Runs after every render: the heading may change (new ↔ edit) or appear after loading.
 */
function useNameFromHeading(ref: RefObject<HTMLElement | null>, named: boolean, fallbackId: string) {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || named) return;
    const heading = root.querySelector<HTMLElement>('[data-dialog-title], h1, h2, h3');
    if (!heading) {
      root.removeAttribute('aria-labelledby');
      return;
    }
    if (!heading.id) heading.id = fallbackId;
    if (root.getAttribute('aria-labelledby') !== heading.id) root.setAttribute('aria-labelledby', heading.id);
  });
}

export interface DialogProps {
  title?: string;
  /** The accessible name when the dialog has no title (else its first heading names it). */
  label?: string;
  icon?: IconName;
  destructive?: boolean;
  children?: ReactNode;
  /** The buttons, right-aligned. */
  actions?: ReactNode;
  onDismiss: () => void;
  narrow?: boolean;
  /** Body text in onSurface instead of onSurfaceVariant (forms). */
  form?: boolean;
  /** Block closing by Escape and the scrim (while saving). */
  blocking?: boolean;
}

export function Dialog({ title, label, icon, destructive, children, actions, onDismiss, narrow, form, blocking }: DialogProps) {
  useEscape(() => {
    if (!blocking) onDismiss();
  });
  useBodyLock();
  const ref = useRef<HTMLDivElement>(null);
  const headingId = useId();
  useNameFromHeading(ref, !!(title || label), headingId);
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not([data-skip-focus])');
    el?.focus();
  }, []);
  return createPortal(
    <div className="lp-scrim" onMouseDown={(e) => e.target === e.currentTarget && !blocking && onDismiss()}>
      <div ref={ref} className={`lp-dialog${narrow ? ' narrow' : ''}`} role="dialog" aria-modal="true" aria-label={title || label}>
        {icon ? (
          <span className={`lp-dialog-icon${destructive ? ' danger' : ''}`}>
            <Icon icon={icon} />
          </span>
        ) : null}
        {title ? <h2>{title}</h2> : null}
        {children ? <div className={`lp-dialog-body${form ? ' on-surface' : ''}`}>{children}</div> : null}
        {actions ? <div className="lp-dialog-actions">{actions}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

export interface ConfirmDialogProps {
  title: string;
  text: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onDismiss: () => void;
  destructive?: boolean;
  dismissLabel?: string;
  icon?: IconName;
  busy?: boolean;
}

export function ConfirmDialog({ title, text, confirmLabel, onConfirm, onDismiss, destructive, dismissLabel, icon, busy }: ConfirmDialogProps) {
  return (
    <Dialog
      title={title}
      icon={icon}
      destructive={destructive}
      onDismiss={onDismiss}
      narrow
      blocking={busy}
      actions={
        <>
          <Button variant="text" onClick={onDismiss} disabled={busy} data-skip-focus>
            {dismissLabel ?? t('common_cancel')}
          </Button>
          <Button variant={destructive ? 'danger-text' : 'text'} onClick={onConfirm} busy={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div style={{ whiteSpace: 'pre-line' }}>{text}</div>
    </Dialog>
  );
}

export function BottomSheet({ title, label, children, onDismiss, blocking }: { title?: string; label?: string; children: ReactNode; onDismiss: () => void; blocking?: boolean }) {
  useEscape(() => {
    if (!blocking) onDismiss();
  });
  useBodyLock();
  const ref = useRef<HTMLDivElement>(null);
  const headingId = useId();
  useNameFromHeading(ref, !!(title || label), headingId);
  return createPortal(
    <div className="lp-scrim lp-sheet-scrim" onMouseDown={(e) => e.target === e.currentTarget && !blocking && onDismiss()}>
      <div ref={ref} className="lp-sheet" role="dialog" aria-modal="true" aria-label={title || label}>
        <div className="lp-sheet-handle" />
        {title ? <h2 className="title-large" style={{ margin: '0 0 16px' }}>{title}</h2> : null}
        {children}
      </div>
    </div>,
    document.body,
  );
}

export interface MenuItem {
  label: string;
  icon?: IconName;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}

/** The ⋮ overflow menu of a top bar. */
export function OverflowMenu({ items, label, icon = 'MoreVert' }: { items: (MenuItem | null | false)[]; label?: string; icon?: IconName }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (anchor.current && !anchor.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const visible = items.filter((i): i is MenuItem => !!i);
  return (
    <div ref={anchor} style={{ position: 'relative' }}>
      <IconButton icon={icon} label={label ?? t('common_more_options')} tone="on-surface" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} />
      {open ? (
        <div className="lp-menu" role="menu" style={{ right: 4, top: 48 }}>
          {visible.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className={`lp-menu-item${item.danger ? ' danger' : ''}`}
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onClick();
              }}
            >
              {item.icon ? <Icon icon={item.icon} size={20} /> : null}
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
