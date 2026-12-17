/*
 * Domain model of the app, ported from the Android app's core/domain/model (Models.kt, ManagementModels.kt,
 * ExtrasRepository.kt, AttachmentRepository.kt). Independent of the API's JSON shapes. Amounts are Big (never
 * number); ids are the API's string ids; LocalDate is "YYYY-MM-DD", DateTime an ISO timestamp with offset.
 */
import type { Big } from '@/lib/decimal';
import type { DateTime, LocalDate } from '@/lib/dates';

export interface Currency {
  id: string;
  code: string;
  symbol: string;
  decimals: number;
  name: string;
}

/** A signed amount in one currency. */
export interface Money {
  amount: Big;
  currency: Currency;
}

export interface ServerInfo {
  version: string;
  apiVersion: string;
  userEmail: string | null;
  primaryCurrency: Currency | null;
}

export type AccountType = 'ASSET' | 'EXPENSE' | 'REVENUE' | 'LIABILITY' | 'CASH' | 'INITIAL_BALANCE' | 'RECONCILIATION' | 'OTHER';

/** Filter of GET /api/v1/accounts (`type`). */
export type AccountListType = 'asset' | 'expense' | 'revenue' | 'liabilities' | 'all';

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  /** Asset role: defaultAsset, savingAsset, sharedAsset, ccAsset, cashWalletAsset; null for other types. */
  role: string | null;
  currency: Currency;
  /** Current balance in the account's own currency. Liabilities are usually negative. */
  balance: Big;
  /**
   * Firefly III's virtual balance (e.g. a card's credit limit); absent = none. The server counts it into [balance]
   * and into every balance history, but no bank statement has it. The demo balances do not contain it.
   */
  virtualBalance?: Big;
  /** Balance in the primary currency when the server provides it (pc_current_balance), else null. */
  balanceInPrimary: Big | null;
  active: boolean;
  includeInNetWorth: boolean;
  accountNumber: string | null;
  iban: string | null;
  /** loan, debt, mortgage for liabilities. */
  liabilityType: string | null;
  /** credit or debit for liabilities. */
  liabilityDirection: string | null;
  notes: string | null;
  lastActivity: DateTime | null;
  order: number | null;
  groupTitle: string | null;
  groupId: string | null;
}

export type TransactionType = 'WITHDRAWAL' | 'DEPOSIT' | 'TRANSFER' | 'RECONCILIATION' | 'OPENING_BALANCE' | 'LIABILITY_CREDIT' | 'OTHER';

export const TRANSACTION_TYPE_API: Record<TransactionType, string> = {
  WITHDRAWAL: 'withdrawal',
  DEPOSIT: 'deposit',
  TRANSFER: 'transfer',
  RECONCILIATION: 'reconciliation',
  OPENING_BALANCE: 'opening balance',
  LIABILITY_CREDIT: 'liability credit',
  OTHER: '',
};

export function transactionTypeFromApi(value: string | null | undefined): TransactionType {
  const v = (value ?? '').trim().toLowerCase();
  const found = (Object.entries(TRANSACTION_TYPE_API) as [TransactionType, string][]).find(([k, api]) => k !== 'OTHER' && api === v);
  return found ? found[0] : 'OTHER';
}

/** Filter of transaction lists (`type`). */
export type TransactionListType = 'all' | 'withdrawal' | 'deposit' | 'transfer';

/** One split (transaction journal) of a transaction group. */
export interface TransactionSplit {
  journalId: string;
  type: TransactionType;
  date: DateTime;
  /** Always positive, as the API returns it; the direction follows from [type]. */
  amount: Big;
  currency: Currency;
  foreignAmount: Big | null;
  foreignCurrency: Currency | null;
  description: string;
  sourceId: string | null;
  sourceName: string | null;
  sourceType: string | null;
  destinationId: string | null;
  destinationName: string | null;
  destinationType: string | null;
  categoryId: string | null;
  categoryName: string | null;
  budgetId: string | null;
  budgetName: string | null;
  subscriptionId: string | null;
  subscriptionName: string | null;
  tags: string[];
  notes: string | null;
  reconciled: boolean;
  hasAttachments: boolean;
  order: number;
  /**
   * The bank's id of the payment (`external_id`), set by the statement import so a re-import finds it. Optional:
   * sources and fixtures that do not know it leave it out (= none).
   */
  externalId?: string | null;
}

