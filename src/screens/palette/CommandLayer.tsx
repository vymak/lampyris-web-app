/*
 * The app-wide keyboard layer (web only), rendered once by AppShell: the global shortcuts and the overlays they open
 * (the command palette, the shortcuts help, the sign-out question of the palette's "Odhlásit…").
 *
 * Ctrl+K palette · / search of the list on screen (else the palette) · N new transaction · G then P/T/U/R Přehled,
 * Transakce, Účty, Rozpočty · ? help. Esc and Ctrl+Enter belong to the screens (Screen.tsx). None of them fires while
 * a dialog is open (useHotkeys.ts); on a phone nothing needs them, the search buttons open the palette.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useAiReady } from '@/app/ai';
import { paths } from '@/app/paths';
import { t } from '@/i18n/i18n';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { useHotkeys } from '@/ui/useHotkeys';
import { useIsDesktop } from '@/ui/useMediaQuery';
import { toggleChatPanel } from '@/screens/chat/chatPanelStore';
import { CommandPalette, type PaletteNavGroup } from './CommandPalette';
import { ShortcutsHelpDialog } from './ShortcutsHelpDialog';
import { closeOverlay, openPalette, openShortcutsHelp, useOverlay } from './paletteStore';
import { SHORTCUTS } from './shortcuts';
import { signOutNow } from './signOut';

/** The search field of the list on screen ("/"): visible, not behind a dialog or the editor's sheet. */
function listSearchField(): HTMLInputElement | null {
  for (const el of document.querySelectorAll<HTMLInputElement>('input[data-list-search]')) {
    if (el.disabled || el.closest('[inert], [aria-hidden="true"], [aria-modal="true"]')) continue;
    if (el.getClientRects().length === 0) continue;
    return el;
  }
  return null;
}

/** [pages]: the side menu's sections (AppShell's drawerGroups), with chat only when the AI is set up. */
export function CommandLayer({ pages }: { pages: (aiReady: boolean) => PaletteNavGroup[] }) {
  const navigate = useNavigate();
  const aiReady = useAiReady();
  const overlay = useOverlay();
  const desktop = useIsDesktop();
  const [signingOut, setSigningOut] = useState(false);

  useHotkeys([
    { keys: SHORTCUTS.palette, allowInInputs: true, handler: openPalette },
    {
      keys: SHORTCUTS.search,
      handler: () => {
        const field = listSearchField();
        if (!field) {
          openPalette();
          return;
        }
        field.focus();
        field.select();
      },
    },
    { keys: SHORTCUTS.newTransaction, handler: () => void navigate(paths.newTransaction()) },
    { keys: SHORTCUTS.help, handler: openShortcutsHelp },
    // C: the AI chat beside the screen on a desktop, its page on narrower screens.
    aiReady && { keys: SHORTCUTS.chat, handler: () => (desktop ? toggleChatPanel() : void navigate(paths.chat())) },
    { keys: SHORTCUTS.goDashboard, handler: () => void navigate(paths.dashboard()) },
    { keys: SHORTCUTS.goTransactions, handler: () => void navigate(paths.transactions()) },
    { keys: SHORTCUTS.goAccounts, handler: () => void navigate(paths.accounts()) },
    { keys: SHORTCUTS.goBudgets, handler: () => void navigate(paths.budgets()) },
  ]);

  if (overlay === 'palette') return <CommandPalette pages={pages(aiReady)} />;
  if (overlay === 'help') return <ShortcutsHelpDialog onDismiss={closeOverlay} />;
  if (overlay === 'signOut') {
    return (
      <ConfirmDialog
        title={t('settings_sign_out_title')}
        text={t('settings_sign_out_text')}
        confirmLabel={t('settings_sign_out')}
        destructive
        icon="Logout"
        busy={signingOut}
        onConfirm={() => {
          setSigningOut(true);
          void signOutNow();
        }}
        onDismiss={closeOverlay}
      />
    );
  }
  return null;
}
