/*
 * Which keyboard overlay is open (the command palette or the shortcuts help) and the palette's recent items (web only).
 * Any screen opens them with openPalette() / openShortcutsHelp(); CommandLayer (rendered once by AppShell) shows them.
 *
 * Recent items are kept per data source (the server's address, or the demo) in localStorage, without amounts.
 */
import { useSyncExternalStore } from 'react';
import type { IconName } from '@/ui/Icon';
import { pushRecent } from './paletteLogic';

export type Overlay = 'palette' | 'help' | 'signOut' | null;

let overlay: Overlay = null;
const listeners = new Set<() => void>();

function set(next: Overlay) {
  if (overlay === next) return;
  overlay = next;
  for (const l of [...listeners]) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Opens the command palette (Ctrl+K, the search buttons). */
export const openPalette = () => set('palette');
/** Opens the "Klávesové zkratky" help (?, the palette, Settings). */
export const openShortcutsHelp = () => set('help');
/** Asks whether to sign out (the palette's "Odhlásit…"). */
export const openSignOut = () => set('signOut');
export const closeOverlay = () => set(null);

export function useOverlay(): Overlay {
  return useSyncExternalStore(subscribe, () => overlay, () => null);
}

// ------------------------------------------------------------------------------------------- Recent items

export interface RecentEntry {
  /** "account:3", "page:/budgets", "action:new_transfer", "tx:42" … */
  key: string;
  title: string;
  subtitle?: string | null;
  icon: IconName;
  /** Where it leads; actions are run again by their key instead. */
  path?: string | null;
}

const RECENT_KEY = 'lampyris.palette.recent';
const MAX_RECENT = 6;

function readAll(): Record<string, RecentEntry[]> {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, RecentEntry[]>) : {};
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, RecentEntry[]>) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(all));
  } catch {
    // storage full or blocked: no recent items
  }
}

export function recentItems(sourceKey: string | null): RecentEntry[] {
  if (!sourceKey) return [];
  const list = readAll()[sourceKey];
  return Array.isArray(list) ? list.filter((e) => e && typeof e.key === 'string' && typeof e.title === 'string') : [];
}

export function rememberRecent(sourceKey: string | null, entry: RecentEntry): void {
  if (!sourceKey) return;
  const all = readAll();
  all[sourceKey] = pushRecent(recentItems(sourceKey), entry, MAX_RECENT);
  writeAll(all);
}

/** Forgets the recent items of a data source (signing out). */
export function forgetRecent(sourceKey: string | null): void {
  if (!sourceKey) return;
  const all = readAll();
  delete all[sourceKey];
  writeAll(all);
}
