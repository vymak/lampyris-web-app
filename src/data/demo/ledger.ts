/*
 * In-memory "server" of the demo mode (Android: DemoLedger.kt): the data plus everything Firefly III would compute
 * from it.
 *
 * Balances are never stored: an account's balance is its opening balance plus all its transactions. Derived data
 * (balances per day, budget spending, sorted lists) lives in [index], which is built on first use and dropped by
 * invalidate() after every change, so reads stay cheap and always consistent.
 */
import { Big, ZERO } from '@/lib/decimal';
import { type DateTime, type LocalDate, addDays, dateOf } from '@/lib/dates';
import { FireflyError } from '@/domain/errors';
import { t } from '@/i18n/i18n';
import type {
  Account, AccountListType, AccountSuggestion, AccountType, Budget, BudgetLimit, Category, ChartPeriod, ChartSeries,
  Currency, Money, NamedAmount, Page, PaidDate, PiggyBank, SplitDraft, Subscription, Suggestion, Summary, Tag,
  TransactionDraft, TransactionGroup, TransactionListType, TransactionSplit, TransactionType,
} from '@/domain/models';
import { DemoIndex, type DemoSplitRef } from './demoIndex';
import {
  BUDGET_PERIODS, DEMO_AUTOCOMPLETE_LIMIT, DEMO_PAGE_SIZE, type DemoAccount, type DemoBudget, type DemoBudgetLimit,
  type DemoCategory, DemoCurrencies, type DemoObjectGroup, type DemoPiggyBank, type DemoRecurrence, type DemoRule,
  type DemoRuleGroup, type DemoSubscription, bucketIndexOf, demoBuckets, demoCashAccountName, demoCollator,
  demoNoCategory, displayType, formatDemoMoney, money, periodNext, periodStartOf, subscriptionNextExpectedMatch,
  subscriptionPayDates, sumOf,
} from './models';

export const KIND = {
  ACCOUNT: 'account',
  CATEGORY: 'category',
  BUDGET: 'budget',
  BUDGET_LIMIT: 'budget_limit',
  PIGGY_BANK: 'piggy_bank',
  SUBSCRIPTION: 'subscription',
  TAG: 'tag',
  GROUP: 'transaction_group',
  JOURNAL: 'transaction_journal',
  OBJECT_GROUP: 'object_group',
  RULE_GROUP: 'rule_group',
  RULE: 'rule',
  RECURRENCE: 'recurrence',
  REPETITION: 'recurrence_repetition',
  RECURRENCE_TRANSACTION: 'recurrence_transaction',
} as const;

/** Upper bound of generated budget periods per query (e.g. daily limits over several years). */
const MAX_GENERATED_LIMITS = 5_000;

const eqIgnoreCase = (a: string | null | undefined, b: string | null | undefined) =>
  a != null && b != null && a.toLowerCase() === b.toLowerCase();

/** Validation errors collected per API field key, thrown as one FireflyError.validation. */
export class Errors {
  readonly fields = new Map<string, string[]>();

  add(field: string, message: string): void {
    const list = this.fields.get(field);
    if (list) list.push(message);
    else this.fields.set(field, [message]);
  }

  get isEmpty(): boolean {
    return this.fields.size === 0;
  }

  throwIfAny(): void {
    if (this.fields.size === 0) return;
    const first = [...this.fields.values()][0][0];
    throw FireflyError.validation(first, Object.fromEntries(this.fields));
  }
}

/** A validation error with one field. */
export function validation(field: string, message: string): FireflyError {
  return FireflyError.validation(message, { [field]: [message] });
}

/** Structural equality of two splits (the data class equality of the Android model). */
export function sameSplit(a: TransactionSplit, b: TransactionSplit): boolean {
  if (a === b) return true;
  const bigEq = (x: Big | null, y: Big | null) => (x == null || y == null ? x === y : x.eq(y));
  return (
    a.journalId === b.journalId && a.type === b.type && a.date === b.date && bigEq(a.amount, b.amount) &&
    a.currency.code === b.currency.code && bigEq(a.foreignAmount, b.foreignAmount) &&
    a.foreignCurrency?.code === b.foreignCurrency?.code && a.description === b.description &&
    a.sourceId === b.sourceId && a.sourceName === b.sourceName && a.sourceType === b.sourceType &&
    a.destinationId === b.destinationId && a.destinationName === b.destinationName &&
    a.destinationType === b.destinationType && a.categoryId === b.categoryId && a.categoryName === b.categoryName &&
    a.budgetId === b.budgetId && a.budgetName === b.budgetName && a.subscriptionId === b.subscriptionId &&
    a.subscriptionName === b.subscriptionName && a.tags.length === b.tags.length &&
    a.tags.every((tag, i) => tag === b.tags[i]) && a.notes === b.notes && a.reconciled === b.reconciled &&
    a.hasAttachments === b.hasAttachments && a.order === b.order && (a.externalId ?? null) === (b.externalId ?? null)
  );
}

type Resolved =
  | { kind: 'found'; account: DemoAccount }
  | { kind: 'create'; name: string; type: AccountType }
  | { kind: 'invalid'; field: string; message: string };

interface SideRule {
  allowed: AccountType[];
  autoCreate: AccountType | null;
  required: boolean;
}

interface SplitPlan {
  source: Resolved;
  destination: Resolved;
  amount: Big;
  currency: Currency;
  foreignAmount: Big | null;
  foreignCurrency: Currency | null;
}

function sideRule(type: TransactionType, isSource: boolean): SideRule {
  switch (type) {
    case 'WITHDRAWAL':
      return isSource
        ? { allowed: ['ASSET', 'LIABILITY'], autoCreate: null, required: true }
        : { allowed: ['EXPENSE', 'LIABILITY', 'CASH'], autoCreate: 'EXPENSE', required: false };
    case 'DEPOSIT':
      return isSource
        ? { allowed: ['REVENUE', 'LIABILITY', 'CASH'], autoCreate: 'REVENUE', required: false }
        : { allowed: ['ASSET', 'LIABILITY'], autoCreate: null, required: true };
    case 'TRANSFER':
      return { allowed: ['ASSET'], autoCreate: null, required: true };
    case 'RECONCILIATION':
      return { allowed: ['ASSET', 'RECONCILIATION'], autoCreate: null, required: true };
    default:
      throw new Error(`Unsupported transaction type ${type}`);
  }
}

function resolvedKey(resolved: Resolved): string | null {
  switch (resolved.kind) {
    case 'found':
      return `id:${resolved.account.id}`;
    case 'create':
      return `new:${resolved.type}:${resolved.name.toLowerCase()}`;
    default:
      return null;
  }
}

function typeRank(type: AccountType): number {
  switch (type) {
    case 'ASSET':
      return 0;
    case 'LIABILITY':
      return 1;
    case 'EXPENSE':
      return 2;
    case 'REVENUE':
      return 3;
    case 'CASH':
      return 4;
    default:
      return 5;
  }
}

function addTo(map: Map<string, { currency: Currency; amount: Big }>, currency: Currency, amount: Big): void {
  const entry = map.get(currency.code);
  if (entry) entry.amount = entry.amount.plus(amount);
  else map.set(currency.code, { currency, amount });
}

export class DemoLedger {
  readonly primary: Currency = DemoCurrencies.CZK;

