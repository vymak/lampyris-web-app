/*
 * The dashboard ("Přehled", Android: ui/dashboard/DashboardScreen.kt + DashboardViewModel.kt): net worth with a
 * 30-day trend, KPI tiles, accounts, income vs expenses, spending pace, expenses by category, top merchants, budgets
 * (with the quick limit sheet), upcoming payments and the latest transactions. Each section loads on its own, so one
 * failing endpoint only fails its own card; every write anywhere reloads them silently (useLoad).
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useAiReady } from '@/app/ai';
import { useLoad, type LoadState } from '@/app/data';
import { paths } from '@/app/paths';
import { formatMonthYear } from '@/format/date';
import { t } from '@/i18n/i18n';
import { addDays } from '@/lib/dates';
import { updateSettings, useSettings } from '@/data/settings';
import { Fab, IconButton } from '@/ui/components/Buttons';
import { Screen } from '@/ui/components/Screen';
import { useIsDesktop } from '@/ui/useMediaQuery';
import { toggleChatPanel } from '@/screens/chat/chatPanelStore';
import { useSnackbar } from '@/ui/components/Snackbar';
import { loadWithdrawals, addMonthsTo, monthEnd, monthOfDate, monthStart } from '@/screens/spending/spendingDays';
import { paceIsEmpty, spendingPaceData, type SpendingPaceData } from '@/screens/spending/spendingPace';
import { BudgetLimitDialog } from './BudgetLimitDialog';
import { primaryOrNull, useOnceVisible, useToday } from './DashboardCommon';
import { KpiGrid, NetWorthHero } from './DashboardHero';
import { SpendingPaceSection } from './DashboardPace';
import { AccountsSection, BudgetsSection, CashFlowSection, CategoriesSection, RecentTransactionsSection, UpcomingSection } from './DashboardSections';
import { TopMerchantsSection } from './DashboardTopMerchants';
import { InstallHint } from '@/pwa/PwaUi';
import { PaletteSearchButton } from '@/screens/palette/SearchButtons';
import {
  CASH_FLOW_MONTHS, TREND_DAYS, UPCOMING_DAYS, balanceTrend, cashFlowData, categoryBreakdown, dashboardAccounts, dashboardBudgets,
  recentTransactions, summaryData, topMerchants, upcomingPayments,
} from './dashboardMappers';

const LOADING: LoadState<never> = { status: 'loading' };

/** The FAB shows its label while the top of the dashboard is in view (Android: first list item visible). */
function useNearTop(threshold = 160): boolean {
  const [nearTop, setNearTop] = useState(true);
  useEffect(() => {
    const onScroll = () => setNearTop(window.scrollY < threshold);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [threshold]);
  return nearTop;
}

export default function DashboardScreen() {
  const navigate = useNavigate();
  const snackbar = useSnackbar();
  const settings = useSettings();
  const aiReady = useAiReady();
  const desktop = useIsDesktop();
  const today = useToday();
  const month = monthOfDate(today);
  const start = monthStart(month);
  const end = monthEnd(month);

  const summary = useLoad(async (s) => {
    const [data, primary] = await Promise.all([s.firefly.summary(start, end), primaryOrNull(s)]);
    return summaryData(data, primary);
  }, [today]);
  const trend = useLoad(async (s) => {
    const [series, primary] = await Promise.all([s.firefly.accountBalanceHistory(addDays(today, -TREND_DAYS), today, '1D'), primaryOrNull(s)]);
    return balanceTrend(series, primary);
  }, [today]);
  const accounts = useLoad(async (s) => dashboardAccounts(await s.firefly.accounts('asset')), [today]);
  const cashFlow = useLoad(
    async (s) => cashFlowData(await s.firefly.incomeExpenseHistory(monthStart(addMonthsTo(month, -(CASH_FLOW_MONTHS - 1))), today, '1M'), month),
    [today],
  );
  // The spending pace pages through two months of withdrawals: it loads only once its card has been in view.
  const [paceRequested, setPaceRequested] = useState(false);
  const paceRef = useOnceVisible<HTMLElement>(() => setPaceRequested(true));
  const pace = useLoad(async (s): Promise<SpendingPaceData | null> => {
    if (!paceRequested) return null;
    const [loaded, primary] = await Promise.all([loadWithdrawals(s.firefly, monthStart(addMonthsTo(month, -1)), today), primaryOrNull(s)]);
    const data = spendingPaceData(loaded.groups, today, primary, loaded.complete);
    return paceIsEmpty(data.all) ? null : data;
  }, [today, paceRequested]);
  const categories = useLoad(async (s) => {
    const [items, primary] = await Promise.all([s.firefly.expensesByCategory(start, end), primaryOrNull(s)]);
    return categoryBreakdown(items, primary);
  }, [today]);
  const merchants = useLoad(async (s) => {
    const [items, primary] = await Promise.all([s.extras.expensesByCounterparty(start, end), primaryOrNull(s)]);
    return topMerchants(items, primary);
  }, [today]);
  const budgets = useLoad(async (s) => {
    const [items, primary] = await Promise.all([s.firefly.budgets(start, end), primaryOrNull(s)]);
    return dashboardBudgets(items, primary);
  }, [today]);
  const upcoming = useLoad(async (s) => {
    const until = addDays(today, UPCOMING_DAYS);
    return upcomingPayments(await s.firefly.subscriptions(today, until), today, until);
  }, [today]);
  const recent = useLoad(async (s) => recentTransactions((await s.firefly.transactions(1)).items), [today]);

  // Budget whose amount for the current month is being edited.
  const [limitBudgetId, setLimitBudgetId] = useState<string | null>(null);
  const limitBudget = limitBudgetId ? budgets.data?.byId.get(limitBudgetId) ?? null : null;
  useEffect(() => {
    // The budget is no longer there (deleted elsewhere): drop the request.
    if (limitBudgetId && budgets.data && !budgets.data.byId.has(limitBudgetId)) setLimitBudgetId(null);
  }, [limitBudgetId, budgets.data]);

  const nearTop = useNearTop();
  const hide = settings.hideAmounts;

  const sections: ReactNode[] = [
    <NetWorthHero key="hero" summary={summary.state} trend={trend.state} onRetry={() => summary.reload()} />,
    <KpiGrid key="kpi" summary={summary.state} onOpenSubscriptions={() => navigate(paths.subscriptions())} />,
    <AccountsSection
      key="accounts"
      state={accounts.state}
      onOpenAccount={(id) => navigate(paths.account(id))}
      onOpenAllAccounts={() => navigate(paths.accounts())}
      onRetry={() => accounts.reload()}
    />,
    <CashFlowSection key="cash-flow" state={cashFlow.state} onRetry={() => cashFlow.reload()} onOpenCashFlow={() => navigate(paths.cashFlow())} />,
    <SpendingPaceSection
      key="pace"
      sectionRef={paceRef}
      state={paceRequested ? pace.state : LOADING}
      excludeSubscriptions={settings.paceExcludesSubscriptions}
      onExcludeSubscriptionsChange={(exclude) => updateSettings({ paceExcludesSubscriptions: exclude })}
      onRetry={() => pace.reload()}
      onOpenCalendar={() => navigate(paths.spendingCalendar())}
    />,
    <CategoriesSection
      key="categories"
      state={categories.state}
      onOpenCategory={(id) => navigate(paths.category(id))}
      onOpenCategories={() => navigate(paths.categories())}
      onRetry={() => categories.reload()}
    />,
    <TopMerchantsSection
      key="merchants"
      state={merchants.state}
      onOpenAccount={(id) => navigate(paths.account(id))}
      onOpenInsights={() => navigate(paths.insights())}
      onRetry={() => merchants.reload()}
    />,
    <BudgetsSection
      key="budgets"
      state={budgets.state}
      onOpenBudget={(id) => navigate(paths.budget(id))}
      onRetry={() => budgets.reload()}
      onEditLimit={setLimitBudgetId}
    />,
    <UpcomingSection
      key="upcoming"
      state={upcoming.state}
      today={today}
      onOpenSubscriptions={() => navigate(paths.subscriptions())}
      onRetry={() => upcoming.reload()}
    />,
    <RecentTransactionsSection
      key="recent"
      state={recent.state}
      onOpenTransaction={(id) => navigate(paths.transaction(id))}
      onOpenAllTransactions={() => navigate(paths.transactions())}
      onRetry={() => recent.reload()}
    />,
  ];

  return (
    <Screen
      title={t('dashboard_title')}
      subtitle={formatMonthYear(month, true)}
      wide
      actions={
        <>
          {/* Quick search (web only): the palette also on phones and tablets. */}
          <PaletteSearchButton />
          {aiReady ? <IconButton icon="AutoAwesome" label={t('dashboard_open_chat')} tone="on-surface" onClick={() => (desktop ? toggleChatPanel() : navigate(paths.chat()))} /> : null}
          <IconButton
            icon={hide ? 'VisibilityOff' : 'Visibility'}
            label={t(hide ? 'common_show_amounts' : 'common_hide_amounts')}
            tone="on-surface"
            aria-pressed={hide}
            onClick={() => updateSettings({ hideAmounts: !hide })}
          />
        </>
      }
      fab={<Fab amber label={nearTop ? t('common_add') : t('dashboard_add_transaction')} extended={nearTop} to={paths.newTransaction()} desktopHidden />}
    >
      <InstallHint />
      <div className="dash-grid">{sections}</div>
      {limitBudget ? (
        <BudgetLimitDialog
          key={limitBudget.id}
          budget={limitBudget}
          start={start}
          end={end}
          onDismiss={() => setLimitBudgetId(null)}
          onSaved={() => {
            setLimitBudgetId(null);
            snackbar.show(t('dashboard_budget_limit_changed'));
          }}
        />
      ) : null}
    </Screen>
  );
}
