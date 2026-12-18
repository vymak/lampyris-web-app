/*
 * Every URL of the app (Android: ui/navigation/Routes.kt). Screens navigate only through these helpers.
 */
import type { TransactionType } from '@/domain/models';
import { type Period, periodParam } from '@/domain/period';

const q = (params: Record<string, string | null | undefined>) => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== '') as [string, string][]).toString();
  return s ? `?${s}` : '';
};
const id = (value: string) => encodeURIComponent(value);

export const paths = {
  welcome: () => '/welcome',
  dashboard: () => '/',

  transactions: () => '/transactions',
  transaction: (transactionId: string) => `/transactions/${id(transactionId)}`,
  /** A new transaction; type defaults to a withdrawal, account preselects the asset account. */
  newTransaction: (options: { type?: TransactionType | null; accountId?: string | null; duplicateOf?: string | null; templateId?: string | null; autoStart?: 'RECEIPT' | 'SENTENCE' | null } = {}) =>
    `/transactions/new${q({ type: options.type ?? undefined, account: options.accountId, duplicate: options.duplicateOf, template: options.templateId, start: options.autoStart })}`,
  editTransaction: (transactionId: string) => `/transactions/${id(transactionId)}/edit`,

  accounts: (tab?: string | null) => `/accounts${q({ tab })}`,
  account: (accountId: string) => `/accounts/${id(accountId)}`,
  newAccount: (type?: string | null) => `/accounts/new${q({ type })}`,
  /** Reconciliation with a bank statement; the import passes what the statement says. */
  reconcile: (accountId: string, statement: { period?: Period | null; closing?: string | null } = {}) =>
    `/accounts/${id(accountId)}/reconcile${q({ period: statement.period ? periodParam(statement.period) : null, closing: statement.closing })}`,
  editAccount: (accountId: string) => `/accounts/${id(accountId)}/edit`,

  budgets: () => '/budgets',
  budget: (budgetId: string, period?: Period | null) => `/budgets/${id(budgetId)}${q({ period: period ? periodParam(period) : null })}`,
  newBudget: () => '/budgets/new',
  editBudget: (budgetId: string) => `/budgets/${id(budgetId)}/edit`,
  /** The limits of the coming months in one table (web only). */
  budgetPlan: () => '/budget-plan',

  more: () => '/more',
  categories: () => '/categories',
  category: (categoryId: string, period?: Period | null) => `/categories/${id(categoryId)}${q({ period: period ? periodParam(period) : null })}`,
  /** The category editor as a screen (desktop pane; phones and tablets use the bottom sheet). Same for tags and groups. */
  newCategory: () => '/categories/new',
  editCategory: (categoryId: string) => `/categories/${id(categoryId)}/edit`,
  piggyBanks: () => '/piggy-banks',
  /** A piggy bank's read-only detail (web only: on Android its card holds everything). Same for a subscription. */
  piggyBank: (piggyBankId: string) => `/piggy-banks/${id(piggyBankId)}`,
  newPiggyBank: () => '/piggy-banks/new',
  editPiggyBank: (piggyBankId: string) => `/piggy-banks/${id(piggyBankId)}/edit`,
  subscriptions: () => '/subscriptions',
  subscription: (subscriptionId: string) => `/subscriptions/${id(subscriptionId)}`,
  newSubscription: () => '/subscriptions/new',
  editSubscription: (subscriptionId: string) => `/subscriptions/${id(subscriptionId)}/edit`,
  tags: () => '/tags',
  tag: (tagId: string) => `/tags/${id(tagId)}`,
  newTag: () => '/tags/new',
  editTag: (tagId: string) => `/tags/${id(tagId)}/edit`,
  objectGroups: () => '/groups',
  objectGroup: (groupId: string) => `/groups/${id(groupId)}`,
  /** Renaming a group (desktop pane; phones and tablets use the dialog). */
  editObjectGroup: (groupId: string) => `/groups/${id(groupId)}/edit`,
  rules: () => '/rules',
  newRule: (groupId?: string | null) => `/rules/new${q({ group: groupId })}`,
  editRule: (ruleId: string) => `/rules/${id(ruleId)}/edit`,
  ruleTest: (options: { ruleId?: string | null; groupId?: string | null }) => `/rules/test${q({ rule: options.ruleId, group: options.groupId })}`,
  recurrences: () => '/recurrences',
  recurrence: (recurrenceId: string) => `/recurrences/${id(recurrenceId)}`,
  newRecurrence: () => '/recurrences/new',
  editRecurrence: (recurrenceId: string) => `/recurrences/${id(recurrenceId)}/edit`,

  chat: () => '/chat',
  ruleSuggestions: () => '/rules/suggestions',
  insights: (options: { mode?: 'MERCHANTS' | 'TAGS' | 'INCOME' | null; period?: Period | null; selected?: string | null } = {}) =>
    `/insights${q({ mode: options.mode, period: options.period ? periodParam(options.period) : null, sel: options.selected })}`,
  /** Categories, budgets, merchants or tags by month (web only). */
  monthly: () => '/monthly',
  cashFlow: () => '/cash-flow',
  spendingCalendar: (month?: string | null) => `/spending-calendar${q({ month })}`,
  templates: () => '/templates',
  export: (options: { format?: 'pdf' | null } = {}) => `/export${q({ format: options.format })}`,

  settings: () => '/settings',
  about: () => '/about',
  /** Bank statement import (web only). */
  import: () => '/import',
  /** A batch of receipts read by the AI; shared=1 takes the files shared to the installed app (src/pwa/sharedInbox.ts). */
  receipts: (options: { shared?: boolean } = {}) => `/receipts${options.shared ? '?shared=1' : ''}`,
};

/**
 * Whether every named route parameter (all are ids) looks like one: letters, digits, "-" and "_". Not "*": the shell
 * is a splat route, so the rest of the whole path ("accounts/new") comes along under that name.
 */
export function validRouteIds(params: Readonly<Record<string, string | undefined>>): boolean {
  return Object.entries(params).every(([name, value]) => name === '*' || value === undefined || /^[\w-]{1,64}$/.test(value));
}