  accounts: DemoAccount[] = [];
  categories: DemoCategory[] = [];
  budgets: DemoBudget[] = [];
  /** Explicit budget limits; auto-budgets add generated ones on the fly (see limitsFor). */
  budgetLimits: DemoBudgetLimit[] = [];
  /** Generated auto-budget limits that were deleted, as autoLimitKey. */
  readonly suppressedAutoLimits = new Set<string>();
  piggyBanks: DemoPiggyBank[] = [];
  subscriptions: DemoSubscription[] = [];
  tags: Tag[] = [];
  groups: TransactionGroup[] = [];
  objectGroups: DemoObjectGroup[] = [];
  ruleGroups: DemoRuleGroup[] = [];
  rules: DemoRule[] = [];
  recurrences: DemoRecurrence[] = [];
  /** Transaction group id -> id of the recurrence that created it. */
  readonly recurrenceOfGroup = new Map<string, string>();
  /** Occurrence date of every group created by triggering a recurrence (the server keeps it in journal meta). */
  readonly triggeredOccurrences = new Map<string, LocalDate>();

  /** First day of the generated history. */
  historyStart: LocalDate = '2000-01-01';

  private readonly sequences = new Map<string, number>();

  /** Sorts names by the rules of the UI language at the time the ledger was created (seeding). */
  readonly collator: Intl.Collator = demoCollator();

  readonly accountOrder = (a: DemoAccount, b: DemoAccount): number =>
    typeRank(a.type) - typeRank(b.type) ||
    (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) ||
    this.collator.compare(a.name, b.name);

  readonly byName = (a: { name: string }, b: { name: string }): number => this.collator.compare(a.name, b.name);

  private cachedIndex: DemoIndex | null = null;

  /** Derived data of the current state; rebuilt lazily after invalidate(). */
  get index(): DemoIndex {
    return this.cachedIndex ?? (this.cachedIndex = new DemoIndex(this));
  }

  /** Drops all derived data. Every change of the ledger calls it. */
  invalidate(): void {
    this.cachedIndex = null;
  }

