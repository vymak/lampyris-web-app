/* Test data for the editor's unit tests. */
import { Big } from '@/lib/decimal';
import type { Account, Currency, TransactionGroup, TransactionSplit } from '@/domain/models';

export const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Czech koruna' };
export const EUR: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
export const KWD: Currency = { id: '3', code: 'KWD', symbol: 'KD', decimals: 3, name: 'Kuwaiti dinar' };

export function split(fields: Partial<TransactionSplit> = {}): TransactionSplit {
  return {
    journalId: '11',
    type: 'WITHDRAWAL',
    date: '2026-12-10T14:05:00+01:00',
    amount: new Big('486.500000000000'),
    currency: CZK,
    foreignAmount: null,
    foreignCurrency: null,
    description: 'Nákup potravin',
    sourceId: '1',
    sourceName: 'Běžný účet',
    sourceType: 'Asset account',
    destinationId: '20',
    destinationName: 'Albert',
    destinationType: 'Expense account',
    categoryId: '5',
    categoryName: 'Potraviny',
    budgetId: '7',
    budgetName: 'Jídlo',
    subscriptionId: null,
    subscriptionName: null,
    tags: ['týden'],
    notes: 'Rohlíky',
    reconciled: false,
    hasAttachments: false,
    order: 0,
    ...fields,
  };
}

export function group(splits: TransactionSplit[], title: string | null = null, id = '100'): TransactionGroup {
  return { id, title, splits };
}

export function account(fields: Partial<Account> = {}): Account {
  return {
    id: '1',
    name: 'Běžný účet',
    type: 'ASSET',
    role: 'defaultAsset',
    currency: CZK,
    balance: new Big('24380.5'),
    balanceInPrimary: null,
    active: true,
    includeInNetWorth: true,
    accountNumber: null,
    iban: null,
    liabilityType: null,
    liabilityDirection: null,
    notes: null,
    lastActivity: null,
    order: null,
    groupTitle: null,
    groupId: null,
    ...fields,
  };
}
