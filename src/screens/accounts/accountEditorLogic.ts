/*
 * Pure logic of the account editor (Android: ui/accounts/AccountEditorModels.kt and AccountEditorLogic.kt): the form,
 * parsing, validation, the mapping between AccountDraft and the form, and the mapping of server validation errors to
 * fields. The form keeps the texts exactly as typed.
 */
import type { AccountDraft, AccountRole, AccountType, InterestPeriod, LiabilityDirection, LiabilityType } from '@/domain/models';
import { decimalSeparator, formatAmountPlain, parseAmount } from '@/format/money';
import type { LocalDate } from '@/lib/dates';
import { Big, ZERO, scaleOf } from '@/lib/decimal';
import { formatIban } from './accountsModel';

/** Account families the app can create and edit. */
export const EDITABLE_ACCOUNT_TYPES: AccountType[] = ['ASSET', 'EXPENSE', 'REVENUE', 'LIABILITY'];

/** Asset roles in the order of the role menu. */
export const ACCOUNT_ROLES: AccountRole[] = ['defaultAsset', 'sharedAsset', 'savingAsset', 'ccAsset', 'cashWalletAsset'];
export const LIABILITY_TYPES: LiabilityType[] = ['loan', 'debt', 'mortgage'];
export const LIABILITY_DIRECTIONS: LiabilityDirection[] = ['debit', 'credit'];
export const INTEREST_PERIODS: InterestPeriod[] = ['daily', 'monthly', 'yearly'];

/** Field limits (the server allows more for some of them, but its database columns may not). */
export const MAX_NAME_LENGTH = 255;
export const MAX_ACCOUNT_NUMBER_LENGTH = 255;
export const MAX_GROUP_LENGTH = 255;
export const MAX_NOTES_LENGTH = 32_768;
export const MAX_AMOUNT_LENGTH = 24;
export const MAX_IBAN_INPUT_LENGTH = 48;
export const MAX_BIC_INPUT_LENGTH = 16;

/** Interest is a percentage; allow a few more decimals than money ("4,125"). */
export const INTEREST_FRACTION_DIGITS = 4;

export type AccountEditorMode = 'NEW' | 'EDIT';

/** Fields that can show an error. */
export type AccountFormField =
  | 'NAME' | 'ROLE' | 'MONTHLY_PAYMENT_DATE' | 'CURRENCY'
  | 'OPENING_BALANCE' | 'OPENING_BALANCE_DATE' | 'VIRTUAL_BALANCE'
  | 'ACCOUNT_NUMBER' | 'IBAN' | 'BIC'
  | 'LIABILITY_TYPE' | 'LIABILITY_DIRECTION' | 'INTEREST' | 'INTEREST_PERIOD'
  | 'NOTES' | 'GROUP' | 'ACTIVE' | 'INCLUDE_NET_WORTH';

/** The whole editable account. Fields that do not apply to [type] are kept but not sent. */
export interface AccountForm {
  type: AccountType;
  name: string;
  role: AccountRole;
  /** Credit cards only (role ccAsset). */
  monthlyPaymentDate: LocalDate | null;
  /** Asset and liability. Null = the primary currency (new account). */
  currencyCode: string | null;
  /** Asset: may be negative. Liability: positive start amount; the direction gives the sign. */
  openingBalance: string;
  openingBalanceDate: LocalDate;
  /** Asset only, must be > 0 when given. */
  virtualBalance: string;
  accountNumber: string;
  iban: string;
  bic: string;
  liabilityType: LiabilityType | null;
  liabilityDirection: LiabilityDirection | null;
  /** Percent, 0..100; blank = 0. */
  interest: string;
  /** Null when the server holds a period the API cannot write back (weekly, quarterly, half-year). */
  interestPeriod: InterestPeriod | null;
  includeInNetWorth: boolean;
  active: boolean;
  notes: string;
  groupTitle: string;
}

export const isAssetForm = (f: AccountForm) => f.type === 'ASSET';
export const isLiabilityForm = (f: AccountForm) => f.type === 'LIABILITY';
export const hasCurrency = (f: AccountForm) => isAssetForm(f) || isLiabilityForm(f);
export const hasOpeningBalance = hasCurrency;
export const hasNetWorth = hasCurrency;
export const isCreditCard = (f: AccountForm) => isAssetForm(f) && f.role === 'ccAsset';

