/*
 * State, validation and pure helpers of the piggy bank editor (Android: ui/piggybanks/PiggyBankEditorModels.kt and
 * the option building / save confirmation of PiggyBankEditorViewModel.kt).
 */
import type { Account, Currency, PiggyBank, PiggyBankDraft } from '@/domain/models';
import { Big, ZERO, maxOf, scaleOf } from '@/lib/decimal';
import { type LocalDate, localDate } from '@/lib/dates';
import { parseAmount } from '@/format/money';
import { divideCeiling, monthsBetween } from './piggyBanks';

/** Fields of the form, also the targets of server validation errors. */
export type PiggyField = 'name' | 'accounts' | 'targetAmount' | 'startDate' | 'targetDate' | 'notes' | 'group';

/** A problem with one field: a local check (text key with args, or a plural) or the server's own message. */
export type PiggyFieldError =
  | { kind: 'local'; key: string; args?: unknown[] }
  | { kind: 'plural'; key: string; count: number }
  | { kind: 'server'; message: string };

/**
 * An account the piggy bank can be linked to. [saved] is what the piggy bank currently holds on it (edit only, null
 * when not linked). [active] false marks an inactive account that is only listed because it is linked already.
 */
export interface PiggyAccountOption {
  id: string;
  name: string;
  currency: Currency;
  active: boolean;
  saved: Big | null;
}

export interface PiggyBankForm {
  name: string;
  /** Linked account ids in the order they were chosen (the first one decides the currency). */
  accountIds: string[];
  hasTarget: boolean;
  targetAmount: string;
  startDate: LocalDate;
  targetDate: LocalDate | null;
  notes: string;
  group: string;
}

export function emptyForm(today: LocalDate): PiggyBankForm {
  return { name: '', accountIds: [], hasTarget: true, targetAmount: '', startDate: today, targetDate: null, notes: '', group: '' };
}

export function sameForm(a: PiggyBankForm, b: PiggyBankForm): boolean {
  return (
    a.name === b.name &&
    a.accountIds.length === b.accountIds.length &&
    a.accountIds.every((id, i) => id === b.accountIds[i]) &&
    a.hasTarget === b.hasTarget &&
    a.targetAmount === b.targetAmount &&
    a.startDate === b.startDate &&
    a.targetDate === b.targetDate &&
    a.notes === b.notes &&
    a.group === b.group
  );
}

export const PIGGY_MAX_NAME_LENGTH = 255;
export const PIGGY_MAX_NOTES_LENGTH = 65_000;
/** Dates the API accepts: strictly after 1970-01-01 and strictly before 2038-01-17. */
export const PIGGY_MIN_DATE = localDate(1970, 1, 2);
export const PIGGY_MAX_DATE = localDate(2038, 1, 16);
const MAX_AMOUNT = new Big('10019092020');

export interface PiggyProblem {
  error: PiggyFieldError;
  /** Shown while typing; otherwise only after a save attempt. */
  eager: boolean;
}

export type TargetCheck = { kind: 'empty' } | { kind: 'invalid'; error: PiggyFieldError } | { kind: 'valid'; amount: Big };

export function checkTarget(text: string, decimals: number): TargetCheck {
  if (!text.trim()) return { kind: 'empty' };
  const places = Math.min(12, Math.max(0, decimals));
  const amount = parseAmount(text, places);
  if (amount === null) return { kind: 'invalid', error: { kind: 'local', key: 'piggy_error_invalid' } };
  if (amount.lte(0)) return { kind: 'invalid', error: { kind: 'local', key: 'piggy_error_positive' } };
  if (scaleOf(amount) > places) {
    return {
      kind: 'invalid',
      error: places === 0 ? { kind: 'local', key: 'piggy_error_whole' } : { kind: 'plural', key: 'piggy_error_decimals', count: places },
    };
  }
  if (amount.gte(MAX_AMOUNT)) return { kind: 'invalid', error: { kind: 'local', key: 'piggy_editor_error_target_too_large' } };
  return { kind: 'valid', amount };
}

/** The valid target of the form, or null (switch off or not valid). */
export function validTarget(form: PiggyBankForm, decimals: number): Big | null {
  if (!form.hasTarget) return null;
  const check = checkTarget(form.targetAmount, decimals);
  return check.kind === 'valid' ? check.amount : null;
}

const inApiRange = (date: LocalDate) => date >= PIGGY_MIN_DATE && date <= PIGGY_MAX_DATE;

export function selectedOptions(form: PiggyBankForm, accounts: PiggyAccountOption[]): PiggyAccountOption[] {
  return form.accountIds.map((id) => accounts.find((a) => a.id === id)).filter((a): a is PiggyAccountOption => !!a);
}

/**
 * Local checks: name 1..255, at least one account and all accounts in one currency, a positive target (when the
 * switch is on) with the currency's decimals, the target date strictly after the start date.
 */
