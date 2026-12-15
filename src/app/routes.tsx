/*
 * The route table. Every screen is a default export of src/screens/<feature>/<Name>Screen.tsx, loaded lazily, and
 * reads its parameters with useParams / useSearchParams (see paths.ts for the URLs).
 *
 * The lists with a detail (transactions, accounts, budgets, rules) are layout routes: on desktop their children open
 * beside the list (MasterDetail), narrower they replace it. AppShell renders the table with useRoutes.
 */
import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from 'react';
import type { RouteObject } from 'react-router';
import { AppShell } from './AppShell';
import { LoadingState } from '@/ui/components/States';
import { NotFoundScreen } from './NotFound';
import { MasterDetail } from '@/ui/components/MasterDetail';
import { t } from '@/i18n/i18n';

const screen = (load: () => Promise<{ default: ComponentType }>): LazyExoticComponent<ComponentType> => lazy(load);

const Dashboard = screen(() => import('@/screens/dashboard/DashboardScreen'));
const Transactions = screen(() => import('@/screens/transactions/TransactionsScreen'));
const TransactionDetail = screen(() => import('@/screens/transactions/TransactionDetailScreen'));
const TransactionEditor = screen(() => import('@/screens/editor/TransactionEditorScreen'));
const Accounts = screen(() => import('@/screens/accounts/AccountsScreen'));
const AccountDetail = screen(() => import('@/screens/accounts/AccountDetailScreen'));
const AccountEditor = screen(() => import('@/screens/accounts/AccountEditorScreen'));
const Budgets = screen(() => import('@/screens/budgets/BudgetsScreen'));
const BudgetDetail = screen(() => import('@/screens/budgets/BudgetDetailScreen'));
const BudgetEditor = screen(() => import('@/screens/budgets/BudgetEditorScreen'));
const More = screen(() => import('@/screens/more/MoreScreen'));
const Categories = screen(() => import('@/screens/categories/CategoriesScreen'));
const CategoryDetail = screen(() => import('@/screens/categories/CategoryDetailScreen'));
const PiggyBanks = screen(() => import('@/screens/piggybanks/PiggyBanksScreen'));
const PiggyBankEditor = screen(() => import('@/screens/piggybanks/PiggyBankEditorScreen'));
const Subscriptions = screen(() => import('@/screens/subscriptions/SubscriptionsScreen'));
const SubscriptionEditor = screen(() => import('@/screens/subscriptions/SubscriptionEditorScreen'));
const Tags = screen(() => import('@/screens/tags/TagsScreen'));
const TagDetail = screen(() => import('@/screens/tags/TagDetailScreen'));
const ObjectGroups = screen(() => import('@/screens/groups/ObjectGroupsScreen'));
const ObjectGroupDetail = screen(() => import('@/screens/groups/ObjectGroupDetailScreen'));
const Rules = screen(() => import('@/screens/rules/RulesScreen'));
const RuleEditor = screen(() => import('@/screens/rules/RuleEditorScreen'));
const RuleTest = screen(() => import('@/screens/rules/RuleTestScreen'));
const Recurrences = screen(() => import('@/screens/recurrences/RecurrencesScreen'));
const RecurrenceDetail = screen(() => import('@/screens/recurrences/RecurrenceDetailScreen'));
const RecurrenceEditor = screen(() => import('@/screens/recurrences/RecurrenceEditorScreen'));
const Insights = screen(() => import('@/screens/insights/InsightsScreen'));
const CashFlow = screen(() => import('@/screens/cashflow/CashFlowScreen'));
const SpendingCalendar = screen(() => import('@/screens/spending/SpendingCalendarScreen'));
const Templates = screen(() => import('@/screens/templates/TemplatesScreen'));
const Export = screen(() => import('@/screens/export/ExportScreen'));
const Chat = screen(() => import('@/screens/chat/ChatScreen'));
const RuleSuggestions = screen(() => import('@/screens/rules/RuleSuggestionsScreen'));
const Settings = screen(() => import('@/screens/settings/SettingsScreen'));
const About = screen(() => import('@/screens/settings/AboutScreen'));
const Import = screen(() => import('@/screens/import/ImportScreen'));

const el = (C: LazyExoticComponent<ComponentType>) => (
  <Suspense fallback={<LoadingState />}>
    <C />
  </Suspense>
);