/** A transaction group: what the user sees as one transaction. Use the helpers in domain/transactions.ts. */
export interface TransactionGroup {
  id: string;
  title: string | null;
  splits: TransactionSplit[];
}

/** User input for creating or updating a transaction group. */
export interface TransactionDraft {
  type: TransactionType;
  groupTitle?: string | null;
  splits: SplitDraft[];
  applyRules?: boolean;
  fireWebhooks?: boolean;
}

export interface SplitDraft {
  /** Set when updating an existing split; null for a new split. */
  journalId?: string | null;
  date: DateTime;
  /** Positive amount. */
  amount: Big;
  description: string;
  sourceId?: string | null;
  sourceName?: string | null;
  destinationId?: string | null;
  destinationName?: string | null;
  categoryName?: string | null;
  budgetId?: string | null;
  tags?: string[];
  notes?: string | null;
  currencyCode?: string | null;
  foreignAmount?: Big | null;
  foreignCurrencyCode?: string | null;
  subscriptionId?: string | null;
  /** `external_id`: undefined = keep the stored one on update (none on create); "" or null clears it on update. */
  externalId?: string | null;
  /** Create only: stored as already reconciled (the correction of a reconciliation). */
  reconciled?: boolean;
}

export interface Page<T> {
  items: T[];
  currentPage: number;
  totalPages: number;
  total: number;
}

export const pageHasMore = (page: Page<unknown>) => page.currentPage < page.totalPages;

/**
 * GET /api/v1/summary/basic for a period, one entry per currency. Signs as Firefly III returns them: spent negative,
 * earned positive, balance = earned + spent, billsPaid positive, billsUnpaid negative, leftToSpend (empty when the
 * server has no budget limits), netWorth signed. Display code shows spent/unpaid as absolute values.
 */
export interface Summary {
  balance: Money[];
  spent: Money[];
  earned: Money[];
  billsPaid: Money[];
  billsUnpaid: Money[];
  leftToSpend: Money[];
  netWorth: Money[];
}

export interface ChartPoint {
  date: LocalDate;
  value: Big;
}

export interface ChartSeries {
  label: string;
  currency: Currency;
  points: ChartPoint[];
  /** Account id for balance series; null for other charts. */
  id: string | null;
}

/** Chart granularity (`period` of the chart endpoints). */
export type ChartPeriod = '1D' | '1W' | '1M' | '3M' | '6M' | '1Y';

/** Total of one category, budget or account in a period; amount is positive. */
export interface NamedAmount {
  id: string | null;
  name: string;
  amount: Big;
  currency: Currency;
}

export interface Budget {
  id: string;
  name: string;
  active: boolean;
  /** Spent in the requested period, positive, per currency. */
  spent: Money[];
  /** Budget limits overlapping the requested period. */
  limits: BudgetLimit[];
  autoBudgetType: string | null;
  autoBudgetAmount: Big | null;
  autoBudgetPeriod: string | null;
  /** Currency of the auto-budget; absent when there is none or the source does not say. */
  autoBudgetCurrencyCode?: string | null;
  notes: string | null;
  order: number | null;
}

export interface BudgetLimit {
  id: string;
  budgetId: string;
  start: LocalDate;
  end: LocalDate;
  amount: Big;
  currency: Currency;
  /** Spent against this limit, positive; null only when the server did not report it. */
  spent: Big | null;
  period: string | null;
}

export interface Category {
  id: string;
  name: string;
  spent: Money[];
  earned: Money[];
  notes: string | null;
  groupId: string | null;
  groupTitle: string | null;
}

export interface PiggyBank {
  id: string;
  name: string;
  currency: Currency;
  targetAmount: Big | null;
  currentAmount: Big;
  leftToSave: Big | null;
  /** 0..100, or null without a target. */
  percentage: number | null;
  startDate: LocalDate | null;
  targetDate: LocalDate | null;
  accounts: PiggyBankAccount[];
  groupTitle: string | null;
  notes: string | null;
  active: boolean;
  order: number | null;
  groupId: string | null;
}

export interface PiggyBankAccount {
  accountId: string;
  accountName: string;
  currentAmount: Big;
}

