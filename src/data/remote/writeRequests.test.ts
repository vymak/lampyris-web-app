import { describe, expect, it } from 'vitest';
import { FireflyError } from '@/domain/errors';
import type { PiggyBank, SplitDraft, TransactionDraft } from '@/domain/models';
import { Big } from '@/lib/decimal';
import { clampNearFuture } from './apiDates';
import {
  createTransactionRequest, piggyBankAmountRequest, piggyBankRetryCheck, updateTransactionRequest, writeType,
} from './writeRequests';

const date = '2026-12-10T14:35:00+01:00';
/** A server "now" long after [date], so nothing is clamped. */
const later = Date.parse('2027-01-01T00:00:00Z');

const split = (s: Partial<SplitDraft> & { amount: Big }): SplitDraft => ({ date, description: 'x', ...s });

function validationOf(block: () => unknown): FireflyError {
  try {
    block();
  } catch (e) {
    expect(e).toBeInstanceOf(FireflyError);
    expect((e as FireflyError).kind).toBe('validation');
    return e as FireflyError;
  }
  throw new Error('No validation error');
}

describe('transaction bodies', () => {
  it('builds a withdrawal create body', () => {
    const draft: TransactionDraft = {
      type: 'WITHDRAWAL',
      splits: [
        split({
          amount: new Big('1E+3'),
          description: 'Nákup',
          sourceId: '1',
          sourceName: 'Ignored because the id wins',
          destinationName: 'Pekárna U Rohu',
          categoryName: 'Potraviny',
          budgetId: '3',
          tags: [' nákup ', '', 'nákup'],
          notes: 'Řádek 1\nŘádek 2',
          currencyCode: 'CZK',
          subscriptionId: '8',
        }),
      ],
    };
    const body = createTransactionRequest(draft, later);
    expect(body.error_if_duplicate_hash).toBe(false);
    expect(body.apply_rules).toBe(true);
    expect(body.fire_webhooks).toBe(true);
    expect('group_title' in body).toBe(false);
    const s = body.transactions[0];
    expect(s.type).toBe('withdrawal');
    expect(s.date).toBe('2026-12-10T14:35:00+01:00');
    expect(s.amount).toBe('1000');
    expect(s.source_id).toBe('1');
    expect('source_name' in s).toBe(false);
    expect(s.destination_name).toBe('Pekárna U Rohu');
    expect('destination_id' in s).toBe(false);
    expect(s.category_name).toBe('Potraviny');
    expect(s.budget_id).toBe('3');
    expect(s.bill_id).toBe('8');
    expect(s.tags).toEqual(['nákup']);
    expect(s.notes).toBe('Řádek 1\nŘádek 2');
    // Never sent: reconciled, currency fields, journal id on create, subscription_id.
    for (const key of ['reconciled', 'currency_code', 'currency_id', 'transaction_journal_id', 'subscription_id']) {
      expect(key in s, key).toBe(false);
    }
    expect(JSON.parse(JSON.stringify(body)).transactions[0].amount).toBe('1000'); // a JSON string, not a number
  });

  it('sends budget and bill only for withdrawals and omits empty optional values on create', () => {
    const body = createTransactionRequest(
      { type: 'DEPOSIT', splits: [split({ amount: new Big('25000.00'), description: 'Výplata', sourceName: 'Zaměstnavatel', destinationId: '1', budgetId: '3', subscriptionId: '8' })] },
      later,
    );
    const s = body.transactions[0];
    expect(s.type).toBe('deposit');
    expect(s.amount).toBe('25000');
    for (const key of ['budget_id', 'bill_id', 'category_name', 'notes', 'tags', 'foreign_amount']) expect(key in s, key).toBe(false);
  });

  it('requires a group title for split transactions', () => {
    const splits = [
      split({ amount: new Big(300), description: 'Jídlo', sourceId: '1', destinationName: 'Obchod' }),
      split({ amount: new Big('150.5'), description: 'Drogerie', sourceId: '1', destinationName: 'Obchod' }),
    ];
    expect(createTransactionRequest({ type: 'WITHDRAWAL', groupTitle: '  ', splits }, later).group_title).toBe('Jídlo');
    const titled = createTransactionRequest({ type: 'WITHDRAWAL', groupTitle: 'Velký nákup', splits }, later);
    expect(titled.group_title).toBe('Velký nákup');
    // The form position is sent as order, so the server lists the splits as typed (else all are 0).
    expect(titled.transactions.map((s) => s.order)).toEqual([0, 1]);
    // The first non-blank description, not just the first split's ("" would become null and fail on the server).
    const firstBlank = [{ ...splits[0], description: ' ' }, splits[1]];
    expect(updateTransactionRequest({ type: 'WITHDRAWAL', splits: firstBlank }, later).group_title).toBe('Drogerie');
    const error = validationOf(() =>
      createTransactionRequest({ type: 'WITHDRAWAL', groupTitle: ' ', splits: firstBlank.map((s) => ({ ...s, description: '' })) }, later),
    );
    expect(error.fieldErrors).toHaveProperty('group_title');
  });

  it('clears empty values and keeps journal ids on update', () => {
    const body = updateTransactionRequest(
      {
        type: 'WITHDRAWAL',
        groupTitle: 'Nákup',
        splits: [
          split({ journalId: '902', amount: new Big(320), description: 'Jídlo', sourceId: '1', destinationId: '10' }),
          split({ journalId: null, amount: new Big(80), description: 'Nová položka', sourceId: '1', destinationId: '10', budgetId: '3' }),
        ],
      },
      later,
    );
    expect('error_if_duplicate_hash' in body).toBe(false);
    expect(body.group_title).toBe('Nákup');
    const [first, second] = body.transactions;
    expect(first.transaction_journal_id).toBe('902');
    expect(first.category_name).toBe('');
    expect(first.budget_id).toBe('');
    expect(first.notes).toBe('');
    expect(first.bill_id).toBe('');
    expect(first.tags).toEqual([]);
    expect('reconciled' in first).toBe(false);
    // No foreign amount on update: exactly "0" (the only value that clears a stored one), no currency.
    expect(first.foreign_amount).toBe('0');
    expect('foreign_currency_code' in first).toBe(false);
    expect('transaction_journal_id' in second).toBe(false);
    expect(second.budget_id).toBe('3');
    expect([first.order, second.order]).toEqual([0, 1]);
  });

  it('clears bill and budget of a transfer and of a former withdrawal', () => {
    const transfer = updateTransactionRequest(
      { type: 'TRANSFER', splits: [split({ journalId: '5', amount: new Big(5000), description: 'Převod', sourceId: '1', destinationId: '2', budgetId: '3' })] },
      later,
    ).transactions[0];
    expect(transfer.type).toBe('transfer');
    expect(transfer.budget_id).toBe('');
    expect(transfer.bill_id).toBe('');
    // The server only touches the budget when budget_id is present; "" makes it sync no budget.
    const deposit = updateTransactionRequest(
      { type: 'DEPOSIT', splits: [split({ journalId: '7', amount: new Big(100), description: 'Vratka', sourceName: 'Obchod', destinationId: '1', budgetId: '3', subscriptionId: '8' })] },
      later,
    ).transactions[0];
    expect(deposit.budget_id).toBe('');
    expect(deposit.bill_id).toBe('');
  });

  it('sends a foreign amount only together with its currency', () => {
    const withForeign = split({ journalId: '9', amount: new Big('25.00'), description: 'Káva', sourceId: '1', destinationName: 'Kavárna', foreignAmount: new Big('1.00'), foreignCurrencyCode: 'EUR' });
    const updated = updateTransactionRequest({ type: 'WITHDRAWAL', splits: [withForeign] }, later).transactions[0];
    expect(updated.foreign_amount).toBe('1');
    expect(updated.foreign_currency_code).toBe('EUR');
    const created = createTransactionRequest({ type: 'WITHDRAWAL', splits: [{ ...withForeign, journalId: null }] }, later).transactions[0];
    expect(created.foreign_amount).toBe('1');
    const withoutCurrency = createTransactionRequest({ type: 'WITHDRAWAL', splits: [{ ...withForeign, foreignCurrencyCode: null }] }, later);
    expect('foreign_amount' in withoutCurrency.transactions[0]).toBe(false);
  });

  it('rejects invalid drafts locally', () => {
    expect(validationOf(() => createTransactionRequest({ type: 'WITHDRAWAL', splits: [split({ amount: new Big(0) })] })).fieldErrors).toHaveProperty(['transactions.0.amount']);
    validationOf(() => createTransactionRequest({ type: 'WITHDRAWAL', splits: [] }));
    const credit: TransactionDraft = { type: 'LIABILITY_CREDIT', splits: [split({ amount: new Big(1) })] };
    validationOf(() => createTransactionRequest(credit));
    // Only the correction of a reconciliation is created by the app (screens/reconcile).
    expect(createTransactionRequest({ ...credit, type: 'RECONCILIATION' }).transactions[0].type).toBe('reconciliation');
    // On update a system type is simply not sent, so the server keeps the stored one.
    expect('type' in updateTransactionRequest(credit, later).transactions[0]).toBe(false);
    expect('type' in updateTransactionRequest({ ...credit, type: 'RECONCILIATION' }, later).transactions[0]).toBe(false);
    expect(writeType('TRANSFER')).toBe('transfer');
  });

  it('moves a time slightly in the server future back to the server now', () => {
    const serverNow = Date.parse('2026-12-10T13:35:00Z'); // 14:35 at +01:00
    // 30 s ahead of the server, same day: becomes server now - 2 s, in the draft's own offset.
    expect(clampNearFuture('2026-12-10T14:35:30+01:00', serverNow)).toBe('2026-12-10T14:34:58+01:00');
    // In the past, far in the future, or another day: unchanged.
    expect(clampNearFuture('2026-12-10T14:00:00+01:00', serverNow)).toBe('2026-12-10T14:00:00+01:00');
    expect(clampNearFuture('2026-12-10T16:00:00+01:00', serverNow)).toBe('2026-12-10T16:00:00+01:00');
    expect(clampNearFuture('2026-12-11T00:05:00+01:00', Date.parse('2026-12-10T22:58:00Z'))).toBe('2026-12-11T00:05:00+01:00');
    const body = createTransactionRequest({ type: 'WITHDRAWAL', splits: [split({ amount: new Big(1), date: '2026-12-10T14:35:30+01:00', sourceId: '1', destinationName: 'x' })] }, serverNow);
    expect(body.transactions[0].date).toBe('2026-12-10T14:34:58+01:00');
  });
});

