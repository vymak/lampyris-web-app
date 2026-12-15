/*
 * The dashboard's list and chart sections (Android: ui/dashboard/DashboardSections.kt): accounts, income and
 * expenses, expenses by category, budgets, upcoming payments and recent transactions.
 */
import { useEffect, useMemo, useState } from 'react';
import type { LoadState } from '@/app/data';
import type { Account, Currency, TransactionGroup } from '@/domain/models';
import { formatDateShort, formatMonthShort, formatRelativeDays } from '@/format/date';
import { formatMaskedMoney, formatMoney, formatMoneyCompact, formatPercent } from '@/format/money';
import { t, tp } from '@/i18n/i18n';
import { daysBetween, type LocalDate } from '@/lib/dates';
import { Big, toChartNumber } from '@/lib/decimal';
import { Icon } from '@/ui/Icon';
import { BarChart, CHART_OTHER, CHART_PALETTE, ChartLegend, DonutChart } from '@/ui/charts/Charts';
import { BudgetProgressBar } from '@/ui/charts/Progress';
import { Button, IconButton } from '@/ui/components/Buttons';
import { Card, CircleIcon, SectionHeader } from '@/ui/components/Cards';
import { MoneyText, useHideAmounts, useMoneyString } from '@/ui/components/Money';
import { Skeleton, SkeletonList } from '@/ui/components/States';
import { TransactionListItem } from '@/ui/components/TransactionList';
import { accountIconOf, accountSubtitle } from '@/ui/components/labels';
import { otherSliceLabel, percentageShares, shareFractions } from '@/screens/insights/insightsBreakdown';
import { OmittedCurrenciesNote, InlineLegend, SectionContent, SectionError, SectionMessage, SkeletonRows } from './DashboardCommon';
import {
  MAX_UPCOMING_SHOWN, budgetOverspent, budgetRatio, budgetRemaining, cashFlowCurrentNet, dashboardBudgetsEmpty, shortAccountNumber,
  type BudgetProgress, type CashFlowData, type CategoryBreakdown, type DashboardBudgets, type UnlimitedBudget, type UpcomingPayment,
} from './dashboardMappers';

// ---------------------------------------------------------------------------------------------------------------
// Accounts

/** "Účty": a horizontal row of compact cards of the active asset accounts. */
export function AccountsSection({ state, onOpenAccount, onOpenAllAccounts, onRetry }: {
  state: LoadState<Account[]>;
  onOpenAccount: (id: string) => void;
  onOpenAllAccounts: () => void;
  onRetry: () => void;
}) {
  return (
    <section className="dash-section dash-span">
      <SectionHeader title={t('common_accounts')} actionLabel={t('common_all')} onAction={onOpenAllAccounts} />
      <SectionContent
        state={state}
        onRetry={onRetry}
        loading={
          <div className="dash-accounts" aria-busy="true">
            {Array.from({ length: 3 }, (_, i) => (
              <Skeleton key={i} width={172} height={136} radius={16} style={{ flex: '0 0 auto' }} />
            ))}
          </div>
        }
        error={(e) => (
          <Card>
            <SectionError error={e} onRetry={onRetry} />
          </Card>
        )}
      >
        {(accounts) =>
          accounts.length === 0 ? (
            <Card>
              <SectionMessage icon="AccountBalanceWallet" text={t('dashboard_accounts_empty')} />
            </Card>
          ) : (
            <div className="dash-accounts">
              {accounts.map((account) => (
                <AccountCard key={account.id} account={account} onClick={() => onOpenAccount(account.id)} />
              ))}
            </div>
          )
        }
      </SectionContent>
    </section>
  );
}

function accountSubtitleUnlessName(account: Account): string | null {
  const subtitle = accountSubtitle(account);
  return subtitle.toLowerCase() === account.name.trim().toLowerCase() ? null : subtitle;
}

