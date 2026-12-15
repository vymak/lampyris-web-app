import { beforeAll, describe, expect, it } from 'vitest';
import type { Rule, RuleGroup } from '@/domain/models';
import { setLanguageForTests } from '@/i18n/i18n';
import en from '@/i18n/strings.en.json';
import cs from '@/i18n/strings.cs.json';
import {
  ACTIONS, ACTIONS_FOR_PICKER, RULE_CATEGORIES, TRIGGERS, TRIGGERS_FOR_PICKER, actionLabelKey, actionSpec, actionSummaryKey,
  categoryLabelKey, triggerLabelKey, triggerSpec,
} from './ruleCatalog';
import {
  buildRuleSummary, decapitalizeLabel, displayValue, normalizeAction, normalizeTrigger, searchKey, validateAction,
  validateTrigger,
} from './ruleValues';
import { emptyRuleForm, formToDraft, mapServerErrors, row, ruleToDraft, validateRuleForm, type RuleItemRow } from './ruleForm';
import { applyTargetForGroup, applyTargetForRule, buildRuleSections, defaultRulePeriod, filterByRuleTitle, moveRuleInSections } from './rulesList';

beforeAll(() => setLanguageForTests('cs'));

describe('rule catalogue', () => {
  it('has the canonical keys of Firefly III 6.7.15', () => {
    const triggers = TRIGGERS.map((s) => s.key);
    expect(triggers).toHaveLength(144);
    expect(new Set(triggers).size).toBe(144);
    expect(TRIGGERS.filter((s) => s.kind === 'NONE')).toHaveLength(22);
    expect(triggers).not.toContain('user_action');
    expect(triggers).not.toContain('amount_exactly');
    expect(triggers).not.toContain('from_account_is');
    expect(triggers).toContain('attachment_notes_are');
    expect(triggers).not.toContain('attachment_notes_is');

    const actions = ACTIONS.map((s) => s.key);
    expect(actions).toHaveLength(23);
    expect(new Set(actions).size).toBe(23);
    expect(actions).toContain('set_transaction_date');
    expect(actions).toContain('update_piggy');
    expect(ACTIONS.filter((s) => s.destructive).map((s) => s.key)).toEqual(['delete_transaction']);
    expect(TRIGGERS_FOR_PICKER).toHaveLength(144);
    expect(ACTIONS_FOR_PICKER).toHaveLength(23);
  });

  it('orders the picker by category, valued triggers first', () => {
    expect(TRIGGERS_FOR_PICKER[0].category).toBe('DESCRIPTION');
    const accounts = TRIGGERS_FOR_PICKER.filter((s) => s.category === 'ACCOUNTS');
    const firstNone = accounts.findIndex((s) => s.kind === 'NONE');
    expect(accounts.slice(firstNone).every((s) => s.kind === 'NONE')).toBe(true);
    expect(ACTIONS_FOR_PICKER[0].key).toBe('set_description');
  });

  it('has a label in both languages for every type and category', () => {
    const keys = [
      ...TRIGGERS.map((s) => triggerLabelKey(s.key)),
      ...ACTIONS.flatMap((s) => [actionLabelKey(s.key), actionSummaryKey(s.key)]),
      ...RULE_CATEGORIES.map(categoryLabelKey),
    ];
    for (const key of keys) {
      expect(key in en.strings, key).toBe(true);
      expect(key in cs.strings, key).toBe(true);
    }
  });

  it('keeps unknown keys and their values', () => {
    expect(triggerSpec('amount_exactly')).toBeUndefined();
    expect(actionSpec('append_description')).toBeUndefined();
    expect(normalizeTrigger('amount_exactly', ' 12,5 ')).toBe(' 12,5 ');
    expect(normalizeAction('future_action', 'x')).toBe('x');
    expect(validateTrigger('amount_exactly', '')).toBeNull();
    expect(validateTrigger('amount_exactly', 'a'.repeat(256))).toBe('TOO_LONG');
  });
});

