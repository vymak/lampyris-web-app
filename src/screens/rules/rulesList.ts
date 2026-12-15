/*
 * The rule list model and the targets of "apply to existing transactions" (Android: RulesViewModel.kt
 * buildRuleSections / filterByRuleTitle, RuleApply.kt ApplyTarget and defaultRulePeriod).
 */
import type { Rule, RuleGroup } from '@/domain/models';
import { type Period, period } from '@/domain/period';
import { addMonths, today as todayDate, type LocalDate } from '@/lib/dates';
import { deletesTransactions, searchKey } from './ruleValues';

/** A rule group with its rules in execution order. [orphan] = the rules' group is not in the group list. */
export interface RuleGroupSection {
  group: RuleGroup;
  rules: Rule[];
  orphan: boolean;
}

const idNumber = (id: string) => (/^-?\d+$/.test(id) ? Number(id) : Number.MAX_SAFE_INTEGER);

function compareRules(a: Rule, b: Rule): number {
  return a.order - b.order || idNumber(a.id) - idNumber(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Groups sorted by order, rules by order (then id); rules of unknown groups go to extra sections at the end. */
export function buildRuleSections(groups: RuleGroup[], rules: Rule[]): RuleGroupSection[] {
  const byGroup = new Map<string, Rule[]>();
  for (const r of rules) {
    const list = byGroup.get(r.groupId);
    if (list) list.push(r);
    else byGroup.set(r.groupId, [r]);
  }
  const seen = new Set<string>();
  const distinct = groups.filter((g) => (seen.has(g.id) ? false : (seen.add(g.id), true)));
  const sections = distinct
    .map((g, i) => [g, i] as const)
    .sort(([a, ai], [b, bi]) => a.order - b.order || ai - bi)
    .map(([group]) => ({ group, rules: [...(byGroup.get(group.id) ?? [])].sort(compareRules), orphan: false }));
  const orphans: RuleGroupSection[] = [];
  for (const [groupId, groupRules] of byGroup) {
    if (seen.has(groupId)) continue;
    orphans.push({
      group: {
        id: groupId,
        title: groupRules.find((r) => r.groupTitle)?.groupTitle ?? groupId,
        description: null,
        order: Number.MAX_SAFE_INTEGER,
        active: true,
      },
      rules: [...groupRules].sort(compareRules),
      orphan: true,
    });
  }
  return [...sections, ...orphans];
}

/** The sections with rules whose title matches [query] (diacritics and case ignored); all for a blank query. */
export function filterByRuleTitle(sections: RuleGroupSection[], query: string): RuleGroupSection[] {
  const key = searchKey(query.trim());
  if (!key) return sections;
  return sections
    .map((s) => ({ ...s, rules: s.rules.filter((r) => searchKey(r.title).includes(key)) }))
    .filter((s) => s.rules.length > 0);
}

/** Moves [ruleId] by [delta] inside its section (optimistic reorder); null when it cannot move. */
export function moveRuleInSections(sections: RuleGroupSection[], ruleId: string, delta: number): RuleGroupSection[] | null {
  const section = sections.find((s) => s.rules.some((r) => r.id === ruleId));
  if (!section) return null;
  const index = section.rules.findIndex((r) => r.id === ruleId);
  const target = index + delta;
  if (target < 0 || target >= section.rules.length) return null;
  return sections.map((s) => {
    if (s.group.id !== section.group.id) return s;
    const reordered = [...s.rules];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(target, 0, moved);
    return { ...s, rules: reordered };
  });
}

export type ApplyBlocked =
  /** The server skips an inactive rule (POST rules/{id}/trigger returns 204 and changes nothing). */
  | 'INACTIVE_RULE'
  /** The server answers 500 "No rules in this rule group." for a group without active rules. */
  | 'NO_ACTIVE_RULES';

/** A rule or a rule group to apply. */
export interface ApplyTarget {
  kind: 'rule' | 'group';
  id: string;
  title: string;
  /** An active rule of the target deletes transactions (delete_transaction). */
  deletesTransactions: boolean;
  /** Why applying would do nothing; null = it can run. */
  blocked: ApplyBlocked | null;
}

export function applyTargetForRule(rule: Rule): ApplyTarget {
  return {
    kind: 'rule',
    id: rule.id,
    title: rule.title,
    deletesTransactions: deletesTransactions(rule),
    blocked: rule.active ? null : 'INACTIVE_RULE',
  };
}

/** [rules] may contain rules of other groups; only the active rules of [group] count. */
export function applyTargetForGroup(group: RuleGroup, rules: Rule[]): ApplyTarget {
  const active = rules.filter((r) => r.groupId === group.id && r.active);
  return {
    kind: 'group',
    id: group.id,
    title: group.title,
    deletesTransactions: active.some(deletesTransactions),
    blocked: active.length === 0 ? 'NO_ACTIVE_RULES' : null,
  };
}

/** Default range of tests and applies: the last three months up to today. */
export function defaultRulePeriod(today: LocalDate = todayDate()): Period {
  return period(addMonths(today, -3), today);
}
