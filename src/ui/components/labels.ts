/*
 * Labels and icons of domain values (Android: ui/components/Labels.kt, AccountIcons.kt).
 */
import type { Account, AccountListType, AccountType, TransactionListType, TransactionType } from '@/domain/models';
import type { IconName } from '../Icon';
import { t } from '@/i18n/i18n';

export function transactionTypeLabel(type: TransactionType): string {
  const keys: Record<TransactionType, string> = {
    WITHDRAWAL: 'common_type_withdrawal',
    DEPOSIT: 'common_type_deposit',
    TRANSFER: 'common_type_transfer',
    RECONCILIATION: 'common_type_reconciliation',
    OPENING_BALANCE: 'common_type_opening_balance',
    LIABILITY_CREDIT: 'common_type_liability_credit',
    OTHER: 'common_type_other',
  };
  return t(keys[type]);
}

export function transactionListTypeLabel(type: TransactionListType): string {
  const keys: Record<TransactionListType, string> = {
    all: 'common_types_all',
    withdrawal: 'common_types_withdrawals',
    deposit: 'common_types_deposits',
    transfer: 'common_types_transfers',
  };
  return t(keys[type]);
}

export function transactionTypeIcon(type: TransactionType): IconName {
  const icons: Record<TransactionType, IconName> = {
    WITHDRAWAL: 'NorthEast',
    DEPOSIT: 'SouthWest',
    TRANSFER: 'SwapHoriz',
    RECONCILIATION: 'Balance',
    OPENING_BALANCE: 'Flag',
    LIABILITY_CREDIT: 'CreditScore',
    OTHER: 'Receipt',
  };
  return icons[type];
}

export function accountTypeLabel(type: AccountType): string {
  const keys: Record<AccountType, string> = {
    ASSET: 'common_account_type_asset',
    EXPENSE: 'common_account_type_expense',
    REVENUE: 'common_account_type_revenue',
    LIABILITY: 'common_account_type_liability',
    CASH: 'common_account_type_cash',
    INITIAL_BALANCE: 'common_account_type_initial_balance',
    RECONCILIATION: 'common_account_type_reconciliation',
    OTHER: 'common_account_type_other',
  };
  return t(keys[type]);
}

export function accountListTypeLabel(type: AccountListType): string {
  const keys: Record<AccountListType, string> = {
    asset: 'common_account_group_asset',
    expense: 'common_account_group_expense',
    revenue: 'common_account_group_revenue',
    liabilities: 'common_account_group_liabilities',
    all: 'common_all',
  };
  return t(keys[type]);
}

export function accountRoleLabel(role: string | null | undefined): string | null {
  const keys: Record<string, string> = {
    defaultAsset: 'common_account_role_default',
    savingAsset: 'common_account_role_saving',
    sharedAsset: 'common_account_role_shared',
    ccAsset: 'common_account_role_credit_card',
    cashWalletAsset: 'common_account_role_cash_wallet',
  };
  return role && keys[role] ? t(keys[role]) : null;
}

export function liabilityTypeLabel(liabilityType: string | null | undefined): string | null {
  const keys: Record<string, string> = { loan: 'common_liability_loan', debt: 'common_liability_debt', mortgage: 'common_liability_mortgage' };
  const k = liabilityType?.toLowerCase();
  return k && keys[k] ? t(keys[k]) : null;
}

/** Role for asset accounts, liability type for liabilities, else the account type. */
export function accountSubtitle(account: Account): string {
  const specific = account.type === 'ASSET' ? accountRoleLabel(account.role) : account.type === 'LIABILITY' ? liabilityTypeLabel(account.liabilityType) : null;
  return specific ?? accountTypeLabel(account.type);
}

export function repeatFrequencyLabel(frequency: string | null | undefined): string {
  const keys: Record<string, string> = {
    daily: 'common_freq_daily',
    weekly: 'common_freq_weekly',
    monthly: 'common_freq_monthly',
    quarterly: 'common_freq_quarterly',
    'half-year': 'common_freq_half_year',
    half_year: 'common_freq_half_year',
    halfyear: 'common_freq_half_year',
    yearly: 'common_freq_yearly',
  };
  const k = frequency?.toLowerCase();
  return k && keys[k] ? t(keys[k]) : (frequency ?? '');
}

export function accountIcon(type: AccountType, role?: string | null, liabilityType?: string | null): IconName {
  switch (type) {
    case 'ASSET':
      switch (role) {
        case 'savingAsset': return 'Savings';
        case 'sharedAsset': return 'Groups';
        case 'ccAsset': return 'CreditCard';
        case 'cashWalletAsset': return 'AccountBalanceWallet';
        default: return 'AccountBalance';
      }
    case 'LIABILITY':
      switch (liabilityType?.toLowerCase()) {
        case 'mortgage': return 'House';
        case 'loan': return 'RequestQuote';
        case 'debt': return 'Handshake';
        default: return 'CreditScore';
      }
    case 'EXPENSE': return 'Storefront';
    case 'REVENUE': return 'Work';
    case 'CASH': return 'Payments';
    case 'INITIAL_BALANCE': return 'Flag';
    case 'RECONCILIATION': return 'Balance';
    default: return 'AccountBalance';
  }
}

export const accountIconOf = (a: Account): IconName => accountIcon(a.type, a.role, a.liabilityType);

/** Masked IBAN / account number as the dashboard shows it: "CZ11 … 4567". */
export function maskedAccountNumber(account: Account): string | null {
  const raw = (account.iban || account.accountNumber || '').replace(/\s+/g, '');
  if (!raw) return null;
  if (raw.length <= 8) return raw;
  return `${raw.slice(0, 4)} … ${raw.slice(-4)}`;
}