  /** Next id of a kind of object ("account", "category", ...): "1", "2", ... per kind, like database ids. */
  nextId(kind: string): string {
    const next = (this.sequences.get(kind) ?? 0) + 1;
    this.sequences.set(kind, next);
    return String(next);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Seeding

  addAccount(options: {
    name: string;
    type: AccountType;
    currency?: Currency;
    role?: string | null;
    openingBalance?: Big;
    includeInNetWorth?: boolean;
    liabilityType?: string | null;
    liabilityDirection?: string | null;
    notes?: string | null;
    order?: number | null;
    groupId?: string | null;
  }): DemoAccount {
    const account: DemoAccount = {
      id: this.nextId(KIND.ACCOUNT),
      name: options.name,
      type: options.type,
      role: options.role ?? null,
      currency: options.currency ?? this.primary,
      openingBalance: money(options.openingBalance ?? ZERO),
      openingBalanceDate: null,
      active: true,
      includeInNetWorth: options.includeInNetWorth ?? true,
      accountNumber: null,
      iban: null,
      bic: null,
      liabilityType: options.liabilityType ?? null,
      liabilityDirection: options.liabilityDirection ?? null,
      interest: null,
      interestPeriod: null,
      virtualBalance: null,
      monthlyPaymentDate: null,
      notes: options.notes ?? null,
      order: options.order ?? null,
      groupId: options.groupId ?? null,
    };
    this.accounts.push(account);
    this.invalidate();
    return account;
  }

  /** Replaces the account [id] with [transform] of it (seeding and editing). */
  replaceAccount(id: string, transform: (account: DemoAccount) => DemoAccount): void {
    const position = this.accounts.findIndex((a) => a.id === id);
    if (position < 0) return;
    this.accounts[position] = transform(this.accounts[position]);
    this.invalidate();
  }

  addCategory(name: string, notes: string | null = null, groupId: string | null = null): DemoCategory {
    const category: DemoCategory = { id: this.nextId(KIND.CATEGORY), name, notes, groupId };
    this.categories.push(category);
    this.invalidate();
    return category;
  }

  /** A budget with a monthly auto-budget ("reset") whose limits start in the month of [autoFrom]. */
  addBudget(name: string, monthlyLimit: Big, notes: string | null = null, autoFrom: LocalDate | null = null): DemoBudget {
    const budget: DemoBudget = {
      id: this.nextId(KIND.BUDGET),
      name,
      active: true,
      notes,
      order: Math.max(0, ...this.budgets.map((b) => b.order)) + 1,
      autoType: 'reset',
      autoAmount: money(monthlyLimit),
      autoPeriod: 'monthly',
      autoCurrency: this.primary,
      autoFrom: periodStartOf('monthly', autoFrom ?? this.historyStart),
    };
    this.budgets.push(budget);
    this.invalidate();
    return budget;
  }

  addTag(name: string, description: string | null = null, date: LocalDate | null = null): Tag {
    const tag: Tag = { id: this.nextId(KIND.TAG), name, description, date };
    this.tags.push(tag);
    this.invalidate();
    return tag;
  }

  addPiggyBank(options: {
    name: string;
    targetAmount: Big | null;
    startDate: LocalDate | null;
    targetDate: LocalDate | null;
    savedByAccount: [string, Big][];
    notes?: string | null;
    groupId?: string | null;
    currency?: Currency;
  }): DemoPiggyBank {
    const piggyBank: DemoPiggyBank = {
      id: this.nextId(KIND.PIGGY_BANK),
      name: options.name,
      currency: options.currency ?? this.primary,
      targetAmount: options.targetAmount ? money(options.targetAmount) : null,
      startDate: options.startDate,
      targetDate: options.targetDate,
      savedByAccount: new Map(options.savedByAccount.map(([id, amount]) => [id, money(amount)])),
      notes: options.notes ?? null,
      order: Math.max(0, ...this.piggyBanks.map((p) => p.order)) + 1,
      groupId: options.groupId ?? null,
    };
    this.piggyBanks.push(piggyBank);
    this.invalidate();
    return piggyBank;
  }

  addSubscription(options: {
    name: string;
    amount: Big;
    date: LocalDate;
    repeatFrequency: string;
    notes?: string | null;
    groupId?: string | null;
  }): DemoSubscription {
    const subscription: DemoSubscription = {
      id: this.nextId(KIND.SUBSCRIPTION),
      name: options.name,
      currency: this.primary,
      amountMin: money(options.amount),
      amountMax: money(options.amount),
      date: options.date,
      endDate: null,
      extensionDate: null,
      repeatFrequency: options.repeatFrequency,
      skip: 0,
      notes: options.notes ?? null,
      active: true,
      order: Math.max(0, ...this.subscriptions.map((s) => s.order)) + 1,
      groupId: options.groupId ?? null,
    };
    this.subscriptions.push(subscription);
    this.invalidate();
    return subscription;
  }

  /** Finds the object group with this title (exact, else ignoring case) or creates it at the end. */
  objectGroupNamed(title: string): DemoObjectGroup {
    const cleanTitle = title.trim();
    const exact = this.objectGroups.find((g) => g.title === cleanTitle);
    if (exact) return exact;
    const similar = this.objectGroups.find((g) => eqIgnoreCase(g.title, cleanTitle));
    if (similar) return similar;
    const group: DemoObjectGroup = {
      id: this.nextId(KIND.OBJECT_GROUP),
      title: cleanTitle.slice(0, 255),
      order: Math.max(0, ...this.objectGroups.map((g) => g.order)) + 1,
    };
    this.objectGroups.push(group);
    this.invalidate();
    return group;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Lookups

  findAccount(id: string | null | undefined): DemoAccount | null {
    return id == null ? null : (this.accounts.find((a) => a.id === id) ?? null);
  }

  findBudget(id: string | null | undefined): DemoBudget | null {
    return id == null ? null : (this.budgets.find((b) => b.id === id) ?? null);
  }

  findCategory(id: string | null | undefined): DemoCategory | null {
    return id == null ? null : (this.categories.find((c) => c.id === id) ?? null);
  }

  findSubscription(id: string | null | undefined): DemoSubscription | null {
    return id == null ? null : (this.subscriptions.find((s) => s.id === id) ?? null);
  }

  findPiggyBank(id: string | null | undefined): DemoPiggyBank | null {
    return id == null ? null : (this.piggyBanks.find((p) => p.id === id) ?? null);
  }

  findObjectGroup(id: string | null | undefined): DemoObjectGroup | null {
    return id == null ? null : (this.objectGroups.find((g) => g.id === id) ?? null);
  }

  /** The account of [id]'s reconciliation corrections, created on first use. */
  reconciliationAccount(id: string): DemoAccount {
    const account = this.requireAccount(id);
    const name = t('web_reconcile_demo_account', account.name, account.currency.code);
    return this.accounts.find((a) => a.type === 'RECONCILIATION' && a.name === name) ?? this.addAccount({ name, type: 'RECONCILIATION', currency: account.currency, includeInNetWorth: false });
  }

  requireAccount(id: string): DemoAccount {
    const account = this.findAccount(id);
    if (!account) throw FireflyError.notFound(t('demo_account_not_found', id));
    return account;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Accounts

  accountList(type: AccountListType, today: LocalDate): Account[] {
    return this.index.memo(`accounts|${type}|${today}`, () => {
      const activity = this.index.lastActivity;
      return this.accounts
        .filter((a) => matchesAccountType(a, type))
        .sort(this.accountOrder)
        .map((a) => this.accountToDomain(a, this.balanceOf(a, today), activity.get(a.id) ?? null));
    });
  }

  account(id: string, today: LocalDate): Account {
    const account = this.requireAccount(id);
    return this.accountToDomain(account, this.balanceOf(account, today), this.index.lastActivity.get(account.id) ?? null);
  }

  accountToDomain(account: DemoAccount, balance: Big, lastActivity: DateTime | null): Account {
    const group = this.findObjectGroup(account.groupId);
    return {
      id: account.id,
      name: account.name,
      type: account.type,
      role: account.role,
      currency: account.currency,
      balance,
      balanceInPrimary: DemoCurrencies.convert(balance, account.currency, this.primary),
      active: account.active,
      includeInNetWorth: account.includeInNetWorth,
      accountNumber: account.accountNumber,
      iban: account.iban,
      liabilityType: account.liabilityType,
      liabilityDirection: account.liabilityDirection,
      notes: account.notes,
      lastActivity,
      order: account.order,
      groupTitle: group?.title ?? null,
      groupId: group?.id ?? null,
    };
  }

  /** The part of [split] that moves money on an account in [currency] (the foreign amount for the other side). */
  amountIn(split: TransactionSplit, currency: Currency): Big {
    if (split.currency.code === currency.code) return split.amount;
    if (split.foreignAmount != null && split.foreignCurrency?.code === currency.code) return split.foreignAmount;
    return split.amount;
  }

  /** Balance of [account] at the end of [date] (null = after all transactions). */
  balanceOf(account: DemoAccount, date: LocalDate | null): Big {
    const openingDate = account.openingBalanceDate;
    const opening = date == null || openingDate == null || openingDate <= date ? account.openingBalance : ZERO;
    return money(opening.plus(this.index.accountChangeUpTo(account.id, date)));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Transaction lists

  transaction(id: string): TransactionGroup {
    const group = this.index.groupById.get(id);
    if (!group) throw FireflyError.notFound(t('demo_transaction_not_found', id));
    return group;
  }

  transactions(page: number, type: TransactionListType, start: LocalDate | null, end: LocalDate | null): Page<TransactionGroup> {
    const all = this.index.newestFirst;
    if (type === 'all' && start == null && end == null) return this.paginate(all, page);
    return this.paginate(all.filter((g) => matchesListType(g, type) && inRange(dateOf(g.splits[0].date), start, end)), page);
  }

  accountTransactions(accountId: string, page: number, start: LocalDate | null, end: LocalDate | null): Page<TransactionGroup> {
    this.requireAccount(accountId);
    const touching = this.index.groupsByAccount.get(accountId) ?? [];
    return this.paginate(
      start == null && end == null ? touching : touching.filter((g) => inRange(dateOf(g.splits[0].date), start, end)),
      page,
    );
  }

  budgetTransactions(budgetId: string, page: number, start: LocalDate, end: LocalDate): Page<TransactionGroup> {
    if (!this.findBudget(budgetId)) throw FireflyError.notFound(t('demo_budget_not_found', budgetId));
    return this.paginate(
      this.index.newestFirst.filter(
        (g) => inRange(dateOf(g.splits[0].date), start, end) && g.splits.some((s) => s.budgetId === budgetId),
      ),
      page,
    );
  }

  categoryTransactions(categoryId: string, page: number, start: LocalDate, end: LocalDate): Page<TransactionGroup> {
    if (!this.findCategory(categoryId)) throw FireflyError.notFound(t('demo_category_not_found', categoryId));
    return this.paginate(
      this.index.newestFirst.filter(
        (g) => inRange(dateOf(g.splits[0].date), start, end) && g.splits.some((s) => s.categoryId === categoryId),
      ),
      page,
    );
  }

  /** [DEMO_PAGE_SIZE] per page, pages 1-based. [items] must already be sorted newest first. */
  paginate(items: TransactionGroup[], page: number): Page<TransactionGroup> {
    const current = Math.max(1, Math.floor(page));
    const size = items.length;
    const totalPages = Math.max(1, Math.ceil(size / DEMO_PAGE_SIZE));
    const from = (current - 1) * DEMO_PAGE_SIZE;
    return { items: from >= size ? [] : items.slice(from, from + DEMO_PAGE_SIZE), currentPage: current, totalPages, total: size };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Writes

  createGroup(draft: TransactionDraft): TransactionGroup {
    const plans = this.plan(draft);
    const group = this.materialize(this.nextId(KIND.GROUP), draft, plans, null);
    this.groups.push(group);
    this.invalidate();
    return group;
  }

  /**
   * Seeding fast path: stores a generated sample transaction without validating it (its accounts are given by id and
   * exist, it is valid by construction). The result is exactly what createGroup would store.
   */
  createTrustedGroup(draft: TransactionDraft): TransactionGroup {
    const plans: SplitPlan[] = draft.splits.map((split) => {
      const source = this.findAccount(split.sourceId);
      const destination = this.findAccount(split.destinationId);
      if (!source || !destination) throw new Error(`seed accounts ${split.sourceId} ${split.destinationId}`);
      const own = draft.type === 'DEPOSIT' ? destination : source;
      const foreignAmount = split.foreignAmount != null ? money(split.foreignAmount) : null;
      return {
        source: { kind: 'found', account: source },
        destination: { kind: 'found', account: destination },
        amount: money(split.amount),
        currency: own.currency,
        foreignAmount,
        foreignCurrency: foreignAmount ? (DemoCurrencies.byCode(split.foreignCurrencyCode) ?? destination.currency) : null,
      };
    });
    const group = this.materialize(this.nextId(KIND.GROUP), draft, plans, null);
    this.groups.push(group);
    this.invalidate();
    return group;
  }

  updateGroup(id: string, draft: TransactionDraft): TransactionGroup {
    const position = this.groups.findIndex((g) => g.id === id);
    if (position < 0) throw FireflyError.notFound(t('demo_transaction_not_found', id));
    const plans = this.plan(draft);
    const group = this.materialize(id, draft, plans, this.groups[position]);
    this.groups[position] = group;
    this.invalidate();
    return group;
  }

  deleteGroup(id: string): void {
    const before = this.groups.length;
    this.groups = this.groups.filter((g) => g.id !== id);
    if (this.groups.length === before) throw FireflyError.notFound(t('demo_transaction_not_found', id));
    this.recurrenceOfGroup.delete(id);
    this.invalidate();
  }

  /** Replaces the group with the same id, or removes it when [replacement] has no splits left. */
  replaceGroup(replacement: TransactionGroup): void {
    const position = this.groups.findIndex((g) => g.id === replacement.id);
    if (position < 0) return;
    if (replacement.splits.length === 0) {
      this.groups.splice(position, 1);
      this.recurrenceOfGroup.delete(replacement.id);
    } else {
      this.groups[position] = replacement;
    }
    this.invalidate();
  }

  /**
   * Applies [transform] to every split and stores the groups whose splits changed. [transform] returns the same
   * object for a split it does not change.
   */
  rewriteSplits(transform: (split: TransactionSplit) => TransactionSplit): void {
    let changed = false;
    this.groups = this.groups.map((group) => {
      const splits = group.splits.map(transform);
      if (splits.every((s, i) => s === group.splits[i])) return group;
      changed = true;
      return { ...group, splits };
    });
    if (changed) this.invalidate();
  }

  /** Validates the draft like the server would, without changing anything. Throws FireflyError validation. */
  private plan(draft: TransactionDraft): SplitPlan[] {
    const errors = new Errors();
    const type = draft.type;
    if (type !== 'WITHDRAWAL' && type !== 'DEPOSIT' && type !== 'TRANSFER' && type !== 'RECONCILIATION') {
      errors.add('transactions.0.type', t('demo_transaction_type_unsupported'));
    }
    if (draft.splits.length === 0) errors.add('transactions', t('demo_transaction_no_splits'));
    if (draft.splits.length > 1 && !draft.groupTitle?.trim()) {
      errors.add('group_title', t('demo_transaction_split_title_missing'));
    }
    errors.throwIfAny();

    const plans = draft.splits.map((split, i) => this.planSplit(i, type, split, errors));
    if (plans.length > 1) {
      const firstSource = resolvedKey(plans[0].source);
      const firstDestination = resolvedKey(plans[0].destination);
      plans.forEach((plan, i) => {
        if (i === 0) return;
        const source = resolvedKey(plan.source);
        const destination = resolvedKey(plan.destination);
        const sameSourceNeeded = type === 'WITHDRAWAL' || type === 'TRANSFER';
        const sameDestinationNeeded = type === 'DEPOSIT' || type === 'TRANSFER';
        if (sameSourceNeeded && firstSource != null && source != null && source !== firstSource) {
          errors.add(`transactions.${i}.source_id`, t('demo_transaction_splits_same_source'));
        }
        if (sameDestinationNeeded && firstDestination != null && destination != null && destination !== firstDestination) {
          errors.add(`transactions.${i}.destination_id`, t('demo_transaction_splits_same_destination'));
        }
      });
    }
    errors.throwIfAny();
    return plans;
  }

  private planSplit(index: number, type: TransactionType, split: SplitDraft, errors: Errors): SplitPlan {
    const prefix = `transactions.${index}`;
    const description = split.description.trim();
    if (description === '') errors.add(`${prefix}.description`, t('demo_description_missing'));
    else if (description.length > 1000) errors.add(`${prefix}.description`, t('demo_description_too_long', 1000));

    const amount = money(split.amount);
    if (amount.lte(0)) errors.add(`${prefix}.amount`, t('demo_amount_not_positive'));

    const source = this.resolve(index, true, type, split.sourceId, split.sourceName);
    const destination = this.resolve(index, false, type, split.destinationId, split.destinationName);
    if (source.kind === 'invalid') errors.add(source.field, source.message);
    if (destination.kind === 'invalid') errors.add(destination.field, destination.message);
    const sourceAccount = source.kind === 'found' ? source.account : null;
    const destinationAccount = destination.kind === 'found' ? destination.account : null;
    if (sourceAccount != null && sourceAccount.id === destinationAccount?.id) {
      errors.add(`${prefix}.destination_id`, t('demo_accounts_must_differ'));
    }

    // The transaction currency is the currency of "our" account; the other side may use a foreign amount.
    const ownAccount = type === 'DEPOSIT' ? destinationAccount : sourceAccount;
    const currency = ownAccount?.currency ?? this.primary;

    let foreignAmount: Big | null = null;
    let foreignCurrency: Currency | null = null;
    const requestedForeign = split.foreignAmount ?? null;
    if (requestedForeign != null) {
      const requestedAmount = money(requestedForeign);
      const requestedCurrency =
        DemoCurrencies.byCode(split.foreignCurrencyCode) ?? (type === 'TRANSFER' ? (destinationAccount?.currency ?? null) : null);
      if (requestedAmount.lte(0)) {
        errors.add(`${prefix}.foreign_amount`, t('demo_foreign_amount_not_positive'));
      } else if (requestedCurrency == null) {
        errors.add(`${prefix}.foreign_currency_code`, t('demo_foreign_currency_missing'));
      } else if (requestedCurrency.code === currency.code) {
        errors.add(`${prefix}.foreign_currency_code`, t('demo_foreign_currency_same'));
      } else {
        foreignAmount = requestedAmount;
        foreignCurrency = requestedCurrency;
      }
    }
    if (type === 'TRANSFER' && sourceAccount && destinationAccount && sourceAccount.currency.code !== destinationAccount.currency.code) {
      if (requestedForeign == null) {
        errors.add(`${prefix}.foreign_amount`, t('demo_transfer_foreign_amount_missing'));
      } else if (foreignCurrency != null && foreignCurrency.code !== destinationAccount.currency.code) {
        errors.add(`${prefix}.foreign_currency_code`, t('demo_transfer_foreign_currency_wrong', destinationAccount.currency.code));
      }
    }

    if (type === 'WITHDRAWAL') {
      const budgetId = split.budgetId?.trim();
      if (budgetId && !this.findBudget(budgetId)) errors.add(`${prefix}.budget_id`, t('demo_budget_unknown'));
      const subscriptionId = split.subscriptionId?.trim();
      if (subscriptionId && !this.findSubscription(subscriptionId)) {
        errors.add(`${prefix}.bill_id`, t('demo_subscription_unknown'));
      }
    }
    return { source, destination, amount, currency, foreignAmount, foreignCurrency };
  }

  private resolve(index: number, isSource: boolean, type: TransactionType, id?: string | null, name?: string | null): Resolved {
    const field = `transactions.${index}.${isSource ? 'source' : 'destination'}`;
    const rule = sideRule(type, isSource);
    const cleanId = id?.trim();
    const cleanName = name?.trim();
    if (cleanId) {
      const account = this.findAccount(cleanId);
      if (!account) return { kind: 'invalid', field: `${field}_id`, message: t('demo_account_id_not_found', cleanId) };
      if (rule.allowed.includes(account.type)) return { kind: 'found', account };
      const message = isSource ? t('demo_account_not_source', account.name) : t('demo_account_not_destination', account.name);
      return { kind: 'invalid', field: `${field}_id`, message };
    }
    if (cleanName) {
      for (const allowedType of rule.allowed) {
        const match = this.accounts.find((a) => a.type === allowedType && eqIgnoreCase(a.name, cleanName));
        if (match) return { kind: 'found', account: match };
      }
      if (rule.autoCreate == null) {
        return { kind: 'invalid', field: `${field}_name`, message: t('demo_account_name_not_found', cleanName) };
      }
      return { kind: 'create', name: cleanName, type: rule.autoCreate };
    }
    if (rule.required) {
      return { kind: 'invalid', field: `${field}_id`, message: t(isSource ? 'demo_source_missing' : 'demo_destination_missing') };
    }
    return { kind: 'create', name: demoCashAccountName(), type: 'CASH' };
  }

  /** Builds the group from a validated draft, creating missing accounts, categories and tags. */
  private materialize(groupId: string, draft: TransactionDraft, plans: SplitPlan[], existing: TransactionGroup | null): TransactionGroup {
    const previousSplits = new Map((existing?.splits ?? []).map((s) => [s.journalId, s]));
    const reused = new Set<string>();
    const isWithdrawal = draft.type === 'WITHDRAWAL';
    const splits = draft.splits.map((split, index): TransactionSplit => {
      const plan = plans[index];
      const source = this.accountFor(plan.source, plan.currency);
      const destination = this.accountFor(plan.destination, plan.currency);
      let previous = split.journalId ? previousSplits.get(split.journalId) : undefined;
      if (previous) {
        if (reused.has(previous.journalId)) previous = undefined;
        else reused.add(previous.journalId);
      }
      const categoryName = split.categoryName?.trim();
      const category = categoryName ? this.categoryNamed(categoryName) : null;
      const budgetId = split.budgetId?.trim();
      const budget = isWithdrawal && budgetId ? this.findBudget(budgetId) : null;
      const subscriptionId = split.subscriptionId?.trim();
      const subscription = isWithdrawal && subscriptionId ? this.findSubscription(subscriptionId) : null;
      const seen = new Set<string>();
      const tagNames: string[] = [];
      for (const raw of split.tags ?? []) {
        const name = raw.trim();
        if (!name || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        tagNames.push(this.tagNamed(name).name);
      }
      return {
        journalId: previous?.journalId ?? this.nextId(KIND.JOURNAL),
        type: draft.type,
        date: split.date,
        amount: plan.amount,
        currency: plan.currency,
        foreignAmount: plan.foreignAmount,
        foreignCurrency: plan.foreignCurrency,
        description: split.description.trim(),
        sourceId: source.id,
        sourceName: source.name,
        sourceType: displayType(source),
        destinationId: destination.id,
        destinationName: destination.name,
        destinationType: displayType(destination),
        categoryId: category?.id ?? null,
        categoryName: category?.name ?? null,
        budgetId: budget?.id ?? null,
        budgetName: budget?.name ?? null,
        subscriptionId: subscription?.id ?? null,
        subscriptionName: subscription?.name ?? null,
        tags: tagNames,
        notes: split.notes?.trim() || null,
        reconciled: previous?.reconciled ?? split.reconciled ?? false,
        hasAttachments: previous?.hasAttachments ?? false,
        order: index,
        // Like the API: a draft without it keeps the stored one (the editor does not know it).
        externalId: split.externalId === undefined ? (previous?.externalId ?? null) : split.externalId?.trim() || null,
      };
    });
    return { id: groupId, title: draft.groupTitle?.trim() || null, splits };
  }

  private accountFor(resolved: Resolved, currency: Currency): DemoAccount {
    switch (resolved.kind) {
      case 'found':
        return resolved.account;
      case 'create':
        return (
          this.accounts.find((a) => a.type === resolved.type && eqIgnoreCase(a.name, resolved.name)) ??
          this.addAccount({ name: resolved.name, type: resolved.type, currency })
        );
      default:
        throw new Error(resolved.message);
    }
  }

  categoryNamed(name: string): DemoCategory {
    return this.categories.find((c) => eqIgnoreCase(c.name, name)) ?? this.addCategory(name);
  }

  tagNamed(name: string): Tag {
    return this.tags.find((tag) => eqIgnoreCase(tag.name, name)) ?? this.addTag(name);
  }

  /** The account of [type] with this name (ignoring case), created in [currency] when missing. */
  accountNamed(name: string, type: AccountType, currency: Currency = this.primary): DemoAccount {
    return (
      this.accounts.find((a) => a.type === type && eqIgnoreCase(a.name, name)) ??
      this.addAccount({ name, type, currency: type === 'ASSET' ? currency : this.primary })
    );
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Dashboard

  /** Firefly III signs: spent negative, earned positive, bills paid positive, bills unpaid negative. */
  summary(start: LocalDate, end: LocalDate): Summary {
    return this.index.memo(`summary|${start}|${end}`, () => this.computeSummary(start, end));
  }

  private computeSummary(start: LocalDate, end: LocalDate): Summary {
    type Totals = Map<string, { currency: Currency; amount: Big }>;
    const spent: Totals = new Map();
    const earned: Totals = new Map();
    const billsPaid: Totals = new Map();
    const billsUnpaid: Totals = new Map();
    const budgetedSpent: Totals = new Map();
    const budgeted: Totals = new Map();
    const netWorth: Totals = new Map();
    const paidCount = new Map<string, number>();

    for (const { split } of this.index.splitsIn(start, end)) {
      if (split.type === 'WITHDRAWAL') {
        addTo(spent, split.currency, split.amount.neg());
        if (split.subscriptionId != null) {
          addTo(billsPaid, split.currency, split.amount);
          paidCount.set(split.subscriptionId, (paidCount.get(split.subscriptionId) ?? 0) + 1);
        }
        if (split.budgetId != null) addTo(budgetedSpent, split.currency, split.amount);
      } else if (split.type === 'DEPOSIT') {
        addTo(earned, split.currency, split.amount);
      }
    }
    const balance: Totals = new Map();
    for (const { currency, amount } of earned.values()) addTo(balance, currency, amount);
    for (const { currency, amount } of spent.values()) addTo(balance, currency, amount);

    for (const subscription of this.subscriptions) {
      if (!subscription.active) continue;
      const missing = subscriptionPayDates(subscription, start, end).length - (paidCount.get(subscription.id) ?? 0);
      if (missing > 0) {
        const average = subscription.amountMin.plus(subscription.amountMax).div(2);
        addTo(billsUnpaid, subscription.currency, average.times(missing).neg());
      }
    }
    for (const budget of this.budgets) {
      for (const limit of this.limitsFor(budget, start, end)) addTo(budgeted, limit.currency, limit.amount);
    }
    const leftToSpend: Totals = new Map();
    for (const { currency, amount } of budgeted.values()) addTo(leftToSpend, currency, amount);
    for (const { currency, amount } of budgetedSpent.values()) addTo(leftToSpend, currency, amount.neg());

    for (const account of this.accounts) {
      const counts = account.type === 'ASSET' || account.type === 'LIABILITY';
      if (counts && account.active && account.includeInNetWorth) addTo(netWorth, account.currency, this.balanceOf(account, end));
    }

    // The primary currency always, other currencies when their amount is not zero.
    const moneyList = (values: Totals): Money[] => {
      const result: Money[] = [{ amount: money(values.get(this.primary.code)?.amount ?? ZERO), currency: this.primary }];
      for (const { currency, amount } of values.values()) {
        if (currency.code !== this.primary.code && !amount.eq(0)) result.push({ amount: money(amount), currency });
      }
      return result;
    };
    return {
      balance: moneyList(balance),
      spent: moneyList(spent),
      earned: moneyList(earned),
      billsPaid: moneyList(billsPaid),
      billsUnpaid: moneyList(billsUnpaid),
      leftToSpend: moneyList(leftToSpend),
      netWorth: moneyList(netWorth),
    };
  }

  /**
   * One series per account (id = account id), the balance at the end of each bucket, dated by the bucket start.
   * [accountIds] null = all active asset accounts; otherwise exactly those accounts, in that order.
   */
  balanceHistory(start: LocalDate, end: LocalDate, period: ChartPeriod, accountIds: string[] | null): ChartSeries[] {
    return this.index.memo(`balanceHistory|${start}|${end}|${period}|${accountIds?.join(',') ?? '*'}`, () => {
      const buckets = demoBuckets(start, end, period);
      const selected =
        accountIds == null
          ? this.accounts.filter((a) => a.type === 'ASSET' && a.active).sort(this.accountOrder)
          : [...new Set(accountIds)].map((id) => this.findAccount(id)).filter((a): a is DemoAccount => a != null);
      return selected.map((account) => ({
        label: account.name,
        currency: account.currency,
        points: buckets.map((bucket) => ({ date: bucket.start, value: this.balanceOf(account, bucket.end) })),
        id: account.id,
      }));
    });
  }

  /** Withdrawals and deposits converted to the primary currency; transfers are left out. */
  incomeExpenseHistory(start: LocalDate, end: LocalDate, period: ChartPeriod): ChartSeries[] {
    return this.index.memo(`incomeExpense|${start}|${end}|${period}`, () => {
      const buckets = demoBuckets(start, end, period);
      const earned = buckets.map(() => ZERO);
      const spent = buckets.map(() => ZERO);
      for (const ref of this.index.splitsIn(start, end)) {
        const split = ref.split;
        if (split.type !== 'WITHDRAWAL' && split.type !== 'DEPOSIT') continue;
        const position = bucketIndexOf(buckets, ref.day);
        if (position < 0) continue;
        if (split.type === 'WITHDRAWAL') spent[position] = spent[position].plus(this.inPrimary(split));
        else earned[position] = earned[position].plus(this.inPrimary(split));
      }
      return [
        { label: 'earned', currency: this.primary, points: buckets.map((b, i) => ({ date: b.start, value: money(earned[i]) })), id: null },
        { label: 'spent', currency: this.primary, points: buckets.map((b, i) => ({ date: b.start, value: money(spent[i]) })), id: null },
      ];
    });
  }

  /** Amount of [split] in the primary currency (its foreign amount if that is in the primary currency). */
  inPrimary(split: TransactionSplit): Big {
    if (split.currency.code === this.primary.code) return split.amount;
    if (split.foreignAmount != null && split.foreignCurrency?.code === this.primary.code) return split.foreignAmount;
    return DemoCurrencies.convert(split.amount, split.currency, this.primary);
  }

  /** Withdrawals per category in the primary currency, largest first; uncategorised as "Bez kategorie". */
  expensesByCategory(start: LocalDate, end: LocalDate): NamedAmount[] {
    return this.index.memo(`byCategory|${start}|${end}`, () => {
      const totals = new Map<string | null, { name: string; amount: Big }>();
      for (const { split } of this.index.splitsIn(start, end)) {
        if (split.type !== 'WITHDRAWAL') continue;
        const key = split.categoryId;
        const entry = totals.get(key);
        const name = split.categoryName ?? demoNoCategory();
        if (entry) {
          entry.amount = entry.amount.plus(this.inPrimary(split));
          entry.name = name;
        } else {
          totals.set(key, { name, amount: this.inPrimary(split) });
        }
      }
      return this.namedAmounts(totals);
    });
  }

  /** Withdrawals per budget in the primary currency, largest first; spending without a budget is left out. */
  expensesByBudget(start: LocalDate, end: LocalDate): NamedAmount[] {
    return this.index.memo(`byBudget|${start}|${end}`, () => {
      const totals = new Map<string | null, { name: string; amount: Big }>();
      for (const { split } of this.index.splitsIn(start, end)) {
        if (split.type !== 'WITHDRAWAL' || split.budgetId == null) continue;
        const key = split.budgetId;
        const entry = totals.get(key);
        const name = split.budgetName ?? key;
        if (entry) {
          entry.amount = entry.amount.plus(this.inPrimary(split));
          entry.name = name;
        } else {
          totals.set(key, { name, amount: this.inPrimary(split) });
        }
      }
      return this.namedAmounts(totals);
    });
  }

  private namedAmounts(totals: Map<string | null, { name: string; amount: Big }>): NamedAmount[] {
    return [...totals.entries()]
      .filter(([, e]) => e.amount.gt(0))
      .map(([id, e]) => ({ id, name: e.name, amount: money(e.amount), currency: this.primary }))
      .sort((a, b) => b.amount.cmp(a.amount));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Budgets

  budgetList(start: LocalDate, end: LocalDate): Budget[] {
    return this.index.memo(`budgets|${start}|${end}`, () =>
      [...this.budgets].sort((a, b) => a.order - b.order).map((b) => this.budgetToDomain(b, start, end)),
    );
  }

  budgetToDomain(budget: DemoBudget, start: LocalDate, end: LocalDate): Budget {
    const spent: Money[] = [...this.index.budgetSpentByCurrency(budget.id, start, end).entries()]
      .map(([code, amount]) => ({ amount: money(amount), currency: DemoCurrencies.byCode(code) ?? this.primary }))
      .sort((a, b) => {
        const pa = a.currency.code !== this.primary.code ? 1 : 0;
        const pb = b.currency.code !== this.primary.code ? 1 : 0;
        return pa - pb || (a.currency.code < b.currency.code ? -1 : a.currency.code > b.currency.code ? 1 : 0);
      });
    const auto = budget.autoType !== 'none';
    return {
      id: budget.id,
      name: budget.name,
      active: budget.active,
      spent,
      limits: this.limitsFor(budget, start, end),
      autoBudgetType: auto ? budget.autoType : null,
      autoBudgetAmount: auto ? budget.autoAmount : null,
      autoBudgetPeriod: auto ? budget.autoPeriod : null,
      notes: budget.notes,
      order: budget.order,
    };
  }

  /**
   * Limits of [budget] overlapping [start]..[end], each with its own spent amount: the explicit ones plus, for an
   * active auto-budget, one generated limit per period from autoFrom on (except where an explicit limit has the same
   * dates or the generated one was deleted). Sorted by start date.
   */
  limitsFor(budget: DemoBudget, start: LocalDate, end: LocalDate): BudgetLimit[] {
    if (end < start) return [];
    const explicit = this.budgetLimits.filter((l) => l.budgetId === budget.id);
    const result = explicit.filter((l) => l.end >= start && l.start <= end);
    result.push(...this.generatedLimits(budget, start, end, explicit));
    return result
      .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.currency.code < b.currency.code ? -1 : a.currency.code > b.currency.code ? 1 : 0))
      .map((l) => this.limitToDomain(l));
  }

  limitToDomain(limit: DemoBudgetLimit): BudgetLimit {
    const period = BUDGET_PERIODS.find(
      (p) => periodStartOf(p, limit.start) === limit.start && addDays(periodNext(p, limit.start), -1) === limit.end,
    );
    return {
      id: limit.id,
      budgetId: limit.budgetId,
      start: limit.start,
      end: limit.end,
      amount: limit.amount,
      currency: limit.currency,
      spent: money(this.index.budgetSpent(limit.budgetId, limit.currency, limit.start, limit.end)),
      period: period ?? null,
    };
  }

  /** Key of a generated auto-budget limit in suppressedAutoLimits. */
  autoLimitKey(budgetId: string, start: LocalDate, end: LocalDate): string {
    return `${budgetId}|${start}|${end}`;
  }

  /** Id of a generated limit: budget id followed by the start date (yyyyMMdd); explicit limits use short ids. */
  generatedLimitId(budgetId: string, start: LocalDate): string {
    return budgetId + start.replaceAll('-', '');
  }

  /** Generated (not stored) auto-budget limits of the periods overlapping [start]..[end]. */
  generatedLimits(
    budget: DemoBudget,
    start: LocalDate,
    end: LocalDate,
    explicit: DemoBudgetLimit[] = this.budgetLimits.filter((l) => l.budgetId === budget.id),
  ): DemoBudgetLimit[] {
    const from = budget.autoFrom;
    if (from == null || budget.autoType === 'none' || !budget.active || budget.autoAmount == null) return [];
    if (end < from) return [];
    const period = budget.autoPeriod;
    const taken = new Set(explicit.map((l) => `${l.start}|${l.end}`));
    const result: DemoBudgetLimit[] = [];
    let periodStart = periodStartOf(period, start < from ? from : start);
    if (periodStart < from) periodStart = periodNext(period, periodStart);
    let guard = 0;
    while (periodStart <= end && guard++ < MAX_GENERATED_LIMITS) {
      const periodEnd = addDays(periodNext(period, periodStart), -1);
      if (!taken.has(`${periodStart}|${periodEnd}`) && !this.suppressedAutoLimits.has(this.autoLimitKey(budget.id, periodStart, periodEnd))) {
        result.push({
          id: this.generatedLimitId(budget.id, periodStart),
          budgetId: budget.id,
          start: periodStart,
          end: periodEnd,
          amount: this.autoLimitAmount(budget, periodStart, explicit),
          currency: budget.autoCurrency,
        });
      }
      periodStart = periodNext(period, periodStart);
    }
    return result;
  }

  /**
   * Amount the auto-budget gives the period starting at [periodStart]: "reset" = the amount; "rollover" adds what was
   * left of the previous period; "adjusted" = previous limit + amount - previous spending (at least 1).
   */
  private autoLimitAmount(budget: DemoBudget, periodStart: LocalDate, explicit: DemoBudgetLimit[]): Big {
    const amount = budget.autoAmount;
    if (amount == null) return ZERO;
    const from = budget.autoFrom;
    if (from == null) return amount;
    if (budget.autoType === 'reset' || budget.autoType === 'none') return amount;
    const period = budget.autoPeriod;
    let current = from;
    let limit: Big = amount;
    let guard = 0;
    while (current < periodStart && guard++ < MAX_GENERATED_LIMITS) {
      const currentEnd = addDays(periodNext(period, current), -1);
      const stored = explicit.find(
        (l) => l.start === current && l.end === currentEnd && l.currency.code === budget.autoCurrency.code,
      )?.amount;
      const actual = stored ?? (this.suppressedAutoLimits.has(this.autoLimitKey(budget.id, current, currentEnd)) ? null : limit);
      const spent = this.index.budgetSpent(budget.id, budget.autoCurrency, current, currentEnd);
      if (actual == null) {
        limit = amount;
      } else if (budget.autoType === 'rollover') {
        const left = actual.minus(spent);
        limit = left.gt(0) ? amount.plus(left) : amount;
      } else {
        const adjusted = actual.plus(amount).minus(spent);
        limit = adjusted.gt(0) ? adjusted : new Big(1);
      }
      current = periodNext(period, current);
    }
    return money(limit);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Categories, piggy banks, subscriptions, tags

  categoryList(start: LocalDate, end: LocalDate): Category[] {
    return this.index.memo(`categories|${start}|${end}`, () => {
      type Totals = Map<string, { currency: Currency; amount: Big }>;
      const spentById = new Map<string, Totals>();
      const earnedById = new Map<string, Totals>();
      for (const { split } of this.index.splitsIn(start, end)) {
        if (split.categoryId == null) continue;
        const target = split.type === 'WITHDRAWAL' ? spentById : split.type === 'DEPOSIT' ? earnedById : null;
        if (!target) continue;
        let totals = target.get(split.categoryId);
        if (!totals) target.set(split.categoryId, (totals = new Map()));
        addTo(totals, split.currency, split.amount);
      }
      const nonZero = (totals?: Totals): Money[] =>
        [...(totals?.values() ?? [])].filter((e) => !e.amount.eq(0)).map((e) => ({ amount: money(e.amount), currency: e.currency }));
      return [...this.categories]
        .sort(this.byName)
        .map((c) => this.categoryToDomain(c, nonZero(spentById.get(c.id)), nonZero(earnedById.get(c.id))));
    });
  }

  categoryToDomain(category: DemoCategory, spent: Money[], earned: Money[]): Category {
    const group = this.findObjectGroup(category.groupId);
    return {
      id: category.id,
      name: category.name,
      spent,
      earned,
      notes: category.notes,
      groupId: group?.id ?? null,
      groupTitle: group?.title ?? null,
    };
  }

  piggyBankList(): PiggyBank[] {
    return [...this.piggyBanks].sort((a, b) => a.order - b.order).map((p) => this.piggyBankToDomain(p));
  }

  piggyBankToDomain(piggyBank: DemoPiggyBank): PiggyBank {
    const current = money(sumOf(piggyBank.savedByAccount.values()));
    const target = piggyBank.targetAmount;
    let percentage: number | null = null;
    if (target != null && target.gt(0)) {
      const raw = (Number(current.toString()) / Number(target.toString())) * 100;
      percentage = Math.round(Math.min(100, Math.max(0, raw)) * 100) / 100;
    }
    const group = this.findObjectGroup(piggyBank.groupId);
    return {
      id: piggyBank.id,
      name: piggyBank.name,
      currency: piggyBank.currency,
      targetAmount: target,
      currentAmount: current,
      leftToSave: target != null ? money(target.minus(current).gt(0) ? target.minus(current) : ZERO) : null,
      percentage,
      startDate: piggyBank.startDate,
      targetDate: piggyBank.targetDate,
      accounts: [...piggyBank.savedByAccount.entries()].map(([accountId, amount]) => ({
        accountId,
        accountName: this.findAccount(accountId)?.name ?? '',
        currentAmount: amount,
      })),
      groupTitle: group?.title ?? null,
      notes: piggyBank.notes,
      active: true,
      order: piggyBank.order,
      groupId: group?.id ?? null,
    };
  }

  /** Money of [account] not saved in any piggy bank, at the end of [today]. */
  freeAmount(account: DemoAccount, today: LocalDate, exceptPiggyBankId: string | null = null): Big {
    const reserved = sumOf(
      this.piggyBanks.filter((p) => p.id !== exceptPiggyBankId).map((p) => p.savedByAccount.get(account.id) ?? ZERO),
    );
    return this.balanceOf(account, today).minus(reserved);
  }

  changePiggyBankAmount(piggyBankId: string, accountId: string, delta: Big, today: LocalDate): PiggyBank {
    const position = this.piggyBanks.findIndex((p) => p.id === piggyBankId);
    if (position < 0) throw FireflyError.notFound(t('demo_piggy_bank_not_found', piggyBankId));
    const piggyBank = this.piggyBanks[position];
    const account = this.requireAccount(accountId);
    const currency = piggyBank.currency;
    const saved = piggyBank.savedByAccount.get(account.id);
    if (saved === undefined) throw validation('accounts', t('demo_piggy_not_linked', piggyBank.name, account.name));
    const change = money(delta);
    const newSaved = saved.plus(change);
    const newTotal = sumOf(piggyBank.savedByAccount.values()).plus(change);
    if (newSaved.lt(0)) throw validation('amount', t('demo_piggy_remove_too_much', formatDemoMoney(saved, currency)));
    const target = piggyBank.targetAmount;
    if (target != null && target.gt(0) && newTotal.gt(target)) {
      const left = target.minus(newTotal.minus(change));
      throw validation('amount', t('demo_piggy_over_target', formatDemoMoney(left.gt(0) ? left : ZERO, currency)));
    }
    if (change.gt(0)) {
      const free = this.freeAmount(account, today);
      if (change.gt(free)) {
        throw validation(
          'amount',
          t('demo_piggy_not_enough_free', account.name, formatDemoMoney(free.gt(0) ? free : ZERO, account.currency)),
        );
      }
    }
    const savedByAccount = new Map(piggyBank.savedByAccount);
    savedByAccount.set(account.id, money(newSaved));
    const updated = { ...piggyBank, savedByAccount };
    this.piggyBanks[position] = updated;
    this.invalidate();
    return this.piggyBankToDomain(updated);
  }

  subscriptionList(start: LocalDate, end: LocalDate, today: LocalDate): Subscription[] {
    return this.index.memo(`subscriptions|${start}|${end}|${today}`, () =>
      [...this.subscriptions].sort(this.byName).map((s) => this.subscriptionToDomain(s, start, end, today)),
    );
  }

  subscriptionToDomain(subscription: DemoSubscription, start: LocalDate, end: LocalDate, today: LocalDate): Subscription {
    const matched: DemoSplitRef[] = this.index.subscriptionMatches.get(subscription.id) ?? [];
    const paidDates: PaidDate[] = matched
      .filter((ref) => inRange(ref.day, start, end))
      .sort((a, b) => a.millis - b.millis)
      .map((ref) => ({ transactionGroupId: ref.group.id, transactionJournalId: ref.split.journalId, date: ref.day }));
    const group = this.findObjectGroup(subscription.groupId);
    return {
      id: subscription.id,
      name: subscription.name,
      currency: subscription.currency,
      amountMin: subscription.amountMin,
      amountMax: subscription.amountMax,
      date: subscription.date,
      endDate: subscription.endDate,
      repeatFrequency: subscription.repeatFrequency,
      skip: subscription.skip,
      active: subscription.active,
      payDates: subscriptionPayDates(subscription, start, end),
      paidDates,
      nextExpectedMatch: subscriptionNextExpectedMatch(subscription, today, matched.map((ref) => ref.day)),
      notes: subscription.notes,
      groupTitle: group?.title ?? null,
      groupId: group?.id ?? null,
    };
  }

  tagList(): Tag[] {
    return [...this.tags].sort(this.byName);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Autocomplete

  autocompleteAccounts(query: string, types: string[], today: LocalDate): AccountSuggestion[] {
    const needle = query.trim().toLowerCase();
    const wanted = new Set(types.map((x) => x.trim().toLowerCase()).filter(Boolean));
    return this.accounts
      .filter((a) => a.active)
      .filter((a) => wanted.size === 0 || wanted.has(displayType(a).toLowerCase()))
      .filter((a) => needle === '' || a.name.toLowerCase().includes(needle))
      .sort(this.accountOrder)
      .slice(0, DEMO_AUTOCOMPLETE_LIMIT)
      .map((account) => {
        const withBalance = account.type === 'ASSET' || account.type === 'LIABILITY';
        return {
          id: account.id,
          name: account.name,
          nameWithBalance: withBalance
            ? `${account.name} (${formatDemoMoney(this.balanceOf(account, today), account.currency)})`
            : account.name,
          type: displayType(account),
          currency: account.currency,
        };
      });
  }

  /** A blank query returns all categories, a search the first suggestions. */
  autocompleteCategories(query: string): Suggestion[] {
    const needle = query.trim().toLowerCase();
    return [...this.categories]
      .sort(this.byName)
      .filter((c) => c.name.toLowerCase().includes(needle))
      .slice(0, needle === '' ? undefined : DEMO_AUTOCOMPLETE_LIMIT)
      .map((c) => ({ id: c.id, name: c.name }));
  }

  /** Active budgets (as the server's autocomplete); a blank query returns all of them. */
  autocompleteBudgets(query: string): Suggestion[] {
    const needle = query.trim().toLowerCase();
    return [...this.budgets]
      .filter((b) => b.active)
      .sort((a, b) => a.order - b.order)
      .filter((b) => b.name.toLowerCase().includes(needle))
      .slice(0, needle === '' ? undefined : DEMO_AUTOCOMPLETE_LIMIT)
      .map((b) => ({ id: b.id, name: b.name }));
  }

  autocompleteTags(query: string): Suggestion[] {
    const needle = query.trim().toLowerCase();
    return this.tagList()
      .filter((tag) => tag.name.toLowerCase().includes(needle))
      .slice(0, DEMO_AUTOCOMPLETE_LIMIT)
      .map((tag) => ({ id: tag.id, name: tag.name }));
  }

  /** Distinct descriptions of earlier transactions, newest first; the id is the transaction group id. */
  autocompleteDescriptions(query: string): Suggestion[] {
    const needle = query.trim().toLowerCase();
    const seen = new Set<string>();
    const result: Suggestion[] = [];
    for (const group of this.index.newestFirst) {
      for (const split of group.splits) {
        const lower = split.description.toLowerCase();
        if (needle !== '' && !lower.includes(needle)) continue;
        if (seen.has(lower)) continue;
        seen.add(lower);
        result.push({ id: group.id, name: split.description });
        if (result.length >= DEMO_AUTOCOMPLETE_LIMIT) return result;
      }
    }
    return result;
  }

  /** Journal (split) ids of every demo transaction. */
  journalIds(): Set<string> {
    const ids = new Set<string>();
    for (const group of this.groups) for (const split of group.splits) ids.add(split.journalId);
    return ids;
  }
}

function matchesAccountType(account: DemoAccount, type: AccountListType): boolean {
  switch (type) {
    case 'asset':
      return account.type === 'ASSET';
    case 'expense':
      return account.type === 'EXPENSE';
    case 'revenue':
      return account.type === 'REVENUE';
    case 'liabilities':
      return account.type === 'LIABILITY';
    default:
      return account.type !== 'RECONCILIATION';
  }
}

function matchesListType(group: TransactionGroup, type: TransactionListType): boolean {
  switch (type) {
    case 'withdrawal':
      return group.splits[0].type === 'WITHDRAWAL';
    case 'deposit':
      return group.splits[0].type === 'DEPOSIT';
    case 'transfer':
      return group.splits[0].type === 'TRANSFER';
    default:
      return true;
  }
}

export function inRange(date: LocalDate, start: LocalDate | null, end: LocalDate | null): boolean {
  return (start == null || date >= start) && (end == null || date <= end);
}

