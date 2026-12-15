/*
 * Registers the service worker (public/sw.js) and tracks a waiting new version.
 *
 * Only in the production build and a secure context: service workers need HTTPS (or localhost). Opened over plain
 * http on a LAN address the app runs as before, without installation, offline start or sharing into it.
 */
import { useSyncExternalStore } from 'react';

let registration: ServiceWorkerRegistration | null = null;
let waiting: ServiceWorker | null = null;
const listeners = new Set<() => void>();
const notify = () => {
  for (const l of [...listeners]) l();
};

/** Whether this page can have a service worker at all. */
export function serviceWorkerSupported(): boolean {
  return import.meta.env.PROD && typeof window !== 'undefined' && window.isSecureContext && 'serviceWorker' in navigator;
}

function setWaiting(worker: ServiceWorker | null) {
  if (worker === waiting) return;
  waiting = worker;
  notify();
}

function track(reg: ServiceWorkerRegistration) {
  // A waiting worker next to a controlling one is an update (the very first worker activates on its own).
  if (reg.waiting && navigator.serviceWorker.controller) setWaiting(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const installing = reg.installing;
    installing?.addEventListener('statechange', () => {
      if (installing.state === 'installed' && navigator.serviceWorker.controller) setWaiting(reg.waiting ?? installing);
    });
  });
}

export async function registerServiceWorker(): Promise<void> {
  if (!serviceWorkerSupported()) return;
  try {
    registration = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
    track(registration);
    // Long-open tabs and installed apps look for a new version when they come back to the front, at most hourly.
    let lastCheck = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastCheck < 60 * 60 * 1000) return;
      lastCheck = Date.now();
      void registration?.update().catch(() => undefined);
    });
  } catch (e) {
    console.warn('Lampyris: service worker not registered', e);
  }
}

/** Looks for a new version now (tests, and the settings' "Check for updates"). */
export async function checkForUpdate(): Promise<void> {
  await registration?.update();
}

/** Activates the waiting version and reloads the page once it controls it. */
export function applyUpdate(): void {
  const worker = waiting;
  if (!worker) return;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  });
  worker.postMessage({ type: 'SKIP_WAITING' });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether a new version waits for "Reload". */
export function useUpdateAvailable(): boolean {
  return useSyncExternalStore(subscribe, () => waiting !== null, () => false);
}
