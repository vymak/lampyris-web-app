/*
 * Accounts, in four tabs (assets, expense accounts, revenue accounts, liabilities) (Android: ui/accounts/
 * AccountsScreen.kt). The tab is in `?tab=`; each tab loads when it is shown and keeps its data while it reloads. The
 * top bar has a search that filters by name or account number; "Nový účet" creates an account of the tab's family.
 */
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { Account, AccountListType, Currency, Money } from '@/domain/models';
import { useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { formatDate } from '@/format/date';
import { t, tp } from '@/i18n/i18n';
import { dateOf } from '@/lib/dates';
import type { IconName } from '@/ui/Icon';
import { Fab, IconButton } from '@/ui/components/Buttons';
import { HeroCard } from '@/ui/components/Cards';
import { Chip, SearchField } from '@/ui/components/Fields';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { Screen } from '@/ui/components/Screen';
import { useMasterSearchParams, useSelectedDetail } from '@/ui/components/MasterDetail';
import { EmptyState, ErrorState, LoadingState } from '@/ui/components/States';
import {
  ACCOUNT_TABS, type AccountsTabModel, activeCount, buildAccountsTabModel, isTabEmpty, newAccountTypeFor, parseAccountTab,
  shortAccountNumber,
} from './accountsModel';
import { AccountTypeIcon, accountKindText, accountSubtitleUnlessName } from './accountsUi';
import './accounts.css';

const TAB_LABELS: Record<AccountListType, string> = {
  asset: 'accounts_tab_asset',
  expense: 'accounts_tab_expense',
  revenue: 'accounts_tab_revenue',
  liabilities: 'accounts_tab_liabilities',
  all: 'common_all',
};

export default function AccountsScreen() {
  const navigate = useNavigate();
  const [params, setParams] = useMasterSearchParams();
  const selected = useSelectedDetail();
  const tab = parseAccountTab(params.get('tab'));
  const [searchActive, setSearchActive] = useState(false);
  const [query, setQuery] = useState('');
  const [showInactive, setShowInactive] = useState<Partial<Record<AccountListType, boolean>>>({});

  const accounts = useLoad((s) => s.firefly.accounts(tab), [tab]);
  // Not essential: without it the totals are ordered by currency code.
  const primary = useLoad((s) => s.firefly.primaryCurrency().catch(() => null), []);
  // Tabs keep their last data while they reload (Android caches each tab).
  const cache = useRef(new Map<AccountListType, Account[]>());
  if (accounts.data) cache.current.set(tab, accounts.data);
  const shown = accounts.data ?? (accounts.state.status === 'loading' ? cache.current.get(tab) : undefined);
  const primaryCurrency = primary.data ?? null;

  const selectTab = (next: AccountListType) => setParams(next === 'asset' ? {} : { tab: next }, { replace: true });
  const toggleSearch = () => {
    if (searchActive) setQuery('');
    setSearchActive(!searchActive);
  };

  return (
    <Screen
      title={t('common_accounts')}
      actions={
        <IconButton
          icon={searchActive ? 'Close' : 'Search'}
          label={t(searchActive ? 'accounts_search_close' : 'accounts_search_open')}
          tone="on-surface"
          onClick={toggleSearch}
        />
      }
      fab={<Fab label={t('accounts_add')} to={paths.newAccount(newAccountTypeFor(tab))} />}
    >
      {searchActive ? (
        <div style={{ padding: '4px 0 12px' }}>
          <SearchField value={query} onChange={setQuery} placeholder={t('accounts_search_placeholder')} autoFocus />
        </div>
      ) : null}
      <div className="lpa-tabs" role="tablist" aria-label={t('common_accounts')}>
        {ACCOUNT_TABS.map((type) => (
          <button key={type} type="button" role="tab" className="lpa-tab" aria-selected={type === tab} onClick={() => selectTab(type)}>
            {t(TAB_LABELS[type])}
          </button>
        ))}
      </div>
      {shown ? (
        <AccountsList
          type={tab}
          model={buildAccountsTabModel(tab, shown, query, primaryCurrency)}
          searching={query.trim() !== ''}
          showInactive={!!showInactive[tab]}
          primaryCurrency={primaryCurrency}
          selected={selected}
          onOpen={(id) => navigate(paths.account(id))}
          onToggleInactive={() => setShowInactive((s) => ({ ...s, [tab]: !s[tab] }))}
        />
      ) : accounts.state.status === 'error' ? (
        <ErrorState error={accounts.state.error} onRetry={() => accounts.reload()} />
      ) : (
        <LoadingState skeleton rows={7} />
      )}
    </Screen>
  );
}

function AccountsList({
  type,
  model,
  searching,
  showInactive,
  primaryCurrency,
  selected,
  onOpen,
  onToggleInactive,
}: {
  type: AccountListType;
  model: AccountsTabModel;
  searching: boolean;
  showInactive: boolean;
  primaryCurrency: Currency | null;
  selected: string | null;
  onOpen: (id: string) => void;
  onToggleInactive: () => void;
}) {
  const totals = model.totals.length > 0 ? (
    <div style={{ padding: '8px 0' }}>
      <TotalsCard type={type} totals={model.totals} count={model.totalsCount} />
    </div>
  ) : null;
  if (isTabEmpty(model)) {
    return (
      <div style={{ paddingTop: 8 }}>
        {totals}
        {searching ? (
          <EmptyState icon="SearchOff" title={t('common_empty_search')} message={t('common_empty_search_message')} />
        ) : (
          <TabEmptyState type={type} />
        )}
      </div>
    );
  }
  return (
    <div style={{ paddingTop: 8 }}>
      {totals}
      {model.sections.map((section) => {
        const title = section.title ?? (section.isOther ? t('common_other') : null);
        return (
          <section key={section.title ?? (section.isOther ? '\u0000other' : '\u0000all')}>
            {title ? <h2 className="lpa-group-header">{title}</h2> : <div style={{ height: 8 }} />}
            <AccountRows accounts={section.accounts} primaryCurrency={primaryCurrency} selected={selected} onOpen={onOpen} />
          </section>
        );
      })}
      {model.inactive.length > 0 ? (
        <>
          {activeCount(model) === 0 && !searching ? (
            <p className="body-medium on-surface-variant" style={{ margin: 0, padding: '16px 8px' }}>
              {t('accounts_all_inactive')}
            </p>
          ) : null}
          {!searching ? (
            <div className="row" style={{ justifyContent: 'center', padding: '16px 0 8px' }}>
              <Chip label={t('accounts_show_inactive', model.inactive.length)} selected={showInactive} icon="VisibilityOff" onClick={onToggleInactive} />
            </div>
          ) : null}
          {searching || showInactive ? (
            <section>
              <h2 className="lpa-group-header">{t('common_inactive')}</h2>
              <AccountRows accounts={model.inactive} primaryCurrency={primaryCurrency} selected={selected} onOpen={onOpen} />
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function TotalsCard({ type, totals, count }: { type: AccountListType; totals: Money[]; count: number }) {
  const assets = type === 'asset';
  return (
    <HeroCard className={assets ? '' : 'lpa-totals-liabilities'}>
      <div className="label-large lpa-dim">{t(assets ? 'accounts_total_assets' : 'accounts_total_liabilities')}</div>
      <div className="stack" style={{ marginTop: 8 }}>
        {totals.map((m, i) => (
          <MoneyText key={m.currency.code} amount={m.amount} currency={m.currency} className={i === 0 ? 'amount-hero' : 'amount-medium'} />
        ))}
      </div>
      <div className="body-medium lpa-dim" style={{ marginTop: 12 }}>
        {t(assets ? 'accounts_total_assets_caption' : 'accounts_total_liabilities_caption')} · {tp('common_accounts_count', count)}
      </div>
    </HeroCard>
  );
}

function AccountRows({ accounts, primaryCurrency, selected, onOpen }: { accounts: Account[]; primaryCurrency: Currency | null; selected: string | null; onOpen: (id: string) => void }) {
  return (
    <div className="lpa-segment">
      {accounts.map((a) => (
        <AccountRow key={a.id} account={a} primaryCurrency={primaryCurrency} selected={a.id === selected} onClick={() => onOpen(a.id)} />
      ))}
    </div>
  );
}

function AccountRow({ account, primaryCurrency, selected, onClick }: { account: Account; primaryCurrency: Currency | null; selected: boolean; onClick: () => void }) {
  const money = useMoneyString();
  const subtitle = accountRowSubtitle(account);
  const inPrimary = account.balanceInPrimary;
  return (
    <button type="button" data-row className={`lpa-row${account.active ? '' : ' inactive'}`} aria-current={selected ? 'true' : undefined} onClick={onClick}>
      <AccountTypeIcon type={account.type} role={account.role} liabilityType={account.liabilityType} size={44} />
      <span className="lpa-row-text">
        <span className="title-medium ellipsis">{account.name}</span>
        {subtitle ? <span className="body-medium on-surface-variant ellipsis">{subtitle}</span> : null}
      </span>
      <span className="lpa-row-trailing">
        <AccountBalanceText account={account} />
        {inPrimary && primaryCurrency && primaryCurrency.code !== account.currency.code ? (
          <span className="label-medium on-surface-variant">{t('accounts_in_primary', money(inPrimary, primaryCurrency))}</span>
        ) : null}
      </span>
    </button>
  );
}

/**
 * Balance of a row: assets as they are (negative in the expense colour), liabilities signed and coloured by sign
 * (negative = debt), expense and revenue accounts as the plain cumulative amount.
 */
function AccountBalanceText({ account }: { account: Account }) {
  switch (account.type) {
    case 'LIABILITY':
      return <MoneyText amount={account.balance} currency={account.currency} colorBySign className="amount-list" />;
    case 'EXPENSE':
    case 'REVENUE':
      return <MoneyText amount={account.balance.abs()} currency={account.currency} className="amount-list" />;
    default:
      return <MoneyText amount={account.balance} currency={account.currency} color={account.balance.lt(0) ? 'var(--expense)' : undefined} className="amount-list" />;
  }
}

/**
 * "Spořicí účet · CZ65 … 5399", "Hypotéka · dlužím", "…6789/0800" or "Poslední pohyb 3. 12. 2026". An asset role that
 * only repeats the account's name is left out.
 */
function accountRowSubtitle(account: Account): string | null {
  const parts: string[] = [];
  if (account.type === 'ASSET') {
    const role = accountSubtitleUnlessName(account);
    if (role) parts.push(role);
  } else if (account.type === 'LIABILITY') {
    parts.push(accountKindText(account));
  }
  const number = shortAccountNumber(account);
  if (number) parts.push(number);
  if (parts.length === 0 && account.lastActivity) parts.push(t('accounts_last_activity_short', formatDate(dateOf(account.lastActivity))));
  return parts.length ? parts.join(' · ') : null;
}

function TabEmptyState({ type }: { type: AccountListType }) {
  const [icon, title, message]: [IconName, string, string] =
    type === 'expense'
      ? ['Storefront', 'accounts_empty_expense_title', 'accounts_empty_expense_message']
      : type === 'revenue'
        ? ['Work', 'accounts_empty_revenue_title', 'accounts_empty_revenue_message']
        : type === 'liabilities'
          ? ['CreditScore', 'accounts_empty_liabilities_title', 'accounts_empty_liabilities_message']
          : ['AccountBalance', 'accounts_empty_asset_title', 'accounts_empty_asset_message'];
  return <EmptyState icon={icon} title={t(title)} message={t(message)} />;
}
