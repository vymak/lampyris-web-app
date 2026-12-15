import { describe, expect, it } from 'vitest';
import type { RuleAction, RuleTrigger } from '@/domain/models';
import { addDays, dateOf } from '@/lib/dates';
import { overwrites, suggestionDraft, type SuggestionItem } from '@/screens/rules/ruleSuggestionsLogic';
import { LIVE } from '../live';
import { expectFireflyError, liveKit } from '../liveKit';

const trigger = (type: string, value: string): RuleTrigger => ({ type, value, prohibited: false, active: true, stopProcessing: false });
const action = (type: string, value: string): RuleAction => ({ type, value, active: true, stopProcessing: false });

describe.skipIf(!LIVE)('live: rules and rule groups', () => {
  const kit = liveKit();

  it('rule groups can be created, updated and deleted', async () => {
    const k = kit();
    const title = k.name('Rule group');
    const group = await k.m.createRuleGroup({ title, description: 'group description' });
    k.later(`rule group ${group.id}`, () => k.m.deleteRuleGroup(group.id));
    expect(group.title).toBe(title);
    expect(group.description).toBe('group description');
    expect(group.active).toBe(true);
    expect(group.order).toBeGreaterThan(0);
    const renamed = k.name('Rule group renamed');
    const updated = await k.m.updateRuleGroup(group.id, { title: renamed, description: null, active: false });
    expect(updated.title).toBe(renamed);
    expect(updated.active).toBe(false);
    expect((await k.m.ruleGroups()).find((g) => g.id === group.id)?.title).toBe(renamed);
    // A group without active rules cannot be tested.
    await expectFireflyError(() => k.m.testRuleGroup(group.id, addDays(k.now().slice(0, 10), -1), k.now().slice(0, 10)), 'validation');
    await k.m.deleteRuleGroup(group.id);
    expect((await k.m.ruleGroups()).some((g) => g.id === group.id)).toBe(false);
  });

  it('rules can be created, tested, applied on own data, switched, reordered and deleted', async () => {
    const k = kit();
    const group = await k.m.createRuleGroup({ title: k.name('Rules') });
    k.later(`rule group ${group.id}`, () => k.m.deleteRuleGroup(group.id));
    const category = await k.m.createCategory({ name: k.name('Rule category') });
    k.later(`category ${category.id}`, () => k.m.deleteCategory(category.id));
    const keyword = k.name('Rohlik');
    const checking = await k.asset('Rule account');
    const tx = await k.withdrawal(checking, '99', `${keyword} order`, {}, false);
    const day = dateOf(tx.splits[0].date);

    const rule = await k.m.createRule({
      groupId: group.id,
      title: k.name('Rohlik rule'),
      description: 'rule description',
      moment: 'manual-activation',
      strict: true,
      triggers: [trigger('description_contains', keyword)],
      actions: [action('set_category', category.name)],
    });
    k.later(`rule ${rule.id}`, () => k.m.deleteRule(rule.id));
    expect(rule.groupId).toBe(group.id);
    expect(rule.strict).toBe(true);
    expect(rule.moment).toBe('manual-activation');
    expect(rule.triggers.map((t) => [t.type, t.value])).toEqual([['description_contains', keyword]]);
    expect(rule.actions.map((a) => [a.type, a.value])).toEqual([['set_category', category.name]]);
    const tag = k.name('rule tag');
    const second = await k.m.createRule({
      groupId: group.id,
      title: k.name('Second rule'),
      moment: 'manual-activation',
      triggers: [trigger('description_contains', keyword), trigger('amount_more', '100000')],
      actions: [action('add_tag', tag)],
    });
    k.later(`rule ${second.id}`, () => k.m.deleteRule(second.id));

    // Test changes nothing.
    const matches = await k.m.testRule(rule.id, addDays(day, -1), addDays(day, 1));
    expect(matches.map((g) => g.id)).toEqual([tx.id]);
    expect((await k.f.transaction(tx.id)).splits[0].categoryName).toBeNull();
    expect((await k.m.testRule(second.id, addDays(day, -1), addDays(day, 1))).map((g) => g.id)).toEqual([]);
    expect((await k.m.testRuleGroup(group.id, addDays(day, -1), addDays(day, 1))).map((g) => g.id)).toEqual([tx.id]);

    // Apply on the day of the own transaction only.
    await k.m.applyRule(rule.id, day, day);
    expect((await k.f.transaction(tx.id)).splits[0].categoryName).toBe(category.name);

    // Full update replaces triggers and actions; the switch keeps them.
    const updated = await k.m.updateRule(rule.id, {
      groupId: group.id,
      title: rule.title,
      description: rule.description,
      active: false,
      moment: 'manual-activation',
      triggers: [...rule.triggers, trigger('amount_less', '1000')],
      actions: rule.actions,
    });
    expect(updated.active).toBe(false);
    expect(updated.triggers.map((t) => t.type)).toEqual(['description_contains', 'amount_less']);
    const switched = await k.m.setRuleActive(rule.id, true);
    expect(switched.active).toBe(true);
    const read = await k.m.rule(rule.id);
    expect(read.triggers.map((t) => [t.type, t.value])).toEqual([['description_contains', keyword], ['amount_less', '1000']]);
    expect(read.actions.map((a) => [a.type, a.value])).toEqual([['set_category', category.name]]);
    expect(read.description).toBe('rule description');

    // Applying the group runs every active rule of it on own data only.
    await k.m.applyRuleGroup(group.id, day, day);
    expect((await k.f.transaction(tx.id)).splits[0].tags).toEqual([]);

    const before = (await k.m.rules()).filter((r) => r.groupId === group.id).map((r) => r.id);
    expect(before).toEqual([rule.id, second.id]);
    await k.m.moveRule(second.id, -1);
    expect((await k.m.rules()).filter((r) => r.groupId === group.id).map((r) => r.id)).toEqual([second.id, rule.id]);
    await k.m.moveRule(second.id, -1); // already first: nothing happens
    expect((await k.m.rules()).filter((r) => r.groupId === group.id).map((r) => r.id)).toEqual([second.id, rule.id]);

    await k.m.deleteRule(rule.id);
    expect((await k.m.rules()).some((r) => r.id === rule.id)).toBe(false);
    await expectFireflyError(() => k.m.rule(rule.id), 'notFound');
  });

  it('a rule created from an AI suggestion never replaces a category that is already set', async () => {
    const k = kit();
    const group = await k.m.createRuleGroup({ title: k.name('AI suggestions') });
    k.later(`rule group ${group.id}`, () => k.m.deleteRuleGroup(group.id));
    const suggested = await k.m.createCategory({ name: k.name('Suggested') });
    k.later(`category ${suggested.id}`, () => k.m.deleteCategory(suggested.id));
    const own = await k.m.createCategory({ name: k.name('Own') });
    k.later(`category ${own.id}`, () => k.m.deleteCategory(own.id));
    const keyword = k.name('Suggest');
    const checking = await k.asset('Suggestion account');
    const uncategorised = await k.withdrawal(checking, '45', `${keyword} order`, {}, false);
    const chosen = await k.withdrawal(checking, '45', `${keyword} drugstore`, { categoryName: own.name }, false);
    const day = dateOf(uncategorised.splits[0].date);

    // Exactly what "Create selected rules" sends for a category suggestion (no AI call here).
    const item: SuggestionItem = {
      key: 0,
      aiTitle: `${keyword} → ${suggested.name}`,
      triggerType: 'description_contains',
      triggerValue: keyword,
      actionType: 'set_category',
      actionValue: suggested.name,
      confidence: 0.9,
      exampleIds: [],
      matchGroupIds: [],
      selected: true,
      expanded: false,
      edited: false,
      triggerError: null,
      actionError: null,
      duplicateOf: null,
      conflict: false,
      status: { kind: 'idle' },
    };
    const rule = await k.m.createRule(suggestionDraft(item, group.id, k.name('Suggested rule')));
    k.later(`rule ${rule.id}`, () => k.m.deleteRule(rule.id));
    expect((await k.m.rule(rule.id)).triggers.map((t) => [t.type, t.value])).toEqual([
      ['description_contains', keyword],
      ['has_no_category', 'true'],
    ]);
    expect(rule.moment).toBe('store-journal');

    const matches = await k.m.testRule(rule.id, day, day);
    expect(matches.map((g) => g.id)).toEqual([uncategorised.id]);
    expect(overwrites(await k.m.rule(rule.id), matches)).toEqual([]);
    await k.m.applyRule(rule.id, day, day);
    expect((await k.f.transaction(uncategorised.id)).splits[0].categoryName).toBe(suggested.name);
    expect((await k.f.transaction(chosen.id)).splits[0].categoryName, "the user's category stays").toBe(own.name);
  });
});
