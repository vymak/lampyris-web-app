/*
 * The demo's FireflyRepository and ManagementRepository (Android: DemoFireflyRepository.kt and
 * DemoManagementRepository.kt) on the shared DemoStore. Reads wait for the simulated latency; every successful write
 * emits on the store's ChangeEmitter; failed writes change nothing and emit nothing.
 *
 * Conventions that the remote repository may not share exactly:
 * - transaction currency = currency of the asset (or liability) side; a different currencyCode in a draft is ignored;
 * - charts, expensesByCategory and expensesByBudget convert other currencies to CZK at a fixed demo rate
 *   (1 EUR = 24.35 Kč); summary, budgets and categories report per currency;
 * - expensesByBudget leaves out spending without a budget;
 * - autocompleteDescriptions returns the transaction group id as Suggestion.id;
 * - recurrences create transactions only through triggerRecurrence (no cron, no rules run on them, no piggy bank
 *   change); rule actions convert_* and update_piggy are accepted but do nothing;
 * - budget() and objectGroupMembers() report spending and pay dates of the current month.
 */
import { bulkMayHaveChanged, runBulk } from '@/domain/bulk';
import type { FireflyRepository, ManagementRepository } from '@/domain/repository';
import { bulkDelete, bulkUpdate } from './bulk';
import type { ServerInfo } from '@/domain/models';
import { DemoCurrencies } from './models';
import * as m from './management';
import * as rec from './recurrences';
import * as rules from './rules';
import { searchGroups } from './search';
import type { DemoStore } from './store';

export function createDemoFirefly(store: DemoStore): FireflyRepository {
  return {
    async serverInfo(): Promise<ServerInfo> {
      await store.delay();
      return { version: 'demo', apiVersion: 'demo', userEmail: 'demo@lampyris.app', primaryCurrency: DemoCurrencies.CZK };
    },
    async primaryCurrency() {
      return DemoCurrencies.CZK;
    },

    // ---- Accounts ----
    accounts: (type) => store.read((l, today) => [...l.accountList(type, today)]),
    account: (id) => store.read((l, today) => l.account(id, today)),
    accountTransactions: (accountId, page, start, end) =>
      store.read((l) => l.accountTransactions(accountId, page, start ?? null, end ?? null)),

    // ---- Transactions ----
    transactions: (page, type, start, end) => store.read((l) => l.transactions(page, type ?? 'all', start ?? null, end ?? null)),
    searchTransactions: (query, page) => store.read((l) => searchGroups(l, query, page)),
    transaction: (id) => store.read((l) => l.transaction(id)),
    createTransaction: (draft) => store.write((l) => l.createGroup(draft)),
    updateTransaction: (id, draft) => store.write((l) => l.updateGroup(id, draft)),
    deleteTransaction: (id) => store.write((l) => l.deleteGroup(id)),
    async updateTransactions(ids, change, options) {
      const result = await runBulk(ids, (id) => store.mutate((l) => bulkUpdate(l, id, change)), options);
      if (bulkMayHaveChanged(result)) store.changes.emit();
      return result;
    },
    async deleteTransactions(ids, options) {
      const result = await runBulk(ids, (id) => store.mutate((l) => bulkDelete(l, id)), options);
      if (bulkMayHaveChanged(result)) store.changes.emit();
      return result;
    },

    // Like a server whose web UI has reconciled before: the account is always there.
    reconciliationAccountId: (account) => store.mutate((l) => l.reconciliationAccount(account.id).id),

    // ---- Dashboard data ----
    summary: (start, end) => store.read((l) => l.summary(start, end)),
    accountBalanceHistory: (start, end, period, accountIds) => store.read((l) => l.balanceHistory(start, end, period, accountIds ?? null)),
    incomeExpenseHistory: (start, end, period) => store.read((l) => l.incomeExpenseHistory(start, end, period)),
    expensesByCategory: (start, end) => store.read((l) => [...l.expensesByCategory(start, end)]),
    expensesByBudget: (start, end) => store.read((l) => [...l.expensesByBudget(start, end)]),

    // ---- Budgets, categories, piggy banks, subscriptions, tags ----
    budgets: (start, end) => store.read((l) => [...l.budgetList(start, end)]),
    budgetTransactions: (budgetId, page, start, end) => store.read((l) => l.budgetTransactions(budgetId, page, start, end)),
    categories: (start, end) => store.read((l) => [...l.categoryList(start, end)]),
    categoryTransactions: (categoryId, page, start, end) => store.read((l) => l.categoryTransactions(categoryId, page, start, end)),
    piggyBanks: () => store.read((l) => l.piggyBankList()),
    // expectedCurrent is not needed: the in-memory ledger never loses an answer.
    changePiggyBankAmount: (piggyBankId, accountId, delta) =>
      store.write((l, today) => l.changePiggyBankAmount(piggyBankId, accountId, delta, today)),
    subscriptions: (start, end) => store.read((l, today) => [...l.subscriptionList(start, end, today)]),
    tags: () => store.read((l) => l.tagList()),

    // ---- Autocomplete ----
    autocompleteAccounts: (query, types) => store.read((l, today) => l.autocompleteAccounts(query, types, today)),
    autocompleteCategories: (query) => store.read((l) => l.autocompleteCategories(query)),
    autocompleteBudgets: (query) => store.read((l) => l.autocompleteBudgets(query)),
    autocompleteTags: (query) => store.read((l) => l.autocompleteTags(query)),
    autocompleteDescriptions: (query) => store.read((l) => l.autocompleteDescriptions(query)),
  };
}