export function validatePiggyBank(form: PiggyBankForm, accounts: PiggyAccountOption[], decimals: number): Map<PiggyField, PiggyProblem> {
  const problems = new Map<PiggyField, PiggyProblem>();
  const add = (field: PiggyField, key: string, eager: boolean, args?: unknown[]) => {
    if (!problems.has(field)) problems.set(field, { error: { kind: 'local', key, args }, eager });
  };
  const name = form.name.trim();
  if (!name) add('name', 'piggy_editor_error_name_required', false);
  else if (name.length > PIGGY_MAX_NAME_LENGTH) add('name', 'piggy_editor_error_name_too_long', true, [PIGGY_MAX_NAME_LENGTH]);

  const chosen = selectedOptions(form, accounts);
  if (chosen.length === 0) add('accounts', 'piggy_editor_error_accounts_required', false);
  else if (new Set(chosen.map((c) => c.currency.code)).size > 1) add('accounts', 'piggy_editor_error_accounts_currency', true);

  if (form.hasTarget) {
    const target = checkTarget(form.targetAmount, decimals);
    if (target.kind === 'empty') add('targetAmount', 'piggy_editor_error_target_required', false);
    else if (target.kind === 'invalid') problems.set('targetAmount', { error: target.error, eager: true });
  }

  if (!inApiRange(form.startDate)) add('startDate', 'piggy_editor_error_date_range', true);
  if (form.targetDate) {
    if (form.targetDate <= form.startDate) add('targetDate', 'piggy_editor_error_target_date_after_start', true);
    else if (!inApiRange(form.targetDate)) add('targetDate', 'piggy_editor_error_date_range', true);
  }
  if (form.notes.length > PIGGY_MAX_NOTES_LENGTH) add('notes', 'piggy_editor_error_notes_too_long', true);
  return problems;
}

export function visiblePiggyErrors(
  problems: Map<PiggyField, PiggyProblem>,
  serverErrors: Partial<Record<PiggyField, PiggyFieldError>>,
  showAll: boolean,
): Partial<Record<PiggyField, PiggyFieldError>> {
  const result: Partial<Record<PiggyField, PiggyFieldError>> = {};
  problems.forEach((problem, field) => {
    if (showAll || problem.eager) result[field] = problem.error;
  });
  return { ...result, ...serverErrors };
}

/**
 * Builds the draft for the API. [initial] is the loaded form when editing (null = new). The currency id comes from
 * the first chosen account and, when editing, is only sent when it changes. The group is only sent when it changed
 * ("" removes it). Call only after validatePiggyBank returned no problems.
 */
export function toDraft(form: PiggyBankForm, accounts: PiggyAccountOption[], decimals: number, initial: PiggyBankForm | null, storedCurrency: Currency | null): PiggyBankDraft {
  const chosen = selectedOptions(form, accounts);
  const currency = chosen[0].currency;
  const trimmedGroup = form.group.trim();
  const trimmedNotes = form.notes.trim();
  const currencyId = currency.id.trim() ? currency.id : null;
  let groupTitle: string | null;
  if (initial === null) groupTitle = trimmedGroup || null;
  else groupTitle = trimmedGroup === initial.group.trim() ? null : trimmedGroup;
  return {
    name: form.name.trim(),
    accountIds: chosen.map((c) => c.id),
    targetAmount: validTarget(form, decimals),
    currencyId: initial === null ? currencyId : storedCurrency && storedCurrency.code === currency.code ? null : currencyId,
    startDate: form.startDate,
    targetDate: form.targetDate,
    notes: initial === null ? trimmedNotes || null : trimmedNotes,
    groupTitle,
  };
}

/** Maps a server field key ("target_amount", "accounts.0.account_id", ...) to a field. */
export function piggyFieldForServerKey(key: string): PiggyField | null {
  switch (key.split('.')[0]) {
    case 'name':
      return 'name';
    case 'accounts': case 'account_id': case 'transaction_currency_id': case 'transaction_currency_code':
      return 'accounts';
    case 'target_amount':
      return 'targetAmount';
    case 'start_date':
      return 'startDate';
    case 'target_date':
      return 'targetDate';
    case 'notes':
      return 'notes';
    case 'object_group_title': case 'object_group_id':
      return 'group';
    default:
      return null;
  }
}

/** Splits a 422's field errors into per-field messages and the rest. */
export function mapServerErrors(fieldErrors: Record<string, string[]>): { mapped: Partial<Record<PiggyField, PiggyFieldError>>; unmapped: Record<string, string[]> } {
  const mapped: Partial<Record<PiggyField, PiggyFieldError>> = {};
  const unmapped: Record<string, string[]> = {};
  for (const [key, messages] of Object.entries(fieldErrors)) {
    const field = piggyFieldForServerKey(key);
    const message = messages.find((m) => m.trim());
    if (field && message) {
      if (!mapped[field]) mapped[field] = { kind: 'server', message };
    } else unmapped[key] = messages;
  }
  return { mapped, unmapped };
}

/** Whether [option] can be added next to [selected] (one currency per piggy bank). */
export function isCompatible(option: PiggyAccountOption, selected: PiggyAccountOption[]): boolean {
  return selected.length === 0 || selected[0].currency.code === option.currency.code;
}

