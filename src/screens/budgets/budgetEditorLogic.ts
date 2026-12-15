/*
 * Pure logic of the budget editor (Android: ui/budgets/BudgetEditorViewModel.kt): the form, validation, the mapping
 * between BudgetDraft and the form and the mapping of server validation errors to fields.
 */
import type { AutoBudgetType, BudgetDraft, BudgetPeriod, Currency } from '@/domain/models';
import { formatAmountPlain } from '@/format/money';
import { type AmountInput, autoBudgetTypeFromApi, budgetPeriodFromApi, parseAmountInput } from './budgetLimit';

/** Longest budget name the server accepts on update (create allows 255, update only 100). */
export const MAX_BUDGET_NAME = 100;

/** Longest budget note the server accepts. */
export const MAX_BUDGET_NOTES = 32768;

/** What the user edits; amounts as typed. */
export interface BudgetForm {
  name: string;
  active: boolean;
  notes: string;
  autoType: AutoBudgetType;
  autoAmount: string;
  autoPeriod: BudgetPeriod;
  /** Null = the primary currency. */
  autoCurrencyCode: string | null;
}

export const EMPTY_BUDGET_FORM: BudgetForm = {
  name: '',
  active: true,
  notes: '',
  autoType: 'none',
  autoAmount: '',
  autoPeriod: 'monthly',
  autoCurrencyCode: null,
};

export const sameBudgetForm = (a: BudgetForm, b: BudgetForm) => (Object.keys(a) as (keyof BudgetForm)[]).every((k) => a[k] === b[k]);

export type BudgetField = 'NAME' | 'NOTES' | 'AUTO_AMOUNT' | 'AUTO_PERIOD' | 'AUTO_CURRENCY';

/** How the server treats the auto-budget change being made. */
export type AutoBudgetHint = 'NEW' | 'ENABLE' | 'CHANGE' | 'DISABLE';

/** Text key of the hint banner. */
export function autoBudgetHintKey(hint: AutoBudgetHint): string {
  return `budgets_editor_auto_info_${hint.toLowerCase()}`;
}

/** Whether two typed amounts mean the same value ("100" and "100,00"); unparsable texts compare as typed. */
export function sameAmount(a: string, b: string, decimals: number): boolean {
  const x = parseAmountInput(a, decimals);
  const y = parseAmountInput(b, decimals);
  return x.kind === 'valid' && y.kind === 'valid' ? x.amount.eq(y.amount) : a.trim() === b.trim();
}

/** The hint about the auto-budget change between [original] and [form]; null = nothing to say. */
export function autoBudgetHint(isNew: boolean, form: BudgetForm, original: BudgetForm, decimals: number): AutoBudgetHint | null {
  if (isNew) return form.autoType !== 'none' ? 'NEW' : null;
  if (original.autoType === 'none') return form.autoType !== 'none' ? 'ENABLE' : null;
  if (form.autoType === 'none') return 'DISABLE';
  if (
    form.autoType !== original.autoType ||
    form.autoPeriod !== original.autoPeriod ||
    form.autoCurrencyCode !== original.autoCurrencyCode ||
    !sameAmount(form.autoAmount, original.autoAmount, decimals)
  ) {
    return 'CHANGE';
  }
  return null;
}

/** Currencies for the picker: the primary one first, the loaded ones, and the selected one when missing. */
export function budgetCurrencyOptions(primary: Currency | null, currencies: Currency[], selectedCode: string | null): Currency[] {
  const options = new Map<string, Currency>();
  if (primary) options.set(primary.code, primary);
  for (const c of currencies) if (!options.has(c.code)) options.set(c.code, c);
  if (selectedCode && !options.has(selectedCode)) options.set(selectedCode, { id: '', code: selectedCode, symbol: selectedCode, decimals: 2, name: '' });
  return [...options.values()];
}

/** A message under a field: a local check (text key), an amount problem or the server's own text. */
export type BudgetFieldError = { kind: 'local'; key: string } | { kind: 'amount'; input: AmountInput } | { kind: 'server'; message: string };

