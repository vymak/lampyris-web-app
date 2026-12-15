/*
 * State holder of "Návrhy pravidel" (Android: ui/rules/RuleSuggestionsViewModel.kt). Reads the uncategorised
 * withdrawals and deposits of the chosen period (read-only), sends a minimised and masked batch with the category and
 * budget names to ai.suggestRules only after the user agreed, and creates the rules the user keeps (stored-journal
 * moment, strict, active, with the guard against an existing category or budget). Applying them to existing
 * transactions always goes through a dry run and a confirmation.
 *
 * A plain object with listeners (not React state), so it outlives the screen like a ViewModel in the back stack: the
 * screen keeps the last controller and picks it up again when the user comes back from a transaction or a rule.
 */
import type { AiRepository } from '@/domain/ai';
import { isFireflyError } from '@/domain/errors';
import { pageHasMore, type Page, type RuleGroup, type TransactionGroup } from '@/domain/models';
import { periodLabel, type Period } from '@/domain/period';
import type { DataSource } from '@/domain/repository';
import { mergePage } from '@/domain/transactions';
import type { LocalDate } from '@/lib/dates';
import {
  EMPTY_BATCH, EMPTY_REFERENCE, IDLE, MAX_CANDIDATES, buildBatch, buildItems, candidateSplit, combine, distinctOverwrites, hasErrors,
  isCreated, overwrites as findOverwrites, revalidate, searchQuery, suggestionDraft, suggestionPeriodOf, suggestionTitle, syncCreated,
  uniqueTitle, withConflicts, type ApplyOverwrite, type SuggestionBatch, type SuggestionItem, type SuggestionPeriod, type SuggestionReference,
  type SuggestionStatus,
} from './ruleSuggestionsLogic';

/** Where the suggestions screen is. */
export type SuggestStage =
  /** Explanation, period choice, start button (consent is asked when it is clicked). */
  | 'INTRO'
  /** Reading the uncategorised transactions from Firefly III. */
  | 'LOADING_TRANSACTIONS'
  /** Waiting for Gemini. */
  | 'ASKING_AI'
  /** Loading or the AI failed; [RuleSuggestionsState.error] says why. */
  | 'FAILED'
  /** Every withdrawal and deposit of the period has a category. */
  | 'NOTHING_UNCATEGORISED'
  /** The AI found nothing usable. */
  | 'NO_SUGGESTIONS'
  /** The proposals are shown. */
  | 'REVIEW';

/** "Použít na existující transakce v období" for the rules created here: dry run, confirmation, run. */
export type SuggestApply =
  | { step: 'checking'; done: number; total: number }
  /** [count] transactions match [ruleIds]; [overwrites] would lose a category or budget already set. */
  | { step: 'confirm'; ruleIds: string[]; count: number; overwrites: ApplyOverwrite[] }
  | { step: 'nothing' }
  | { step: 'running'; done: number; total: number };

export interface RuleSuggestionsState {
  periodChoice: SuggestionPeriod;
  /** The analysed period (set when the analysis starts). */
  period: Period | null;
  stage: SuggestStage;
  error: unknown;
  showConsent: boolean;
  batch: SuggestionBatch;
  groupsById: Map<string, TransactionGroup>;
  items: SuggestionItem[];
  reference: SuggestionReference;
  ruleGroups: RuleGroup[];
  /** The rule group for new rules; null = create the group [newGroupTitle] with the first rule. */
  targetGroupId: string | null;
  newGroupTitle: string;
  creating: { done: number; total: number } | null;
  apply: SuggestApply | null;
  applied: boolean;
}

export type SuggestEvent =
  | { kind: 'message'; key: string; arg?: string }
  | { kind: 'created'; created: number; failed: number }
  | { kind: 'failure'; error: unknown };

// ---- Derived ----

