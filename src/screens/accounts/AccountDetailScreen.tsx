/*
 * Detail of one account (Android: ui/accounts/AccountDetailScreen.kt): balance header with IBAN / account number,
 * balance history chart with its range, details and the account's transactions (paged, infinite scroll, amounts from
 * the account's view). Asset and liability accounts get a "Nová transakce" FAB; the four editable families get an
 * edit action in the top bar (the editor also deletes the account, with the strong warning).
 */
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { Account } from '@/domain/models';
import { useInView, useLoad, usePagedTransactions } from '@/app/data';
import { paths } from '@/app/paths';
import { formatDate, formatDateShort, formatMonthShort, formatRelativeDays } from '@/format/date';
import { formatMaskedMoney, formatMoney, formatMoneyCompact } from '@/format/money';
import { t } from '@/i18n/i18n';
import { dateOf, today } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import { Icon, type IconName } from '@/ui/Icon';
import { LineChart } from '@/ui/charts/Charts';
import { Button, Fab, IconButton } from '@/ui/components/Buttons';
import { HeroCard, InfoBanner, SectionHeader } from '@/ui/components/Cards';
import { MoneyText, useHideAmounts } from '@/ui/components/Money';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState, Skeleton, SkeletonList } from '@/ui/components/States';
import { DayHeader, TransactionListItem } from '@/ui/components/TransactionList';
import { errorMessage } from '@/ui/components/errors';
import { accountRoleLabel, accountTypeLabel, liabilityTypeLabel } from '@/ui/components/labels';
import { EDITABLE_ACCOUNT_TYPES } from './accountEditorLogic';
import {
  BALANCE_RANGES, type BalanceHistory, type BalanceRange, balanceRangePeriod, balanceRangeStart, currencyText,
  dayTotalOnAccount, formatIban, groupByDay, historyChange, toBalanceHistory,
} from './accountsModel';
import { AccountTypeIcon, accountKindText, liabilityDirectionLabel } from './accountsUi';
import type { LoadState } from '@/app/data';
import './accounts.css';

const RANGE_LABELS: Record<BalanceRange, [string, string]> = {
  ONE_MONTH: ['accounts_range_1m', 'accounts_range_1m_description'],
  THREE_MONTHS: ['accounts_range_3m', 'accounts_range_3m_description'],
  SIX_MONTHS: ['accounts_range_6m', 'accounts_range_6m_description'],
  ONE_YEAR: ['accounts_range_1y', 'accounts_range_1y_description'],
};

export default function AccountDetailScreen() {
  const { accountId = '' } = useParams();
  const navigate = useNavigate();
  const snackbar = useSnackbar();
  const [range, setRange] = useState<BalanceRange>('THREE_MONTHS');

  const account = useLoad((s) => s.firefly.account(accountId), [accountId]);
  const chart = useLoad(
    async (s) => {
      const end = today();
      const series = await s.firefly.accountBalanceHistory(balanceRangeStart(range, end), end, balanceRangePeriod(range), [accountId]);
      return toBalanceHistory(series, accountId);
    },
    [accountId, range],
  );
  const transactions = usePagedTransactions((s, page) => s.firefly.accountTransactions(accountId, page), [accountId]);

  const data = account.data;
  const canAddTransaction = !!data && (data.type === 'ASSET' || data.type === 'LIABILITY');
  // Only the four families the API can store are editable (not cash, initial balance or reconciliation accounts).
  const canEdit = !!data && EDITABLE_ACCOUNT_TYPES.includes(data.type);

  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => snackbar.show(t('common_copied')),
      () => undefined,
    );
  };

  return (
    <Screen
      title={data?.name ?? ''}
      onBack={() => navigate(-1)}
      actions={
        canEdit ? (
          <>
            {data.type === 'ASSET' ? <IconButton icon="Verified" label={t('web_reconcile_action')} tone="on-surface" onClick={() => navigate(paths.reconcile(accountId))} /> : null}
            <IconButton icon="Edit" label={t('accounts_detail_edit')} tone="on-surface" onClick={() => navigate(paths.editAccount(accountId), { state: { fromDetail: true } })} />
          </>
        ) : undefined
      }
      fab={canAddTransaction ? <Fab amber label={t('accounts_detail_new_transaction')} to={paths.newTransaction({ accountId })} /> : undefined}
    >
      {data ? (
        <div className="stack gap-16" style={{ paddingTop: 8 }}>
          <AccountHeaderCard account={data} onCopy={copy} />
          <BalanceChartCard account={data} range={range} chart={chart.state} onSelectRange={setRange} onRetry={() => chart.reload()} />
          <AccountInfoCard account={data} />
          <div>
            <SectionHeader title={t('common_transactions')} />
            <AccountTransactions account={data} paged={transactions} onOpen={(id) => navigate(paths.transaction(id))} />
          </div>
        </div>
      ) : account.state.status === 'error' ? (
        <ErrorState error={account.state.error} onRetry={() => account.reload()} />
      ) : (
        <DetailSkeleton />
      )}
    </Screen>
  );
}

