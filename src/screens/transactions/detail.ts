/*
 * Pure helpers of the transaction detail (Android: TransactionDetailScreen.kt — totalsByCurrency, accountKind, the
 * row labels).
 */
import type { AccountType, Currency, Money, TransactionGroup, TransactionType } from '@/domain/models';
import { displayTitle } from '@/domain/transactions';
import { ZERO, type Big } from '@/lib/decimal';
import { t } from '@/i18n/i18n';

/** Sum of the splits per currency, the first split's currency first (amounts positive, as the API returns them). */
export function totalsByCurrency(group: TransactionGroup): Money[] {
  const sums = new Map<string, { currency: Currency; amount: Big }>();
  for (const split of group.splits) {
    const previous = sums.get(split.currency.code)?.amount ?? ZERO;
    sums.set(split.currency.code, { currency: split.currency, amount: previous.plus(split.amount.abs()) });
  }
  return [...sums.values()].map(({ currency, amount }) => ({ amount, currency }));
}

/** The group's display title, or "Bez popisu" when it is blank. */
export function titleOf(group: TransactionGroup): string {
  return displayTitle(group).trim() || t('tx_detail_no_description');
}

/** A deposit comes "Od koho" (the revenue account that paid), everything else leaves "Z účtu". */
export const sourceLabelKey = (type: TransactionType) => (type === 'DEPOSIT' ? 'tx_detail_from_payer' : 'tx_detail_from');

/** A withdrawal goes "Komu" (the expense account that was paid), everything else lands "Na účet". */
export const destinationLabelKey = (type: TransactionType) => (type === 'WITHDRAWAL' ? 'tx_detail_to_payee' : 'tx_detail_to');

export interface AccountKind {
  type: AccountType;
  liabilityType: string | null;
}

/** Kind of an account from the split's `source_type` / `destination_type` ("Asset account", "Mortgage", ...). */
export function accountKind(typeName: string | null | undefined): AccountKind {
  const kind = (type: AccountType, liabilityType: string | null = null): AccountKind => ({ type, liabilityType });
  switch (typeName?.trim().toLowerCase()) {
    case 'asset account': case 'default account': return kind('ASSET');
    case 'loan': return kind('LIABILITY', 'loan');
    case 'debt': return kind('LIABILITY', 'debt');
    case 'mortgage': return kind('LIABILITY', 'mortgage');
    case 'credit card': return kind('LIABILITY');
    case 'expense account': case 'beneficiary account': return kind('EXPENSE');
    case 'revenue account': return kind('REVENUE');
    case 'cash account': return kind('CASH');
    case 'initial balance account': return kind('INITIAL_BALANCE');
    case 'reconciliation account': return kind('RECONCILIATION');
    default: return kind('OTHER');
  }
}

/**
 * Asset, liability, expense and revenue accounts have a detail screen; the cash, initial balance and reconciliation
 * accounts are Firefly III internals.
 */
export const isOpenableAccount = (type: AccountType) => type === 'ASSET' || type === 'LIABILITY' || type === 'EXPENSE' || type === 'REVENUE';

/** Only these types can be created in the app, so only they can be duplicated. */
export const canDuplicate = (type: TransactionType) => type === 'WITHDRAWAL' || type === 'DEPOSIT' || type === 'TRANSFER';