// The lists with a detail: layout routes whose children open beside the list on desktop (MasterDetail).
function TransactionsLayout() {
  return <MasterDetail base="/transactions" wideMaster master={el(Transactions)} empty={{ icon: 'ReceiptLong', title: t('web_layout_select_transaction'), text: t('web_layout_select_transaction_text') }} />;
}
function AccountsLayout() {
  return <MasterDetail base="/accounts" master={el(Accounts)} empty={{ icon: 'AccountBalanceWallet', title: t('web_layout_select_account'), text: t('web_layout_select_account_text') }} />;
}
function BudgetsLayout() {
  return <MasterDetail base="/budgets" master={el(Budgets)} empty={{ icon: 'PieChart', title: t('web_layout_select_budget'), text: t('web_layout_select_budget_text') }} />;
}
function RulesLayout() {
  return <MasterDetail base="/rules" master={el(Rules)} empty={{ icon: 'AutoFixHigh', title: t('web_layout_select_rule'), text: t('web_layout_select_rule_text') }} />;
}

/** The transaction editor, also rendered into the desktop side sheet (AppShell). */
const transactionEditorRoutes: RouteObject[] = [
  { path: '/transactions/new', element: el(TransactionEditor) },
  { path: '/transactions/:transactionId/edit', element: el(TransactionEditor) },
];

/** Every screen. AppShell renders them (useRoutes), so the absolute paths here are the URLs. */
export const shellRoutes: RouteObject[] = [
  { path: '/', element: el(Dashboard) },
  {
    path: '/transactions',
    element: <TransactionsLayout />,
    children: [
      { path: 'new', element: el(TransactionEditor) },
      { path: ':transactionId', element: el(TransactionDetail) },
      { path: ':transactionId/edit', element: el(TransactionEditor) },
    ],
  },
  {
    path: '/accounts',
    element: <AccountsLayout />,
    children: [
      { path: 'new', element: el(AccountEditor) },
      { path: ':accountId', element: el(AccountDetail) },
      { path: ':accountId/edit', element: el(AccountEditor) },
    ],
  },
  {
    path: '/budgets',
    element: <BudgetsLayout />,
    children: [
      { path: 'new', element: el(BudgetEditor) },
      { path: ':budgetId', element: el(BudgetDetail) },
      { path: ':budgetId/edit', element: el(BudgetEditor) },
    ],
  },
  { path: '/more', element: el(More) },
  { path: '/categories', element: el(Categories) },
  { path: '/categories/:categoryId', element: el(CategoryDetail) },
  { path: '/piggy-banks', element: el(PiggyBanks) },
  { path: '/piggy-banks/new', element: el(PiggyBankEditor) },
  { path: '/piggy-banks/:piggyBankId/edit', element: el(PiggyBankEditor) },
  { path: '/subscriptions', element: el(Subscriptions) },
  { path: '/subscriptions/new', element: el(SubscriptionEditor) },
  { path: '/subscriptions/:subscriptionId/edit', element: el(SubscriptionEditor) },
  { path: '/tags', element: el(Tags) },
  { path: '/tags/:tagId', element: el(TagDetail) },
  { path: '/groups', element: el(ObjectGroups) },
  { path: '/groups/:groupId', element: el(ObjectGroupDetail) },
  {
    path: '/rules',
    element: <RulesLayout />,
    children: [
      { path: 'new', element: el(RuleEditor) },
      { path: 'test', element: el(RuleTest) },
      { path: ':ruleId/edit', element: el(RuleEditor) },
    ],
  },
  // The AI suggestions need the whole width: a screen of their own, not the rules' pane.
  { path: '/rules/suggestions', element: el(RuleSuggestions) },
  { path: '/chat', element: el(Chat) },
  { path: '/recurrences', element: el(Recurrences) },
  { path: '/recurrences/new', element: el(RecurrenceEditor) },
  { path: '/recurrences/:recurrenceId', element: el(RecurrenceDetail) },
  { path: '/recurrences/:recurrenceId/edit', element: el(RecurrenceEditor) },
  { path: '/insights', element: el(Insights) },
  { path: '/cash-flow', element: el(CashFlow) },
  { path: '/spending-calendar', element: el(SpendingCalendar) },
  { path: '/templates', element: el(Templates) },
  { path: '/export', element: el(Export) },
  { path: '/settings', element: el(Settings) },
  { path: '/about', element: el(About) },
  { path: '/import', element: el(Import) },
  { path: '*', element: <NotFoundScreen /> },
];

/** The router matches every URL to the shell, which renders the screens (see AppShell). */
export const appRoutes: RouteObject[] = [{ path: '*', element: <AppShell routes={shellRoutes} sheetRoutes={transactionEditorRoutes} /> }];