/**
 * Monthly amount still needed to reach [target] by [targetDate], counted in whole months from today (or a later
 * start), like the list screen; null when it does not apply.
 */
export function monthlyToSave(target: Big | null, saved: Big, startDate: LocalDate, targetDate: LocalDate | null, today: LocalDate, decimals: number): Big | null {
  if (target === null || targetDate === null || targetDate < today) return null;
  const left = target.minus(saved);
  if (left.lte(0)) return null;
  const from = startDate > today ? startDate : today;
  const months = monthsBetween(from, targetDate);
  const result = months > 0 ? divideCeiling(left, months, decimals) : left;
  return result.gt(0) ? result : null;
}

const toOption = (a: Account, saved: Big | null): PiggyAccountOption => ({ id: a.id, name: a.name, currency: a.currency, active: a.active, saved });

/** Options of a new piggy bank: the active asset accounts. */
export function newOptions(assets: Account[]): PiggyAccountOption[] {
  return assets.filter((a) => a.active).map((a) => toOption(a, null));
}

/**
 * Options of an existing piggy bank: active asset accounts plus every linked account, also inactive ones and linked
 * accounts that are not asset accounts (a non-empty account list replaces all links on the server, so a linked
 * account missing here would be unlinked silently).
 */
export function buildOptions(assets: Account[], draft: PiggyBankDraft, piggy: PiggyBank): PiggyAccountOption[] {
  const savedById = new Map(piggy.accounts.map((a) => [a.accountId, a.currentAmount]));
  const linkedIds = [...new Set([...piggy.accounts.map((a) => a.accountId), ...draft.accountIds])];
  const fromAssets = assets
    .filter((a) => a.active || linkedIds.includes(a.id))
    .map((a) => toOption(a, savedById.get(a.id) ?? (linkedIds.includes(a.id) ? ZERO : null)));
  const missing = linkedIds
    .filter((id) => !fromAssets.some((o) => o.id === id))
    .map((id) => {
      const linked = piggy.accounts.find((a) => a.accountId === id);
      return { id, name: linked?.accountName ?? id, currency: piggy.currency, active: true, saved: linked?.currentAmount ?? ZERO };
    });
  return [...fromAssets, ...missing];
}

/** The form of an existing piggy bank. */
export function formFromDraft(draft: PiggyBankDraft, piggy: PiggyBank, options: PiggyAccountOption[], today: LocalDate, formatTarget: (amount: Big) => string): PiggyBankForm {
  const target = draft.targetAmount && draft.targetAmount.gt(0) ? draft.targetAmount : null;
  return {
    name: draft.name,
    accountIds: options.filter((o) => o.saved !== null || draft.accountIds.includes(o.id)).map((o) => o.id),
    hasTarget: target !== null,
    targetAmount: target ? formatTarget(target) : '',
    startDate: draft.startDate ?? piggy.startDate ?? today,
    targetDate: draft.targetDate ?? null,
    notes: draft.notes ?? '',
    group: draft.groupTitle ?? '',
  };
}

/** Linked accounts that hold money and would be unlinked by saving (their saved share is dropped). */
export function removedWithMoney(accounts: PiggyAccountOption[], initial: PiggyBankForm, form: PiggyBankForm): PiggyAccountOption[] {
  return accounts.filter((o) => initial.accountIds.includes(o.id) && !form.accountIds.includes(o.id) && o.saved !== null && o.saved.gt(0));
}

/**
 * Consequences of saving that the user confirms first: linked accounts holding money are unlinked, and/or the target
 * is below what stays saved (Firefly III removes the excess).
 */
export interface SaveConfirmation {
  removedAccounts: string[];
  removedAmount: Big | null;
  excessOverTarget: Big | null;
  currency: Currency;
}

/** What saving would take out of the piggy bank (edit only), or null when nothing is lost. */
export function saveConfirmation(args: {
  isNew: boolean;
  accounts: PiggyAccountOption[];
  initial: PiggyBankForm;
  form: PiggyBankForm;
  savedTotal: Big;
  decimals: number;
  currency: Currency | null;
}): SaveConfirmation | null {
  if (args.isNew) return null;
  const removed = removedWithMoney(args.accounts, args.initial, args.form);
  const removedAmount = removed.reduce((acc, o) => acc.plus(o.saved ?? ZERO), ZERO);
  const keptSaved = maxOf(args.savedTotal.minus(removedAmount), ZERO);
  const target = validTarget(args.form, args.decimals);
  const excessRaw = target ? keptSaved.minus(target) : null;
  const excess = excessRaw && excessRaw.gt(0) ? excessRaw : null;
  if (removed.length === 0 && excess === null) return null;
  if (!args.currency) return null;
  return {
    removedAccounts: removed.map((o) => o.name),
    removedAmount: removed.length > 0 ? removedAmount : null,
    excessOverTarget: excess,
    currency: args.currency,
  };
}