/** Whether [field] is shown for the form's type. */
export function formShows(f: AccountForm, field: AccountFormField): boolean {
  switch (field) {
    case 'ROLE':
    case 'VIRTUAL_BALANCE':
      return isAssetForm(f);
    case 'MONTHLY_PAYMENT_DATE':
      return isCreditCard(f);
    case 'CURRENCY':
      return hasCurrency(f);
    case 'OPENING_BALANCE':
    case 'OPENING_BALANCE_DATE':
      return hasOpeningBalance(f);
    case 'LIABILITY_TYPE':
    case 'LIABILITY_DIRECTION':
    case 'INTEREST':
    case 'INTEREST_PERIOD':
      return isLiabilityForm(f);
    case 'INCLUDE_NET_WORTH':
      return hasNetWorth(f);
    default:
      return true;
  }
}

/**
 * The account family of a new account from the route's `type` (an AccountType name). LIABILITIES (the list filter
 * name) is accepted too; anything else, including null, gives ASSET.
 */
export function parseAccountType(name: string | null | undefined): AccountType {
  switch ((name ?? '').trim().toUpperCase()) {
    case 'EXPENSE':
      return 'EXPENSE';
    case 'REVENUE':
      return 'REVENUE';
    case 'LIABILITY':
    case 'LIABILITIES':
      return 'LIABILITY';
    default:
      return 'ASSET';
  }
}

/** An empty form for a new account of [type]. */
export function newAccountForm(type: AccountType, today: LocalDate): AccountForm {
  return {
    type,
    name: '',
    role: 'defaultAsset',
    monthlyPaymentDate: null,
    currencyCode: null,
    openingBalance: '',
    openingBalanceDate: today,
    virtualBalance: '',
    accountNumber: '',
    iban: '',
    bic: '',
    liabilityType: 'loan',
    liabilityDirection: 'debit',
    interest: '',
    interestPeriod: 'monthly',
    includeInNetWorth: true,
    active: true,
    notes: '',
    groupTitle: '',
  };
}

/** An amount for an editable field: "450", "12,50", "-1234,56", "0,12345678". */
export function amountText(value: Big): string {
  return formatAmountPlain(value, Math.max(2, scaleOf(value)));
}

/** A percentage for an editable field, with the UI language's decimal separator: "4,5" / "4.5", "10". */
export function percentText(value: Big): string {
  return value.toFixed(scaleOf(value)).replace('.', decimalSeparator());
}

/** The form prefilled from a stored account. Liability start amounts are shown positive. */
export function draftToForm(draft: AccountDraft, today: LocalDate): AccountForm {
  const opening = draft.openingBalance && !draft.openingBalance.eq(0) ? draft.openingBalance : null;
  return {
    type: draft.type,
    name: draft.name,
    role: draft.role ?? 'defaultAsset',
    monthlyPaymentDate: draft.monthlyPaymentDate ?? null,
    currencyCode: draft.currencyCode ?? null,
    openingBalance: opening ? amountText(draft.type === 'LIABILITY' ? opening.abs() : opening) : '',
    openingBalanceDate: draft.openingBalanceDate ?? today,
    virtualBalance: draft.virtualBalance && draft.virtualBalance.gt(0) ? amountText(draft.virtualBalance) : '',
    accountNumber: draft.accountNumber ?? '',
    iban: draft.iban?.trim() ? formatIban(draft.iban) : '',
    bic: draft.bic ?? '',
    liabilityType: draft.liabilityType ?? null,
    liabilityDirection: draft.liabilityDirection ?? null,
    interest: draft.interest && !draft.interest.eq(0) ? percentText(draft.interest) : '',
    interestPeriod: draft.interestPeriod ?? null,
    includeInNetWorth: draft.includeInNetWorth ?? true,
    active: draft.active ?? true,
    notes: draft.notes ?? '',
    groupTitle: draft.groupTitle ?? '',
  };
}

/** IBAN or BIC without whitespace, upper case ("cz65 0800 …" -> "CZ650800…"). */
export const normalizeIban = (text: string) => text.replace(/\s/g, '').toUpperCase();
export const normalizeBic = normalizeIban;

const IBAN_SHAPE = /^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/;
const BIC_SHAPE = /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/;

/** Only A-Z and 0-9 (after normalizeIban). */
export const hasOnlyIbanCharacters = (iban: string) => /^[A-Z0-9]*$/.test(iban);

/**
 * Shape (country, check digits, 15..34 characters) and the ISO 13616 mod-97 checksum, the same check Firefly III
 * runs. [iban] must be normalized.
 */
export function isValidIban(iban: string): boolean {
  if (!IBAN_SHAPE.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const c of rearranged) {
    const value = c >= '0' && c <= '9' ? c.charCodeAt(0) - 48 : c.charCodeAt(0) - 55;
    remainder = value >= 10 ? (remainder * 100 + value) % 97 : (remainder * 10 + value) % 97;
  }
  return remainder === 1;
}