// ------------------------------------------------------------------------------------------- Header

function AccountHeaderCard({ account, onCopy }: { account: Account; onCopy: (text: string) => void }) {
  const flow = account.type === 'EXPENSE' || account.type === 'REVENUE';
  const iban = (account.iban ?? '').replace(/\s/g, '') || null;
  const numberRaw = (account.accountNumber ?? '').trim();
  const number = numberRaw && numberRaw.replace(/\s/g, '') !== iban ? numberRaw : null;
  return (
    <HeroCard>
      <div className="row gap-16">
        <AccountTypeIcon type={account.type} role={account.role} liabilityType={account.liabilityType} size={48} />
        <div className="grow stack" style={{ minWidth: 0 }}>
          <span className="title-medium ellipsis">{accountKindText(account)}</span>
          <span className="body-medium ellipsis" style={{ opacity: 0.8 }}>{currencyText(account.currency)}</span>
        </div>
        {!account.active ? <span className="lpa-pill">{t('common_inactive')}</span> : null}
      </div>
      <div className="label-large lpa-dim" style={{ marginTop: 24 }}>
        {t(account.type === 'EXPENSE' ? 'accounts_detail_spent_total' : account.type === 'REVENUE' ? 'accounts_detail_earned_total' : 'common_balance')}
      </div>
      <div style={{ marginTop: 4 }}>
        <MoneyText amount={flow ? account.balance.abs() : account.balance} currency={account.currency} className="amount-hero" style={{ whiteSpace: 'normal' }} />
      </div>
      {iban || number ? (
        <>
          <hr className="lpa-hero-divider" />
          {iban ? <CopyRow label={t('accounts_detail_iban')} value={formatIban(iban)} copyLabel={t('accounts_detail_copy_iban')} onCopy={() => onCopy(iban)} /> : null}
          {number ? <CopyRow label={t('accounts_detail_account_number')} value={number} copyLabel={t('accounts_detail_copy_account_number')} onCopy={() => onCopy(number)} /> : null}
        </>
      ) : null}
    </HeroCard>
  );
}

function CopyRow({ label, value, copyLabel, onCopy }: { label: string; value: string; copyLabel: string; onCopy: () => void }) {
  return (
    <div className="lpa-copy-row">
      <div className="grow stack" style={{ minWidth: 0 }}>
        <span className="label-medium" style={{ opacity: 0.8 }}>{label}</span>
        <span className="lpa-copy-value">{value}</span>
      </div>
      <IconButton icon="ContentCopy" label={copyLabel} style={{ color: 'inherit' }} onClick={onCopy} />
    </div>
  );
}

// ------------------------------------------------------------------------------------------- Balance chart

