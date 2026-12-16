/*
 * ManagementRepository over the Firefly III REST API v1 (Android: RemoteManagementRepository.kt; verified against
 * v6.7.15, server rules in docs/API_MANAGEMENT_NOTES.md, request bodies in managementWriteRequests.ts). Every
 * successful write emits a change (also when a multi-step write fails after its first request changed the server).
 *
 * Several writes READ the stored object first, because the API needs values the draft does not carry or would lose
 * data otherwise: account (only real changes, never `type`), tag (location and name-vs-id addressing), subscription
 * (end dates that cannot be cleared, frequency the API cannot write), piggy bank (the full account list with the
 * CURRENT saved amounts), recurrence (stored transaction id, single repetition/transaction, unchanged type).
 */
import { FireflyError, isFireflyError } from '@/domain/errors';
import type {
  Account, AccountDraft, Budget, BudgetDraft, BudgetLimit, Category, CategoryDraft, Currency, ObjectGroup,
  ObjectGroupMembers, Page, PiggyBank, PiggyBankDraft, Recurrence, RecurrenceDraft, Rule, RuleDraft, RuleGroup,
  RuleGroupDraft, Subscription, SubscriptionDraft, Tag, TagDraft, TransactionGroup,
} from '@/domain/models';
import type { ChangeEmitter, ManagementRepository } from '@/domain/repository';
import { t } from '@/i18n/i18n';
import { today, type LocalDate } from '@/lib/dates';
import type { Big } from '@/lib/decimal';
import { listResponse, singleResource, str, text, type Obj, type Resource } from './dto';
import { parseLocalDate } from './apiDates';
import { toAccount, toBudgetLimit, toCategory, toPiggyBank, toSubscription, toTag, toTransactionPage } from './mappers';
import {
  currenciesOf, serverRuleOrder, sortRecurrences, sortRules, toAccountDraft, toBudget, toBudgetDraft, toObjectGroup,
  toPiggyBankDraft, toRecurrence, toRule, toRuleGroup, toSubscriptionDraft,
} from './managementMappers';
import {
  budgetLimitAmount, createAccountBody, createBudgetBody, createCategoryBody, createPiggyBankBody, createRecurrenceBody,
  createRuleGroupBody, createSubscriptionBody, createTagBody, detachFromGroupById, detachPiggyBankFromGroup,
  recurrenceActiveBody, ruleBody, subscriptionGroupBody, updateAccountBody, updateBudgetBody, updateCategoryBody,
  updatePiggyBankBody, updateRecurrenceBody, updateRuleGroupBody, updateSubscriptionBody, updateTagBody, validation,
} from './managementWriteRequests';
import { PAGE_SIZE, notify, readOrNull, type Rest } from './rest';
import { ordered } from './remoteFirefly';

/** Longest object group title the server accepts. */
const MAX_GROUP_TITLE_LENGTH = 255;
/** The trigger's `date` rule is `after:1970-01-02|before:2038-01-17` (DateRequest). */
const TRIGGER_MIN_DATE: LocalDate = '1970-01-03';
const TRIGGER_MAX_DATE: LocalDate = '2038-01-16';

export class RemoteManagementRepository implements ManagementRepository {
  /** Verified path segments of tag ids (see verifiedTag). */
  private readonly tagPaths = new Map<string, string>();

  constructor(
    private readonly rest: Rest,
    private readonly changes: ChangeEmitter,
  ) {}

  private notifyChanged() {
    notify(this.changes);
  }

  private async one(path: string): Promise<Resource> {
    return singleResource(await this.rest.get(path));
  }

  // ---- Accounts ----

  async accountDraft(id: string): Promise<AccountDraft> {
    return toAccountDraft(await this.one(`accounts/${id}`));
  }

  async createAccount(draft: AccountDraft): Promise<Account> {
    const body = createAccountBody(draft);
    const response = await this.rest.post('accounts', body);
    this.notifyChanged();
    return toAccount(singleResource(response));
  }

