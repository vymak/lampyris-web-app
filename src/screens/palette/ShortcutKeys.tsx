/*
 * A shortcut as keycaps: "mod+k" → [Ctrl] [K] (⌘ on a Mac), "g t" → [G] potom [T]. Screen readers get the text form.
 */
import { Fragment } from 'react';
import { hotkeyLabel, hotkeyText } from '@/ui/hotkeys';
import { useApplePlatform } from '@/ui/useHotkeys';
import { t } from '@/i18n/i18n';

export function ShortcutKeys({ spec, className }: { spec: string; className?: string }) {
  const apple = useApplePlatform();
  const steps = hotkeyLabel(spec, apple);
  return (
    <span className={`pal-keys${className ? ` ${className}` : ''}`}>
      <span className="sr-only">{hotkeyText(spec, apple)}</span>
      <span className="pal-keys-caps" aria-hidden>
        {steps.map((step, i) => (
          <Fragment key={i}>
            {i > 0 ? <span className="pal-keys-then">{t('web_palette_shortcuts_then')}</span> : null}
            {step.map((k) => (
              <kbd key={k}>{k}</kbd>
            ))}
          </Fragment>
        ))}
      </span>
    </span>
  );
}

/** The shortcut as text ("Ctrl+K", "⌘K") for labels and titles. */
export function useShortcutText(spec: string): string {
  return hotkeyText(spec, useApplePlatform());
}
