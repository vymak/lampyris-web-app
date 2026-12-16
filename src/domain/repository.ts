/*
 * Everything the UI needs from a Firefly III server, ported from the Android app's FireflyRepository,
 * ManagementRepository, ExtrasRepository and AttachmentRepository (core/domain). Implemented by data/remote (REST
 * API v1 through the web server's proxy) and data/demo (offline sample data in memory).
 *
 * All functions throw FireflyError on failure. Date ranges are inclusive. Every successful write calls
 * changes.emit(), so visible screens reload (useLoad in ui/common reloads on it).
 */
import type { Big } from '@/lib/decimal';
import type { LocalDate } from '@/lib/dates';
import type { BulkChange, BulkOptions, BulkResult } from './bulk';
import type {
  Account, AccountDraft, AccountListType, AccountSuggestion, Attachment, Budget, BudgetDraft, BudgetLimit, Category,
  CategoryDraft, ChartPeriod, ChartSeries, Currency, LinkType, NamedAmount, ObjectGroup, ObjectGroupMembers, Page,
  PiggyBank, PiggyBankDraft, Recurrence, RecurrenceDraft, Rule, RuleDraft, RuleGroup, RuleGroupDraft, ServerInfo,
  Subscription, SubscriptionDraft, Suggestion, Summary, Tag, TagDraft, TransactionDraft, TransactionGroup,
  TransactionLink, TransactionListType,
} from './models';

/** A tiny event source: emit() after a write, subscribe() returns the unsubscribe function. */
export class ChangeEmitter {
  private listeners = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(): void {
    for (const l of [...this.listeners]) l();
  }
}

export interface FireflyRepository {
  serverInfo(): Promise<ServerInfo>;
  primaryCurrency(): Promise<Currency>;

  // ---- Accounts ----
  /** All accounts of the type (all pages), active and inactive. */
  accounts(type: AccountListType): Promise<Account[]>;
  account(id: string): Promise<Account>;
  /** One page of the account's transactions (all types), newest first. Bounds are optional and independent. */
  accountTransactions(accountId: string, page: number, start?: LocalDate | null, end?: LocalDate | null): Promise<Page<TransactionGroup>>;

  // ---- Transactions ----
  /**
   * One page of transaction groups, newest first. Paged lists page by SPLIT: append pages with mergePage()
   * (domain/transactions.ts), never by dropping duplicates; detail screens load the full group with transaction().
   */
  transactions(page: number, type?: TransactionListType, start?: LocalDate | null, end?: LocalDate | null): Promise<Page<TransactionGroup>>;
  /** Firefly III search syntax, e.g. `"rohlik" amount_more:100`. */
  searchTransactions(query: string, page: number): Promise<Page<TransactionGroup>>;
  transaction(id: string): Promise<TransactionGroup>;
  createTransaction(draft: TransactionDraft): Promise<TransactionGroup>;
  updateTransaction(id: string, draft: TransactionDraft): Promise<TransactionGroup>;
  deleteTransaction(id: string): Promise<void>;
  /**
   * Applies one change (category, budget, tags added or removed) to many transaction groups. Each group is read fresh
   * and updated on its own (Firefly III has no bulk API for this, see domain/bulk.ts), at most
   * [options.concurrency] at a time, without running the server's rules. Never throws for a single group: the result
   * says per group what was done, skipped or failed and why. Emits one change at the end when anything may have
   * changed.
   */
  updateTransactions(ids: string[], change: BulkChange, options?: BulkOptions): Promise<BulkResult>;
  /** Deletes many transaction groups, one by one (see updateTransactions); a group that is gone already is skipped. */
  deleteTransactions(ids: string[], options?: BulkOptions): Promise<BulkResult>;

  /**
   * Id of the account Firefly III books the corrections of [account]'s reconciliations to, or null when there is none
   * yet. Only the server's own web UI can create it (verified on v6.7.18: the API refuses the account type, and a
   * reconciliation without this account fails).
   */
  reconciliationAccountId(account: Account): Promise<string | null>;

