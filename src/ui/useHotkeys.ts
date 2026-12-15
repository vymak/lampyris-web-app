/*
 * Keyboard shortcuts in React (web only). useHotkeys registers shortcuts while the calling component is mounted; one
 * listener on the window (capture phase, so it sees the page as it is before any dialog reacts to the key) feeds the
 * shared HotkeyDispatcher (hotkeys.ts).
 *
 * Rules (hotkeys.ts has the details):
 * - ignored while typing in a text field, unless the shortcut is meant for forms (allowInInputs: Ctrl+Enter, Esc);
 * - a global shortcut (no scope) does nothing while any modal dialog is open (role="dialog" aria-modal="true": the
 *   app's dialogs, bottom sheets, the editor's side sheet, the command palette);
 * - a scoped shortcut (an editor's Ctrl+Enter, a pane's Esc) fires only when the topmost modal dialog contains its
 *   element (or none is open) and the element is not hidden behind one (inert).
 */
import { useEffect, useRef } from 'react';
import { HotkeyDispatcher, isApplePlatform, type HotkeyBinding, type KeyEventLike } from './hotkeys';

/** The topmost open modal dialog: portals are appended to the body, so the last one in the document is on top. */
export function topModalDialog(): Element | null {
  if (typeof document === 'undefined') return null;
  const all = document.querySelectorAll('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]');
  return all.length > 0 ? all[all.length - 1] : null;
}

function blocked(binding: HotkeyBinding): boolean {
  const modal = topModalDialog();
  const scope = binding.scope?.();
  if (scope === undefined) return modal !== null;
  if (!(scope instanceof Element) || !scope.isConnected) return true;
  if (scope.closest('[inert]')) return true;
  return modal !== null && !modal.contains(scope);
}

let dispatcher: HotkeyDispatcher | null = null;

function shared(): HotkeyDispatcher {
  if (!dispatcher) {
    dispatcher = new HotkeyDispatcher({ now: () => Date.now(), blocked });
    window.addEventListener('keydown', (e) => dispatcher?.handle(e as KeyEventLike), true);
  }
  return dispatcher;
}

/**
 * Registers [bindings] while mounted. The latest handlers are always called (no need to memoize them); pass the keys
 * that change which shortcuts exist in [deps].
 */
export function useHotkeys(bindings: (HotkeyBinding | null | false | undefined)[], deps: unknown[] = []): void {
  const ref = useRef(bindings);
  ref.current = bindings;
  useEffect(() => {
    const d = shared();
    const removers = ref.current.map((b, index) => {
      if (!b) return () => undefined;
      // Forward to the newest binding at this position, so handlers see the current state.
      const current = () => ref.current[index] || b;
      return d.add({
        keys: b.keys,
        allowInInputs: b.allowInInputs,
        preventDefault: b.preventDefault,
        scope: b.scope ? () => current().scope?.() : undefined,
        when: (e) => current().when?.(e) ?? true,
        handler: (e) => current().handler(e),
      });
    });
    return () => removers.forEach((remove) => remove());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref.current.map((b) => (b ? b.keys : '')).join('|'), ...deps]);
}

/** Whether this browser runs on a Mac/iOS (shortcuts show ⌘ instead of Ctrl). */
export function useApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return isApplePlatform(nav.userAgentData?.platform || nav.platform || nav.userAgent || '');
}