export const candidateCount = (s: RuleSuggestionsState) => s.batch.entries.length;
export const createdItems = (s: RuleSuggestionsState) => s.items.filter(isCreated);
/** Selected and not created yet: what "Vytvořit vybraná pravidla" creates. */
export const pendingCount = (s: RuleSuggestionsState) => s.items.filter((x) => x.selected && !isCreated(x)).length;
export const failedCount = (s: RuleSuggestionsState) => s.items.filter((x) => x.status.kind === 'failed').length;
/** Writes are on their way to the server: leaving is blocked, controls are disabled. */
export const isBusy = (s: RuleSuggestionsState) => s.creating !== null || s.apply?.step === 'running';
/** Leaving would throw away proposals the user has not acted on (a new set would cost another AI request). */
export const needsDiscardConfirm = (s: RuleSuggestionsState) => s.stage === 'REVIEW' && s.items.length > 0 && !s.items.some(isCreated);
/** "Nová skupina „Návrhy AI“" is offered only when no group has that title yet. */
export const canCreateNewGroup = (s: RuleSuggestionsState) => !s.ruleGroups.some((g) => sameTitle(g.title, s.newGroupTitle));
/** Matched transactions with at least one replaced value. */
export const overwriteCount = (overwrites: ApplyOverwrite[]) => new Set(overwrites.map((o) => o.groupId)).size;

const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Search pages hold 50 splits; 4 pages give the 100 groups in nearly every case. */
const MAX_SEARCH_PAGES = 4;
/** Without the search, the whole list of the type is filtered here: at most 10 pages (500 splits). */
const MAX_SCAN_PAGES = 10;

const cleanNames = (names: string[]) => [...new Set(names.map((n) => n.trim()).filter((n) => n.length > 0))];

interface LoadedReference {
  reference: SuggestionReference;
  ruleGroups: RuleGroup[];
}

export interface RuleSuggestionsDeps {
  source: DataSource;
  ai: AiRepository;
  /** Title of the rule group created for the rules when the user picks "new group". */
  newGroupTitle: string;
  /** True when the Firefly III search with `has_no_category:true` can be used (a server, not the demo data). */
  serverSearch: () => boolean;
  today: () => LocalDate;
}

export class RuleSuggestionsController {
  private state: RuleSuggestionsState;
  private readonly listeners = new Set<() => void>();
  private eventListener: ((event: SuggestEvent) => void) | null = null;
  /** The user agreed to send transactions to Google in this screen (asked again next time the screen opens). */
  private consentGiven = false;
  /** The user picked "Nová skupina „Návrhy AI“" (kept when the groups are refreshed). */
  private newGroupChosen = false;
  private analysisSeq = 0;
  private applySeq = 0;
  private referenceSeq = 0;
  private disposed = false;

  constructor(private readonly deps: RuleSuggestionsDeps) {
    this.state = {
      periodChoice: 90,
      period: null,
      stage: 'INTRO',
      error: null,
      showConsent: false,
      batch: EMPTY_BATCH,
      groupsById: new Map(),
      items: [],
      reference: EMPTY_REFERENCE,
      ruleGroups: [],
      targetGroupId: null,
      newGroupTitle: deps.newGroupTitle,
      creating: null,
      apply: null,
      applied: false,
    };
  }

  /** The data source the controller works on (a new one = a new controller). */
  get source(): DataSource {
    return this.deps.source;
  }

