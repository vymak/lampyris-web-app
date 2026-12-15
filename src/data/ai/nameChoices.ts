/*
 * Names of the user's own objects the model may choose from (Android: NameChoices.kt and ReceiptCategories in
 * GeminiRequests.kt; docs/PHASE4_NOTES.md F0.1).
 *
 * Names are trimmed, inner whitespace (also line breaks, so a name can never break a prompt line) is collapsed to one
 * space, blank names, the NO_CHOICE sentinel and duplicates are dropped, and the list is capped. Up to maxEnum names go
 * into the JSON schema as an enum plus the NO_CHOICE sentinel; longer lists go into the prompt and the schema field is
 * a nullable string ("trim large enum lists", Gemini structured output). An empty list has no schema property at all.
 */
import type { JsonObject } from '@/domain/ai';

export type ChoiceMode = 'NONE' | 'ENUM' | 'PROMPT_LIST';

/** "None of the listed names fits" in enum mode (U+2014). */
export const NO_CHOICE = '—';

const WHITESPACE = /\s+/g;

export const normalizeName = (name: string) => name.replace(WHITESPACE, ' ').trim();

const sameIgnoringCase = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export class NameChoices {
  /** Up to this many names go into the schema as an enum (heuristic, not a documented Gemini limit). */
  static readonly MAX_ENUM = 50;
  /** At most this many names of one kind are sent at all. */
  static readonly MAX_TOTAL = 100;

  /** Normalized name to the caller's original string (returned unchanged, so the UI can match it exactly). */
  private readonly options: [string, string][];
  readonly mode: ChoiceMode;

  constructor(names: readonly string[], private readonly maxEnum = NameChoices.MAX_ENUM, maxTotal = NameChoices.MAX_TOTAL) {
    const seen = new Set<string>();
    const options: [string, string][] = [];
    for (const original of names) {
      const name = normalizeName(original);
      if (!name || name === NO_CHOICE || seen.has(name)) continue;
      seen.add(name);
      options.push([name, original]);
    }
    this.options = options.slice(0, Math.max(0, maxTotal));
    this.mode = this.options.length === 0 ? 'NONE' : this.options.length <= this.maxEnum ? 'ENUM' : 'PROMPT_LIST';
  }

  /** The normalized names, as they are sent to the model. */
  get names(): string[] {
    return this.options.map(([name]) => name);
  }

  get isEmpty(): boolean {
    return this.options.length === 0;
  }

  /** The same names, never as an enum (the retry after a 400 for a schema that is too complex). */
  listedInPrompt(): NameChoices {
    return new NameChoices(this.options.map(([, original]) => original), 0, this.options.length);
  }

  /**
   * The caller's original name for the model's answer: exact match of the normalized text first, then ignoring case.
   * Null for null, blank, the NO_CHOICE sentinel and any name that is not in the list.
   */
  match(answer: string | null | undefined): string | null {
    if (answer === null || answer === undefined) return null;
    const name = normalizeName(answer);
    if (!name || name === NO_CHOICE) return null;
    const found = this.options.find(([n]) => n === name) ?? this.options.find(([n]) => sameIgnoringCase(n, name));
    return found ? found[1] : null;
  }

  /**
   * Schema of a single choice: ENUM {"type":"string","enum":[...names,"—"]}, PROMPT_LIST {"type":["string","null"]}
   * (the names are in the prompt), NONE null (drop the property and its required entry).
   */
  scalarSchema(description: string): JsonObject | null {
    switch (this.mode) {
      case 'NONE':
        return null;
      case 'ENUM':
        return { type: 'string', enum: [...this.names, NO_CHOICE], description };
      case 'PROMPT_LIST':
        return { type: ['string', 'null'], description };
    }
  }
}

/**
 * The category names of a receipt scan. Trimmed, blank and duplicate names dropped, capped at MAX_CATEGORIES. Up to
 * MAX_ENUM names go into the JSON schema as an enum (plus the NO_CATEGORY sentinel); longer lists go into the prompt.
 */
export class ReceiptCategories {
  static readonly MAX_CATEGORIES = 100;
  static readonly MAX_ENUM = 50;
  /** "No category fits" in enum mode. */
  static readonly NO_CATEGORY = NO_CHOICE;

  private readonly choices: NameChoices;

  constructor(categories: readonly string[]) {
    this.choices = new NameChoices(categories, ReceiptCategories.MAX_ENUM, ReceiptCategories.MAX_CATEGORIES);
  }

  get names(): string[] {
    return this.choices.names;
  }

  get mode(): ChoiceMode {
    return this.choices.mode;
  }

  /** The caller's category for the model's answer: exact match first, then ignoring case; else null. */
  match(answer: string | null | undefined): string | null {
    return this.choices.match(answer);
  }
}