/** 8 or 11 characters: bank (4 letters), country (2 letters), location (2), optional branch (3). */
export const isValidBic = (bic: string) => BIC_SHAPE.test(bic);

/**
 * Result of a local check: a text key. [eager] problems (malformed amount, invalid characters, ...) are shown while
 * typing; missing or incomplete values only after the field was left or a save was attempted.
 */
export interface AccountLocalError {
  key: string;
  eager: boolean;
}

const HUNDRED = new Big(100);

/** Local checks of the fields shown for the form's type. [fractionDigits]: decimals accepted in amounts (>= 2). */
export function validateAccountForm(f: AccountForm, fractionDigits: number): Map<AccountFormField, AccountLocalError> {
  const errors = new Map<AccountFormField, AccountLocalError>();
  const add = (field: AccountFormField, key: string, eager: boolean) => {
    if (!errors.has(field)) errors.set(field, { key, eager });
  };

  const name = f.name.trim();
  if (!name) add('NAME', 'accounts_error_name_required', false);
  else if (name.length > MAX_NAME_LENGTH) add('NAME', 'accounts_error_too_long', true);

  if (isCreditCard(f) && f.monthlyPaymentDate === null) add('MONTHLY_PAYMENT_DATE', 'accounts_error_payment_date_required', false);

  if (hasOpeningBalance(f) && f.openingBalance.trim()) {
    const value = parseAmount(f.openingBalance, fractionDigits);
    if (value === null) add('OPENING_BALANCE', 'accounts_error_amount_invalid', true);
    else if (isLiabilityForm(f) && value.lt(0)) add('OPENING_BALANCE', 'accounts_error_amount_positive', true);
  }

  if (isAssetForm(f) && f.virtualBalance.trim()) {
    const value = parseAmount(f.virtualBalance, fractionDigits);
    if (value === null) add('VIRTUAL_BALANCE', 'accounts_error_amount_invalid', true);
    else if (value.lte(0)) add('VIRTUAL_BALANCE', 'accounts_error_virtual_positive', true);
  }

  if (isLiabilityForm(f)) {
    if (f.liabilityType === null) add('LIABILITY_TYPE', 'accounts_error_liability_type_required', false);
    if (f.liabilityDirection === null) add('LIABILITY_DIRECTION', 'accounts_error_direction_required', false);
    if (f.interest.trim()) {
      const value = parseAmount(f.interest, INTEREST_FRACTION_DIGITS);
      if (value === null) add('INTEREST', 'accounts_error_interest_invalid', true);
      else if (value.lt(0) || value.gt(HUNDRED)) add('INTEREST', 'accounts_error_interest_range', true);
    }
  }

  if (f.accountNumber.trim().length > MAX_ACCOUNT_NUMBER_LENGTH) add('ACCOUNT_NUMBER', 'accounts_error_too_long', true);

  const iban = normalizeIban(f.iban);
  if (iban) {
    if (!hasOnlyIbanCharacters(iban)) add('IBAN', 'accounts_error_iban_chars', true);
    else if (!isValidIban(iban)) add('IBAN', 'accounts_error_iban_invalid', false);
  }

  const bic = normalizeBic(f.bic);
  if (bic && !isValidBic(bic)) add('BIC', 'accounts_error_bic_invalid', false);

  if (f.notes.length > MAX_NOTES_LENGTH) add('NOTES', 'accounts_error_too_long', true);
  if (f.groupTitle.trim().length > MAX_GROUP_LENGTH) add('GROUP', 'accounts_error_too_long', true);

  return errors;
}

/** A message under a field: a local check (text key) or the server's own text. */
export type AccountFieldError = { kind: 'local'; key: string } | { kind: 'server'; message: string };

/**
 * Errors to show: eager local errors always, the others for [touched] fields, server errors for fields that are
 * shown (a server error wins over a local one for the same field).
 */
export function visibleAccountErrors(
  f: AccountForm,
  local: Map<AccountFormField, AccountLocalError>,
  touched: ReadonlySet<AccountFormField>,
  serverErrors: ReadonlyMap<AccountFormField, string>,
): Map<AccountFormField, AccountFieldError> {
  const result = new Map<AccountFormField, AccountFieldError>();
  for (const [field, error] of local) if (error.eager || touched.has(field)) result.set(field, { kind: 'local', key: error.key });
  for (const [field, message] of serverErrors) if (formShows(f, field)) result.set(field, { kind: 'server', message });
  return result;
}

function sameForm(a: AccountForm, b: AccountForm): boolean {
  return (Object.keys(a) as (keyof AccountForm)[]).every((k) => a[k] === b[k]);
}

