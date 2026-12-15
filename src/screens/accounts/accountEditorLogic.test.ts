import { beforeAll, describe, expect, it } from 'vitest';
import type { AccountDraft } from '@/domain/models';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import {
  type AccountForm, amountText, draftToForm, formDiffers, formToDraft, isValidBic, isValidIban, mapAccountServerErrors,
  newAccountForm, normalizeIban, parseAccountType, percentText, validateAccountForm, visibleAccountErrors,
} from './accountEditorLogic';

const TODAY = '2026-12-15';

beforeAll(() => setLanguageForTests('cs'));

const form = (patch: Partial<AccountForm> = {}): AccountForm => ({ ...newAccountForm('ASSET', TODAY), name: 'Běžný účet', ...patch });
const keys = (f: AccountForm) => Object.fromEntries([...validateAccountForm(f, 2)].map(([k, v]) => [k, `${v.key}${v.eager ? '!' : ''}`]));

describe('parseAccountType', () => {
  it('reads AccountType names and the list filter name', () => {
    expect(parseAccountType('expense')).toBe('EXPENSE');
    expect(parseAccountType('LIABILITIES')).toBe('LIABILITY');
    expect(parseAccountType('Liability')).toBe('LIABILITY');
    expect(parseAccountType(null)).toBe('ASSET');
    expect(parseAccountType('cash')).toBe('ASSET');
  });
});

describe('IBAN and BIC', () => {
  it('checks the mod-97 checksum', () => {
    expect(isValidIban(normalizeIban('CZ65 0800 0000 1920 0014 5399'))).toBe(true);
    expect(isValidIban(normalizeIban('CZ66 0800 0000 1920 0014 5399'))).toBe(false);
    expect(isValidIban('GB82WEST12345698765432')).toBe(true);
    expect(isValidIban('CZ65')).toBe(false);
  });

  it('checks the BIC shape', () => {
    expect(isValidBic('GIBACZPX')).toBe(true);
    expect(isValidBic('GIBACZPXXXX')).toBe(true);
    expect(isValidBic('GIBACZ')).toBe(false);
  });
});

describe('validateAccountForm', () => {
  it('requires a name (not eagerly)', () => {
    expect(keys(form({ name: '  ' }))).toEqual({ NAME: 'accounts_error_name_required' });
  });

  it('checks amounts eagerly', () => {
    expect(keys(form({ openingBalance: '12,3,4' }))).toEqual({ OPENING_BALANCE: 'accounts_error_amount_invalid!' });
    expect(keys(form({ openingBalance: '-1 250,50' }))).toEqual({});
    expect(keys(form({ type: 'LIABILITY', openingBalance: '-5' }))).toEqual({ OPENING_BALANCE: 'accounts_error_amount_positive!' });
    expect(keys(form({ virtualBalance: '0' }))).toEqual({ VIRTUAL_BALANCE: 'accounts_error_virtual_positive!' });
  });

  it('ignores fields of other types', () => {
    expect(keys(form({ type: 'EXPENSE', openingBalance: 'x', virtualBalance: 'y', interest: '500' }))).toEqual({});
  });

  it('checks the liability fields', () => {
    expect(keys(form({ type: 'LIABILITY', liabilityType: null, liabilityDirection: null, interest: '150' }))).toEqual({
      LIABILITY_TYPE: 'accounts_error_liability_type_required',
      LIABILITY_DIRECTION: 'accounts_error_direction_required',
      INTEREST: 'accounts_error_interest_range!',
    });
    expect(keys(form({ type: 'LIABILITY', interest: '4,125' }))).toEqual({});
  });

  it('requires a payment date for credit cards', () => {
    expect(keys(form({ role: 'ccAsset' }))).toEqual({ MONTHLY_PAYMENT_DATE: 'accounts_error_payment_date_required' });
  });

  it('checks IBAN characters eagerly and the checksum on blur', () => {
    expect(keys(form({ iban: 'CZ65 08Ů0' }))).toEqual({ IBAN: 'accounts_error_iban_chars!' });
    expect(keys(form({ iban: 'CZ66 0800 0000 1920 0014 5399' }))).toEqual({ IBAN: 'accounts_error_iban_invalid' });
    expect(keys(form({ bic: 'ABC' }))).toEqual({ BIC: 'accounts_error_bic_invalid' });
  });
});

