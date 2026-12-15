import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Big } from '@/lib/decimal';
import type { AiRepository, RuleSuggestion } from '@/domain/ai';
import { FireflyError } from '@/domain/errors';
import type { Currency, Page, Rule, RuleDraft, RuleGroup, TransactionGroup, TransactionSplit } from '@/domain/models';
import type { DataSource } from '@/domain/repository';
import { setLanguageForTests, t } from '@/i18n/i18n';
import {
  applyConfirmText, asciiLower, autoTitle, buildBatch, buildItems, candidateSplit, combine, containsMaskToken, counterpartyOf, localMatches, mask,
  matches, overwrites, searchQuery, suggestionDraft, suggestionPeriodOf, suggestionTitle, suggestionTriggers, syncCreated, uniqueTitle, withConflicts,
  type SuggestionItem, type SuggestionReference,
} from './ruleSuggestionsLogic';
import { RuleSuggestionsController, isBusy, needsDiscardConfirm, pendingCount, type SuggestEvent } from './ruleSuggestionsController';

beforeEach(() => setLanguageForTests('cs'));

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Czech koruna' };

function split(fields: Partial<TransactionSplit> = {}): TransactionSplit {
  return {
    journalId: '1',
    type: 'WITHDRAWAL',
    date: '2026-12-10T09:00:00+01:00',
    amount: new Big(100),
    currency: CZK,
    foreignAmount: null,
    foreignCurrency: null,
    description: 'PLATBA KARTOU ROHLIK.CZ',
    sourceId: '1',
    sourceName: 'Běžný účet',
    sourceType: 'Asset account',
    destinationId: '50',
    destinationName: 'Rohlik.cz',
    destinationType: 'Expense account',
    categoryId: null,
    categoryName: null,
    budgetId: null,
    budgetName: null,
    subscriptionId: null,
    subscriptionName: null,
    tags: [],
    notes: 'tajná poznámka',
    reconciled: false,
    hasAttachments: false,
    order: 0,
    ...fields,
  };
}

const group = (id: string, fields: Partial<TransactionSplit> = {}, title: string | null = null): TransactionGroup => ({
  id,
  title,
  splits: [split({ journalId: id, ...fields })],
});

const reference: SuggestionReference = { categories: ['Potraviny', 'Auto'], budgets: ['Jídlo'], existingRules: [] };

const suggestion = (fields: Partial<RuleSuggestion> = {}): RuleSuggestion => ({
  title: 'Rohlík → Potraviny',
  triggerType: 'description_contains',
  triggerValue: 'ROHLIK',
  actionType: 'set_category',
  actionValue: 'potraviny',
  exampleIds: ['1', '2'],
  confidence: 0.92,
  ...fields,
});

function rule(fields: Partial<Rule> = {}): Rule {
  return {
    id: '9',
    groupId: '1',
    groupTitle: 'Nákupy',
    title: 'Rohlík',
    description: null,
    order: 1,
    active: true,
    strict: true,
    stopProcessing: false,
    moment: 'store-journal',
    triggers: [{ type: 'description_contains', value: 'rohlik', prohibited: false, active: true, stopProcessing: false }],
    actions: [{ type: 'set_category', value: 'Potraviny', active: true, stopProcessing: false }],
    ...fields,
  };
}

