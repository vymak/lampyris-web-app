/*
 * Matching and ranking of the command palette (web only): diacritics- and case-insensitive ("uc" finds "Účty",
 * "zabava" finds "Zábava"), every word of the query must match, the title counts more than the keywords, and the
 * matched parts of the title are returned for highlighting.
 */

/** Folds one character: lower case without diacritics ("Č" → "c"). May return more or fewer characters. */
function foldChar(ch: string): string {
  return ch.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
}

/** [text] lower-cased without diacritics. */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
}

/** The folded text and, for each of its characters, the index of the character in [text] it came from. */
export function foldWithMap(text: string): { folded: string; map: number[] } {
  let folded = '';
  const map: number[] = [];
  let index = 0;
  for (const ch of text) {
    const f = foldChar(ch);
    for (let i = 0; i < f.length; i++) map.push(index);
    folded += f;
    index += ch.length;
  }
  map.push(index);
  return { folded, map };
}

/** The words of a query, folded. */
export function queryTokens(query: string): string[] {
  return fold(query)
    .split(/\s+/)
    .filter((w) => w.length > 0);
}

export type Range = [start: number, end: number];

export interface MatchResult {
  score: number;
  /** Matched parts of the title (indexes into the original title), sorted and merged. */
  ranges: Range[];
}

const isWordChar = (ch: string | undefined) => !!ch && /[\p{L}\p{N}]/u.test(ch);

/** Where [token] starts a word in [folded] (the earliest), else -1. */
function wordStart(folded: string, token: string): number {
  let from = 0;
  for (;;) {
    const at = folded.indexOf(token, from);
    if (at < 0) return -1;
    if (at === 0 || !isWordChar(folded[at - 1])) return at;
    from = at + 1;
  }
}

/** Score of one token against the title: exact 100, prefix 80, word start 60, inside 40; null = no match. */
function titleScore(folded: string, token: string): { score: number; at: number } | null {
  if (folded === token) return { score: 100, at: 0 };
  if (folded.startsWith(token)) return { score: 80, at: 0 };
  const word = wordStart(folded, token);
  if (word >= 0) return { score: 60, at: word };
  const inside = folded.indexOf(token);
  return inside >= 0 ? { score: 40, at: inside } : null;
}

/** Score of one token against the keywords (account number, group, type …). */
function keywordScore(keywords: string[], token: string): number | null {
  let best: number | null = null;
  for (const k of keywords) {
    const s = k.startsWith(token) || wordStart(k, token) >= 0 ? 30 : k.includes(token) ? 20 : null;
    if (s !== null && (best === null || s > best)) best = s;
  }
  return best;
}

function mergeRanges(ranges: Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/**
 * Matches [query] against an item: every word must be found in the title or the keywords. Null when it does not
 * match; an empty query matches everything with score 0.
 */
export function matchItem(query: string, title: string, keywords: readonly string[] = []): MatchResult | null {
  const tokens = queryTokens(query);
  if (tokens.length === 0) return { score: 0, ranges: [] };
  const { folded, map } = foldWithMap(title);
  const foldedKeywords = keywords.filter(Boolean).map(fold);
  let total = 0;
  const ranges: Range[] = [];
  for (const token of tokens) {
    const inTitle = titleScore(folded, token);
    if (inTitle) {
      total += inTitle.score;
      ranges.push([map[inTitle.at], map[inTitle.at + token.length]]);
      continue;
    }
    const inKeywords = keywordScore(foldedKeywords, token);
    if (inKeywords === null) return null;
    total += inKeywords;
  }
  let score = total / tokens.length;
  // The whole query as typed, in order: above the same words scattered.
  const phrase = tokens.join(' ');
  if (tokens.length > 1 && folded.includes(phrase)) score += 15;
  return { score, ranges: mergeRanges(ranges) };
}

/** Splits [text] into plain and highlighted parts by [ranges]. */
export function highlightParts(text: string, ranges: readonly Range[]): { text: string; mark: boolean }[] {
  const parts: { text: string; mark: boolean }[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) parts.push({ text: text.slice(at, start), mark: false });
    if (end > start) parts.push({ text: text.slice(start, end), mark: true });
    at = Math.max(at, end);
  }
  if (at < text.length) parts.push({ text: text.slice(at), mark: false });
  return parts;
}

export interface Rankable {
  title: string;
  keywords?: readonly string[];
  /** Added to the score (e.g. inactive accounts get a negative one). */
  boost?: number;
}

export interface Ranked<T> {
  item: T;
  match: MatchResult;
}

/**
 * The items matching [query], best first (ties: shorter title, then alphabetical, then the given order), at most
 * [limit]. An empty query keeps the given order.
 */
export function rankItems<T extends Rankable>(query: string, items: readonly T[], limit = Infinity, locale = 'cs'): Ranked<T>[] {
  const matched: (Ranked<T> & { index: number })[] = [];
  items.forEach((item, index) => {
    const match = matchItem(query, item.title, item.keywords);
    if (match) matched.push({ item, match: { ...match, score: match.score + (queryTokens(query).length ? (item.boost ?? 0) : 0) }, index });
  });
  if (queryTokens(query).length > 0) {
    matched.sort(
      (a, b) =>
        b.match.score - a.match.score ||
        a.item.title.length - b.item.title.length ||
        a.item.title.localeCompare(b.item.title, locale) ||
        a.index - b.index,
    );
  }
  return matched.slice(0, limit).map(({ item, match }) => ({ item, match }));
}

/** Groups in the order of their best result (ties keep the given order); groups without results are left out. */
export function orderGroups<G extends { best: number; items: readonly unknown[] }>(groups: readonly G[]): G[] {
  return groups
    .map((g, index) => ({ g, index }))
    .filter(({ g }) => g.items.length > 0)
    .sort((a, b) => b.g.best - a.g.best || a.index - b.index)
    .map(({ g }) => g);
}

/** [entry] first, without an older entry of the same key, at most [max]. */
export function pushRecent<T extends { key: string }>(list: readonly T[], entry: T, max = 8): T[] {
  return [entry, ...list.filter((e) => e.key !== entry.key)].slice(0, max);
}

/** The next group's first option for Tab (Shift+Tab: the previous group's), wrapping around. */
export function groupJump(groupStarts: readonly number[], active: number, backwards: boolean): number {
  if (groupStarts.length === 0) return -1;
  let current = 0;
  for (let i = 0; i < groupStarts.length; i++) if (groupStarts[i] <= active) current = i;
  const next = backwards ? (current - 1 + groupStarts.length) % groupStarts.length : (current + 1) % groupStarts.length;
  return groupStarts[next];
}

/** The transaction search runs for at least this many characters (after trimming). */
export const MIN_TRANSACTION_QUERY = 2;

/** Whether [query] should search transactions on the server. */
export function searchesTransactions(query: string): boolean {
  return query.trim().length >= MIN_TRANSACTION_QUERY;
}
