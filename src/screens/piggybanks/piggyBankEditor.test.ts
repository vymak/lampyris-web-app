import { describe, expect, it } from 'vitest';
import type { Account, Currency, PiggyBank, PiggyBankDraft } from '@/domain/models';
import { Big, ZERO } from '@/lib/decimal';
import {
  type PiggyAccountOption, type PiggyBankForm, buildOptions, checkTarget, emptyForm, formFromDraft, isCompatible, mapServerErrors,
  monthlyToSave, newOptions, piggyFieldForServerKey, sameForm, saveConfirmation, toDraft, validatePiggyBank, visiblePiggyErrors,
} from './piggyBankEditor';

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Czech koruna' };
const EUR: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
const TODAY = '2026-12-11';

const option = (id: string, currency = CZK, saved: Big | null = null): PiggyAccountOption => ({ id, name: `Account ${id}`, currency, active: true, saved });

function account(id: string, overrides: Partial<Account> = {}): Account {
  return {
    id, name: `Account ${id}`, type: 'ASSET', role: 'savingAsset', currency: CZK, balance: ZERO, balanceInPrimary: null, active: true,
    includeInNetWorth: true, accountNumber: null, iban: null, liabilityType: null, liabilityDirection: null, notes: null,
    lastActivity: null, order: null, groupTitle: null, groupId: null, ...overrides,
  };
}

const validForm = (overrides: Partial<PiggyBankForm> = {}): PiggyBankForm => ({ ...emptyForm(TODAY), name: 'Auto', accountIds: ['a'], targetAmount: '100000', ...overrides });

describe('checkTarget', () => {
  it('accepts a positive amount and rejects the rest', () => {
    expect(checkTarget('', 2).kind).toBe('empty');
    expect(checkTarget('1 000,50', 2)).toMatchObject({ kind: 'valid' });
    expect(checkTarget('x', 2)).toMatchObject({ kind: 'invalid', error: { key: 'piggy_error_invalid' } });
    expect(checkTarget('-5', 2)).toMatchObject({ kind: 'invalid', error: { key: 'piggy_error_positive' } });
    expect(checkTarget('5,5', 0)).toMatchObject({ kind: 'invalid', error: { key: 'piggy_error_whole' } });
    expect(checkTarget('99999999999', 2)).toMatchObject({ kind: 'invalid', error: { key: 'piggy_editor_error_target_too_large' } });
  });
});

describe('validatePiggyBank', () => {
  const accounts = [option('a'), option('b'), option('e', EUR)];
  it('passes a valid form', () => {
    expect(validatePiggyBank(validForm(), accounts, 2).size).toBe(0);
  });
  it('reports missing values lazily and wrong values eagerly', () => {
    const problems = validatePiggyBank({ ...emptyForm(TODAY) }, accounts, 2);
    expect(problems.get('name')).toMatchObject({ eager: false });
    expect(problems.get('accounts')).toMatchObject({ eager: false });
    expect(problems.get('targetAmount')).toMatchObject({ eager: false });
    expect(Object.keys(visiblePiggyErrors(problems, {}, false))).toEqual([]);
    expect(Object.keys(visiblePiggyErrors(problems, {}, true)).sort()).toEqual(['accounts', 'name', 'targetAmount']);
  });
  it('checks currencies and dates', () => {
    const problems = validatePiggyBank(validForm({ accountIds: ['a', 'e'], targetDate: TODAY, hasTarget: false }), accounts, 2);
    expect(problems.get('accounts')!.error).toMatchObject({ key: 'piggy_editor_error_accounts_currency' });
    expect(problems.get('targetDate')!.error).toMatchObject({ key: 'piggy_editor_error_target_date_after_start' });
    expect(problems.has('targetAmount')).toBe(false);
    expect(validatePiggyBank(validForm({ startDate: '1970-01-01' }), accounts, 2).has('startDate')).toBe(true);
    expect(validatePiggyBank(validForm({ targetDate: '2038-02-01' }), accounts, 2).get('targetDate')!.error).toMatchObject({ key: 'piggy_editor_error_date_range' });
  });
  it('lets server errors win', () => {
    const errors = visiblePiggyErrors(new Map(), { name: { kind: 'server', message: 'taken' } }, false);
    expect(errors.name).toEqual({ kind: 'server', message: 'taken' });
  });
});

describe('toDraft', () => {
  const accounts = [option('a'), option('b')];
  it('creates a new piggy bank', () => {
    const draft = toDraft(validForm({ group: ' Cíle ', notes: '  ' }), accounts, 2, null, null);
    expect(draft).toMatchObject({ name: 'Auto', accountIds: ['a'], currencyId: '1', startDate: TODAY, targetDate: null, notes: null, groupTitle: 'Cíle' });
    expect(draft.targetAmount!.toString()).toBe('100000');
  });
  it('sends only changes when editing', () => {
    const initial = validForm({ group: 'Cíle', notes: 'x' });
    const same = toDraft(initial, accounts, 2, initial, CZK);
    expect(same.currencyId).toBeNull();
    expect(same.groupTitle).toBeNull();
    expect(same.notes).toBe('x');
    const removed = toDraft({ ...initial, group: '', notes: '', hasTarget: false }, accounts, 2, initial, CZK);
    expect(removed.groupTitle).toBe('');
    expect(removed.notes).toBe('');
    expect(removed.targetAmount).toBeNull();
    expect(toDraft(initial, accounts, 2, initial, EUR).currencyId).toBe('1');
  });
});