  getState = (): RuleSuggestionsState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Where messages go (the mounted screen's snackbar); events while no screen listens are dropped. */
  setEventListener(listener: ((event: SuggestEvent) => void) | null): void {
    this.eventListener = listener;
  }

  /** Stops everything still running (the screen was left for good). */
  dispose(): void {
    this.disposed = true;
    this.analysisSeq++;
    this.applySeq++;
    this.referenceSeq++;
    this.listeners.clear();
    this.eventListener = null;
  }

  private update(transform: (s: RuleSuggestionsState) => RuleSuggestionsState): void {
    if (this.disposed) return;
    const next = transform(this.state);
    if (next === this.state) return;
    this.state = next;
    for (const l of [...this.listeners]) l();
  }

  private emit(event: SuggestEvent): void {
    if (!this.disposed) this.eventListener?.(event);
  }

  // ---- Intro ----

  setPeriod(choice: SuggestionPeriod): void {
    if (this.state.stage !== 'INTRO') return;
    this.update((s) => ({ ...s, periodChoice: choice }));
  }

  /** "Navrhnout pravidla": asks for consent first (once per screen), then analyses. */
  start(aiReady: boolean): void {
    if (!aiReady || this.state.stage !== 'INTRO') return;
    if (this.consentGiven) void this.analyse();
    else this.update((s) => ({ ...s, showConsent: true }));
  }

  onConsentAgreed(): void {
    if (!this.state.showConsent) return;
    this.consentGiven = true;
    this.update((s) => ({ ...s, showConsent: false }));
    void this.analyse();
  }

  onConsentDismissed(): void {
    this.update((s) => ({ ...s, showConsent: false }));
  }

  /** Retries a failed analysis with the same period (consent was already given). */
  retry(): void {
    if (this.state.stage !== 'FAILED') return;
    if (this.consentGiven) void this.analyse();
    else this.backToIntro();
  }

  /** Back to the period choice; drops the proposals. */
  backToIntro(): void {
    if (isBusy(this.state)) return;
    this.analysisSeq++;
    this.applySeq++;
    this.update((s) => ({ ...s, stage: 'INTRO', error: null, batch: EMPTY_BATCH, groupsById: new Map(), items: [], apply: null, applied: false }));
  }

  private async analyse(): Promise<void> {
    const n = ++this.analysisSeq;
    const p = suggestionPeriodOf(this.state.periodChoice, this.deps.today());
    this.update((s) => ({ ...s, stage: 'LOADING_TRANSACTIONS', period: p, error: null, batch: EMPTY_BATCH, groupsById: new Map(), items: [], apply: null, applied: false }));
    try {
      const [groups, reference] = await Promise.all([this.loadUncategorised(p), this.loadReference()]);
      if (n !== this.analysisSeq) return;
      this.applyReference(reference);
      const batch = buildBatch(groups);
      if (batch.entries.length === 0) {
        this.update((s) => ({ ...s, stage: 'NOTHING_UNCATEGORISED', batch }));
        return;
      }
      this.update((s) => ({ ...s, stage: 'ASKING_AI', batch, groupsById: new Map(batch.entries.map((e) => [e.group.id, e.group])) }));
      const suggestions = await this.deps.ai.suggestRules(batch.candidates, reference.reference.categories, reference.reference.budgets);
      if (n !== this.analysisSeq) return;
      const items = buildItems(suggestions, batch, this.state.reference);
      this.update((s) => ({ ...s, stage: items.length === 0 ? 'NO_SUGGESTIONS' : 'REVIEW', items }));
    } catch (error) {
      if (n === this.analysisSeq) this.update((s) => ({ ...s, stage: 'FAILED', error }));
    }
  }

  // ---- Loading ----

  /** Withdrawals and deposits without a category in [p], newest first, at most MAX_CANDIDATES. */
  private async loadUncategorised(p: Period): Promise<TransactionGroup[]> {
    let useSearch: boolean;
    try {
      useSearch = this.deps.serverSearch();
    } catch {
      useSearch = false;
    }
    const [withdrawals, deposits] = await Promise.all([this.loadType('WITHDRAWAL', p, useSearch), this.loadType('DEPOSIT', p, useSearch)]);
    return combine(withdrawals, deposits);
  }

  private async loadType(type: 'WITHDRAWAL' | 'DEPOSIT', p: Period, useSearch: boolean): Promise<TransactionGroup[]> {
    const firefly = this.deps.source.firefly;
    if (useSearch) {
      try {
        const query = searchQuery(type, p);
        return await collectPages(MAX_SEARCH_PAGES, (page) => firefly.searchTransactions(query, page));
      } catch (e) {
        // The server could not parse the query: filter its transaction list here instead.
        if (!(isFireflyError(e) && e.kind === 'validation')) throw e;
      }
    }
    const listType = type === 'WITHDRAWAL' ? 'withdrawal' : 'deposit';
    return collectPages(MAX_SCAN_PAGES, (page) => firefly.transactions(page, listType, p.start, p.end));
  }

  private async loadReference(): Promise<LoadedReference> {
    const { firefly, management } = this.deps.source;
    // A blank query returns ALL categories / all active budgets (names only are sent to the AI).
    const [categories, budgets, rules, groups] = await Promise.all([
      firefly.autocompleteCategories(''),
      firefly.autocompleteBudgets(''),
      management.rules(),
      management.ruleGroups(),
    ]);
    return {
      reference: { categories: cleanNames(categories.map((c) => c.name)), budgets: cleanNames(budgets.map((b) => b.name)), existingRules: rules },
      ruleGroups: [...groups].sort((a, b) => a.order - b.order),
    };
  }

  private applyReference(loaded: LoadedReference): void {
    this.update((s) => {
      const groups = loaded.ruleGroups;
      const newGroupExists = groups.some((g) => sameTitle(g.title, s.newGroupTitle));
      let target: string | null;
      if (s.targetGroupId !== null && groups.some((g) => g.id === s.targetGroupId)) target = s.targetGroupId;
      // The user picked "new group" and it still does not exist: keep that choice on a refresh.
      else if (s.targetGroupId === null && this.newGroupChosen && !newGroupExists) target = null;
      else target = defaultTargetGroup(groups, s.newGroupTitle);
      // Created rules deleted or renamed meanwhile (e.g. in the editor behind "Otevřít pravidlo") are followed.
      const items = s.items.map((item) => revalidate(syncCreated(item, loaded.reference.existingRules), s.batch, loaded.reference));
      return { ...s, reference: loaded.reference, ruleGroups: groups, targetGroupId: target, items: withConflicts(items) };
    });
  }

  /** Silent reload of groups, rules and names (after writes here or elsewhere); the proposals stay. */
  refreshReference(): void {
    const s = this.state;
    if (s.stage !== 'REVIEW' || isBusy(s)) return;
    const n = ++this.referenceSeq;
    this.loadReference().then(
      (loaded) => {
        if (n === this.referenceSeq) this.applyReference(loaded);
      },
      () => undefined,
    );
  }

  // ---- Review ----

  /** Changes one proposal that is not created yet (nothing changes while rules are being created). */
  private updateItem(key: number, transform: (item: SuggestionItem, s: RuleSuggestionsState) => SuggestionItem): void {
    this.update((s) => {
      if (s.creating !== null) return s;
      const items = s.items.map((x) => (x.key === key && !isCreated(x) ? transform(x, s) : x));
      return { ...s, items: withConflicts(items) };
    });
  }

  setSelected(key: number, selected: boolean): void {
    this.updateItem(key, (item) => ({ ...item, selected }));
  }

  toggleExpanded(key: number): void {
    this.update((s) => ({ ...s, items: s.items.map((x) => (x.key === key ? { ...x, expanded: !x.expanded } : x)) }));
  }

  setTriggerValue(key: number, value: string): void {
    this.updateItem(key, (item, s) => revalidate({ ...item, triggerValue: value, edited: true }, s.batch, s.reference));
  }

  setActionValue(key: number, value: string): void {
    this.updateItem(key, (item, s) => revalidate({ ...item, actionValue: value, edited: true }, s.batch, s.reference));
  }

  /** [groupId] null = the new group "Návrhy AI". */
  setTargetGroup(groupId: string | null): void {
    const s = this.state;
    if (isBusy(s) || (groupId === null && !canCreateNewGroup(s))) return;
    this.newGroupChosen = groupId === null;
    this.update((x) => ({ ...x, targetGroupId: groupId }));
  }

  // ---- Creating ----

  /** Creates the selected proposals one by one; a failure is shown on its card and the rest continue. */
  createSelected(): void {
    const s = this.state;
    if (s.stage !== 'REVIEW' || isBusy(s) || s.apply !== null) return;
    const keys = s.items.filter((x) => x.selected && !isCreated(x)).map((x) => x.key);
    if (keys.length === 0) return;
    if (s.items.some((x) => keys.includes(x.key) && hasErrors(x))) {
      this.update((st) => ({ ...st, items: st.items.map((x) => (keys.includes(x.key) && hasErrors(x) ? { ...x, expanded: true } : x)) }));
      this.emit({ kind: 'message', key: 'rules_ai_fix_errors' });
      return;
    }
    this.referenceSeq++;
    this.update((x) => ({ ...x, creating: { done: 0, total: keys.length } }));
    void (async () => {
      let groupId: string;
      try {
        groupId = await this.ensureTargetGroup();
      } catch (error) {
        this.update((x) => ({ ...x, creating: null }));
        this.emit({ kind: 'failure', error });
        return;
      }
      const taken = new Set<string>(this.state.reference.existingRules.map((r) => r.title));
      for (const item of this.state.items) if (item.status.kind === 'created') taken.add(item.status.title);
      let created = 0;
      let failed = 0;
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const item = this.state.items.find((x) => x.key === key);
        if (item) {
          this.setStatus(key, { kind: 'creating' });
          const title = uniqueTitle(suggestionTitle(item), taken);
          taken.add(title);
          try {
            const rule = await this.deps.source.management.createRule(suggestionDraft(item, groupId, title));
            created++;
            taken.add(rule.title);
            this.setStatus(key, { kind: 'created', ruleId: rule.id, title: rule.title });
          } catch (error) {
            failed++;
            this.setStatus(key, { kind: 'failed', error });
          }
        }
        this.update((x) => ({ ...x, creating: { done: i + 1, total: keys.length } }));
      }
      this.update((x) => ({ ...x, creating: null }));
      this.emit({ kind: 'created', created, failed });
      this.refreshReference();
    })();
  }