  // ---- Dashboard data ----
  summary(start: LocalDate, end: LocalDate): Promise<Summary>;
  /**
   * Balance history, one series per account (series.id = account id). accountIds null = all ACTIVE asset accounts.
   * Points are samples: the first at start, the last always the balance at the end of [end].
   */
  accountBalanceHistory(start: LocalDate, end: LocalDate, period: ChartPeriod, accountIds?: string[] | null): Promise<ChartSeries[]>;
  /**
   * Income and expenses per calendar bucket of [period] (weeks start Monday); transfers not counted. Labels "earned"
   * and "spent", positive values, one point per bucket dated at its start. The first pair is the main currency.
   */
  incomeExpenseHistory(start: LocalDate, end: LocalDate, period: ChartPeriod): Promise<ChartSeries[]>;
  /** Expenses per category, positive, largest first. */
  expensesByCategory(start: LocalDate, end: LocalDate): Promise<NamedAmount[]>;
  /** Expenses per budget plus those without a budget, positive, largest first. */
  expensesByBudget(start: LocalDate, end: LocalDate): Promise<NamedAmount[]>;

  // ---- Budgets, categories, piggy banks, subscriptions, tags ----
  budgets(start: LocalDate, end: LocalDate): Promise<Budget[]>;
  budgetTransactions(budgetId: string, page: number, start: LocalDate, end: LocalDate): Promise<Page<TransactionGroup>>;
  categories(start: LocalDate, end: LocalDate): Promise<Category[]>;
  categoryTransactions(categoryId: string, page: number, start: LocalDate, end: LocalDate): Promise<Page<TransactionGroup>>;
  piggyBanks(): Promise<PiggyBank[]>;
  /**
   * Adds (positive delta) or removes money in a piggy bank on a linked account. With expectedCurrent a retry after a
   * lost answer is safe (see the Android FireflyRepository).
   */
  changePiggyBankAmount(piggyBankId: string, accountId: string, delta: Big, expectedCurrent?: Big | null): Promise<PiggyBank>;
  /** Subscriptions with pay dates and paid dates inside the period. */
  subscriptions(start: LocalDate, end: LocalDate): Promise<Subscription[]>;
  tags(): Promise<Tag[]>;

  // ---- Autocomplete ----
  /** types: API display types "Asset account", "Expense account", "Revenue account", "Loan", "Debt", "Mortgage". */
  autocompleteAccounts(query: string, types: string[]): Promise<AccountSuggestion[]>;
  /** A blank query returns ALL categories. */
  autocompleteCategories(query: string): Promise<Suggestion[]>;
  /** A blank query returns ALL active budgets. */
  autocompleteBudgets(query: string): Promise<Suggestion[]>;
  autocompleteTags(query: string): Promise<Suggestion[]>;
  autocompleteDescriptions(query: string): Promise<Suggestion[]>;
}

export interface ManagementRepository {
  accountDraft(id: string): Promise<AccountDraft>;
  createAccount(draft: AccountDraft): Promise<Account>;
  updateAccount(id: string, draft: AccountDraft): Promise<Account>;
  /** Deletes the account AND every transaction touching it. Irreversible; the UI must warn. */
  deleteAccount(id: string): Promise<void>;
  currencies(): Promise<Currency[]>;

  createCategory(draft: CategoryDraft): Promise<Category>;
  updateCategory(id: string, draft: CategoryDraft): Promise<Category>;
  deleteCategory(id: string): Promise<void>;
  createTag(draft: TagDraft): Promise<Tag>;
  updateTag(id: string, draft: TagDraft): Promise<Tag>;
  deleteTag(id: string): Promise<void>;
  /** Newest first; with both bounds only those of the period. */
  tagTransactions(tagId: string, page: number, start?: LocalDate | null, end?: LocalDate | null): Promise<Page<TransactionGroup>>;
  objectGroups(): Promise<ObjectGroup[]>;
  objectGroupMembers(id: string): Promise<ObjectGroupMembers>;
  updateObjectGroup(id: string, title: string, order?: number | null): Promise<ObjectGroup>;
  deleteObjectGroup(id: string): Promise<void>;

  budget(id: string): Promise<Budget>;
  budgetDraft(id: string): Promise<BudgetDraft>;
  createBudget(draft: BudgetDraft): Promise<Budget>;
  updateBudget(id: string, draft: BudgetDraft): Promise<Budget>;
  deleteBudget(id: string): Promise<void>;
  /** Sets the limit for exactly start..end: create, update, or delete when amount is null or zero. */
  setBudgetLimit(budgetId: string, start: LocalDate, end: LocalDate, amount: Big | null, currencyCode?: string | null): Promise<BudgetLimit | null>;