describe('server keys', () => {
  it('maps keys to fields', () => {
    expect(piggyFieldForServerKey('accounts.0.account_id')).toBe('accounts');
    expect(piggyFieldForServerKey('target_amount')).toBe('targetAmount');
    expect(piggyFieldForServerKey('object_group_title')).toBe('group');
    expect(piggyFieldForServerKey('foo')).toBeNull();
    const { mapped, unmapped } = mapServerErrors({ name: ['Taken'], foo: ['Bad'] });
    expect(mapped.name).toEqual({ kind: 'server', message: 'Taken' });
    expect(unmapped).toEqual({ foo: ['Bad'] });
  });
});

describe('options', () => {
  it('lists active accounts for a new piggy bank', () => {
    expect(newOptions([account('a'), account('b', { active: false })]).map((o) => o.id)).toEqual(['a']);
  });
  it('keeps every linked account when editing', () => {
    const piggy: PiggyBank = {
      id: 'p', name: 'Auto', currency: CZK, targetAmount: new Big('1000'), currentAmount: new Big('300'), leftToSave: null, percentage: null,
      startDate: '2026-01-01', targetDate: null, groupTitle: null, notes: null, active: true, order: null, groupId: null,
      accounts: [
        { accountId: 'b', accountName: 'Account b', currentAmount: new Big('200') },
        { accountId: 'loan', accountName: 'Loan', currentAmount: new Big('100') },
      ],
    };
    const draft: PiggyBankDraft = { name: 'Auto', accountIds: ['b', 'loan'], targetAmount: new Big('1000'), startDate: null, targetDate: null, notes: null, groupTitle: 'Cíle' };
    const options = buildOptions([account('a'), account('b', { active: false })], draft, piggy);
    expect(options.map((o) => [o.id, o.saved?.toString() ?? null, o.active])).toEqual([
      ['a', null, true],
      ['b', '200', false],
      ['loan', '100', true],
    ]);
    const form = formFromDraft(draft, piggy, options, TODAY, (a) => a.toString());
    expect(form).toMatchObject({ accountIds: ['b', 'loan'], hasTarget: true, targetAmount: '1000', startDate: '2026-01-01', group: 'Cíle' });
    expect(sameForm(form, { ...form })).toBe(true);
    expect(sameForm(form, { ...form, accountIds: ['b'] })).toBe(false);
  });
  it('allows one currency only', () => {
    expect(isCompatible(option('e', EUR), [option('a')])).toBe(false);
    expect(isCompatible(option('e', EUR), [])).toBe(true);
  });
});

describe('monthlyToSave', () => {
  it('splits the rest over whole months', () => {
    expect(monthlyToSave(new Big('1200'), new Big('0'), TODAY, '2027-12-11', TODAY, 2)!.toFixed(2)).toBe('100.00');
    expect(monthlyToSave(new Big('1200'), new Big('1200'), TODAY, '2027-12-11', TODAY, 2)).toBeNull();
    expect(monthlyToSave(new Big('1200'), ZERO, TODAY, '2026-12-01', TODAY, 2)).toBeNull();
    expect(monthlyToSave(new Big('1200'), ZERO, TODAY, '2026-12-20', TODAY, 2)!.toString()).toBe('1200');
  });
});

describe('saveConfirmation', () => {
  const accounts = [option('a', CZK, new Big('300')), option('b', CZK, new Big('0'))];
  const initial = validForm({ accountIds: ['a', 'b'], targetAmount: '1000' });
  it('asks before unlinking money or cutting the target', () => {
    const base = { isNew: false, accounts, initial, savedTotal: new Big('300'), decimals: 2, currency: CZK };
    expect(saveConfirmation({ ...base, form: initial })).toBeNull();
    expect(saveConfirmation({ ...base, isNew: true, form: { ...initial, accountIds: ['b'] } })).toBeNull();
    const removed = saveConfirmation({ ...base, form: { ...initial, accountIds: ['b'] } })!;
    expect(removed.removedAccounts).toEqual(['Account a']);
    expect(removed.removedAmount!.toString()).toBe('300');
    expect(removed.excessOverTarget).toBeNull();
    const excess = saveConfirmation({ ...base, form: { ...initial, targetAmount: '100' } })!;
    expect(excess.removedAmount).toBeNull();
    expect(excess.excessOverTarget!.toString()).toBe('200');
  });
});
