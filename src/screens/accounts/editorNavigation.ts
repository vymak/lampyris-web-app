/*
 * Leaving full-screen editors (Android: closeEditorAfterSave / closeEditorAfterDelete and the editors' BackHandler).
 * Shared by the account and budget editors.
 */
import { useCallback, useEffect, useRef } from 'react';
import { useBlocker, type Blocker, type NavigateFunction } from 'react-router';

/** Position of the current entry in the app's history (react-router keeps it in history.state.idx). */
function historyIndex(): number {
  const state = window.history.state as { idx?: number } | null;
  return typeof state?.idx === 'number' ? state.idx : 0;
}

/** Goes [steps] entries back when the history has them, else replaces the page with [fallback]. */
export function goBackOr(navigate: NavigateFunction, steps: number, fallback: string): void {
  if (historyIndex() >= steps) void navigate(-steps);
  else void navigate(fallback, { replace: true });
}

export interface EditorGuard {
  /** The navigation waiting for the discard dialog (state 'blocked'), else unblocked. */
  blocker: Blocker;
  /** Call right before leaving after a save or delete: the guard lets that navigation through. */
  allowLeave: () => void;
}

/**
 * Keeps the user in an editor with unsaved changes: an in-app navigation while [dirty] is blocked so the screen can
 * ask (show the discard dialog while blocker.state is 'blocked'); while [busy] (saving, deleting) every navigation is
 * swallowed, because leaving would hide whether the change was stored. Reloading or closing the tab asks the browser.
 */
export function useEditorGuard(dirty: boolean, busy: boolean): EditorGuard {
  const leaving = useRef(false);
  const flags = useRef({ dirty, busy });
  flags.current = { dirty, busy };
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (leaving.current) return false;
    if (currentLocation.pathname === nextLocation.pathname && currentLocation.search === nextLocation.search) return false;
    return flags.current.dirty || flags.current.busy;
  });

  useEffect(() => {
    if (blocker.state === 'blocked' && flags.current.busy) blocker.reset();
  }, [blocker]);

  useEffect(() => {
    if (!dirty && !busy) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (leaving.current) return;
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty, busy]);

  const allowLeave = useCallback(() => {
    leaving.current = true;
  }, []);
  return { blocker, allowLeave };
}
