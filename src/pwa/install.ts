/*
 * Installing the app. Chrome and Edge (Android and desktop) fire beforeinstallprompt when the app can be installed:
 * it is kept and offered as "Install app" in Settings and once on the overview. Safari on iPhone and iPad has no such
 * event: there the app explains "Share → Add to Home Screen". Firefox desktop installs nothing.
 */
import { useSyncExternalStore } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type InstallState = 'prompt' | 'ios' | 'installed' | 'unavailable';

let deferred: BeforeInstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const notify = () => {
  for (const l of [...listeners]) l();
};

/** Runs in the app's own window (installed): display-mode standalone, or Safari's navigator.standalone. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** iPhone, iPod or iPad (iPadOS reports itself as a Mac with touch). */
export function isIos(userAgent: string, maxTouchPoints: number): boolean {
  return /iphone|ipad|ipod/i.test(userAgent) || (/macintosh/i.test(userAgent) && maxTouchPoints > 1);
}

/** The state from its inputs (pure, for tests). */
export function installState(input: { standalone: boolean; installed: boolean; prompt: boolean; ios: boolean; secure: boolean }): InstallState {
  if (input.standalone || input.installed) return 'installed';
  if (input.prompt) return 'prompt';
  if (input.ios && input.secure) return 'ios';
  return 'unavailable';
}

function current(): InstallState {
  return installState({
    standalone: isStandalone(),
    installed,
    prompt: deferred !== null,
    ios: typeof navigator !== 'undefined' && isIos(navigator.userAgent, navigator.maxTouchPoints ?? 0),
    secure: typeof window !== 'undefined' && window.isSecureContext,
  });
}

let snapshot: InstallState = 'unavailable';
function refresh() {
  const next = current();
  if (next !== snapshot) {
    snapshot = next;
    notify();
  }
}

/** Starts listening; call once before the first render (the event may come early). */
export function captureInstallPrompt(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    refresh();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    refresh();
  });
  window.matchMedia?.('(display-mode: standalone)').addEventListener?.('change', refresh);
  refresh();
}

/** Shows the browser's install dialog; true when the user installed. */
export async function promptInstall(): Promise<boolean> {
  const event = deferred;
  if (!event) return false;
  // The event can be used only once.
  deferred = null;
  await event.prompt();
  const { outcome } = await event.userChoice;
  if (outcome === 'accepted') installed = true;
  refresh();
  return outcome === 'accepted';
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useInstallState(): InstallState {
  return useSyncExternalStore(subscribe, () => snapshot, () => 'unavailable' as InstallState);
}

// ---- The overview's one-time hint ----

const HINT_KEY = 'lampyris.pwa.installHint';

export function installHintDismissed(): boolean {
  try {
    return localStorage.getItem(HINT_KEY) === 'dismissed';
  } catch {
    return true;
  }
}

export function dismissInstallHint(): void {
  try {
    localStorage.setItem(HINT_KEY, 'dismissed');
  } catch {
    // storage blocked: the hint comes back next time
  }
}
