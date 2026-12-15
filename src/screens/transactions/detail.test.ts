import { beforeEach, describe, expect, it } from 'vitest';
import { setLanguageForTests } from '@/i18n/i18n';
import { accountKind, canDuplicate, destinationLabelKey, isOpenableAccount, sourceLabelKey, titleOf, totalsByCurrency } from './detail';
import { EUR, group, split } from './testData';

beforeEach(() => setLanguageForTests('cs'));

describe('transaction detail helpers', () => {
  it('sums the splits per currency, the first currency first', () => {
    const totals = totalsByCurrency(group('1', [split('1', { amount: 100 }), split('2', { amount: 5, currency: EUR }), split('3', { amount: 50 })]));
    expect(totals.map((m) => [m.currency.code, m.amount.toString()])).toEqual([
      ['CZK', '150'],
      ['EUR', '5'],
    ]);
  });

  it('titles a group by its title (split) or description, else "Bez popisu"', () => {
    expect(titleOf(group('1', [split('1', { description: 'Nákup' })]))).toBe('Nákup');
    expect(titleOf(group('1', [split('1'), split('2')], 'Velký nákup'))).toBe('Velký nákup');
    expect(titleOf(group('1', [split('1', { description: ' ' })]))).toBe('Bez popisu');
  });

  it('labels the account rows by the transaction type', () => {
    expect(sourceLabelKey('DEPOSIT')).toBe('tx_detail_from_payer');
    expect(sourceLabelKey('WITHDRAWAL')).toBe('tx_detail_from');
    expect(destinationLabelKey('WITHDRAWAL')).toBe('tx_detail_to_payee');
    expect(destinationLabelKey('TRANSFER')).toBe('tx_detail_to');
  });

  it('reads the account kind from the API type name', () => {
    expect(accountKind('Asset account')).toEqual({ type: 'ASSET', liabilityType: null });
    expect(accountKind('Mortgage')).toEqual({ type: 'LIABILITY', liabilityType: 'mortgage' });
    expect(accountKind('Cash account').type).toBe('CASH');
    expect(accountKind(null).type).toBe('OTHER');
    expect(isOpenableAccount('EXPENSE')).toBe(true);
    expect(isOpenableAccount('CASH')).toBe(false);
  });

  it('duplicates only types the editor can create', () => {
    expect(canDuplicate('TRANSFER')).toBe(true);
    expect(canDuplicate('OPENING_BALANCE')).toBe(false);
  });
});