describe('piggy bank amounts', () => {
  const czk = { id: '31', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Czech koruna' };
  const piggyBank: PiggyBank = {
    id: '1',
    name: 'Dovolená',
    currency: czk,
    targetAmount: new Big('20000.00'),
    currentAmount: new Big('7000.00'),
    leftToSave: new Big('13000.00'),
    percentage: 35,
    startDate: null,
    targetDate: null,
    accounts: [
      { accountId: '1', accountName: 'Běžný účet', currentAmount: new Big('2000.00') },
      { accountId: '2', accountName: 'Spořicí účet', currentAmount: new Big('5000.00') },
    ],
    groupTitle: null,
    notes: null,
    active: true,
    order: 1,
    groupId: null,
  };

  it('sends the new absolute amount and every account', () => {
    expect(JSON.stringify(piggyBankAmountRequest(piggyBank, '2', new Big(500)))).toBe(
      '{"accounts":[{"account_id":"1"},{"account_id":"2","current_amount":"5500.00"}]}',
    );
    expect(piggyBankAmountRequest(piggyBank, '1', new Big(-2000)).accounts[0].current_amount).toBe('0.00');
    // Exactly reaching the target is fine.
    expect(piggyBankAmountRequest(piggyBank, '2', new Big(13000)).accounts[1].current_amount).toBe('18000.00');
  });

  it('validates the change locally', () => {
    expect(validationOf(() => piggyBankAmountRequest(piggyBank, '1', new Big('-2000.01'))).fieldErrors).toHaveProperty(['accounts.0.current_amount']);
    validationOf(() => piggyBankAmountRequest(piggyBank, '2', new Big('13000.01')));
    expect(validationOf(() => piggyBankAmountRequest(piggyBank, '99', new Big(1))).fieldErrors).toHaveProperty('accounts');
  });

  it('applies a retry only once', () => {
    // No expectation or no change: always apply.
    expect(piggyBankRetryCheck(piggyBank, '2', new Big(500), null)).toBe('apply');
    expect(piggyBankRetryCheck(piggyBank, '2', new Big(0), new Big(1))).toBe('apply');
    // Unchanged since the user started: apply.
    expect(piggyBankRetryCheck(piggyBank, '2', new Big(500), new Big(5000))).toBe('apply');
    // Already expected + delta: an earlier attempt whose answer was lost was stored.
    expect(piggyBankRetryCheck(piggyBank, '2', new Big(500), new Big(4500))).toBe('alreadyApplied');
    expect(piggyBankRetryCheck(piggyBank, '1', new Big(-500), new Big(2500))).toBe('alreadyApplied');
    // Changed meanwhile by somebody else: rejected.
    expect(validationOf(() => piggyBankRetryCheck(piggyBank, '2', new Big(500), new Big(4000))).fieldErrors).toHaveProperty(['accounts.1.current_amount']);
    // An unknown account is reported by the body builder.
    expect(piggyBankRetryCheck(piggyBank, '99', new Big(1), new Big(0))).toBe('apply');
  });
});

describe('external id (statement import)', () => {
  const draft = (externalId?: string | null): TransactionDraft => ({
    type: 'WITHDRAWAL',
    splits: [split({ amount: new Big('10'), sourceId: '1', destinationName: 'Shop', externalId })],
  });

  it('is sent on create only when set', () => {
    expect(createTransactionRequest(draft(' BANK-1 '), later).transactions[0].external_id).toBe('BANK-1');
    expect('external_id' in createTransactionRequest(draft(), later).transactions[0]).toBe(false);
    expect('external_id' in createTransactionRequest(draft(null), later).transactions[0]).toBe(false);
  });

  it('is kept on update unless the draft names it ("" clears)', () => {
    expect('external_id' in updateTransactionRequest(draft(), later).transactions[0]).toBe(false);
    expect(updateTransactionRequest(draft(null), later).transactions[0].external_id).toBe('');
    expect(updateTransactionRequest(draft('X'), later).transactions[0].external_id).toBe('X');
  });
});
