/*
 * Validation and drafts of the category editor (Android: ui/categories/CategoryEditor.kt). Server rules (v6.7.15):
 * the name is required, 1–100 characters and unique; notes keep their line breaks; a new group title creates the
 * group, "" removes the category from its group.
 */
import type { Category, CategoryDraft } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { MAX_GROUP_TITLE_LENGTH } from '@/screens/groups/groupTitle';

/** Longest category name the server accepts. */
export const MAX_CATEGORY_NAME_LENGTH = 100;
/** Longest notes the server accepts. */
export const MAX_CATEGORY_NOTES_LENGTH = 65535;

export type CategoryField = 'name' | 'notes' | 'group';
export type CategoryInputError = 'nameEmpty' | 'nameTooLong' | 'notesTooLong' | 'groupTooLong';

export interface CategoryInput {
  name: string;
  notes: string;
  groupTitle: string;
}

const length = (s: string) => [...s].length;

/** Checks [input] before it is sent; an empty object = valid. */
export function validateCategoryInput(input: CategoryInput): Partial<Record<CategoryField, CategoryInputError>> {
  const errors: Partial<Record<CategoryField, CategoryInputError>> = {};
  const name = input.name.trim();
  if (!name) errors.name = 'nameEmpty';
  else if (length(name) > MAX_CATEGORY_NAME_LENGTH) errors.name = 'nameTooLong';
  if (length(input.notes.trim()) > MAX_CATEGORY_NOTES_LENGTH) errors.notes = 'notesTooLong';
  if (length(input.groupTitle.trim()) > MAX_GROUP_TITLE_LENGTH) errors.group = 'groupTooLong';
  return errors;
}

export const isValidCategoryInput = (input: CategoryInput) => Object.keys(validateCategoryInput(input)).length === 0;

/**
 * The draft sent to the server for [input]; [original] is the edited category (null = new).
 *
 * - Notes: a new category sends no empty notes; an edited one always sends its notes, "" clears them.
 * - Group: a new category sends the title or nothing; an edited one sends the title only when it changed (null =
 *   unchanged, so a category whose group the app does not know is never detached by accident) and "" to remove it.
 */
export function categoryInputToDraft(input: CategoryInput, original: Category | null): CategoryDraft {
  const notes = input.notes.trim();
  const group = input.groupTitle.trim();
  if (original === null) {
    return { name: input.name.trim(), notes: notes || null, groupTitle: group || null };
  }
  return {
    name: input.name.trim(),
    notes,
    groupTitle: group === (original.groupTitle ?? '').trim() ? null : group,
  };
}

/** The editor field a server validation key belongs to, or null. */
export function categoryFieldForKey(key: string): CategoryField | null {
  const head = key.split('.')[0];
  if (head === 'name') return 'name';
  if (head === 'notes') return 'notes';
  if (head === 'object_group_title' || head === 'object_group_id') return 'group';
  return null;
}

/** The server's messages of a failed save per editor field (first non-blank message each). */
export function categoryFieldErrors(error: unknown): Partial<Record<CategoryField, string>> {
  const result: Partial<Record<CategoryField, string>> = {};
  if (!(error instanceof FireflyError) || error.kind !== 'validation') return result;
  for (const [key, messages] of Object.entries(error.fieldErrors)) {
    const field = categoryFieldForKey(key);
    const message = messages.find((m) => m.trim());
    if (field && message && result[field] === undefined) result[field] = message;
  }
  return result;
}
