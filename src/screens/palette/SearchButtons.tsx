/*
 * The buttons that open the command palette: a search entry in the desktop side menu (AppShell) and a magnifier in
 * the Overview's top bar (every width, so phones and tablets reach it without a keyboard).
 */
import { t } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/components/Buttons';
import { openPalette } from './paletteStore';
import { SHORTCUTS } from './shortcuts';
import { ShortcutKeys, useShortcutText } from './ShortcutKeys';

/** aria-keyshortcuts value of Ctrl+K / ⌘K. */
const KEYSHORTCUTS = 'Control+K Meta+K';

export function DrawerSearchButton() {
  const shortcut = useShortcutText(SHORTCUTS.palette);
  return (
    <button
      type="button"
      className="lp-drawer-search"
      aria-haspopup="dialog"
      aria-keyshortcuts={KEYSHORTCUTS}
      title={t('web_palette_open', shortcut)}
      onClick={openPalette}
    >
      <Icon icon="Search" />
      <span>{t('common_search')}</span>
      <ShortcutKeys spec={SHORTCUTS.palette} />
    </button>
  );
}

export function PaletteSearchButton() {
  return (
    <IconButton
      icon="Search"
      label={t('web_palette_title')}
      tone="on-surface"
      aria-haspopup="dialog"
      aria-keyshortcuts={KEYSHORTCUTS}
      onClick={openPalette}
    />
  );
}
