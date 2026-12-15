import { describe, expect, it } from 'vitest';
import type { AccountListType, AccountRole } from '@/domain/models';
import { Big } from '@/lib/decimal';
import { LIVE } from '../live';
import { daysAgo, expectAmount, expectFireflyError, liveKit } from '../liveKit';

describe.skipIf(!LIVE)('live: accounts', () => {
  const kit = liveKit();

  it('creates asset accounts of every role with an opening balance and reads them back', async () => {
    const k = kit();
    const roles: AccountRole[] = ['defaultAsset', 'savingAsset', 'sharedAsset', 'ccAsset', 'cashWalletAsset'];
    for (const role of roles) {
      const account = await k.asset(`Asset ${role}`, '1234.56', role);
      expect(account.type).toBe('ASSET');
      expect(account.role).toBe(role);
      expect(account.currency.code).toBe('CZK');
      expect(account.active).toBe(true);
      expectAmount((await k.f.account(account.id)).balance, '1234.56', `opening balance of ${role}`);
      const draft = await k.m.accountDraft(account.id);
      expect(draft.role).toBe(role);
      expect(draft.type).toBe('ASSET');
      expectAmount(draft.openingBalance, '1234.56', 'draft opening balance');
      expect(draft.openingBalanceDate).toBe(daysAgo(40));
      if (role === 'ccAsset') expect(draft.monthlyPaymentDate).not.toBeNull();
    }
    const assets = await k.f.accounts('asset');
    expect(assets.filter((a) => a.name.includes('Asset ')).length).toBeGreaterThanOrEqual(roles.length);
  });

  it('creates expense, revenue and liability accounts of every kind', async () => {
    const k = kit();
    const shop = await k.expense('Expense');
    expect(shop.type).toBe('EXPENSE');
    const employer = await k.revenue('Revenue');
    expect(employer.type).toBe('REVENUE');

    const kinds = [
      ['loan', 'debit'],
      ['debt', 'credit'],
      ['mortgage', 'debit'],
    ] as const;
    for (const [liabilityType, liabilityDirection] of kinds) {
      const account = await k.m.createAccount({
        name: k.name(`Liability ${liabilityType}`),
        type: 'LIABILITY',
        currencyCode: 'CZK',
        liabilityType,
        liabilityDirection,
        openingBalance: new Big('50000'),
        openingBalanceDate: daysAgo(40),
        interest: new Big('5.5'),
        interestPeriod: 'yearly',
      });
      k.laterAccount(account.id);
      expect(account.type).toBe('LIABILITY');
      expect(account.liabilityType).toBe(liabilityType);
      expect(account.liabilityDirection).toBe(liabilityDirection);
      const draft = await k.m.accountDraft(account.id);
      expect(draft.liabilityType).toBe(liabilityType);
      expect(draft.liabilityDirection).toBe(liabilityDirection);
      expectAmount(draft.openingBalance, '50000', `opening balance of the ${liabilityType} (positive in the draft)`);
      expectAmount(draft.interest, '5.5', 'interest');
      expect(draft.interestPeriod).toBe('yearly');
      // I owe the bank (debit): negative balance; somebody owes me (credit): positive.
      const balance = (await k.f.account(account.id)).balance;
      expect(balance.abs().toFixed()).toBe('50000');
    }

    const lists: [AccountListType, string][] = [
      ['expense', shop.id],
      ['revenue', employer.id],
      ['all', shop.id],
    ];
    for (const [type, id] of lists) expect((await k.f.accounts(type)).some((a) => a.id === id), `${type} lists ${id}`).toBe(true);
    const liabilities = await k.f.accounts('liabilities');
    expect(liabilities.filter((a) => a.name.includes('Liability ')).length).toBe(3);
    // System accounts (initial balance) are not part of "all".
    expect((await k.f.accounts('all')).every((a) => a.type !== 'INITIAL_BALANCE')).toBe(true);
  });

  it('updates an account (name, notes, numbers, net worth, active) and deletes it', async () => {
    const k = kit();
    const account = await k.asset('Editable');
    const draft = await k.m.accountDraft(account.id);
    const newName = k.name('Edited');
    const updated = await k.m.updateAccount(account.id, {
      ...draft,
      name: newName,
      notes: 'line 1\nline 2',
      accountNumber: '123456/0100',
      iban: 'CZ65 0800 0000 1920 0014 5399',
      bic: 'GIBACZPX',
      includeInNetWorth: false,
      openingBalance: new Big('2500'),
    });
    expect(updated.name).toBe(newName);
    const read = await k.f.account(account.id);
    expect(read.notes).toBe('line 1\nline 2');
    expect(read.accountNumber).toBe('123456/0100');
    expect(read.iban).toBe('CZ6508000000192000145399');
    expect(read.includeInNetWorth).toBe(false);
    expectAmount(read.balance, '2500', 'new opening balance');
    const back = await k.m.accountDraft(account.id);
    expect(back.bic).toBe('GIBACZPX');

    // Clearing optional values removes them; deactivating keeps the account readable.
    const cleared = await k.m.updateAccount(account.id, { ...back, notes: '', accountNumber: '', iban: '', bic: '', active: false });
    expect(cleared.active).toBe(false);
    const readCleared = await k.f.account(account.id);
    expect(readCleared.notes).toBeNull();
    expect(readCleared.accountNumber).toBeNull();
    expect(readCleared.iban).toBeNull();
    expect((await k.f.accounts('asset')).some((a) => a.id === account.id && !a.active), 'inactive accounts are listed').toBe(true);

    await k.m.deleteAccount(account.id);
    await expectFireflyError(() => k.f.account(account.id), 'notFound');
  });

  it("lists an account's transactions with and without bounds, the opening balance included", async () => {
    const k = kit();
    const account = await k.asset('With history', '5000');
    const tx = await k.withdrawal(account, '120', k.name('history purchase'));
    const day = tx.splits[0].date.slice(0, 10);

    const all = await k.f.accountTransactions(account.id, 1);
    expect(all.items.map((g) => g.id)).toContain(tx.id);
    expect(all.items.some((g) => g.splits[0].type === 'OPENING_BALANCE'), 'opening balance listed').toBe(true);
    expect(all.total).toBe(2);
    expect(all.currentPage).toBe(1);
    expect(all.totalPages).toBe(1);

    // A single day (the server needs start < end; the extra day is dropped again).
    const oneDay = await k.f.accountTransactions(account.id, 1, day, day);
    expect(oneDay.items.map((g) => g.id)).toEqual([tx.id]);
    // Open-ended bounds.
    expect((await k.f.accountTransactions(account.id, 1, day, null)).items.map((g) => g.id)).toEqual([tx.id]);
    expect((await k.f.accountTransactions(account.id, 1, null, daysAgo(1))).items.every((g) => g.id !== tx.id)).toBe(true);
    // A page past the end is empty.
    expect((await k.f.accountTransactions(account.id, 2)).items).toEqual([]);
    expectAmount((await k.f.account(account.id)).balance, '4880', 'balance after the withdrawal');
  });
});
