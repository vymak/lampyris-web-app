/*
 * What the user has on screen (web only), for the AI chat side panel: every shown Screen registers its title and
 * subtitle with its frame (page, list, detail pane, editor sheet), like the document title (Screen.tsx). The chat
 * reads it when a question is sent, so "this account" or "here" means what the user looks at.
 */

export type ScreenEntryKind = 'page' | 'master' | 'pane' | 'sheet';

export interface ScreenEntry {
  id: number;
  kind: ScreenEntryKind;
  title: string;
  subtitle: string | null;
}

let seq = 0;
const entries: ScreenEntry[] = [];

/** Registers a shown screen; returns its removal. */
export function registerScreen(kind: ScreenEntryKind, title: string, subtitle: string | null): () => void {
  const entry: ScreenEntry = { id: ++seq, kind, title, subtitle };
  entries.push(entry);
  return () => {
    const i = entries.indexOf(entry);
    if (i >= 0) entries.splice(i, 1);
  };
}

/** The shown screens, the main one (page or list) first, then a detail pane, then the editor sheet. */
export function shownScreens(): ScreenEntry[] {
  const rank: Record<ScreenEntryKind, number> = { page: 0, master: 0, pane: 1, sheet: 2 };
  return [...entries].sort((a, b) => rank[a.kind] - rank[b.kind] || a.id - b.id);
}

/** For tests. */
export function clearScreensForTests(): void {
  entries.length = 0;
}