  /** Reads the account first and sends only real changes (see updateAccountBody). */
  async updateAccount(id: string, draft: AccountDraft): Promise<Account> {
    const current = (await this.one(`accounts/${id}`)).attributes;
    const response = await this.rest.put(`accounts/${id}`, updateAccountBody(draft, current));
    this.notifyChanged();
    return toAccount(singleResource(response));
  }

  /** Deletes every transaction touching the account (also transfers) and every recurrence referencing it. */
  async deleteAccount(id: string): Promise<void> {
    await this.rest.del(`accounts/${id}`);
    this.notifyChanged();
  }

  /** All currencies; `enabled` ones (used by the user's administration) first. */
  async currencies(): Promise<Currency[]> {
    return currenciesOf(await this.rest.allPages('currencies'));
  }

  // ---- Categories ----

  async createCategory(draft: CategoryDraft): Promise<Category> {
    const body = createCategoryBody(draft);
    const response = await this.rest.post('categories', body);
    this.notifyChanged();
    return toCategory(singleResource(response));
  }

  async updateCategory(id: string, draft: CategoryDraft): Promise<Category> {
    const body = updateCategoryBody(draft);
    const response = await this.rest.put(`categories/${id}`, body);
    this.notifyChanged();
    return toCategory(singleResource(response));
  }

  async deleteCategory(id: string): Promise<void> {
    await this.rest.del(`categories/${id}`);
    this.notifyChanged();
  }

  // ---- Tags ----

  async createTag(draft: TagDraft): Promise<Tag> {
    const body = createTagBody(draft);
    const response = await this.rest.post('tags', body);
    this.tagPaths.clear(); // the new name may shadow the id of another tag
    this.notifyChanged();
    return toTag(singleResource(response));
  }

  /** Reads the tag first (verified by id) and sends its location back unchanged. */
  async updateTag(id: string, draft: TagDraft): Promise<Tag> {
    const [path, current] = await this.verifiedTag(id);
    const response = await this.rest.put(`tags/${encodeURIComponent(path)}`, updateTagBody(draft, current));
    this.tagPaths.clear(); // a rename may change which path resolves to which tag
    this.notifyChanged();
    return toTag(singleResource(response));
  }

  async deleteTag(id: string): Promise<void> {
    const [path] = await this.verifiedTag(id);
    await this.rest.del(`tags/${encodeURIComponent(path)}`);
    this.tagPaths.clear();
    this.notifyChanged();
  }

  async tagTransactions(tagId: string, page: number, start?: LocalDate | null, end?: LocalDate | null): Promise<Page<TransactionGroup>> {
    const path = this.tagPaths.get(tagId.trim()) ?? (await this.verifiedTag(tagId))[0];
    return toTransactionPage(await this.rest.list(`tags/${encodeURIComponent(path)}/transactions`, { page: Math.max(1, page), limit: PAGE_SIZE, ...(start && end ? { start, end } : {}) }));
  }

  /**
   * The server resolves tags/{x} by NAME first and only then by id, so a tag named like another tag's id ("12")
   * shadows it. This finds a path segment that really resolves to [id] (the id itself, else the id with leading
   * zeros, which no name lookup matches unless such a name exists too) by checking `data.id` of GET tags/{x}, and
   * returns it with the stored tag. Writes always check again; only tagTransactions reuses a cached path.
   */
  private async verifiedTag(id: string): Promise<[string, Obj]> {
    const wanted = id.trim();
    for (const path of [wanted, `0${wanted}`, `00${wanted}`]) {
      const r = await this.one(`tags/${encodeURIComponent(path)}`);
      if (r.id.trim() === wanted) {
        this.tagPaths.set(wanted, path);
        return [path, r.attributes];
      }
    }
    const message = t('data_tag_not_addressable');
    throw FireflyError.validation(message, { tag: [message] });
  }

  // ---- Object groups (no POST: groups are created by giving an object a new object_group_title) ----

  /** Side effect on the server: GET object-groups renumbers the group order to 1..n. */
  async objectGroups(): Promise<ObjectGroup[]> {
    return (await this.rest.allPages('object-groups'))
      .map(toObjectGroup)
      .sort((x, y) => x.order - y.order || cmp(x.title.toLowerCase(), y.title.toLowerCase()));
  }

