/*
 * "Barva" (web only): the accent colour of the app, chosen from cards that preview each hue in the current light or
 * dark theme (theme.css, .lp-accent-preview). A pick applies at once, so the screen behind shows it; Hotovo closes.
 */
import { useRef, type KeyboardEvent } from 'react';
import { ACCENT_COLORS, type AccentColor } from '@/data/settings';
import { t } from '@/i18n/i18n';
import { Button } from '@/ui/components/Buttons';
import { Dialog } from '@/ui/components/Dialogs';
import { Icon } from '@/ui/Icon';

export const ACCENT_LABEL: Record<AccentColor, string> = {
  lampyris: 'web_accent_lampyris',
  rose: 'web_accent_rose',
  orange: 'web_accent_orange',
  yellow: 'web_accent_yellow',
  green: 'web_accent_green',
  blue: 'web_accent_blue',
  violet: 'web_accent_violet',
};

export function AccentDialog({ current, onSelect, onDismiss }: { current: AccentColor; onSelect: (accent: AccentColor) => void; onDismiss: () => void }) {
  const groupRef = useRef<HTMLDivElement>(null);
  // A radio group: the arrows move the choice (and the focus) like native radio buttons.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const index = (ACCENT_COLORS.indexOf(current) + step + ACCENT_COLORS.length) % ACCENT_COLORS.length;
    const next = ACCENT_COLORS[index];
    onSelect(next);
    groupRef.current?.querySelector<HTMLElement>(`[data-accent="${next}"]`)?.focus();
  };
  return (
    <Dialog
      title={t('web_accent_title')}
      icon="Palette"
      onDismiss={onDismiss}
      form
      actions={
        <Button variant="text" onClick={onDismiss}>
          {t('common_done')}
        </Button>
      }
    >
      <p className="body-medium on-surface-variant" style={{ margin: '0 0 16px' }}>{t('web_accent_text')}</p>
      <div ref={groupRef} role="radiogroup" aria-label={t('web_accent_title')} className="lp-accent-grid" onKeyDown={onKeyDown}>
        {ACCENT_COLORS.map((accent) => {
          const selected = accent === current;
          return (
            <button
              key={accent}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              data-accent={accent}
              className={`lp-accent-card lp-accent-preview${selected ? ' selected' : ''}`}
              onClick={() => onSelect(accent)}
            >
              <span className="lp-accent-swatch" aria-hidden>
                <span className="lp-accent-dots">
                  <span />
                  <span />
                </span>
                <span className="lp-accent-bar" />
                <span className="lp-accent-bar soft" />
              </span>
              <span className="lp-accent-name">
                <span className="ellipsis">{t(ACCENT_LABEL[accent])}</span>
                {selected ? <Icon icon="Check" size={16} /> : null}
              </span>
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}
