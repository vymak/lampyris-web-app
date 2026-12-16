/*
 * Category, budget and counterparty suggestions for statement rows from the user's own data (the skill's merchant
 * list is private, so the web app learns from Firefly III instead):
 * - rules that the server will run when the transaction is stored (active, "store-journal") with simple triggers on
 *   the description, the accounts and the amount and a set_category / set_budget action;
 * - earlier transactions with the same counterparty or description (the most frequent category and budget, and the
 *   existing expense/revenue account name, so the import does not create a near-duplicate account).
 */
import type { Rule, Suggestion, TransactionGroup, TransactionType } from '@/domain/models';
import type { Big } from '@/lib/decimal';
import { fold } from './statement';

/** Folded to lowercase ASCII words: "ROHLÍK.CZ, Praha" -> "rohlik cz praha", "McDonald's" -> "mcdonalds". */
export function simplify(text: string | null | undefined): string {
  return fold(text ?? '').replace(/['’‘`´]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Whether [a] and [b] name the same party: equal, or one contains the other as whole words (at least 4 letters). */
export function sameParty(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = simplify(a);
  const y = simplify(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 4 && ` ${long} `.includes(` ${short} `);
}

export interface Hint {
  categoryName: string | null;
  budgetId: string | null;
  /** Existing account name of the counterparty. */
  counterparty: string | null;
  source: 'rule' | 'history';
}

interface Tally {
  type: TransactionType;
  key: string;
  categories: Map<string, number>;
  budgets: Map<string, number>;
  parties: Map<string, number>;
}

const bump = (map: Map<string, number>, key: string | null) => {
  if (key) map.set(key, (map.get(key) ?? 0) + 1);
};
const top = (map: Map<string, number>) => [...map.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

/** What earlier transactions say about a counterparty or a description. */
export class HistoryIndex {
  private readonly tallies: Tally[] = [];

  constructor(groups: readonly TransactionGroup[]) {
    const byKey = new Map<string, Tally>();
    for (const group of groups) {
      for (const s of group.splits) {
        if (s.type !== 'WITHDRAWAL' && s.type !== 'DEPOSIT') continue;
        const party = s.type === 'WITHDRAWAL' ? s.destinationName : s.sourceName;
        for (const text of new Set([simplify(party), simplify(s.description)])) {
          if (!text) continue;
          const id = `${s.type}|${text}`;
          let tally = byKey.get(id);
          if (!tally) {
            tally = { type: s.type, key: text, categories: new Map(), budgets: new Map(), parties: new Map() };
            byKey.set(id, tally);
            this.tallies.push(tally);
          }
          bump(tally.categories, s.categoryName);
          bump(tally.budgets, s.budgetId);
          bump(tally.parties, party?.trim() || null);
        }
      }
    }
  }

  /** The hint for a row of [type] whose counterparty or description is one of [texts] (first text first). */
  lookup(type: TransactionType, texts: (string | null | undefined)[]): Hint | null {
    for (const text of texts) {
      const q = simplify(text);
      if (!q) continue;
      const exact = this.tallies.filter((t) => t.type === type && t.key === q);
      const found = exact.length > 0 ? exact : this.tallies.filter((t) => t.type === type && sameParty(t.key, q));
      if (found.length === 0) continue;
      const categories = new Map<string, number>();
      const budgets = new Map<string, number>();
      const parties = new Map<string, number>();
      for (const t of found) {
        for (const [k, v] of t.categories) categories.set(k, (categories.get(k) ?? 0) + v);
        for (const [k, v] of t.budgets) budgets.set(k, (budgets.get(k) ?? 0) + v);
        for (const [k, v] of t.parties) parties.set(k, (parties.get(k) ?? 0) + v);
      }
      return { categoryName: top(categories), budgetId: top(budgets), counterparty: top(parties), source: 'history' };
    }
    return null;
  }
}

/** The transaction a rule is tested against. */
export interface RuleSubject {
  type: TransactionType;
  description: string;
  sourceName: string;
  destinationName: string;
  /** Positive. */
  amount: Big;
}

function textTrigger(op: string, actual: string, value: string): boolean | null {
  const a = actual.toLowerCase();
  const v = value.toLowerCase();
  switch (op) {
    case 'is':
      return a === v;
    case 'contains':
      return a.includes(v);
    case 'starts':
      return a.startsWith(v);
    case 'ends':
      return a.endsWith(v);
    default:
      return null;
  }
}

/** The trigger's result, or null when it is not one this simple evaluator understands. */
function triggerMatches(type: string, value: string, s: RuleSubject): boolean | null {
  if (type === 'user_action') return true;
  const text = /^(description|source_account|destination_account)_(is|contains|starts|ends)$/.exec(type);
  if (text) {
    const actual = text[1] === 'description' ? s.description : text[1] === 'source_account' ? s.sourceName : s.destinationName;
    return textTrigger(text[2], actual, value);
  }
  if (type === 'transaction_type') return value.toLowerCase() === s.type.toLowerCase();
  const amount = /^amount_(less|more|exactly|is)$/.exec(type);
  if (amount) {
    let limit: number;
    try {
      limit = Number(value.replace(',', '.'));
    } catch {
      return null;
    }
    if (!Number.isFinite(limit)) return null;
    const cmp = s.amount.cmp(limit);
    return amount[1] === 'less' ? cmp < 0 : amount[1] === 'more' ? cmp > 0 : cmp === 0;
  }
  return null;
}

function ruleMatches(rule: Rule, s: RuleSubject): boolean {
  const triggers = rule.triggers.filter((t) => t.active);
  const results: boolean[] = [];
  for (const trigger of triggers) {
    const r = triggerMatches(trigger.type, trigger.value, s);
    if (r === null) {
      // An "all triggers" rule with a trigger we cannot evaluate might not match: do not guess.
      if (rule.strict) return false;
      continue;
    }
    results.push(trigger.prohibited ? !r : r);
  }
  const meaningful = triggers.some((t) => t.type !== 'user_action' && triggerMatches(t.type, t.value, s) !== null);
  if (!meaningful) return false;
  return rule.strict ? results.every(Boolean) : results.some(Boolean);
}

/**
 * Category and budget that the first matching rules set (rules in the given order; a matching rule with
 * stop_processing ends the search). Budgets are given by name in rules and mapped to ids with [budgets].
 */
export function ruleHint(rules: readonly Rule[], budgets: readonly Suggestion[], s: RuleSubject): Hint | null {
  let categoryName: string | null | undefined;
  let budgetId: string | null | undefined;
  for (const rule of rules) {
    if (!rule.active || rule.moment !== 'store-journal' || !ruleMatches(rule, s)) continue;
    for (const action of rule.actions.filter((a) => a.active)) {
      if (action.type === 'set_category' && categoryName === undefined) categoryName = action.value.trim() || null;
      if (action.type === 'clear_category' && categoryName === undefined) categoryName = null;
      if (action.type === 'set_budget' && budgetId === undefined) {
        budgetId = budgets.find((b) => b.name.toLowerCase() === action.value.trim().toLowerCase())?.id ?? undefined;
      }
      if (action.type === 'clear_budget' && budgetId === undefined) budgetId = null;
    }
    if (rule.stopProcessing) break;
  }
  if (categoryName === undefined && budgetId === undefined) return null;
  return { categoryName: categoryName ?? null, budgetId: budgetId ?? null, counterparty: null, source: 'rule' };
}
