/*
 * Connects the offline store (offlineCache.ts) to the API client (http.ts setReadCache) under the app's settings, and
 * keeps the connection state the shell's offline banner shows: whether the browser is online and whether the screens
 * show stored answers (and since when).
 */
import { useSyncExternalStore } from 'react';
import { setReadCache } from '@/data/api/http';
import { getSettings, isRemembered } from '@/data/settings';
import { canEncrypt } from '@/data/secretBox';
import { canRead, canStore, clearOfflineCache, readOffline, storeOffline, type OfflinePolicyInput } from './offlineCache';

function policy(): OfflinePolicyInput {
  const s = getSettings();
  return {
    offlineReading: s.offlineReading,
    hideAmounts: s.hideAmounts,
    connectionMode: s.connectionMode,
    remembered: isRemembered(),
    secureContext: typeof window !== 'undefined' && window.isSecureContext && canEncrypt(),
  };
}

/** Whether offline reading can be turned on here (HTTPS and a token remembered on this device). */
export function offlineReadingAvailable(): { secure: boolean; remembered: boolean } {
  const p = policy();
  return { secure: p.secureContext, remembered: p.remembered };
}

// ---- State for the banner: stored answers shown, since when ----

let servedFromStoreAt: number | null = null;
const listeners = new Set<() => void>();
const notify = () => {
  for (const l of [...listeners]) l();
};

export function installOfflineReading(): void {
  setReadCache({
    store(server, pathAndQuery, body) {
      if (canStore(policy())) void storeOffline(server, pathAndQuery, body);
    },
    read(server, pathAndQuery) {
      return canRead(policy()) ? readOffline(server, pathAndQuery) : Promise.resolve(null);
    },
    served(fromNetwork, at) {
      const next = fromNetwork ? null : Math.min(at, servedFromStoreAt ?? at);
      if (next !== servedFromStoreAt) {
        servedFromStoreAt = next;
        notify();
      }
    },
  });
}

/** Turns offline reading off and deletes what was kept. */
export async function disableOfflineReading(update: (patch: { offlineReading: boolean }) => void): Promise<void> {
  update({ offlineReading: false });
  servedFromStoreAt = null;
  notify();
  await clearOfflineCache();
}

function subscribeServed(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** When the oldest stored answer on screen was kept, or null when the screens show live data. */
export function useServedFromStore(): number | null {
  return useSyncExternalStore(subscribeServed, () => servedFromStoreAt, () => null);
}

// ---- Online state ----

function subscribeOnline(listener: () => void) {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}

/** navigator.onLine as React state (false = certainly offline; true may still mean an unreachable server). */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
}
