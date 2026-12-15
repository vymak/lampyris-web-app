/*
 * Object group titles (Android: ui/groups/GroupRename.kt validateGroupTitle, ObjectGroupField.kt groupSuggestions).
 * Firefly III has no "create group" call: saving an object with a title that matches no group creates that group.
 */
import type { ObjectGroup } from '@/domain/models';

/** Longest group title the app sends (the server allows more, but its column is 255 characters wide). */
export const MAX_GROUP_TITLE_LENGTH = 255;

export type GroupTitleError = 'empty' | 'tooLong' | 'duplicate';

/**
 * Local check of a group title before it is sent: not blank, at most MAX_GROUP_TITLE_LENGTH characters and not the
 * exact title of another group in [otherTitles].
 */
export function validateGroupTitle(title: string, otherTitles: Iterable<string> = []): GroupTitleError | null {
  const trimmed = title.trim();
  if (!trimmed) return 'empty';
  if ([...trimmed].length > MAX_GROUP_TITLE_LENGTH) return 'tooLong';
  for (const other of otherTitles) if (other === trimmed) return 'duplicate';
  return null;
}

/**
 * Groups offered for [query]: all of them (by order, then title) when the query is empty, otherwise those whose title
 * contains it (case-insensitive), titles starting with it first.
 */
export function groupSuggestions(groups: ObjectGroup[], query: string): ObjectGroup[] {
  const sorted = [...groups].sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  if (!query) return sorted;
  const q = query.toLowerCase();
  const matching = sorted.filter((g) => g.title.toLowerCase().includes(q));
  return [...matching.filter((g) => g.title.toLowerCase().startsWith(q)), ...matching.filter((g) => !g.title.toLowerCase().startsWith(q))];
}

/** Whether saving [value] would create a new group ([groups] null = unknown: no hint). */
export function isNewGroupTitle(groups: ObjectGroup[] | null, value: string): boolean {
  const query = value.trim();
  return groups !== null && query !== '' && !groups.some((g) => g.title === query);
}

/**
 * What an editor sends for the group field: the trimmed value when it differs from the stored title, "" to remove the
 * group, null for no change.
 */
export function groupTitleToSend(value: string, stored: string | null | undefined): string | null {
  const trimmed = value.trim();
  const current = stored?.trim() ?? '';
  if (trimmed === current) return null;
  return trimmed;
}