function AccountCard({ account, onClick }: { account: Account; onClick: () => void }) {
  return (
    <Card className="dash-account" onClick={onClick} ariaLabel={account.name}>
      <CircleIcon icon={accountIconOf(account)} size={40} />
      <div className="title-small ellipsis" style={{ marginTop: 12 }}>{account.name}</div>
      {/* The role, unless it repeats the name; then the account number. An empty line keeps the balances aligned. */}
      <div className="body-small on-surface-variant ellipsis" style={{ minHeight: 16 }}>
        {accountSubtitleUnlessName(account) ?? shortAccountNumber(account) ?? ''}
      </div>
      <MoneyText
        amount={account.balance}
        currency={account.currency}
        className="amount-list"
        color={account.balance.lt(0) ? 'var(--expense)' : undefined}
        style={{ display: 'block', marginTop: 8 }}
      />
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Income and expenses

const CASH_FLOW_CHART_HEIGHT = 200;

/** Axis labels and tooltips of money charts; empty axis and masked tooltips while amounts are hidden. */
export function useChartFormatters(currency: Currency | null) {
  const hidden = useHideAmounts();
  return {
    yLabel: (v: number) => (hidden ? '' : formatMoneyCompact(v)),
    tooltip: (v: number) => (hidden || !Number.isFinite(v) || !currency ? formatMaskedMoney(currency) : formatMoney(new Big(v), currency)),
  };
}

/** "Příjmy a výdaje": bars of up to the last six months and this month's net; "Detail" opens the cash flow. */
export function CashFlowSection({ state, onRetry, onOpenCashFlow }: { state: LoadState<CashFlowData | null>; onRetry: () => void; onOpenCashFlow: () => void }) {
  return (
    <section className="dash-section">
      <SectionHeader title={t('dashboard_cash_flow_title')} actionLabel={t('dashboard_cash_flow_open')} onAction={onOpenCashFlow} />
      <Card className="dash-card">
        <SectionContent state={state} onRetry={onRetry} loading={<Skeleton height={CASH_FLOW_CHART_HEIGHT} radius={12} />}>
          {(data) =>
            !data || !(data.earned.some((v) => !v.eq(0)) || data.spent.some((v) => !v.eq(0))) ? (
              <SectionMessage icon="BarChart" text={t('dashboard_cash_flow_empty')} />
            ) : (
              <CashFlowChart data={data} />
            )
          }
        </SectionContent>
      </Card>
    </section>
  );
}

function CashFlowChart({ data }: { data: CashFlowData }) {
  const income = t('common_income');
  const expense = t('common_expenses');
  const fmt = useChartFormatters(data.currency);
  const groups = data.months.map((month, i) => ({
    label: formatMonthShort(month),
    values: [toChartNumber(data.earned[i]), toChartNumber(data.spent[i])],
  }));
  return (
    <div className="stack">
      <BarChart
        groups={groups}
        seriesColors={['var(--income)', 'var(--expense)']}
        seriesLabels={[income, expense]}
        yLabelFormatter={fmt.yLabel}
        tooltipFormatter={fmt.tooltip}
        height={CASH_FLOW_CHART_HEIGHT}
      />
      <div style={{ marginTop: 8 }}>
        <InlineLegend items={[{ label: income, color: 'var(--income)' }, { label: expense, color: 'var(--expense)' }]} />
      </div>
      <hr className="lp-divider" style={{ margin: '12px 0' }} />
      <div className="row gap-12">
        <span className="grow body-medium on-surface-variant">{t('dashboard_cash_flow_net')}</span>
        <MoneyText amount={cashFlowCurrentNet(data)} currency={data.currency} className="amount-list" colorBySign showPlusSign />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Expenses by category

const DONUT_SIZE = 220;

/** "Výdaje podle kategorií": donut of this month's expenses with a linked, selectable legend; "Vše" opens categories. */
export function CategoriesSection({ state, onOpenCategory, onOpenCategories, onRetry }: {
  state: LoadState<CategoryBreakdown | null>;
  onOpenCategory: (id: string) => void;
  onOpenCategories: () => void;
  onRetry: () => void;
}) {
  return (
    <section className="dash-section">
      <SectionHeader title={t('dashboard_categories_title')} actionLabel={t('common_all')} onAction={onOpenCategories} />
      <Card className="dash-card">
        <SectionContent
          state={state}
          onRetry={onRetry}
          loading={
            <div className="stack gap-12" style={{ alignItems: 'center' }} aria-busy="true">
              <Skeleton width={176} height={176} radius={88} style={{ margin: '8px 0' }} />
              {Array.from({ length: 3 }, (_, i) => (
                <Skeleton key={i} height={20} radius={4} />
              ))}
            </div>
          }
        >
          {(data) =>
            data === null ? (
              <SectionMessage icon="PieChart" text={t('dashboard_categories_empty')} />
            ) : (
              <div className="stack">
                <CategoryDonut data={data} onOpenCategory={onOpenCategory} />
                {data.omittedCurrencies.length > 0 ? <OmittedCurrenciesNote currencyCode={data.currency.code} /> : null}
              </div>
            )
          }
        </SectionContent>
      </Card>
    </section>
  );
}

function CategoryDonut({ data, onOpenCategory }: { data: CategoryBreakdown; onOpenCategory: (id: string) => void }) {
  const money = useMoneyString();
  const [selected, setSelected] = useState<number | null>(null);
  useEffect(() => setSelected(null), [data]);
  const otherLabel = otherSliceLabel(data.slices.filter((s) => !s.isOther).map((s) => s.name));
  const colors = data.slices.map((s, i) => (s.isOther ? CHART_OTHER : CHART_PALETTE[i % CHART_PALETTE.length]));
  const labels = data.slices.map((s) => (s.isOther ? otherLabel : s.name));
  const values = useMemo(() => data.slices.map((s) => toChartNumber(s.amount)), [data]);
  const shares = useMemo(() => shareFractions(values), [values]);
  const percents = useMemo(() => percentageShares(values), [values]);
  const index = selected !== null && selected < data.slices.length ? selected : null;
  const selectedSlice = index !== null ? data.slices[index] : null;

  return (
    <div className="stack" style={{ alignItems: 'center' }}>
      <div style={{ padding: '8px 0' }}>
        <DonutChart
          slices={data.slices.map((_, i) => ({ label: labels[i], value: values[i], color: colors[i] }))}
          size={DONUT_SIZE}
          thickness={28}
          selectedIndex={index}
          onSliceSelected={setSelected}
          center={() => (
            <div className="stack" style={{ alignItems: 'center', gap: 2, maxWidth: '100%' }}>
              <span className="label-medium on-surface-variant clamp-2">{index === null ? t('common_spent') : labels[index]}</span>
              <DonutAmountText amount={index === null ? data.total : data.slices[index].amount} currency={data.currency} />
              {index !== null ? (
                <span className="label-small on-surface-variant tnum">
                  {percents[index] === 0 ? t('charts_percent_below', 1) : t('charts_percent', percents[index])}
                </span>
              ) : null}
            </div>
          )}
        />
      </div>
      <div style={{ width: '100%', marginTop: 8 }}>
        <ChartLegend
          items={data.slices.map((s, i) => ({ label: labels[i], color: colors[i], valueText: money(s.amount, data.currency), share: shares[i] }))}
          selectedIndex={index}
          onItemClick={(i) => setSelected(index === i ? null : i)}
        />
      </div>
      {selectedSlice?.id ? (
        <Button variant="tonal" className="mt-8" onClick={() => onOpenCategory(selectedSlice.id!)} style={{ maxWidth: '100%' }}>
          <span className="ellipsis">{t('dashboard_categories_open', selectedSlice.name)}</span>
          <Icon icon="ChevronRight" size={18} />
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The amount in the donut hole, in the first form that fits: the full amount in title-medium, then title-small, then
 * compact ("8,6 tis. Kč"). Never cut off; screen readers get the full amount.
 */
function DonutAmountText({ amount, currency }: { amount: Big; currency: Currency }) {
  const hidden = useHideAmounts();
  const full = hidden ? formatMaskedMoney(currency) : formatMoney(amount, currency);
  const compact = hidden ? full : formatMoneyCompact(amount, currency);
  const [text, size] = full.length <= 14 ? [full, 16] : full.length <= 17 ? [full, 14] : compact.length <= 15 ? [compact, 14] : [compact, 13];
  return (
    <span className="tnum" style={{ fontSize: size, lineHeight: 1.4, fontWeight: 600, whiteSpace: 'nowrap' }} aria-label={hidden ? t('common_hidden_amount') : full}>
      {text}
    </span>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Budgets

/**
 * "Rozpočty": the most consumed budgets with a limit this month, each with an edit button for its amount, and a few
 * budgets without a limit with "Nastavit limit" (both through onEditLimit, which opens the limit sheet).
 */
export function BudgetsSection({ state, onOpenBudget, onRetry, onEditLimit }: {
  state: LoadState<DashboardBudgets>;
  onOpenBudget: (id: string) => void;
  onRetry: () => void;
  onEditLimit: (id: string) => void;
}) {
  return (
    <section className="dash-section">
      <SectionHeader title={t('common_budgets')} />
      <Card padding="none" className="dash-card dash-list-card">
        <SectionContent
          state={state}
          onRetry={onRetry}
          loading={<SkeletonRows rows={3} />}
          error={(e) => (
            <div style={{ padding: 16 }}>
              <SectionError error={e} onRetry={onRetry} />
            </div>
          )}
        >
          {(budgets) => (
            <div className="stack">
              {budgets.limited.length === 0 ? (
                <div style={{ padding: '8px 16px' }}>
                  <SectionMessage icon="DonutLarge" text={t(dashboardBudgetsEmpty(budgets) ? 'dashboard_budgets_none' : 'dashboard_budgets_empty')} />
                </div>
              ) : null}
              {budgets.limited.map((b) => (
                <BudgetRow key={b.budgetId} budget={b} onClick={() => onOpenBudget(b.budgetId)} onEditLimit={() => onEditLimit(b.budgetId)} />
              ))}
              {budgets.unlimited.length > 0 ? (
                <>
                  {budgets.limited.length > 0 ? <hr className="lp-divider" style={{ margin: '4px 16px' }} /> : null}
                  <h3 className="label-large on-surface-variant" style={{ margin: 0, padding: '8px 16px 0' }}>{t('dashboard_budgets_without_limit')}</h3>
                  {budgets.unlimited.map((b) => (
                    <UnlimitedBudgetRow key={b.budgetId} budget={b} onClick={() => onOpenBudget(b.budgetId)} onSetLimit={() => onEditLimit(b.budgetId)} />
                  ))}
                  {budgets.moreUnlimited > 0 ? <div className="dash-more">{tp('dashboard_budgets_more_unlimited', budgets.moreUnlimited)}</div> : null}
                </>
              ) : null}
            </div>
          )}
        </SectionContent>
      </Card>
    </section>
  );
}

function BudgetRow({ budget, onClick, onEditLimit }: { budget: BudgetProgress; onClick: () => void; onEditLimit: () => void }) {
  const money = useMoneyString();
  const ratio = budgetRatio(budget);
  const overspent = budgetOverspent(budget);
  const remaining = budgetRemaining(budget);
  const remainingText = overspent
    ? t('dashboard_budget_overspent', money(remaining.neg(), budget.currency))
    : t('dashboard_budget_left', money(remaining, budget.currency));
  const fraction = Number.isFinite(ratio) ? ratio : 1;
  return (
    <div
      className="dash-budget-row"
      role="button"
      tabIndex={0}
      title={t('common_open_detail')}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onClick();
        }
      }}
    >
      <div className="row gap-12">
        <span className="grow title-small ellipsis">{budget.name}</span>
        <span className="label-large tnum" style={{ color: overspent ? 'var(--error)' : 'var(--on-surface-variant)', whiteSpace: 'nowrap' }}>{remainingText}</span>
        <IconButton
          icon="Edit"
          size={20}
          label={t('dashboard_budget_edit_limit', budget.name)}
          style={{ marginRight: -12, color: 'var(--on-surface-variant)' }}
          onClick={(e) => {
            e.stopPropagation();
            onEditLimit();
          }}
        />
      </div>
      <BudgetProgressBar fraction={overspent && fraction <= 1 ? 1.0001 : fraction} label={budget.name} />
      <div className="row gap-12" style={{ marginTop: 6 }}>
        <span className="grow body-small on-surface-variant tnum ellipsis">
          {t('dashboard_budget_spent_of', money(budget.spent, budget.currency), money(budget.limit, budget.currency))}
        </span>
        {Number.isFinite(ratio) ? (
          <span className="label-medium tnum" style={{ color: overspent ? 'var(--error)' : 'var(--on-surface-variant)' }}>{formatPercent(ratio * 100)}</span>
        ) : null}
      </div>
    </div>
  );
}

/** A budget without a limit this month: name, what was spent and a "Nastavit limit" button. */
function UnlimitedBudgetRow({ budget, onClick, onSetLimit }: { budget: UnlimitedBudget; onClick: () => void; onSetLimit: () => void }) {
  const money = useMoneyString();
  const spent = budget.spent;
  return (
    <div className="lp-list-item plain dash-row" role="button" tabIndex={0} onClick={onClick} title={t('common_open_detail')}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onClick();
        }
      }}
    >
      <CircleIcon icon="DonutLarge" />
      <span className="lp-list-item-text">
        <span className="lp-list-item-headline">{budget.name}</span>
        <span className="lp-list-item-supporting tnum">
          {spent && !spent.amount.eq(0) ? t('dashboard_budget_unlimited_spent', money(spent.amount, spent.currency)) : t('dashboard_budget_unlimited_nothing')}
        </span>
      </span>
      <Button
        variant="tonal"
        aria-label={t('dashboard_budget_set_limit_description', budget.name)}
        onClick={(e) => {
          e.stopPropagation();
          onSetLimit();
        }}
      >
        {t('dashboard_budget_set_limit')}
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Upcoming payments

/** "Nadcházející platby": unpaid subscription payments of the next 30 days. */
export function UpcomingSection({ state, today, onOpenSubscriptions, onRetry }: {
  state: LoadState<UpcomingPayment[]>;
  today: LocalDate;
  onOpenSubscriptions: () => void;
  onRetry: () => void;
}) {
  return (
    <section className="dash-section">
      <SectionHeader title={t('dashboard_upcoming_title')} actionLabel={t('common_all')} onAction={onOpenSubscriptions} />
      <Card padding="none" className="dash-card dash-list-card">
        <SectionContent
          state={state}
          onRetry={onRetry}
          loading={<SkeletonList rows={3} />}
          error={(e) => (
            <div style={{ padding: 16 }}>
              <SectionError error={e} onRetry={onRetry} />
            </div>
          )}
        >
          {(payments) =>
            payments.length === 0 ? (
              <div style={{ padding: '8px 16px' }}>
                <SectionMessage icon="EventAvailable" text={t('dashboard_upcoming_empty')} />
              </div>
            ) : (
              <div className="stack">
                {payments.slice(0, MAX_UPCOMING_SHOWN).map((p) => (
                  <UpcomingRow key={`${p.subscriptionId}-${p.date}`} payment={p} today={today} onClick={onOpenSubscriptions} />
                ))}
                {payments.length > MAX_UPCOMING_SHOWN ? <div className="dash-more">{tp('dashboard_upcoming_more', payments.length - MAX_UPCOMING_SHOWN)}</div> : null}
              </div>
            )
          }
        </SectionContent>
      </Card>
    </section>
  );
}

function UpcomingRow({ payment, today, onClick }: { payment: UpcomingPayment; today: LocalDate; onClick: () => void }) {
  const soon = daysBetween(today, payment.date) <= 1;
  const relative = formatRelativeDays(payment.date, today);
  const whenText = `${relative.charAt(0).toUpperCase()}${relative.slice(1)} · ${formatDateShort(payment.date)}`;
  return (
    <button type="button" className="lp-list-item dash-row" onClick={onClick} title={t('common_open_detail')}>
      <CircleIcon
        icon="EventRepeat"
        background={soon ? 'var(--warning-container)' : 'var(--secondary-container)'}
        color={soon ? 'var(--on-warning-container)' : 'var(--on-secondary-container)'}
      />
      <span className="lp-list-item-text">
        <span className="lp-list-item-headline">{payment.name}</span>
        <span className="lp-list-item-supporting" style={soon ? { color: 'var(--warning)' } : undefined}>{whenText}</span>
      </span>
      <span className="lp-list-item-trailing">
        <MoneyText amount={payment.amount} currency={payment.currency} type="WITHDRAWAL" className="amount-list" />
      </span>
    </button>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Recent transactions

/** "Poslední transakce": the newest transactions with the shared list item. */
export function RecentTransactionsSection({ state, onOpenTransaction, onOpenAllTransactions, onRetry }: {
  state: LoadState<TransactionGroup[]>;
  onOpenTransaction: (id: string) => void;
  onOpenAllTransactions: () => void;
  onRetry: () => void;
}) {
  return (
    <section className="dash-section dash-span">
      <SectionHeader title={t('dashboard_recent_title')} actionLabel={t('common_all')} onAction={onOpenAllTransactions} />
      <Card padding="none" className="dash-card dash-list-card">
        <SectionContent
          state={state}
          onRetry={onRetry}
          loading={<SkeletonList rows={4} />}
          error={(e) => (
            <div style={{ padding: 16 }}>
              <SectionError error={e} onRetry={onRetry} />
            </div>
          )}
        >
          {(groups) =>
            groups.length === 0 ? (
              <div style={{ padding: '8px 16px' }}>
                <SectionMessage icon="ReceiptLong" text={t('dashboard_recent_empty')} />
              </div>
            ) : (
              <div className="stack">
                {groups.map((g) => (
                  <TransactionListItem key={g.id} group={g} showDate onClick={() => onOpenTransaction(g.id)} />
                ))}
              </div>
            )
          }
        </SectionContent>
      </Card>
    </section>
  );
}
