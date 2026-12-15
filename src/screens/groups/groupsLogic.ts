/*
 * Pure logic of the object group screens (Android: ui/groups/ObjectGroupsViewModel.kt, ObjectGroupDetailViewModel.kt,
 * GroupRename.kt).
 */
import type { ObjectGroup, ObjectGroupMembers } from '@/domain/models';
import { FireflyError } from '@/domain/errors';

/** The groups in their order (then by title). */
export function sortGroups(groups: ObjectGroup[]): ObjectGroup[] {
  return [...groups].sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

/**
 * Moving [groupId] one place up ([delta] -1) or down (+1): the list with the two rows swapped (each taking the
 * other's order) and the order to send for the moved group (its neighbour's). Null when the move is impossible.
 */
export function moveGroup(groups: ObjectGroup[], groupId: string, delta: number): { swapped: ObjectGroup[]; group: ObjectGroup; newOrder: number } | null {
  const index = groups.findIndex((g) => g.id === groupId);
  const target = index + delta;
  if (index < 0 || delta === 0 || target < 0 || target >= groups.length) return null;
  const group = groups[index];
  const neighbour = groups[target];
  const swapped = [...groups];
  swapped[target] = { ...group, order: neighbour.order };
  swapped[index] = { ...neighbour, order: group.order };
  return { swapped, group, newOrder: neighbour.order };
}

export function memberCount(members: ObjectGroupMembers): number {
  return members.accounts.length + members.categories.length + members.piggyBanks.length + members.subscriptions.length;
}

/** The first non-blank line of [text] (a category's notes as a row's supporting text). */
export function firstNonBlankLine(text: string | null | undefined): string | null {
  return text?.split(/\r?\n/).find((l) => l.trim()) ?? null;
}

/** The server's message for the title of a failed rename (422 on "title…"), or null. */
export function renameTitleError(error: unknown): string | null {
  if (!(error instanceof FireflyError) || error.kind !== 'validation') return null;
  for (const [key, messages] of Object.entries(error.fieldErrors)) {
    if (key.split('.')[0] !== 'title') continue;
    const message = messages.find((m) => m.trim());
    if (message) return message;
  }
  return null;
}
