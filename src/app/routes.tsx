/*
 * The route table. Every screen is a default export of src/screens/<feature>/<Name>Screen.tsx, loaded lazily, and
 * reads its parameters with useParams / useSearchParams (see paths.ts for the URLs).
 */
import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from 'react';
import type { RouteObject } from 'react-router';
import { AppShell } from './AppShell';
import { LoadingState } from '@/ui/components/States';
import { NotFoundScreen } from './NotFound';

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

const el = (C: LazyExoticComponent<ComponentType>) => (
  <Suspense fallback={<LoadingState />}>
    <C />
  </Suspense>
);

export const appRoutes: RouteObject[] = [
  {
    element: <AppShell />,
    children: [
      { path: '/', element: el(Dashboard) },
      { path: '/transactions', element: el(Transactions) },
      { path: '/transactions/new', element: el(TransactionEditor) },
      { path: '/transactions/:transactionId', element: el(TransactionDetail) },
      { path: '/transactions/:transactionId/edit', element: el(TransactionEditor) },
      { path: '/accounts', element: el(Accounts) },
      { path: '/accounts/new', element: el(AccountEditor) },
      { path: '/accounts/:accountId', element: el(AccountDetail) },
      { path: '/accounts/:accountId/edit', element: el(AccountEditor) },
      { path: '/budgets', element: el(Budgets) },
      { path: '/budgets/new', element: el(BudgetEditor) },
      { path: '/budgets/:budgetId', element: el(BudgetDetail) },
      { path: '/budgets/:budgetId/edit', element: el(BudgetEditor) },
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
      { path: '/rules', element: el(Rules) },
      { path: '/rules/new', element: el(RuleEditor) },
      { path: '/rules/test', element: el(RuleTest) },
      { path: '/rules/suggestions', element: el(RuleSuggestions) },
      { path: '/chat', element: el(Chat) },
      { path: '/rules/:ruleId/edit', element: el(RuleEditor) },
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
      { path: '*', element: <NotFoundScreen /> },
    ],
  },
];