  private setStatus(key: number, status: SuggestionStatus): void {
    this.update((s) => ({
      ...s,
      items: s.items.map((item) =>
        item.key !== key
          ? item
          : {
              ...item,
              status,
              selected: status.kind === 'created' ? false : item.selected,
              expanded: status.kind === 'failed' ? true : item.expanded,
            },
      ),
    }));
  }

  /** The chosen group, or the new group "Návrhy AI" created now (reused when it already exists). */
  private async ensureTargetGroup(): Promise<string> {
    const chosen = this.state.targetGroupId;
    if (chosen !== null) return chosen;
    const title = this.state.newGroupTitle;
    const management = this.deps.source.management;
    let group: RuleGroup;
    try {
      group = await management.createRuleGroup({ title, active: true });
    } catch (e) {
      // Most likely the title is taken (a group created elsewhere meanwhile): use that group.
      if (!(isFireflyError(e) && e.kind === 'validation')) throw e;
      const existing = (await management.ruleGroups()).find((g) => sameTitle(g.title, title));
      if (!existing) throw e;
      group = existing;
    }
    this.update((s) => ({
      ...s,
      targetGroupId: group.id,
      ruleGroups: s.ruleGroups.some((g) => g.id === group.id) ? s.ruleGroups : [...s.ruleGroups, group],
    }));
    return group.id;
  }