/** Whether the form differs from [baseline]. For a new account the type alone is not a change worth confirming. */
export function formDiffers(f: AccountForm, baseline: AccountForm, mode: AccountEditorMode): boolean {
  return mode === 'NEW' ? !sameForm({ ...f, type: baseline.type }, baseline) : !sameForm(f, baseline);
}

/**
 * The draft to send. Only fields that apply to the type are filled.
 * - [original] is the stored account (edit) or null (new). When editing, an unchanged currency and an unchanged group
 *   are sent as null ("unchanged"), so the server does not touch them.
 * - Opening balance "0" or blank means none (on edit this deletes the stored opening balance). Liability start
 *   amounts are positive; the direction gives the sign.
 * - Liability interest blank = 0 (the server rejects null).
 * Call only when validateAccountForm returned no errors.
 */
export function formToDraft(f: AccountForm, original: AccountDraft | null, fractionDigits: number): AccountDraft {
  const asset = isAssetForm(f);
  const liability = isLiabilityForm(f);
  let opening: Big | null = null;
  if (hasOpeningBalance(f)) {
    const parsed = parseAmount(f.openingBalance, fractionDigits);
    if (parsed && !parsed.eq(0)) opening = liability ? parsed.abs() : parsed;
  }
  const virtual = asset ? parseAmount(f.virtualBalance, fractionDigits) : null;
  const group = f.groupTitle.trim();
  return {
    name: f.name.trim(),
    type: f.type,
    role: asset ? f.role : null,
    currencyCode: !hasCurrency(f) ? null : original && f.currencyCode === (original.currencyCode ?? null) ? null : f.currencyCode,
    iban: normalizeIban(f.iban) || null,
    bic: normalizeBic(f.bic) || null,
    accountNumber: f.accountNumber.trim() || null,
    openingBalance: opening,
    openingBalanceDate: opening ? f.openingBalanceDate : null,
    virtualBalance: virtual && virtual.gt(0) ? virtual : null,
    active: f.active,
    includeInNetWorth: f.includeInNetWorth,
    notes: f.notes.trim() || null,
    monthlyPaymentDate: isCreditCard(f) ? f.monthlyPaymentDate : null,
    liabilityType: liability ? f.liabilityType : null,
    liabilityDirection: liability ? f.liabilityDirection : null,
    interest: liability ? (parseAmount(f.interest, INTEREST_FRACTION_DIGITS) ?? ZERO) : null,
    interestPeriod: liability ? f.interestPeriod : null,
    groupTitle: original === null ? group || null : group === (original.groupTitle?.trim() ?? '') ? null : group,
  };
}

/** API request keys (POST/PUT /api/v1/accounts) to form fields. */
const SERVER_FIELD_KEYS: Record<string, AccountFormField> = {
  name: 'NAME',
  account_role: 'ROLE',
  monthly_payment_date: 'MONTHLY_PAYMENT_DATE',
  currency_id: 'CURRENCY',
  currency_code: 'CURRENCY',
  opening_balance: 'OPENING_BALANCE',
  opening_balance_date: 'OPENING_BALANCE_DATE',
  virtual_balance: 'VIRTUAL_BALANCE',
  account_number: 'ACCOUNT_NUMBER',
  iban: 'IBAN',
  bic: 'BIC',
  liability_type: 'LIABILITY_TYPE',
  liability_direction: 'LIABILITY_DIRECTION',
  interest: 'INTEREST',
  interest_period: 'INTEREST_PERIOD',
  notes: 'NOTES',
  object_group_title: 'GROUP',
  object_group_id: 'GROUP',
  active: 'ACTIVE',
  include_net_worth: 'INCLUDE_NET_WORTH',
};

/**
 * Maps the keys of a 422 response to the fields of [form]. Keys of hidden fields and unknown keys (e.g. `type`) stay
 * unmapped so the user still sees them.
 */
export function mapAccountServerErrors(fieldErrors: Record<string, string[]>, f: AccountForm): { fields: Map<AccountFormField, string>; unmapped: Record<string, string[]> } {
  const fields = new Map<AccountFormField, string>();
  const unmapped: Record<string, string[]> = {};
  for (const [key, messages] of Object.entries(fieldErrors)) {
    const message = messages.find((m) => m.trim());
    if (message === undefined) continue;
    const field = SERVER_FIELD_KEYS[key.slice(key.lastIndexOf('.') + 1).toLowerCase()];
    if (!field || !formShows(f, field)) unmapped[key] = messages;
    else if (!fields.has(field)) fields.set(field, message);
  }
  return { fields, unmapped };
}