  async objectGroupMembers(id: string): Promise<ObjectGroupMembers> {
    return this.loadMembers(id);
  }

  /**
   * There is no endpoint for a group's accounts or categories: all accounts and categories are loaded and filtered by
   * object_group_id here. `filter[object_group_id]` on /accounts is accepted by v6.7.15 but returns no account even
   * for the right group, so it cannot be used. Every account page makes the server compute balances and users who
   * import statements have thousands of expense accounts, so the account pages after the first load in parallel.
   */
  private async loadMembers(id: string): Promise<ObjectGroupMembers> {
    const now = today();
    const inGroup = (r: Resource) => str(r.attributes.object_group_id)?.trim() === id;
    const [accounts, categories, piggyBanks, subscriptions] = await Promise.all([
      this.rest.allPagesParallel('accounts', { type: 'all' }).then((rs) => rs.filter(inGroup).map(toAccount)),
      this.rest.allPages('categories').then((rs) => rs.filter(inGroup).map(toCategory)),
      this.rest.allPages(`object-groups/${id}/piggy-banks`).then((rs) => rs.map(toPiggyBank)),
      this.rest.allPages(`object-groups/${id}/bills`).then((rs) => rs.map((r) => toSubscription(r, now, now, now))),
    ]);
    return { accounts, categories, piggyBanks, subscriptions };
  }

  /** Re-reads the group after the PUT (the PUT answer may hold the order from before the server renumbered). */
  async updateObjectGroup(id: string, title: string, order?: number | null): Promise<ObjectGroup> {
    const name = title.trim();
    if (!name) throw validation('title', t('data_group_title_required'));
    if (name.length > MAX_GROUP_TITLE_LENGTH) throw validation('title', t('data_group_title_too_long', MAX_GROUP_TITLE_LENGTH));
    if (order != null && order < 1) throw validation('order', t('data_group_order_min'));
    const body: Obj = { title: name };
    if (order != null) body.order = order;
    const response = await this.rest.put(`object-groups/${id}`, body);
    this.notifyChanged();
    return (await readOrNull(async () => toObjectGroup(await this.one(`object-groups/${id}`)))) ?? toObjectGroup(singleResource(response));
  }

  /**
   * Detaches every member first (accounts, categories and subscriptions with `object_group_id: 0`, piggy banks with an
   * empty title), then deletes the group: the server itself detaches only piggy banks and would leave orphan links
   * that break later account and category reads. Nothing but the group membership changes.
   */
  async deleteObjectGroup(id: string): Promise<void> {
    const members = await this.loadMembers(id);
    let wrote = false;
    try {
      for (const a of members.accounts) {
        await this.rest.put(`accounts/${a.id}`, detachFromGroupById());
        wrote = true;
      }
      for (const c of members.categories) {
        await this.rest.put(`categories/${c.id}`, detachFromGroupById());
        wrote = true;
      }
      for (const s of members.subscriptions) {
        await this.rest.put(`subscriptions/${s.id}`, detachFromGroupById());
        wrote = true;
      }
      for (const p of members.piggyBanks) {
        await this.rest.put(`piggy-banks/${p.id}`, detachPiggyBankFromGroup());
        wrote = true;
      }
      await this.rest.del(`object-groups/${id}`);
      wrote = true;
    } finally {
      if (wrote) this.notifyChanged();
    }
  }

  // ---- Budgets ----

  async budget(id: string): Promise<Budget> {
    return toBudget(await this.one(`budgets/${id}`));
  }

  async budgetDraft(id: string): Promise<BudgetDraft> {
    return toBudgetDraft(await this.one(`budgets/${id}`));
  }

  async createBudget(draft: BudgetDraft): Promise<Budget> {
    const body = createBudgetBody(draft);
    const response = await this.rest.post('budgets', body);
    this.notifyChanged();
    return toBudget(singleResource(response));
  }