  // ---- Apply to existing transactions ----

  /**
   * Dry run of every created rule over the analysed period, then the confirmation with the number of transactions and
   * the ones whose category or budget would be replaced. Each rule is read again first: its current conditions and
   * actions decide what is reported, and a rule deleted meanwhile is skipped (its suggestion becomes a proposal again).
   */
  startApply(): void {
    const s = this.state;
    const p = s.period;
    const ruleIds = createdItems(s).flatMap((x) => (x.status.kind === 'created' ? [x.status.ruleId] : []));
    if (!p || ruleIds.length === 0 || isBusy(s) || s.apply !== null) return;
    const n = ++this.applySeq;
    this.update((x) => ({ ...x, apply: { step: 'checking', done: 0, total: ruleIds.length } }));
    void (async () => {
      const management = this.deps.source.management;
      try {
        const matched = new Set<string>();
        const found: ApplyOverwrite[] = [];
        const existing: string[] = [];
        const deleted: string[] = [];
        for (let i = 0; i < ruleIds.length; i++) {
          const id = ruleIds[i];
          try {
            const rule = await management.rule(id);
            const groups = await management.testRule(id, p.start, p.end);
            if (n !== this.applySeq) return;
            groups.forEach((g) => matched.add(g.id));
            found.push(...findOverwrites(rule, groups));
            existing.push(id);
          } catch (e) {
            if (!(isFireflyError(e) && e.kind === 'notFound')) throw e;
            deleted.push(id);
          }
          if (n !== this.applySeq) return;
          this.update((x) => ({ ...x, apply: { step: 'checking', done: i + 1, total: ruleIds.length } }));
        }
        if (deleted.length > 0) this.forgetDeletedRules(deleted);
        const apply: SuggestApply | null =
          existing.length === 0
            ? null
            : matched.size === 0
              ? { step: 'nothing' }
              : { step: 'confirm', ruleIds: existing, count: matched.size, overwrites: distinctOverwrites(found) };
        this.update((x) => ({ ...x, apply }));
        if (existing.length === 0) this.emit({ kind: 'message', key: 'rules_ai_apply_rules_gone' });
      } catch (error) {
        if (n !== this.applySeq) return;
        this.update((x) => ({ ...x, apply: null }));
        this.emit({ kind: 'failure', error });
      }
    })();
  }

