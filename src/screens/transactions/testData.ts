/* Builders of transaction groups for the tests of this folder. */
import { Big } from '@/lib/decimal';
import type { Currency, TransactionGroup, TransactionSplit, TransactionType } from '@/domain/models';

export const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Czech koruna' };
export const EUR: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };

export function split(journalId: string, overrides: Partial<Omit<TransactionSplit, 'amount'>> & { amount?: string | number; type?: TransactionType } = {}): TransactionSplit {
  const { amount = 100, ...rest } = overrides;
  return {
    journalId,
    type: 'WITHDRAWAL',
    date: '2026-12-10T09:00:00+01:00',
    amount: new Big(amount),
    currency: CZK,
    foreignAmount: null,
    foreignCurrency: null,
    description: `Split ${journalId}`,
    sourceId: '1',
    sourceName: 'Běžný účet',
    sourceType: 'Asset account',
    destinationId: '50',
    destinationName: 'Supermarket',
    destinationType: 'Expense account',
    categoryId: null,
    categoryName: null,
    budgetId: null,
    budgetName: null,
    subscriptionId: null,
    subscriptionName: null,
    tags: [],
    notes: null,
    reconciled: false,
    hasAttachments: false,
    order: 0,
    ...rest,
  };
}

export function group(id: string, splits: TransactionSplit[], title: string | null = null): TransactionGroup {
  return { id, title, splits };
}