  /** auto_budget_* changes are applied only when auto_budget_type is in the body (it always is). */
  async updateBudget(id: string, draft: BudgetDraft): Promise<Budget> {
    const body = updateBudgetBody(draft);
    const response = await this.rest.put(`budgets/${id}`, body);
    this.notifyChanged();
    return toBudget(singleResource(response));
  }

  /** Also hard-deletes every budget limit of the budget. */
  async deleteBudget(id: string): Promise<void> {
    await this.rest.del(`budgets/${id}`);
    this.notifyChanged();
  }

  /**
   * Upsert of the limit with EXACTLY [start]..[end] (the list endpoint also returns limits that only overlap): found +
   * amount > 0 -> PUT, found + null/zero -> DELETE, not found + amount > 0 -> POST. With [currencyCode] only a limit in
   * that currency matches; without it a single date match is taken (several: the one in the primary currency).
   */
  async setBudgetLimit(budgetId: string, start: LocalDate, end: LocalDate, amount: Big | null, currencyCode?: string | null): Promise<BudgetLimit | null> {
    const newAmount = budgetLimitAmount(start, end, amount);
    const code = currencyCode?.trim() || null;
    const sameDates = (await this.rest.allPages(`budgets/${budgetId}/limits`, { start, end })).filter(
      (r) => parseLocalDate(r.attributes.start) === start && parseLocalDate(r.attributes.end) === end,
    );
    const existing = await this.pickLimit(sameDates, code);
    if (newAmount === null) {
      if (existing) {
        await this.rest.del(`budgets/${budgetId}/limits/${existing.id}`);
        this.notifyChanged();
      }
      return null;
    }
    if (existing) {
      const response = await this.rest.put(`budgets/${budgetId}/limits/${existing.id}`, { amount: newAmount });
      this.notifyChanged();
      return toBudgetLimit(singleResource(response)) ?? throwServer('Updated budget limit is unreadable');
    }
    // 422 on `start` when a limit with the same budget, dates and currency exists; no currency = primary currency.
    const body: Obj = { start, end, amount: newAmount };
    if (code) body.currency_code = code;
    const response = await this.rest.post(`budgets/${budgetId}/limits`, body);
    this.notifyChanged();
    return toBudgetLimit(singleResource(response)) ?? throwServer('Stored budget limit is unreadable');
  }

  private async pickLimit(candidates: Resource[], code: string | null): Promise<Resource | null> {
    const codeOf = (r: Resource) => str(r.attributes.currency_code)?.toLowerCase();
    if (code) return candidates.find((r) => codeOf(r) === code.toLowerCase()) ?? null;
    if (candidates.length <= 1) return candidates[0] ?? null;
    const primary = str((await this.one('currencies/primary')).attributes.code)?.toLowerCase();
    return candidates.find((r) => codeOf(r) === primary) ?? candidates[0];
  }

  // ---- Subscriptions (formerly bills; /subscriptions and /bills are aliases) ----

  async subscriptionDraft(id: string): Promise<SubscriptionDraft> {
    return toSubscriptionDraft(await this.one(`subscriptions/${id}`), today());
  }

  async createSubscription(draft: SubscriptionDraft): Promise<Subscription> {
    const body = createSubscriptionBody(draft);
    const response = await this.rest.post('subscriptions', body);
    this.notifyChanged();
    const now = today();
    return toSubscription(singleResource(response), now, now, now);
  }

  /**
   * Reads the subscription first; a group change goes into a SECOND PUT (in the same PUT the server would skip
   * renaming the rules that point to the subscription).
   */
  async updateSubscription(id: string, draft: SubscriptionDraft): Promise<Subscription> {
    const current = (await this.one(`subscriptions/${id}`)).attributes;
    let response = singleResource(await this.rest.put(`subscriptions/${id}`, updateSubscriptionBody(draft, current)));
    this.notifyChanged();
    const groupBody = subscriptionGroupBody(draft, str(response.attributes.object_group_title));
    if (groupBody) {
      response = singleResource(await this.rest.put(`subscriptions/${id}`, groupBody));
      this.notifyChanged();
    }
    const now = today();
    return toSubscription(response, now, now, now);
  }