  subscriptionDraft(id: string): Promise<SubscriptionDraft>;
  createSubscription(draft: SubscriptionDraft): Promise<Subscription>;
  updateSubscription(id: string, draft: SubscriptionDraft): Promise<Subscription>;
  deleteSubscription(id: string): Promise<void>;

  piggyBankDraft(id: string): Promise<PiggyBankDraft>;
  createPiggyBank(draft: PiggyBankDraft): Promise<PiggyBank>;
  updatePiggyBank(id: string, draft: PiggyBankDraft): Promise<PiggyBank>;
  deletePiggyBank(id: string): Promise<void>;

  ruleGroups(): Promise<RuleGroup[]>;
  createRuleGroup(draft: RuleGroupDraft): Promise<RuleGroup>;
  updateRuleGroup(id: string, draft: RuleGroupDraft): Promise<RuleGroup>;
  deleteRuleGroup(id: string): Promise<void>;
  rules(): Promise<Rule[]>;
  rule(id: string): Promise<Rule>;
  createRule(draft: RuleDraft): Promise<Rule>;
  updateRule(id: string, draft: RuleDraft): Promise<Rule>;
  deleteRule(id: string): Promise<void>;
  moveRule(id: string, delta: number): Promise<void>;
  setRuleActive(id: string, active: boolean): Promise<Rule>;
  testRule(id: string, start: LocalDate, end: LocalDate): Promise<TransactionGroup[]>;
  applyRule(id: string, start: LocalDate, end: LocalDate): Promise<void>;
  testRuleGroup(id: string, start: LocalDate, end: LocalDate): Promise<TransactionGroup[]>;
  applyRuleGroup(id: string, start: LocalDate, end: LocalDate): Promise<void>;

  recurrences(): Promise<Recurrence[]>;
  recurrence(id: string): Promise<Recurrence>;
  createRecurrence(draft: RecurrenceDraft): Promise<Recurrence>;
  updateRecurrence(id: string, draft: RecurrenceDraft): Promise<Recurrence>;
  setRecurrenceActive(id: string, active: boolean): Promise<Recurrence>;
  triggerRecurrence(id: string, date: LocalDate): Promise<TransactionGroup[]>;
  deleteRecurrence(id: string): Promise<void>;
  recurrenceTransactions(id: string, page: number): Promise<Page<TransactionGroup>>;
}

export interface ExtrasRepository {
  linkTypes(): Promise<LinkType[]>;
  linksOfJournal(journalId: string): Promise<TransactionLink[]>;
  groupOfJournal(journalId: string): Promise<TransactionGroup>;
  createLink(linkTypeId: string, inwardJournalId: string, outwardJournalId: string, notes?: string | null): Promise<TransactionLink>;
  deleteLink(linkId: string): Promise<void>;
  /** Expenses per expense account ("merchant"). */
  expensesByCounterparty(start: LocalDate, end: LocalDate): Promise<NamedAmount[]>;
  /** Expenses per tag plus one entry (id null) for untagged. */
  expensesByTag(start: LocalDate, end: LocalDate): Promise<NamedAmount[]>;
  incomeByRevenue(start: LocalDate, end: LocalDate): Promise<NamedAmount[]>;
  /** The server's CSV export of transactions in start..end. */
  exportTransactionsCsv(start: LocalDate, end: LocalDate): Promise<Blob>;
}

export interface AttachmentRepository {
  /** Attachments of all splits of a transaction GROUP, sorted by creation, finished uploads only. */
  transactionAttachments(groupId: string): Promise<Attachment[]>;
  /** Attaches a file to the split with journalId. */
  upload(journalId: string, file: Blob, fileName: string, title?: string | null): Promise<Attachment>;
  download(attachmentId: string): Promise<Blob>;
  delete(attachmentId: string): Promise<void>;
}

/** Everything a data source offers; created by data/dataSource.ts for the current connection mode. */
export interface DataSource {
  readonly mode: 'server' | 'demo';
  readonly firefly: FireflyRepository;
  readonly management: ManagementRepository;
  readonly extras: ExtrasRepository;
  readonly attachments: AttachmentRepository;
  /** Emits after every successful write of any repository. */
  readonly changes: ChangeEmitter;
}