describe('rule values', () => {
  it('sends true for triggers and empty for actions without a value', () => {
    expect(normalizeTrigger('has_no_category', '')).toBe('true');
    expect(normalizeTrigger('exists', 'whatever')).toBe('true');
    expect(normalizeAction('clear_category', 'Potraviny')).toBe('');
    expect(validateTrigger('has_no_category', 'true')).toBeNull();
    expect(validateAction('delete_transaction', '')).toBeNull();
  });

  it('sends amounts with a dot', () => {
    expect(normalizeTrigger('amount_more', '1 250,50')).toBe('1250.50');
    expect(normalizeTrigger('amount_more', '1 250,50')).toBe('1250.50');
    expect(validateTrigger('amount_more', '1250.50')).toBeNull();
    expect(validateTrigger('amount_less', '-5')).toBe('AMOUNT');
    expect(validateTrigger('amount_less', 'abc')).toBe('AMOUNT');
    expect(validateAction('set_amount', '0.00')).toBe('AMOUNT_ZERO');
    expect(validateAction('set_amount', '99.9')).toBeNull();
    expect(validateAction('set_amount', '=amount*2')).toBeNull();
  });

  it('requires and caps values and rejects quotes', () => {
    expect(validateTrigger('description_contains', '  ')).toBe('REQUIRED');
    expect(validateTrigger('description_contains', 'a'.repeat(256))).toBe('TOO_LONG');
    expect(validateTrigger('description_contains', 'a'.repeat(255))).toBeNull();
    expect(validateTrigger('description_contains', 'say "hi"')).toBe('QUOTE');
    expect(validateAction('set_category', '')).toBe('REQUIRED');
    expect(validateAction('convert_withdrawal', '')).toBeNull();
    expect(validateAction('convert_transfer', '')).toBe('REQUIRED');
  });

  it('accepts the server date formats in triggers', () => {
    for (const v of ['2026-12-10', 'today', 'Start of this month', '-1m', '+3d -1w', '2026-xx-xx', 'xxxx-12-xx', '2026']) {
      expect(validateTrigger('date_after', v), v).toBeNull();
    }
    for (const v of ['10. 12. 2026', '2026-13-01', 'yesterdays', '1m']) {
      expect(validateTrigger('date_after', v), v).toBe('TRIGGER_DATE');
    }
    expect(validateAction('set_transaction_date', '2026-02-28')).toBeNull();
    expect(validateAction('set_transaction_date', 'today')).toBe('DATE');
  });

  it('checks ids and transaction types', () => {
    expect(validateTrigger('source_account_id', '12')).toBeNull();
    expect(validateTrigger('source_account_id', '12,13')).toBe('ID');
    expect(normalizeTrigger('account_id', '12, 13')).toBe('12,13');
    expect(validateTrigger('account_id', '12,13')).toBeNull();
    expect(validateTrigger('account_id', '12;13')).toBe('ID_LIST');
    expect(normalizeTrigger('transaction_type', ' Withdrawal ')).toBe('withdrawal');
    expect(validateTrigger('transaction_type', 'opening balance')).toBeNull();
    expect(validateTrigger('transaction_type', 'výdaj')).toBe('TRANSACTION_TYPE');
  });

  it('formats values for display', () => {
    expect(displayValue('AMOUNT', '125.50')).toBe('125,50');
    expect(displayValue('DATE', '2026-12-10')).toBe('10. 12. 2026');
    expect(displayValue('TRANSACTION_TYPE', 'withdrawal')).toBe(cs.strings.common_type_withdrawal);
    expect(displayValue('TEXT', 'x')).toBe('x');
  });

  it('lower-cases labels for sentences but keeps acronyms', () => {
    expect(decapitalizeLabel('Popis obsahuje')).toBe('popis obsahuje');
    expect(decapitalizeLabel('ID transakce je')).toBe('ID transakce je');
    expect(decapitalizeLabel('SEPA CT je')).toBe('SEPA CT je');
    expect(decapitalizeLabel('Číslo / IBAN')).toBe('číslo / IBAN');
  });

  it('matches search keys without diacritics', () => {
    expect(searchKey('Rohlík ČEZ')).toBe('rohlik cez');
  });
});

const group: RuleGroup = { id: '1', title: 'Nákupy', description: null, order: 1, active: true };

function rule(id: string, groupId: string, order: number, title = `Pravidlo ${id}`, active = true): Rule {
  return {
    id,
    groupId,
    groupTitle: `Skupina ${groupId}`,
    title,
    description: null,
    order,
    active,
    strict: true,
    stopProcessing: false,
    moment: 'store-journal',
    triggers: [{ type: 'description_contains', value: 'x', prohibited: false, active: true, stopProcessing: false }],
    actions: [{ type: 'set_category', value: 'y', active: true, stopProcessing: false }],
  };
}

function form(triggers: RuleItemRow[] = [row(1, 'description_contains', 'Rohlik')], actions: RuleItemRow[] = [row(2, 'set_category', 'Potraviny')]) {
  return emptyRuleForm({ title: 'Rohlík', groupId: '1', triggers, actions });
}