  async deleteSubscription(id: string): Promise<void> {
    await this.rest.del(`subscriptions/${id}`);
    this.notifyChanged();
  }

  // ---- Piggy banks ----

  async piggyBankDraft(id: string): Promise<PiggyBankDraft> {
    return toPiggyBankDraft(await this.one(`piggy-banks/${id}`));
  }

  /** Without draft.currencyId the currency of the first linked account is used. */
  async createPiggyBank(draft: PiggyBankDraft): Promise<PiggyBank> {
    createPiggyBankBody(draft, '0', today()); // validates before any request
    const firstAccount = draft.accountIds.find((id) => id.trim() !== '')!.trim();
    const currencyId =
      draft.currencyId?.trim() ||
      text((await this.one(`accounts/${firstAccount}`)).attributes.currency_id) ||
      null;
    if (!currencyId) throw validation('transaction_currency_id', t('data_piggy_currency_required'));
    const response = await this.rest.post('piggy-banks', createPiggyBankBody(draft, currencyId, today()));
    this.notifyChanged();
    return toPiggyBank(singleResource(response));
  }

  /** Reads the piggy bank first: the account list it sends keeps every linked account's CURRENT saved amount. */
  async updatePiggyBank(id: string, draft: PiggyBankDraft): Promise<PiggyBank> {
    const current = (await this.one(`piggy-banks/${id}`)).attributes;
    const response = await this.rest.put(`piggy-banks/${id}`, updatePiggyBankBody(draft, current));
    this.notifyChanged();
    return toPiggyBank(singleResource(response));
  }

  async deletePiggyBank(id: string): Promise<void> {
    await this.rest.del(`piggy-banks/${id}`);
    this.notifyChanged();
  }

  // ---- Rule groups ----

  async ruleGroups(): Promise<RuleGroup[]> {
    return (await this.rest.allPages('rule-groups'))
      .map(toRuleGroup)
      .sort((x, y) => x.order - y.order || numericId(x.id) - numericId(y.id));
  }

  /** Re-reads the group: the POST answer can carry a temporary order. */
  async createRuleGroup(draft: RuleGroupDraft): Promise<RuleGroup> {
    const body = createRuleGroupBody(draft);
    const created = singleResource(await this.rest.post('rule-groups', body));
    this.notifyChanged();
    return (await readOrNull(async () => toRuleGroup(await this.one(`rule-groups/${created.id}`)))) ?? toRuleGroup(created);
  }

  async updateRuleGroup(id: string, draft: RuleGroupDraft): Promise<RuleGroup> {
    const body = updateRuleGroupBody(draft);
    const response = await this.rest.put(`rule-groups/${id}`, body);
    this.notifyChanged();
    return toRuleGroup(singleResource(response));
  }

  /** Soft-deletes EVERY rule of the group too. */
  async deleteRuleGroup(id: string): Promise<void> {
    await this.rest.del(`rule-groups/${id}`);
    this.notifyChanged();
  }

  // ---- Rules ----

  /** The server lists rules unordered: sorted here by group order, then rule order. */
  async rules(): Promise<Rule[]> {
    const [groups, rules] = await Promise.all([this.ruleGroups(), this.rest.allPages('rules')]);
    return sortRules(rules.map(toRule), new Map(groups.map((g) => [g.id, g.order])));
  }

  async rule(id: string): Promise<Rule> {
    return toRule(await this.one(`rules/${id}`));
  }

  async createRule(draft: RuleDraft): Promise<Rule> {
    const body = ruleBody(draft);
    const response = await this.rest.post('rules', body);
    this.notifyChanged();
    return toRule(singleResource(response));
  }

  /** `triggers` and `actions` in the body REPLACE the stored lists. */
  async updateRule(id: string, draft: RuleDraft): Promise<Rule> {
    const body = ruleBody(draft);
    const response = await this.rest.put(`rules/${id}`, body);
    this.notifyChanged();
    return toRule(singleResource(response));
  }

  /** Partial PUT with only `active`: without `triggers`/`actions` keys the server keeps the stored lists. */
  async setRuleActive(id: string, active: boolean): Promise<Rule> {
    const response = await this.rest.put(`rules/${id}`, { active });
    this.notifyChanged();
    return toRule(singleResource(response));
  }

