/*
 * A small subset of the Firefly III search syntax for the demo (Android: DemoSearch.kt):
 * - free words or "quoted phrases": case-insensitive substring of description, group title, category, budget,
 *   source/destination account names, notes and tags;
 * - `amount_more:100`, `amount_less:100`, `amount:100` (also `amount_is:`), decimal comma or point;
 * - `category:Name` / `category_is:` (exact, case-insensitive), `category_contains:`;
 * - `budget:` / `budget_is:`, `tag:` / `tag_is:`, `description_contains:`, `notes_contains:`,
 *   `type:withdrawal|deposit|transfer`, `date_after:`, `date_before:`, `date_on:`.
 *
 * All terms must match the same split; a group matches when any of its splits does. Unknown operators are searched
 * as plain text.
 */
import { Big } from '@/lib/decimal';
import { type LocalDate, dateOf, isValidLocalDate } from '@/lib/dates';
import { type Page, TRANSACTION_TYPE_API, type TransactionGroup, type TransactionSplit } from '@/domain/models';
import type { DemoLedger } from './ledger';

export type DemoSplitPredicate = (group: TransactionGroup, split: TransactionSplit) => boolean;

interface Token {
  text: string;
  literal: boolean;
}

/** Parsed terms, or null for a blank query. */
export function parseDemoSearch(query: string): DemoSplitPredicate[] | null {
  const tokens = tokenize(query);
  if (tokens.length === 0) return null;
  return tokens.map(predicate);
}

function tokenize(query: string): Token[] {
  const tokens: Token[] = [];
  let current = '';
  let inQuotes = false;
  let literal = false;
  for (const char of query) {
    if (char === '"') {
      if (!inQuotes && current.length === 0) literal = true;
      inQuotes = !inQuotes;
    } else if (/\s/.test(char) && !inQuotes) {
      const text = current.trim();
      if (text) tokens.push({ text, literal });
      current = '';
      literal = false;
    } else {
      current += char;
    }
  }
  const text = current.trim();
  if (text) tokens.push({ text, literal });
  return tokens;
}

function predicate(token: Token): DemoSplitPredicate {
  if (!token.literal) {
    const colon = token.text.indexOf(':');
    if (colon > 0) {
      const key = token.text.slice(0, colon).toLowerCase();
      const value = token.text.slice(colon + 1).trim();
      const operator = operatorFor(key, value);
      if (operator) return operator;
    }
  }
  const needle = token.text.toLowerCase();
  return (group, split) => haystack(group, split).includes(needle);
}

function parseAmount(value: string): Big | null {
  const text = value.replace(/\s/g, '').replaceAll(',', '.');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) return null;
  return new Big(text);
}

function parseDate(value: string): LocalDate | null {
  const text = value.slice(0, 10);
  return isValidLocalDate(text) ? text : null;
}

function operatorFor(key: string, value: string): DemoSplitPredicate | null {
  if (value === '') return null;
  const lower = value.toLowerCase();
  switch (key) {
    case 'amount_more':
    case 'more': {
      const limit = parseAmount(value);
      return limit ? (_g, s) => s.amount.gt(limit) : null;
    }
    case 'amount_less':
    case 'less': {
      const limit = parseAmount(value);
      return limit ? (_g, s) => s.amount.lt(limit) : null;
    }
    case 'amount':
    case 'amount_is':
    case 'amount_exactly': {
      const exact = parseAmount(value);
      return exact ? (_g, s) => s.amount.eq(exact) : null;
    }
    case 'category':
    case 'category_is':
      return (_g, s) => s.categoryName?.toLowerCase() === lower;
    case 'category_contains':
      return (_g, s) => s.categoryName?.toLowerCase().includes(lower) === true;
    case 'budget':
    case 'budget_is':
      return (_g, s) => s.budgetName?.toLowerCase() === lower;
    case 'has_no_category':
      return (_g, s) => s.categoryId === null;
    case 'has_no_budget':
      return (_g, s) => s.budgetId === null;
    case 'tag':
    case 'tag_is':
      return (_g, s) => s.tags.some((tag) => tag.toLowerCase() === lower);
    case 'description_contains':
      return (_g, s) => s.description.toLowerCase().includes(lower);
    case 'notes_contains':
      return (_g, s) => s.notes?.toLowerCase().includes(lower) === true;
    case 'type':
      return (_g, s) => TRANSACTION_TYPE_API[s.type] === lower;
    case 'date_after':
    case 'date_from': {
      const day = parseDate(value);
      return day ? (_g, s) => dateOf(s.date) >= day : null;
    }
    case 'date_before':
    case 'date_to': {
      const day = parseDate(value);
      return day ? (_g, s) => dateOf(s.date) <= day : null;
    }
    case 'date_on':
    case 'date_is':
    case 'on': {
      const day = parseDate(value);
      return day ? (_g, s) => dateOf(s.date) === day : null;
    }
    default:
      return null;
  }
}

function haystack(group: TransactionGroup, split: TransactionSplit): string {
  const parts = [split.description, group.title, split.categoryName, split.budgetName, split.sourceName, split.destinationName, split.notes, ...split.tags];
  return parts.filter((p) => p != null).join('\n').toLowerCase();
}

/** One page of the groups matching [query], newest first (an empty page for a blank query). */
export function searchGroups(ledger: DemoLedger, query: string, page: number): Page<TransactionGroup> {
  const predicates = parseDemoSearch(query);
  if (!predicates) return { items: [], currentPage: Math.max(1, page), totalPages: 1, total: 0 };
  return ledger.paginate(
    ledger.index.newestFirst.filter((group) => group.splits.some((split) => predicates.every((p) => p(group, split)))),
    page,
  );
}