function BalanceChartCard({
  account,
  range,
  chart,
  onSelectRange,
  onRetry,
}: {
  account: Account;
  range: BalanceRange;
  chart: LoadState<BalanceHistory>;
  onSelectRange: (r: BalanceRange) => void;
  onRetry: () => void;
}) {
  const history = chart.status === 'success' ? chart.data : null;
  const change = history ? historyChange(history) : null;
  return (
    <section className="lpa-surface" style={{ padding: '20px 0' }}>
      <div className="row" style={{ padding: '0 20px', minHeight: 40 }}>
        <h2 className="title-medium grow" style={{ margin: 0 }}>{t('accounts_detail_balance_history')}</h2>
        {history && change ? (
          <div className="stack" style={{ alignItems: 'flex-end' }}>
            <span className="label-small on-surface-variant">{t('accounts_detail_change')}</span>
            <MoneyText
              amount={change}
              currency={history.currency ?? account.currency}
              showPlusSign
              colorBySign={account.type === 'ASSET' || account.type === 'LIABILITY'}
              className="amount-small"
            />
          </div>
        ) : null}
      </div>
      <div className="row gap-8" style={{ padding: '12px 20px 0' }}>
        {BALANCE_RANGES.map((option) => (
          <button
            key={option}
            type="button"
            className="lp-chip lpa-range-chip"
            aria-pressed={option === range}
            aria-label={t(RANGE_LABELS[option][1])}
            title={t(RANGE_LABELS[option][1])}
            onClick={() => onSelectRange(option)}
          >
            {t(RANGE_LABELS[option][0])}
          </button>
        ))}
      </div>
      <div style={{ height: 208, padding: '16px 12px 0' }}>
        {chart.status === 'loading' ? (
          <Skeleton height={192} radius={12} />
        ) : chart.status === 'error' ? (
          <div className="stack" style={{ alignItems: 'center', justifyContent: 'center', height: '100%' }}>
            <span className="body-medium on-surface-variant">{t('accounts_detail_chart_error')}</span>
            <Button variant="text" onClick={onRetry}>{t('common_retry')}</Button>
          </div>
        ) : (
          <BalanceLineChart account={account} range={range} history={chart.data} />
        )}
      </div>
    </section>
  );
}

function BalanceLineChart({ account, range, history }: { account: Account; range: BalanceRange; history: BalanceHistory }) {
  const hidden = useHideAmounts();
  const currency = history.currency ?? account.currency;
  const yearly = range === 'ONE_YEAR';
  return (
    <LineChart
      series={[{ label: account.name, color: 'var(--primary)', values: history.values }]}
      xLabels={(i) => (yearly ? formatMonthShort(history.dates[i]) : formatDateShort(history.dates[i]))}
      tooltipXLabel={(i) => formatDate(history.dates[i])}
      yLabelFormatter={(v) => (hidden ? '•••' : formatMoneyCompact(v))}
      tooltipFormatter={(v) => (hidden ? formatMaskedMoney(currency) : Number.isFinite(v) ? formatMoney(new Big(v), currency) : '–')}
      height={192}
    />
  );
}

// ------------------------------------------------------------------------------------------- Details

function AccountInfoCard({ account }: { account: Account }) {
  const direction = account.type === 'LIABILITY' ? liabilityDirectionLabel(account.liabilityDirection, true) : null;
  const notes = account.notes?.trim();
  const lastActivity = account.lastActivity ? dateOf(account.lastActivity) : null;
  return (
    <section className="lpa-surface" style={{ padding: '12px 0' }}>
      <h2 className="title-medium" style={{ margin: 0, padding: '8px 20px' }}>{t('accounts_detail_info')}</h2>
      <InfoRow icon="Category" label={t('accounts_detail_type')} value={accountTypeText(account)} />
      {direction ? <InfoRow icon="SwapVert" label={t('accounts_detail_direction')} value={direction} /> : null}
      <InfoRow icon="CurrencyExchange" label={t('common_currency')} value={currencyText(account.currency)} />
      {/* Net worth only counts asset and liability accounts. */}
      {account.type === 'ASSET' || account.type === 'LIABILITY' ? (
        <InfoRow
          icon="PieChart"
          label={t('common_net_worth')}
          value={t(account.includeInNetWorth ? 'accounts_detail_net_worth_included' : 'accounts_detail_net_worth_excluded')}
        />
      ) : null}
      {!account.active ? <InfoRow icon="ToggleOff" label={t('accounts_detail_status')} value={t('common_account_inactive')} /> : null}
      {lastActivity ? (
        <InfoRow icon="History" label={t('accounts_detail_last_activity')} value={`${formatDate(lastActivity)} · ${formatRelativeDays(lastActivity)}`} />
      ) : null}
      {notes ? <InfoRow icon="Notes" label={t('common_notes')} value={notes} full /> : null}
    </section>
  );
}