export function createDemoManagement(store: DemoStore): ManagementRepository {
  const read = store.read.bind(store);
  const write = store.write.bind(store);
  return {
    // ---- Accounts ----
    accountDraft: (id) => read((l) => m.accountDraft(l, id)),
    createAccount: (draft) => write((l, today) => m.createAccount(l, draft, today)),
    updateAccount: (id, draft) => write((l, today) => m.updateAccount(l, id, draft, today)),
    deleteAccount: (id) => write((l) => m.deleteAccount(l, id)),
    currencies: () => read(() => m.currencyList()),

    // ---- Categories, tags, object groups ----
    createCategory: (draft) => write((l) => m.createCategory(l, draft)),
    updateCategory: (id, draft) => write((l) => m.updateCategory(l, id, draft)),
    deleteCategory: (id) => write((l) => m.deleteCategory(l, id)),
    createTag: (draft) => write((l) => m.createTag(l, draft)),
    updateTag: (id, draft) => write((l) => m.updateTag(l, id, draft)),
    deleteTag: (id) => write((l) => m.deleteTag(l, id)),
    tagTransactions: (tagId, page, start, end) => read((l) => m.tagTransactions(l, tagId, page, start, end)),
    objectGroups: () => read((l) => m.objectGroupList(l)),
    objectGroupMembers: (id) => read((l, today) => m.objectGroupMembers(l, id, today)),
    updateObjectGroup: (id, title, order) => write((l) => m.updateObjectGroup(l, id, title, order)),
    deleteObjectGroup: (id) => write((l) => m.deleteObjectGroup(l, id)),

    // ---- Budgets ----
    budget: (id) => read((l, today) => m.budget(l, id, today)),
    budgetDraft: (id) => read((l) => m.budgetDraft(l, id)),
    createBudget: (draft) => write((l, today) => m.createBudget(l, draft, today)),
    updateBudget: (id, draft) => write((l, today) => m.updateBudget(l, id, draft, today)),
    deleteBudget: (id) => write((l) => m.deleteBudget(l, id)),
    setBudgetLimit: (budgetId, start, end, amount, currencyCode) =>
      write((l) => m.setBudgetLimit(l, budgetId, start, end, amount, currencyCode)),

    // ---- Subscriptions ----
    subscriptionDraft: (id) => read((l) => m.subscriptionDraft(l, id)),
    createSubscription: (draft) => write((l, today) => m.createSubscription(l, draft, today)),
    updateSubscription: (id, draft) => write((l, today) => m.updateSubscription(l, id, draft, today)),
    deleteSubscription: (id) => write((l) => m.deleteSubscription(l, id)),

    // ---- Piggy banks ----
    piggyBankDraft: (id) => read((l) => m.piggyBankDraft(l, id)),
    createPiggyBank: (draft) => write((l, today) => m.createPiggyBank(l, draft, today)),
    updatePiggyBank: (id, draft) => write((l, today) => m.updatePiggyBank(l, id, draft, today)),
    deletePiggyBank: (id) => write((l) => m.deletePiggyBank(l, id)),

    // ---- Rules ----
    ruleGroups: () => read((l) => rules.ruleGroupList(l)),
    createRuleGroup: (draft) => write((l) => rules.createRuleGroup(l, draft)),
    updateRuleGroup: (id, draft) => write((l) => rules.updateRuleGroup(l, id, draft)),
    deleteRuleGroup: (id) => write((l) => rules.deleteRuleGroup(l, id)),
    rules: () => read((l) => rules.ruleList(l)),
    rule: (id) => read((l) => rules.ruleToDomain(l, rules.requireRule(l, id))),
    createRule: (draft) => write((l, today) => rules.createRule(l, draft, today)),
    updateRule: (id, draft) => write((l, today) => rules.updateRule(l, id, draft, today)),
    deleteRule: (id) => write((l) => rules.deleteRule(l, id)),
    moveRule: (id, delta) => write((l) => rules.moveRule(l, id, delta)),
    setRuleActive: (id, active) => write((l) => rules.setRuleActive(l, id, active)),
    testRule: (id, start, end) => read((l, today) => rules.testRule(l, id, start, end, today)),
    applyRule: (id, start, end) => write((l, today) => rules.applyRule(l, id, start, end, today)),
    testRuleGroup: (id, start, end) => read((l, today) => rules.testRuleGroup(l, id, start, end, today)),
    applyRuleGroup: (id, start, end) => write((l, today) => rules.applyRuleGroup(l, id, start, end, today)),

    // ---- Recurring transactions ----
    recurrences: () => read((l, today) => rec.recurrenceList(l, today)),
    recurrence: (id) => read((l, today) => rec.recurrence(l, id, today)),
    createRecurrence: (draft) => write((l, today) => rec.createRecurrence(l, draft, today)),
    updateRecurrence: (id, draft) => write((l, today) => rec.updateRecurrence(l, id, draft, today)),
    setRecurrenceActive: (id, active) => write((l, today) => rec.setRecurrenceActive(l, id, active, today)),
    deleteRecurrence: (id) => write((l) => rec.deleteRecurrence(l, id)),
    recurrenceTransactions: (id, page) => read((l) => rec.recurrenceTransactions(l, id, page)),
    /**
     * Creates the occurrence's transaction dated now, with the server's rules. Checked first without writing, so a
     * trigger that creates nothing does not make every screen reload.
     */
    async triggerRecurrence(id, date) {
      if (!(await read((l) => rec.canTriggerRecurrence(l, id, date)))) return [];
      return write((l) => rec.triggerRecurrence(l, id, date, store.now()));
    },
  };
}