export interface Subscription {
  id: string;
  name: string;
  currency: Currency;
  amountMin: Big;
  amountMax: Big;
  date: LocalDate | null;
  endDate: LocalDate | null;
  /** daily, weekly, monthly, quarterly, half-year, yearly. */
  repeatFrequency: string;
  skip: number;
  active: boolean;
  /** Expected payment dates inside the requested period. */
  payDates: LocalDate[];
  /** Matched (paid) transactions inside the requested period. */
  paidDates: PaidDate[];
  nextExpectedMatch: LocalDate | null;
  notes: string | null;
  groupTitle: string | null;
  groupId: string | null;
}

export interface PaidDate {
  transactionGroupId: string | null;
  transactionJournalId: string | null;
  date: LocalDate;
}

export interface Tag {
  id: string;
  name: string;
  description: string | null;
  date: LocalDate | null;
}

/** Autocomplete suggestion of an account; type is the API's display type, e.g. "Asset account". */
export interface AccountSuggestion {
  id: string;
  name: string;
  nameWithBalance: string | null;
  type: string;
  currency: Currency | null;
}

export interface Suggestion {
  id: string | null;
  name: string;
}

// ------------------------------------------------------------------------------------------ Management

export type AccountRole = 'defaultAsset' | 'sharedAsset' | 'savingAsset' | 'ccAsset' | 'cashWalletAsset';
export type LiabilityType = 'loan' | 'debt' | 'mortgage';
/** credit = somebody owes me; debit = I owe somebody. */
export type LiabilityDirection = 'credit' | 'debit';
export type InterestPeriod = 'daily' | 'monthly' | 'yearly';

/** Create/edit input for an account; type is used only when creating. */
export interface AccountDraft {
  name: string;
  type: AccountType;
  role?: AccountRole | null;
  currencyCode?: string | null;
  iban?: string | null;
  bic?: string | null;
  accountNumber?: string | null;
  /** For liabilities a POSITIVE amount; liabilityDirection gives the sign. */
  openingBalance?: Big | null;
  openingBalanceDate?: LocalDate | null;
  virtualBalance?: Big | null;
  active?: boolean;
  includeInNetWorth?: boolean;
  notes?: string | null;
  monthlyPaymentDate?: LocalDate | null;
  liabilityType?: LiabilityType | null;
  liabilityDirection?: LiabilityDirection | null;
  interest?: Big | null;
  interestPeriod?: InterestPeriod | null;
  /** Object group by title; "" = remove from group; null = unchanged. */
  groupTitle?: string | null;
}

export interface CategoryDraft {
  name: string;
  notes?: string | null;
  groupTitle?: string | null;
}

export interface TagDraft {
  name: string;
  description?: string | null;
  date?: LocalDate | null;
}

export interface ObjectGroup {
  id: string;
  title: string;
  order: number;
}

export interface ObjectGroupMembers {
  accounts: Account[];
  categories: Category[];
  piggyBanks: PiggyBank[];
  subscriptions: Subscription[];
}

export type AutoBudgetType = 'none' | 'reset' | 'rollover' | 'adjusted';
/** Auto-budget periods (half_year with an underscore for budgets). */
export type BudgetPeriod = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'half_year' | 'yearly';

export interface BudgetDraft {
  name: string;
  active?: boolean;
  notes?: string | null;
  autoBudgetType?: AutoBudgetType;
  autoBudgetAmount?: Big | null;
  autoBudgetPeriod?: BudgetPeriod;
  autoBudgetCurrencyCode?: string | null;
}

/** Subscription frequency (half-year with a hyphen; "daily" is not accepted on write). */
export type RepeatFrequency = 'weekly' | 'monthly' | 'quarterly' | 'half-year' | 'yearly';

export interface SubscriptionDraft {
  name: string;
  amountMin: Big;
  amountMax: Big;
  date: LocalDate;
  repeatFrequency: RepeatFrequency;
  skip?: number;
  endDate?: LocalDate | null;
  extensionDate?: LocalDate | null;
  active?: boolean;
  currencyCode?: string | null;
  notes?: string | null;
  groupTitle?: string | null;
  /** Read only: the stored repeat_freq when the API cannot accept it back (e.g. "daily"). */
  unsupportedFrequency?: string | null;
}

export interface PiggyBankDraft {
  name: string;
  accountIds: string[];
  targetAmount: Big | null;
  currencyId?: string | null;
  startDate?: LocalDate | null;
  targetDate?: LocalDate | null;
  notes?: string | null;
  groupTitle?: string | null;
}