/** Local checks of [form]; missing values count only when [attempted]. */
export function validateBudgetForm(form: BudgetForm, decimals: number, attempted: boolean): Map<BudgetField, BudgetFieldError> {
  const errors = new Map<BudgetField, BudgetFieldError>();
  const name = form.name.trim();
  if (!name) {
    if (attempted) errors.set('NAME', { kind: 'local', key: 'budgets_editor_name_required' });
  } else if (name.length > MAX_BUDGET_NAME) {
    errors.set('NAME', { kind: 'local', key: 'budgets_editor_name_too_long' });
  }
  if (form.autoType !== 'none') {
    const input = parseAmountInput(form.autoAmount, decimals);
    if (input.kind === 'blank') {
      if (attempted) errors.set('AUTO_AMOUNT', { kind: 'amount', input });
    } else if (input.kind !== 'valid') {
      errors.set('AUTO_AMOUNT', { kind: 'amount', input });
    }
  }
  return errors;
}

/** Notes as the server stores budget notes: one line (it strips line breaks, which would join words). */
export function singleLineNotes(notes: string): string {
  return notes
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l)
    .join(' ');
}

/**
 * The draft to send. Blank notes are sent as null when creating (the server rejects an empty note) and as "" when an
 * existing note was cleared, so the server removes it.
 */
export function budgetFormToDraft(form: BudgetForm, isNew: boolean, original: BudgetForm, decimals: number): BudgetDraft {
  const notesLine = singleLineNotes(form.notes);
  const notes = notesLine ? notesLine : isNew || !original.notes.trim() ? null : '';
  const auto = form.autoType !== 'none';
  const input = auto ? parseAmountInput(form.autoAmount, decimals) : null;
  return {
    name: form.name.trim(),
    active: form.active,
    notes,
    autoBudgetType: form.autoType,
    autoBudgetAmount: input?.kind === 'valid' ? input.amount : null,
    autoBudgetPeriod: form.autoPeriod,
    autoBudgetCurrencyCode: auto ? form.autoCurrencyCode : null,
  };
}

export function budgetDraftToForm(draft: BudgetDraft, decimals: number): BudgetForm {
  return {
    name: draft.name,
    active: draft.active ?? true,
    notes: draft.notes ?? '',
    autoType: autoBudgetTypeFromApi(draft.autoBudgetType),
    autoAmount: draft.autoBudgetAmount ? formatAmountPlain(draft.autoBudgetAmount, decimals) : '',
    autoPeriod: budgetPeriodFromApi(draft.autoBudgetPeriod) ?? 'monthly',
    autoCurrencyCode: draft.autoBudgetCurrencyCode?.trim() ? draft.autoBudgetCurrencyCode : null,
  };
}

/** Maps server field keys of a rejected save to editor fields; keys it does not know stay in [unmapped]. */
export function mapBudgetServerErrors(fieldErrors: Record<string, string[]>): { mapped: Map<BudgetField, string>; unmapped: Record<string, string[]> } {
  const mapped = new Map<BudgetField, string>();
  const unmapped: Record<string, string[]> = {};
  for (const [key, messages] of Object.entries(fieldErrors)) {
    const message = messages.find((m) => m.trim())?.trim();
    if (message === undefined) continue;
    let field: BudgetField | null = null;
    switch (key) {
      case 'name':
        field = 'NAME';
        break;
      case 'notes':
        field = 'NOTES';
        break;
      case 'auto_budget_amount':
      case 'auto_budget_type':
        field = 'AUTO_AMOUNT';
        break;
      case 'auto_budget_period':
        field = 'AUTO_PERIOD';
        break;
      case 'auto_budget_currency_code':
      case 'auto_budget_currency_id':
        field = 'AUTO_CURRENCY';
        break;
    }
    if (field) {
      if (!mapped.has(field)) mapped.set(field, message);
    } else {
      unmapped[key] = messages;
    }
  }
  return { mapped, unmapped };
}

/** Accepts only what the auto-budget amount field allows while typing (digits and separators, max 20 characters). */
export function acceptAutoAmountInput(value: string): boolean {
  return value.length <= 20 && /^[0-9,. ]*$/.test(value);
}