describe('visibleAccountErrors', () => {
  it('shows eager errors, touched errors and server errors of shown fields', () => {
    const f = form({ name: '', openingBalance: 'x' });
    const local = validateAccountForm(f, 2);
    const server = new Map([['INTEREST', 'hidden'], ['IBAN', 'Bad IBAN']] as const);
    expect([...visibleAccountErrors(f, local, new Set(), server).keys()]).toEqual(['OPENING_BALANCE', 'IBAN']);
    expect([...visibleAccountErrors(f, local, new Set(['NAME']), new Map()).keys()]).toEqual(['NAME', 'OPENING_BALANCE']);
  });
});

describe('formDiffers', () => {
  it('ignores the type of a new account', () => {
    const base = newAccountForm('ASSET', TODAY);
    expect(formDiffers({ ...base, type: 'EXPENSE' }, base, 'NEW')).toBe(false);
    expect(formDiffers({ ...base, type: 'EXPENSE' }, base, 'EDIT')).toBe(true);
    expect(formDiffers({ ...base, name: 'x' }, base, 'NEW')).toBe(true);
  });
});

describe('drafts', () => {
  const stored: AccountDraft = {
    name: 'Hypotéka',
    type: 'LIABILITY',
    currencyCode: 'CZK',
    openingBalance: new Big('-2500000'),
    openingBalanceDate: '2021-06-01',
    iban: 'CZ6508000000192000145399',
    liabilityType: 'mortgage',
    liabilityDirection: 'debit',
    interest: new Big('4.29'),
    interestPeriod: 'yearly',
    active: true,
    includeInNetWorth: true,
    notes: 'Fixace',
    groupTitle: 'Bydlení',
  };

  it('prefills the form', () => {
    const f = draftToForm(stored, TODAY);
    expect(f.openingBalance).toBe('2500000');
    expect(f.iban).toBe('CZ65 0800 0000 1920 0014 5399');
    expect(f.interest).toBe('4,29');
    expect(f.role).toBe('defaultAsset');
    expect(f.groupTitle).toBe('Bydlení');
  });

  it('sends unchanged currency and group as null', () => {
    const f = draftToForm(stored, TODAY);
    const d = formToDraft(f, stored, 2);
    expect(d.currencyCode).toBeNull();
    expect(d.groupTitle).toBeNull();
    expect(d.openingBalance?.toString()).toBe('2500000');
    expect(d.openingBalanceDate).toBe('2021-06-01');
    expect(d.iban).toBe('CZ6508000000192000145399');
    expect(d.interest?.toString()).toBe('4.29');
    expect(d.role).toBeNull();
    expect(d.virtualBalance).toBeNull();
  });

  it('removes the group with "" and the opening balance with 0', () => {
    const f = { ...draftToForm(stored, TODAY), groupTitle: ' ', openingBalance: '0', interest: '' };
    const d = formToDraft(f, stored, 2);
    expect(d.groupTitle).toBe('');
    expect(d.openingBalance).toBeNull();
    expect(d.openingBalanceDate).toBeNull();
    expect(d.interest?.toString()).toBe('0');
  });

  it('builds a new asset draft', () => {
    const d = formToDraft(form({ role: 'ccAsset', monthlyPaymentDate: '2026-12-25', openingBalance: '-1 250,50', virtualBalance: '50000', bic: ' gibaczpx', groupTitle: '' }), null, 2);
    expect(d.role).toBe('ccAsset');
    expect(d.monthlyPaymentDate).toBe('2026-12-25');
    expect(d.openingBalance?.toString()).toBe('-1250.5');
    expect(d.virtualBalance?.toString()).toBe('50000');
    expect(d.bic).toBe('GIBACZPX');
    expect(d.groupTitle).toBeNull();
    expect(d.liabilityType).toBeNull();
    expect(d.interest).toBeNull();
  });

  it('formats amounts and percentages for fields', () => {
    expect(amountText(new Big('450'))).toBe('450');
    expect(amountText(new Big('12.5'))).toBe('12,50');
    expect(amountText(new Big('0.12345678'))).toBe('0,12345678');
    expect(percentText(new Big('4.50'))).toBe('4,5');
    expect(percentText(new Big('10'))).toBe('10');
  });
});

describe('mapAccountServerErrors', () => {
  it('maps known keys of shown fields and keeps the rest', () => {
    const f = form();
    const mapped = mapAccountServerErrors({ name: ['Taken'], 'data.iban': ['', 'Bad'], interest: ['x'], type: ['y'], notes: [' '] }, f);
    expect([...mapped.fields]).toEqual([['NAME', 'Taken'], ['IBAN', 'Bad']]);
    expect(mapped.unmapped).toEqual({ interest: ['x'], type: ['y'] });
  });
});