describe('rule form', () => {
  it('accepts a valid form', () => {
    expect(validateRuleForm(form(), [group])).toEqual({});
  });

  it('needs a title, a group and active rows', () => {
    const errors = validateRuleForm(
      { ...form([row(1, 'description_contains', 'x', { active: false })], [row(2, 'set_category', '', { active: false })]), title: ' ', groupId: '99' },
      [group],
    );
    expect(errors.title).toBeDefined();
    expect(errors.group).toBeDefined();
    expect(errors.triggers).toBeDefined();
    expect(errors.actions).toBeDefined();
    // An inactive row with an empty value is still checked (it is sent).
    expect(errors['row:2']).toEqual({ kind: 'local', key: 'rules_error_value_required' });
  });

  it('sends every row in order with normalized values', () => {
    const draft = formToDraft(
      form(
        [row(1, 'amount_more', '100,5'), row(2, 'has_any_category', '', { prohibited: true }), row(3, 'amount_exactly', '42', { active: false })],
        [row(4, 'clear_budget', 'x'), row(5, 'set_category', ' Jídlo ')],
      ),
    );
    expect(draft.triggers.map((x) => x.type)).toEqual(['amount_more', 'has_any_category', 'amount_exactly']);
    expect(draft.triggers.map((x) => x.value)).toEqual(['100.5', 'true', '42']);
    expect(draft.triggers[1].prohibited).toBe(true);
    expect(draft.triggers[2].active).toBe(false);
    expect(draft.actions.map((x) => x.value)).toEqual(['', 'Jídlo']);
    expect(draft.description).toBe('');
  });

  it('sends the description as plain text', () => {
    expect(formToDraft({ ...form(), description: ' A & B ' }).description).toBe('A & B');
    const stored = { ...rule('1', '1', 1), description: 'A & B', active: false };
    const draft = { ...ruleToDraft(stored), active: true };
    expect(draft.description).toBe('A & B');
    expect(draft.triggers).toEqual(stored.triggers);
    expect(draft.actions).toEqual(stored.actions);
  });

  it('maps server errors to rows', () => {
    const sent = form([row(10, 'description_contains', 'a'), row(11, 'date_after', 'x')], [row(20, 'set_budget', 'Neexistuje')]);
    const { mapped, unmapped } = mapServerErrors(
      {
        'triggers.1.value': ['This value is invalid for the selected trigger.'],
        'actions.0.value': ['This value is invalid for the selected action.'],
        title: ['Rule must have at least one trigger.'],
        'triggers.7.value': ['Out of range'],
        strict: ['Strict must be true or false.'],
      },
      sent,
    );
    expect(mapped['row:11']).toEqual({ kind: 'server', message: 'This value is invalid for the selected trigger.' });
    expect(mapped['row:20']).toEqual({ kind: 'server', message: 'This value is invalid for the selected action.' });
    expect(mapped.title).toEqual({ kind: 'server', message: 'Rule must have at least one trigger.' });
    expect(mapped.triggers).toEqual({ kind: 'server', message: 'Out of range' });
    expect(unmapped).toEqual(['Strict must be true or false.']);
  });
});

describe('rule list', () => {
  it('follows group and rule order and keeps orphans', () => {
    const groups: RuleGroup[] = [
      { id: '2', title: 'B', description: null, order: 2, active: true },
      { id: '1', title: 'A', description: null, order: 1, active: true },
    ];
    const sections = buildRuleSections(groups, [rule('5', '1', 2), rule('4', '1', 1), rule('6', '2', 1), rule('7', '9', 1)]);
    expect(sections.map((s) => s.group.id)).toEqual(['1', '2', '9']);
    expect(sections[0].rules.map((r) => r.id)).toEqual(['4', '5']);
    expect(sections[2].orphan).toBe(true);
    expect(sections[2].group.title).toBe('Skupina 9');
  });

  it('searches rule titles without diacritics', () => {
    const sections = buildRuleSections([group], [rule('1', '1', 1, 'Rohlík'), rule('2', '1', 2, 'Nájem')]);
    expect(filterByRuleTitle(sections, 'rohlik')[0].rules.map((r) => r.id)).toEqual(['1']);
    expect(filterByRuleTitle(sections, 'xyz')).toEqual([]);
    expect(filterByRuleTitle(sections, '  ')).toBe(sections);
  });

  it('moves a rule inside its group', () => {
    const sections = buildRuleSections([group], [rule('1', '1', 1), rule('2', '1', 2), rule('3', '1', 3)]);
    expect(moveRuleInSections(sections, '3', -1)![0].rules.map((r) => r.id)).toEqual(['1', '3', '2']);
    expect(moveRuleInSections(sections, '1', -1)).toBeNull();
  });

  it('blocks applies the server would not run', () => {
    expect(applyTargetForRule(rule('1', '1', 1, 'x', false)).blocked).toBe('INACTIVE_RULE');
    const deleting = { ...rule('2', '1', 1), actions: [{ type: 'delete_transaction', value: '', active: true, stopProcessing: false }] };
    expect(applyTargetForRule(deleting).deletesTransactions).toBe(true);
    expect(applyTargetForGroup(group, [rule('1', '1', 1, 'x', false), rule('3', '2', 1)]).blocked).toBe('NO_ACTIVE_RULES');
    expect(applyTargetForGroup(group, [rule('1', '1', 1)]).blocked).toBeNull();
  });

  it('defaults to the last three months', () => {
    expect(defaultRulePeriod('2026-12-10')).toEqual({ start: '2026-09-10', end: '2026-12-10' });
  });

  it('summarises a rule in the UI language', () => {
    const r: Rule = {
      ...rule('1', '1', 1),
      triggers: [
        { type: 'description_contains', value: 'Rohlik', prohibited: false, active: true, stopProcessing: false },
        { type: 'has_any_category', value: 'true', prohibited: true, active: true, stopProcessing: false },
        { type: 'amount_more', value: '100', prohibited: false, active: true, stopProcessing: false },
      ],
      actions: [{ type: 'set_category', value: 'Potraviny', active: true, stopProcessing: false }],
    };
    const summary = buildRuleSummary(r);
    expect(summary.startsWith('Když ')).toBe(true);
    expect(summary).toContain('„Rohlik“');
    expect(summary).toContain('(+1)');
    expect(summary).toContain('Potraviny');
  });
});
