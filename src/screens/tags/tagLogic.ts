/*
 * Pure logic of the tag screens (Android: ui/tags/TagsViewModel.kt sortTags/filterTags, TagEditor.kt validation and
 * draft). Server rules (v6.7.15): the name ("tag") is required, at most 1024 characters and unique; line breaks in the
 * description are removed; the date must lie between 1970-01-02 and 2038-01-17 (exclusive).
 */
import type { Tag, TagDraft } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { language } from '@/i18n/i18n';
import type { LocalDate } from '@/lib/dates';

/** Longest tag name the server accepts. */
export const MAX_TAG_NAME_LENGTH = 1024;
/** Longest description the server accepts. */
export const MAX_TAG_DESCRIPTION_LENGTH = 32768;
/** First and last date the server accepts (its rule is after:1970-01-02, before:2038-01-17). */
export const MIN_TAG_DATE: LocalDate = '1970-01-03';
export const MAX_TAG_DATE: LocalDate = '2038-01-16';

export type TagField = 'name' | 'description' | 'date';
export type TagInputError = 'nameEmpty' | 'nameTooLong' | 'descriptionTooLong' | 'dateOutOfRange';

/** What the user typed into the tag editor. */
export interface TagInput {
  name: string;
  description: string;
  date: LocalDate | null;
}

const length = (s: string) => [...s].length;

/** Checks [input] before it is sent; an empty object = valid. */
export function validateTagInput(input: TagInput): Partial<Record<TagField, TagInputError>> {
  const errors: Partial<Record<TagField, TagInputError>> = {};
  const name = input.name.trim();
  if (!name) errors.name = 'nameEmpty';
  else if (length(name) > MAX_TAG_NAME_LENGTH) errors.name = 'nameTooLong';
  if (length(input.description.trim()) > MAX_TAG_DESCRIPTION_LENGTH) errors.description = 'descriptionTooLong';
  if (input.date !== null && (input.date < MIN_TAG_DATE || input.date > MAX_TAG_DATE)) errors.date = 'dateOutOfRange';
  return errors;
}

export const sameTagInput = (a: TagInput, b: TagInput) => a.name === b.name && a.description === b.description && a.date === b.date;

/**
 * The draft sent to the server. A new tag sends no empty description; an edited one sends "" to clear it (the server
 * clears the description for "" or null, and a missing key would keep the old one).
 */
export function tagInputToDraft(input: TagInput, isNew: boolean): TagDraft {
  const text = input.description.replace(/\n/g, ' ').trim();
  return { name: input.name.trim(), description: isNew ? text || null : text, date: input.date };
}

/** The editor field a server validation key belongs to, or null. */
export function tagFieldForKey(key: string): TagField | null {
  switch (key.split('.')[0]) {
    case 'tag':
    case 'name':
      return 'name';
    case 'description':
      return 'description';
    case 'date':
      return 'date';
    default:
      return null;
  }
}

/** The server's messages per editor field of a 422 (first non-blank message per field); empty for other errors. */
export function tagFieldErrors(error: unknown): Partial<Record<TagField, string>> {
  const result: Partial<Record<TagField, string>> = {};
  if (!(error instanceof FireflyError) || error.kind !== 'validation') return result;
  for (const [key, messages] of Object.entries(error.fieldErrors)) {
    const field = tagFieldForKey(key);
    const message = messages.find((m) => m.trim());
    if (field && message && result[field] === undefined) result[field] = message;
  }
  return result;
}

/** Tags without duplicates (by id), sorted by name in the UI language's collation. */
export function sortTags(tags: Tag[]): Tag[] {
  const seen = new Set<string>();
  const unique = tags.filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)));
  const collator = new Intl.Collator(language());
  return unique.sort((a, b) => collator.compare(a.name, b.name));
}

/** Lower case without diacritics and with single spaces, for search. */
export function searchKey(text: string): string {
  return text.normalize('NFD').replace(/\p{Mn}+/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Tags whose name or description contains every word of [query], ignoring letter case and diacritics ("dovolena"
 * finds "Dovolená"). A blank query returns [tags] unchanged.
 */
export function filterTags(tags: Tag[], query: string): Tag[] {
  const words = searchKey(query).split(' ').filter(Boolean);
  if (words.length === 0) return tags;
  return tags.filter((tag) => {
    const haystack = searchKey(`${tag.name} ${tag.description ?? ''}`);
    return words.every((w) => haystack.includes(w));
  });
}
