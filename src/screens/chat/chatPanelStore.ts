/*
 * Whether the AI chat side panel is open (web only, desktop width). Kept in this browser, so the panel stays open
 * across pages and reloads until the user closes it.
 */
import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'lampyris.chatPanel';
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'open';
  } catch {
    return false;
  }
}

let open = typeof window !== 'undefined' ? read() : false;

export function isChatPanelOpen(): boolean {
  return open;
}

export function setChatPanelOpen(value: boolean): void {
  if (value === open) return;
  open = value;
  try {
    if (value) localStorage.setItem(STORAGE_KEY, 'open');
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // storage blocked: the panel just does not survive a reload
  }
  for (const l of [...listeners]) l();
}

export function toggleChatPanel(): void {
  setChatPanelOpen(!open);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useChatPanelOpen(): boolean {
  return useSyncExternalStore(subscribe, isChatPanelOpen, () => false);
}