export interface RuleGroup {
  id: string;
  title: string;
  description: string | null;
  order: number;
  active: boolean;
}

export interface RuleGroupDraft {
  title: string;
  description?: string | null;
  active?: boolean;
}

export type RuleTriggerMoment = 'store-journal' | 'update-journal' | 'manual-activation';

export interface RuleTrigger {
  type: string;
  value: string;
  prohibited: boolean;
  active: boolean;
  stopProcessing: boolean;
}

export interface RuleAction {
  type: string;
  value: string;
  active: boolean;
  stopProcessing: boolean;
}

export interface Rule {
  id: string;
  groupId: string;
  groupTitle: string | null;
  title: string;
  description: string | null;
  order: number;
  active: boolean;
  /** true = all triggers must match. */
  strict: boolean;
  stopProcessing: boolean;
  moment: RuleTriggerMoment;
  triggers: RuleTrigger[];
  actions: RuleAction[];
}

export interface RuleDraft {
  groupId: string;
  title: string;
  description?: string | null;
  active?: boolean;
  strict?: boolean;
  stopProcessing?: boolean;
  moment?: RuleTriggerMoment;
  triggers: RuleTrigger[];
  actions: RuleAction[];
}

/** daily; weekly (moment 1..7); ndom (moment "week,day"); monthly (moment 1..31); yearly (moment "YYYY-MM-DD"). */
export type RepetitionType = 'daily' | 'weekly' | 'ndom' | 'monthly' | 'yearly';
/** 1 keep, 2 skip, 3 previous Friday, 4 next Monday. */
export type WeekendHandling = 1 | 2 | 3 | 4;

export interface RecurrenceRepetition {
  id: string | null;
  type: RepetitionType;
  moment: string;
  skip: number;
  weekend: WeekendHandling;
  description: string | null;
  occurrences: LocalDate[];
}

export interface RecurrenceTransaction {
  id: string | null;
  amount: Big;
  currency: Currency | null;
  foreignAmount: Big | null;
  foreignCurrencyCode: string | null;
  description: string;
  sourceId: string | null;
  sourceName: string | null;
  destinationId: string | null;
  destinationName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  budgetId: string | null;
  budgetName: string | null;
  subscriptionId: string | null;
  subscriptionName: string | null;
  piggyBankId: string | null;
  tags: string[];
}

export interface Recurrence {
  id: string;
  type: TransactionType;
  title: string;
  description: string | null;
  firstDate: LocalDate;
  latestDate: LocalDate | null;
  repeatUntil: LocalDate | null;
  nrOfRepetitions: number | null;
  applyRules: boolean;
  active: boolean;
  notes: string | null;
  repetitions: RecurrenceRepetition[];
  transactions: RecurrenceTransaction[];
}

export function nextOccurrence(r: Recurrence): LocalDate | null {
  const all = r.repetitions.flatMap((x) => x.occurrences).sort();
  return all[0] ?? null;
}

/** Edits recurrences with exactly ONE repetition and ONE transaction. */
export interface RecurrenceDraft {
  type: TransactionType;
  title: string;
  description?: string | null;
  firstDate: LocalDate;
  repeatUntil?: LocalDate | null;
  nrOfRepetitions?: number | null;
  applyRules?: boolean;
  active?: boolean;
  notes?: string | null;
  repetitionType: RepetitionType;
  repetitionMoment: string;
  repetitionSkip?: number;
  weekend?: WeekendHandling;
  transactionId?: string | null;
  amount: Big;
  currencyCode?: string | null;
  transactionDescription: string;
  sourceId: string;
  destinationId: string;
  categoryId?: string | null;
  budgetId?: string | null;
  subscriptionId?: string | null;
  tags?: string[];
}

// ------------------------------------------------------------------------------------------ Extras

export interface LinkType {
  id: string;
  name: string;
  /** Phrase read from the OUTWARD journal's side. */
  inward: string;
  /** Phrase read from the INWARD journal's side. */
  outward: string;
  editable: boolean;
}

/** A link between two transaction JOURNALS (splits). */
export interface TransactionLink {
  id: string;
  linkTypeId: string;
  inwardJournalId: string;
  outwardJournalId: string;
  notes: string | null;
}

export interface Attachment {
  id: string;
  filename: string;
  title: string | null;
  mime: string | null;
  size: number;
  journalId: string | null;
  notes: string | null;
  createdAt: DateTime | null;
}