  async deleteRule(id: string): Promise<void> {
    await this.rest.del(`rules/${id}`);
    this.notifyChanged();
  }

  /**
   * Moves the rule one position up (delta < 0) or down (delta > 0) among the rules of its group. The target is the
   * neighbour's POSITION in the server's own order (stored orders can have gaps, and the server renumbers the group
   * 1..n before it moves the rule); nothing is sent at either end of the group.
   */
  async moveRule(id: string, delta: number): Promise<void> {
    if (delta === 0) return;
    const rule = await this.one(`rules/${id}`);
    const groupId = text(rule.attributes.rule_group_id);
    if (!groupId) throw new FireflyError('server', `Rule ${id} has no group`, 0);
    const siblings = (await this.rest.allPages(`rule-groups/${groupId}/rules`)).sort(serverRuleOrder);
    const index = siblings.findIndex((r) => r.id === rule.id);
    if (index < 0) throw FireflyError.notFound(`Rule ${id} is not in group ${groupId}`);
    const target = index + Math.max(-1, Math.min(1, delta));
    if (target < 0 || target >= siblings.length) return;
    await this.rest.put(`rules/${id}`, { order: target + 1 });
    this.notifyChanged();
  }

  /** Read-only dry run (also of inactive rules): every match on ONE page. Dates from the query string only. */
  async testRule(id: string, start: LocalDate, end: LocalDate): Promise<TransactionGroup[]> {
    const [from, to] = ordered(start, end);
    return toTransactionPage(await this.rest.list(`rules/${id}/test`, { start: from, end: to })).items;
  }

  /**
   * APPLIES the rule's actions on [start]..[end], synchronously, then 204. The dates MUST be query parameters: in the
   * body they are ignored and the actions would run over the whole history. Irreversible.
   */
  async applyRule(id: string, start: LocalDate, end: LocalDate): Promise<void> {
    const [from, to] = ordered(start, end);
    try {
      await this.rest.post(`rules/${id}/trigger`, {}, { start: from, end: to });
    } finally {
      // Even a failed or timed-out run may have changed transactions: let every screen reload.
      this.notifyChanged();
    }
  }

  /** Dry run of the group's ACTIVE rules; a group without one is a validation error on "rules" (the server: 500). */
  async testRuleGroup(id: string, start: LocalDate, end: LocalDate): Promise<TransactionGroup[]> {
    const [from, to] = ordered(start, end);
    try {
      return toTransactionPage(await this.rest.list(`rule-groups/${id}/test`, { start: from, end: to })).items;
    } catch (e) {
      throw groupRunError(e);
    }
  }

  async applyRuleGroup(id: string, start: LocalDate, end: LocalDate): Promise<void> {
    const [from, to] = ordered(start, end);
    try {
      await this.rest.post(`rule-groups/${id}/trigger`, {}, { start: from, end: to });
    } catch (e) {
      throw groupRunError(e);
    } finally {
      this.notifyChanged();
    }
  }

  // ---- Recurrences ----

  async recurrences(): Promise<Recurrence[]> {
    return sortRecurrences((await this.rest.allPages('recurrences')).map(toRecurrence).filter((r): r is Recurrence => r !== null));
  }

  async recurrence(id: string): Promise<Recurrence> {
    return toRecurrence(await this.one(`recurrences/${id}`)) ?? throwServer(`Recurrence ${id} has no first date`);
  }

  /**
   * Without draft.currencyCode the currency of the asset-side account (the source; for deposits the destination) is
   * sent: the server would otherwise use the primary currency whatever the account currency is.
   */
  async createRecurrence(draft: RecurrenceDraft): Promise<Recurrence> {
    createRecurrenceBody(draft); // validates before any request
    let withCurrency = draft;
    if (!draft.currencyCode?.trim()) {
      const assetSide = draft.type === 'DEPOSIT' ? draft.destinationId : draft.sourceId;
      const account = (await this.one(`accounts/${assetSide.trim()}`)).attributes;
      const code = text(account.currency_code);
      withCurrency = { ...draft, currencyCode: code && account.object_has_currency_setting !== false ? code : null };
    }
    const response = await this.rest.post('recurrences', createRecurrenceBody(withCurrency));
    this.notifyChanged();
    return toRecurrence(singleResource(response)) ?? throwServer('Stored recurrence is unreadable');
  }