describe('what is sent', () => {
  it('masks account numbers, IBANs, e-mails and long numbers', () => {
    expect(mask('Platba 19-2000145399/0800  VS 1234567890 ALBERT 0123')).toBe('Platba [účet] VS [číslo] ALBERT 0123');
    expect(mask('CZ65 0800 0000 1920 0014 5399 info@shop.cz')).toBe('[IBAN] [e-mail]');
    setLanguageForTests('en');
    expect(mask('card 4111 1111 1111 1111')).toBe('card [number]');
    expect(containsMaskToken('Albert [ČÍSLO]')).toBe(true);
    expect(containsMaskToken('Albert')).toBe(false);
  });

  it('picks the first uncategorised withdrawal or deposit split and the counterparty', () => {
    const g: TransactionGroup = {
      id: '1',
      title: null,
      splits: [split({ journalId: 'a', order: 1 }), split({ journalId: 'b', order: 0, categoryName: 'Auto' }), split({ journalId: 'c', order: 2, type: 'TRANSFER' })],
    };
    expect(candidateSplit(g)?.journalId).toBe('a');
    expect(counterpartyOf(split())).toBe('Rohlik.cz');
    expect(counterpartyOf(split({ type: 'DEPOSIT', sourceName: 'Zaměstnavatel', sourceType: 'Revenue account' }))).toBe('Zaměstnavatel');
    expect(counterpartyOf(split({ destinationType: 'Loan' }))).toBeNull();
    expect(counterpartyOf(split({ destinationType: 'Cash account' }))).toBeNull();
  });

  it('sends local ids and minimised data only', () => {
    const batch = buildBatch([group('101', { amount: new Big(249.9) }), group('102', { categoryName: 'Auto' }), group('103', { type: 'DEPOSIT', sourceName: 'Firma', sourceType: 'Revenue account' })]);
    expect(batch.candidates).toEqual([
      { id: '1', description: 'PLATBA KARTOU ROHLIK.CZ', counterparty: 'Rohlik.cz', amount: new Big(249.9), type: 'withdrawal' },
      { id: '2', description: 'PLATBA KARTOU ROHLIK.CZ', counterparty: 'Firma', amount: new Big(100), type: 'deposit' },
    ]);
    expect(JSON.stringify(batch.candidates)).not.toContain('poznámka');
    expect(batch.byLocalId.get('2')?.group.id).toBe('103');
  });

  it('keeps room for deposits and sorts newest first', () => {
    const w = Array.from({ length: 120 }, (_, i) => group(`w${i}`, { date: `2026-12-${String(10 - (i % 9)).padStart(2, '0')}T10:00:00+01:00` }));
    const d = Array.from({ length: 30 }, (_, i) => group(`d${i}`, { type: 'DEPOSIT', date: '2026-11-01T10:00:00+01:00' }));
    const combined = combine(w, d);
    expect(combined).toHaveLength(100);
    expect(combined.filter((g) => g.id.startsWith('d'))).toHaveLength(20);
    expect(combine(w.slice(0, 10), d)).toHaveLength(40);
    const dates = combined.map((g) => g.splits[0].date);
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  it('searches one type in the period', () => {
    expect(searchQuery('DEPOSIT', suggestionPeriodOf(30, '2026-12-10'))).toBe('type:deposit has_no_category:true date_after:2026-11-11 date_before:2026-12-10');
  });
});

describe('local matching', () => {
  const entry = { group: group('1'), split: split() };

  it('follows the server semantics', () => {
    expect(matches('description_contains', 'rohlik', entry)).toBe(true);
    expect(matches('description_starts', 'platba', entry)).toBe(true);
    expect(matches('description_is', 'platba kartou rohlik.cz', entry)).toBe(false);
    expect(matches('destination_account_is', 'ROHLIK.CZ', entry)).toBe(true);
    expect(matches('amount_less', '100', entry)).toBe(true);
    expect(matches('amount_more', '100,01', entry)).toBe(false);
    expect(matches('transaction_type', 'Withdrawal', entry)).toBe(true);
    expect(matches('has_no_category', '', entry)).toBe(true);
    expect(matches('tag_is', 'x', entry)).toBeNull();
    expect(matches('description_contains', ' ', entry)).toBe(false);
  });

  it('lowers ASCII letters only, like PHP', () => {
    expect(asciiLower('ČEZ Prodej')).toBe('Čez prodej');
    expect(matches('destination_account_is', 'čez', { group: group('1'), split: split({ destinationName: 'ČEZ' }) })).toBe(false);
  });
});

describe('proposals', () => {
  const groups = [group('101'), group('102', { amount: new Big(862.4) }), group('103', { description: 'SHELL PRAHA', destinationName: 'Shell' })];
  const batch = buildBatch(groups);

  it('canonicalises, validates, matches and preselects', () => {
    const items = buildItems(
      [
        suggestion(),
        suggestion({ title: 'Shell', triggerType: 'destination_account_is', triggerValue: 'Shell', actionValue: 'Benzín', exampleIds: ['3', '99'], confidence: 0.9 }),
        suggestion({ title: 'Popis', actionType: 'set_description', actionValue: 'Rohlík', confidence: 0.99 }),
        suggestion({ title: 'Nejisté', confidence: 0.3 }),
      ],
      batch,
      reference,
    );
    expect(items[0]).toMatchObject({ actionValue: 'Potraviny', matchGroupIds: ['101', '102'], selected: true, triggerError: null, actionError: null });
    expect(items[1]).toMatchObject({ actionError: 'rules_ai_error_unknown_category', selected: false, exampleIds: ['3'] });
    expect(items[2].selected).toBe(false);
    expect(items[3].selected).toBe(false);
  });

  it('never overwrites a category or budget: guard triggers and withdrawals-only budgets', () => {
    const [category] = buildItems([suggestion()], batch, reference);
    expect(suggestionTriggers(category).map((x) => `${x.type}=${x.value}`)).toEqual(['description_contains=ROHLIK', 'has_no_category=true']);
    const [budget] = buildItems([suggestion({ actionType: 'set_budget', actionValue: 'jídlo' })], batch, reference);
    expect(suggestionTriggers(budget).map((x) => `${x.type}=${x.value}`)).toEqual(['description_contains=ROHLIK', 'transaction_type=withdrawal', 'has_no_budget=true']);
    const draft = suggestionDraft(budget, '5', 'Rohlík → Jídlo');
    expect(draft).toMatchObject({ groupId: '5', title: 'Rohlík → Jídlo', active: true, strict: true, stopProcessing: false, moment: 'store-journal' });
    expect(draft.actions).toEqual([{ type: 'set_budget', value: 'Jídlo', active: true, stopProcessing: false }]);
    const [tag] = buildItems([suggestion({ actionType: 'add_tag', actionValue: 'e-shop' })], batch, reference);
    expect(suggestionTriggers(tag)).toHaveLength(1);
  });

  it('rejects masked values and finds duplicates', () => {
    const [masked] = buildItems([suggestion({ triggerValue: 'VS [číslo]' })], batch, reference);
    expect(masked.triggerError).toBe('rules_ai_error_masked');
    const [dup] = buildItems([suggestion()], batch, { ...reference, existingRules: [rule()] });
    expect(dup.duplicateOf).toBe('Rohlík');
    expect(dup.selected).toBe(false);
  });

  it('uses the AI examples when the trigger is not evaluated locally', () => {
    const [item] = buildItems([suggestion({ triggerType: 'notes_contains', triggerValue: 'x', exampleIds: ['3'] })], batch, reference);
    expect(item.matchGroupIds).toEqual(['103']);
    expect(localMatches({ ...item, exampleIds: [] }, batch)).toEqual([]);
  });

  it('marks conflicting category proposals', () => {
    const items = buildItems([suggestion(), suggestion({ triggerValue: 'PLATBA', actionValue: 'Auto' })], batch, reference);
    expect(items.map((x) => x.conflict)).toEqual([true, true]);
    expect(withConflicts(items.map((x, i) => (i === 1 ? { ...x, selected: false } : x))).map((x) => x.conflict)).toEqual([false, false]);
  });

  it('titles: the AI one until edited, unique when created', () => {
    const [item] = buildItems([suggestion()], batch, reference);
    expect(suggestionTitle(item)).toBe('Rohlík → Potraviny');
    expect(suggestionTitle({ ...item, edited: true, triggerValue: '  ROHLIK   CZ ' })).toBe('ROHLIK CZ → Potraviny');
    expect(autoTitle('', 'Auto')).toBe('Auto');
    expect(uniqueTitle('Albert → Jídlo', ['albert → jídlo', 'Albert → Jídlo (2)'])).toBe('Albert → Jídlo (3)');
    expect(uniqueTitle('x'.repeat(120), ['x'.repeat(100)])).toBe(`${'x'.repeat(96)} (2)`);
  });

  it('follows created rules that were renamed or deleted', () => {
    const [item] = buildItems([suggestion()], batch, reference);
    const created: SuggestionItem = { ...item, status: { kind: 'created', ruleId: '9', title: 'Rohlík' }, selected: false };
    expect(syncCreated(created, [rule({ title: 'Rohlík nový' })]).status).toEqual({ kind: 'created', ruleId: '9', title: 'Rohlík nový' });
    expect(syncCreated(created, []).status).toEqual({ kind: 'idle' });
  });
});

describe('applying', () => {
  it('reports categories and budgets that would be replaced', () => {
    const budgetRule = rule({
      triggers: [{ type: 'description_contains', value: 'rohlik', prohibited: false, active: true, stopProcessing: false }],
      actions: [
        { type: 'set_category', value: 'Potraviny', active: true, stopProcessing: false },
        { type: 'set_budget', value: 'Jídlo', active: true, stopProcessing: false },
      ],
    });
    const groups = [group('1', { categoryName: 'Domácnost', budgetName: 'Domov' }), group('2', { categoryName: 'potraviny' }), group('3', { description: 'Jiné', categoryName: 'X' })];
    const found = overwrites(budgetRule, groups);
    expect(found).toEqual([
      { groupId: '1', description: 'PLATBA KARTOU ROHLIK.CZ', field: 'CATEGORY', currentValue: 'Domácnost', newValue: 'Potraviny' },
      { groupId: '1', description: 'PLATBA KARTOU ROHLIK.CZ', field: 'BUDGET', currentValue: 'Domov', newValue: 'Jídlo' },
    ]);
    expect(overwrites(rule({ actions: [{ type: 'set_category', value: '=description', active: true, stopProcessing: false }] }), groups)).toEqual([]);
    const text = applyConfirmText(2, 20, found, 'prosinec 2026');
    expect(text).toContain(t('rules_ai_apply_overwrite_category', 'PLATBA KARTOU ROHLIK.CZ', 'Domácnost', 'Potraviny'));
    expect(text).toContain(t('rules_apply_irreversible'));
    expect(applyConfirmText(1, 3, [], 'x')).toContain(t('rules_ai_apply_no_overwrite'));
  });
});

// ---- The controller with fake repositories (no network, never the real Gemini API) ----

const page = (items: TransactionGroup[]): Page<TransactionGroup> => ({ items, currentPage: 1, totalPages: 1, total: items.length });
const flush = () => new Promise((r) => setTimeout(r, 0));

function fakeSource(groups: TransactionGroup[], ruleGroups: RuleGroup[] = []) {
  const created: RuleDraft[] = [];
  const stored: Rule[] = [];
  const createdGroups: string[] = [];
  const source = {
    firefly: {
      searchTransactions: vi.fn(async (query: string) => page(groups.filter((g) => query.includes(`type:${g.splits[0].type.toLowerCase()}`)))),
      transactions: vi.fn(async () => page([])),
      autocompleteCategories: vi.fn(async () => reference.categories.map((name) => ({ id: name, name }))),
      autocompleteBudgets: vi.fn(async () => reference.budgets.map((name) => ({ id: name, name }))),
    },
    management: {
      rules: vi.fn(async () => [...stored]),
      ruleGroups: vi.fn(async () => ruleGroups),
      createRuleGroup: vi.fn(async (draft: { title: string }) => {
        createdGroups.push(draft.title);
        return { id: '77', title: draft.title, description: null, order: 9, active: true };
      }),
      createRule: vi.fn(async (draft: RuleDraft) => {
        created.push(draft);
        if (draft.title.startsWith('Fail')) throw FireflyError.validation('bad', {});
        const saved = rule({ id: String(100 + created.length), title: draft.title, groupId: draft.groupId });
        stored.push(saved);
        return saved;
      }),
    },
    changes: { subscribe: () => () => undefined, emit: () => undefined },
  } as unknown as DataSource;
  return { source, created, createdGroups };
}

function fakeAi(suggestions: RuleSuggestion[]) {
  return { suggestRules: vi.fn(async () => suggestions) } as unknown as AiRepository & { suggestRules: ReturnType<typeof vi.fn> };
}

describe('RuleSuggestionsController', () => {
  it('asks for consent, analyses and creates the selected rules in a new group', async () => {
    const { source, created, createdGroups } = fakeSource([group('101'), group('102')]);
    const ai = fakeAi([suggestion(), suggestion({ title: 'Fail', triggerValue: 'PLATBA', actionValue: 'Potraviny' })]);
    const controller = new RuleSuggestionsController({ source, ai, newGroupTitle: 'Návrhy AI', serverSearch: () => true, today: () => '2026-12-10' });
    const events: SuggestEvent[] = [];
    controller.setEventListener((e) => events.push(e));

    controller.start(true);
    expect(controller.getState().showConsent).toBe(true);
    expect(ai.suggestRules).not.toHaveBeenCalled();
    controller.onConsentAgreed();
    await flush();
    await flush();
    const state = controller.getState();
    expect(state.stage).toBe('REVIEW');
    expect(state.period).toEqual({ start: '2026-09-12', end: '2026-12-10' });
    expect(ai.suggestRules).toHaveBeenCalledWith(state.batch.candidates, ['Potraviny', 'Auto'], ['Jídlo']);
    expect(state.targetGroupId).toBeNull();
    expect(pendingCount(state)).toBe(2);
    expect(needsDiscardConfirm(state)).toBe(true);

    controller.createSelected();
    expect(isBusy(controller.getState())).toBe(true);
    for (let i = 0; i < 6; i++) await flush();
    const after = controller.getState();
    expect(createdGroups).toEqual(['Návrhy AI']);
    expect(created.map((d) => d.groupId)).toEqual(['77', '77']);
    expect(created[0].triggers.some((x) => x.type === 'has_no_category')).toBe(true);
    expect(after.items.map((x) => x.status.kind)).toEqual(['created', 'failed']);
    expect(after.creating).toBeNull();
    expect(needsDiscardConfirm(after)).toBe(false);
    expect(events).toContainEqual({ kind: 'created', created: 1, failed: 1 });
  });

  it('reports a period without uncategorised transactions', async () => {
    const { source } = fakeSource([group('101', { categoryName: 'Auto' })]);
    const ai = fakeAi([]);
    const controller = new RuleSuggestionsController({ source, ai, newGroupTitle: 'Návrhy AI', serverSearch: () => true, today: () => '2026-12-10' });
    controller.start(true);
    controller.onConsentAgreed();
    await flush();
    await flush();
    expect(controller.getState().stage).toBe('NOTHING_UNCATEGORISED');
    expect(ai.suggestRules).not.toHaveBeenCalled();
  });

  it('does nothing without the AI', () => {
    const { source } = fakeSource([]);
    const controller = new RuleSuggestionsController({ source, ai: fakeAi([]), newGroupTitle: 'x', serverSearch: () => true, today: () => '2026-12-10' });
    controller.start(false);
    expect(controller.getState().showConsent).toBe(false);
  });
});
