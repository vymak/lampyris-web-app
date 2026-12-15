/*
 * "Skrýt tip" of the AI tips (the editor's "Účtenky může číst AI" and the rules' "Pravidla vám může navrhnout AI"),
 * shown while no Google AI Studio key is set up. Android keeps one flag in its app settings (aiTipDismissed); the web
 * keeps it in this browser's localStorage, so a dismissed tip stays hidden in every tab.
 */
import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'lampyris.aiTipDismissed';
const listeners = new Set<() => void>();
let memory = false;

function read(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1' || memory;
  } catch {
    return memory;
  }
}

/** Hides the AI tips at once and for good (in this browser). */
export function dismissAiTip(): void {
  memory = true;
  try {
    localStorage.setItem(STORAGE_KEY, '1');
  } catch {
    // Storage blocked: hidden until the page is reloaded.
  }
  for (const l of [...listeners]) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** Whether the AI tips were dismissed. */
export function useAiTipDismissed(): boolean {
  return useSyncExternalStore(subscribe, read, () => true);
}