  /** Reads the recurrence first (stored transaction id; one repetition and one transaction; same type). */
  async updateRecurrence(id: string, draft: RecurrenceDraft): Promise<Recurrence> {
    const current = (await this.one(`recurrences/${id}`)).attributes;
    const response = await this.rest.put(`recurrences/${id}`, updateRecurrenceBody(draft, current));
    this.notifyChanged();
    return toRecurrence(singleResource(response)) ?? throwServer('Updated recurrence is unreadable');
  }

  async setRecurrenceActive(id: string, active: boolean): Promise<Recurrence> {
    const current = (await this.one(`recurrences/${id}`)).attributes;
    const response = await this.rest.put(`recurrences/${id}`, recurrenceActiveBody(active, current));
    this.notifyChanged();
    return toRecurrence(singleResource(response)) ?? throwServer('Updated recurrence is unreadable');
  }

  /** Transactions it already created stay. */
  async deleteRecurrence(id: string): Promise<void> {
    await this.rest.del(`recurrences/${id}`);
    this.notifyChanged();
  }

  /** Its pagination links point to /transactions: page with our own parameters only. */
  async recurrenceTransactions(id: string, page: number): Promise<Page<TransactionGroup>> {
    return toTransactionPage(await this.rest.list(`recurrences/${id}/transactions`, { page: Math.max(1, page), limit: PAGE_SIZE }));
  }

  /**
   * POST recurrences/{id}/trigger?date=YYYY-MM-DD ("create now", Firefly III >= 6.4.0). The date is a plain date in
   * the QUERY (without it the server answers 500; a full timestamp with another offset silently matches nothing); no
   * body. The server creates the occurrence only when [date] is a weekend-adjusted occurrence of a repetition, not
   * before first_date, strictly AFTER latest_date, not after repeat_until, the recurrence is active, its count is not
   * reached and nothing was created for that occurrence yet. Otherwise it answers 200 with `data: []` (an empty list
   * here). The created transaction is dated NOW, not [date].
   *
   * Never retried: two concurrent triggers of one date can both create a transaction. A change is emitted when
   * something was created, and also when the outcome is unknown (network error, 5xx, unreadable answer).
   */
  async triggerRecurrence(id: string, date: LocalDate): Promise<TransactionGroup[]> {
    if (date < TRIGGER_MIN_DATE || date > TRIGGER_MAX_DATE) throw validation('date', t('data_recurrence_trigger_date_range'));
    let maybeCreated = true;
    try {
      const response = listResponse(await this.rest.post(`recurrences/${id}/trigger`, undefined, { date }));
      maybeCreated = response.data.length > 0;
      const groups = toTransactionPage(response).items;
      if (maybeCreated && groups.length === 0) throw new FireflyError('server', 'Created transaction is unreadable', 0);
      return groups;
    } catch (e) {
      // 4xx: rejected before anything was stored (404 unknown recurrence, 422 date, 415 headers).
      if (isFireflyError(e) && e.kind !== 'notFireflyApi' && e.code >= 400 && e.code <= 499) maybeCreated = false;
      throw e;
    } finally {
      if (maybeCreated) this.notifyChanged();
    }
  }
}

/** Firefly III answers a rule group without active rules with 500 "200023: No rules in this rule group." */
function groupRunError(e: unknown): unknown {
  if (isFireflyError(e) && e.code === 500 && e.message.includes('200023')) return validation('rules', t('data_rule_group_no_active_rules'));
  return e;
}

function throwServer(message: string): never {
  throw new FireflyError('server', message, 0);
}

const numericId = (id: string) => (/^\d+$/.test(id.trim()) ? Number(id.trim()) : Number.MAX_SAFE_INTEGER);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