/** "Účet aktiv · Spořicí účet", "Závazek · Hypotéka", "Výdajový účet". */
function accountTypeText(account: Account): string {
  const type = accountTypeLabel(account.type);
  const detail = account.type === 'ASSET' ? accountRoleLabel(account.role) : account.type === 'LIABILITY' ? liabilityTypeLabel(account.liabilityType) : null;
  return detail ? `${type} · ${detail}` : type;
}

function InfoRow({ icon, label, value, full }: { icon: IconName; label: string; value: string; full?: boolean }) {
  return (
    <div className="lpa-info-row">
      <Icon icon={icon} />
      <div className="grow stack" style={{ minWidth: 0 }}>
        <span className="label-medium on-surface-variant">{label}</span>
        <span className={`lpa-info-value${full ? '' : ' clamp'}`} style={full ? { whiteSpace: 'pre-line' } : undefined}>{value}</span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------- Transactions

function AccountTransactions({ account, paged, onOpen }: { account: Account; paged: ReturnType<typeof usePagedTransactions>; onOpen: (id: string) => void }) {
  const sentinel = useInView(paged.loadMore, paged.status === 'success' && paged.hasMore && !paged.loadingMore && !paged.moreError);
  if (paged.status === 'error') {
    return (
      <InfoBanner
        tone="error"
        text={errorMessage(paged.error)}
        action={<Button variant="text" onClick={paged.reload}>{t('common_retry')}</Button>}
      />
    );
  }
  if (paged.status === 'loading') return <SkeletonList rows={5} />;
  if (paged.items.length === 0) {
    return <EmptyState icon="ReceiptLong" title={t('common_empty_transactions')} message={t('accounts_detail_empty_transactions_message')} />;
  }
  return (
    <div>
      {groupByDay(paged.items).map((day) => {
        const total = dayTotalOnAccount(day.items, account);
        return (
          <div key={day.date}>
            <DayHeader
              date={day.date}
              trailing={total ? <MoneyText amount={total} currency={account.currency} showPlusSign color="var(--on-surface-variant)" className="amount-small" /> : undefined}
            />
            <div className="lp-list">
              {day.items.map((g) => (
                <TransactionListItem key={g.id} group={g} perspectiveAccountId={account.id} onClick={() => onOpen(g.id)} />
              ))}
            </div>
          </div>
        );
      })}
      {paged.loadingMore ? (
        <div className="row" style={{ justifyContent: 'center', padding: 24 }}>
          <div className="lp-spinner" aria-label={t('common_loading')} />
        </div>
      ) : paged.moreError ? (
        <div style={{ padding: '16px 0' }}>
          <InfoBanner tone="error" text={t('accounts_detail_load_more_failed')} action={<Button variant="text" onClick={paged.loadMore}>{t('common_retry')}</Button>} />
        </div>
      ) : null}
      <div ref={sentinel} style={{ height: 1 }} />
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div className="stack gap-16" style={{ paddingTop: 16 }} aria-busy="true" aria-label={t('common_loading')}>
      <Skeleton height={200} radius={28} />
      <Skeleton height={300} radius={16} />
      <SkeletonList rows={4} />
    </div>
  );
}