  /** Created suggestions whose rules no longer exist become unselected proposals again. */
  private forgetDeletedRules(ruleIds: string[]): void {
    this.update((s) => {
      const reference = { ...s.reference, existingRules: s.reference.existingRules.filter((r) => !ruleIds.includes(r.id)) };
      const items = s.items.map((item) =>
        item.status.kind === 'created' && ruleIds.includes(item.status.ruleId) ? revalidate({ ...item, status: IDLE, selected: false }, s.batch, reference) : item,
      );
      return { ...s, reference, items: withConflicts(items) };
    });
  }

  /** The user confirmed: runs the created rules on the period (irreversible); a rule deleted meanwhile is skipped. */
  confirmApply(): void {
    const s = this.state;
    const confirm = s.apply;
    const p = s.period;
    if (confirm?.step !== 'confirm' || !p) return;
    const n = ++this.applySeq;
    this.update((x) => ({ ...x, apply: { step: 'running', done: 0, total: confirm.ruleIds.length } }));
    void (async () => {
      try {
        const deleted: string[] = [];
        for (let i = 0; i < confirm.ruleIds.length; i++) {
          const id = confirm.ruleIds[i];
          try {
            await this.deps.source.management.applyRule(id, p.start, p.end);
          } catch (e) {
            if (!(isFireflyError(e) && e.kind === 'notFound')) throw e;
            deleted.push(id);
          }
          this.update((x) => ({ ...x, apply: { step: 'running', done: i + 1, total: confirm.ruleIds.length } }));
        }
        if (deleted.length > 0) this.forgetDeletedRules(deleted);
        this.update((x) => ({ ...x, apply: null, applied: true }));
        this.emit({ kind: 'message', key: 'rules_apply_done', arg: periodLabel(p) });
      } catch (error) {
        if (n !== this.applySeq) return;
        this.update((x) => ({ ...x, apply: null }));
        this.emit({ kind: 'failure', error });
      }
    })();
  }

  /** Closes the apply dialogs; a running apply cannot be stopped (it is already on the server). */
  dismissApply(): void {
    if (this.state.apply?.step === 'running') return;
    this.applySeq++;
    this.update((x) => ({ ...x, apply: null }));
  }
}

/** An existing group with the AI group title, else the first group; null (= create one) when there are none. */
function defaultTargetGroup(groups: RuleGroup[], newGroupTitle: string): string | null {
  return groups.find((g) => sameTitle(g.title, newGroupTitle))?.id ?? groups[0]?.id ?? null;
}

/**
 * Pages are merged by group and journal id (pages are cut by split); stops at the last page, at [maxPages] or once
 * there are enough usable groups. Keeps only groups with an uncategorised withdrawal or deposit split.
 */
async function collectPages(maxPages: number, load: (page: number) => Promise<Page<TransactionGroup>>): Promise<TransactionGroup[]> {
  let merged: TransactionGroup[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const result = await load(page);
    merged = mergePage(merged, result.items);
    const usable = merged.filter((g) => candidateSplit(g) !== null).length;
    if (!pageHasMore(result) || result.items.length === 0 || usable >= MAX_CANDIDATES) break;
  }
  return merged.filter((g) => candidateSplit(g) !== null);
}
