/*
 * Pure logic of the transaction editor (Android: ui/editor/EditorModels.kt and EditorLogic.kt): the form as typed,
 * building it from a stored transaction, type changes, splits, validation, the TransactionDraft sent to the
 * repository and the mapping of server validation errors to fields. No React here, so it is unit tested.
 */
import { Big, ZERO } from '@/lib/decimal';
import type {
  Account, AccountSuggestion, AccountType, Currency, SplitDraft, TransactionDraft, TransactionGroup, TransactionSplit, TransactionType,
} from '@/domain/models';
import { evaluateAmount, isAmountExpression } from '@/format/amountExpression';
import { formatAmountPlain } from '@/format/money';
import { makeDateTime, timeOf, type DateTime, type LocalDate } from '@/lib/dates';

/** What the editor does: a new transaction, an edit of an existing one, or a copy of an existing one. */
export type EditorMode = 'NEW' | 'EDIT' | 'DUPLICATE';

/** API display types of `/autocomplete/accounts` used by the pickers. */
export const API_TYPE_ASSET = 'Asset account';
export const API_TYPE_EXPENSE = 'Expense account';
export const API_TYPE_REVENUE = 'Revenue account';
export const API_TYPE_CASH = 'Cash account';
export const API_LIABILITY_TYPES = ['Loan', 'Debt', 'Mortgage'];

/** Own accounts: source of a withdrawal or transfer, destination of a deposit. */
export const API_OWN_ACCOUNT_TYPES = [API_TYPE_ASSET, ...API_LIABILITY_TYPES];

/** Types the editor can create and fully edit, in the order of the type selector. */
export const EDITABLE_TYPES: TransactionType[] = ['WITHDRAWAL', 'DEPOSIT', 'TRANSFER'];

export const MAX_SPLITS = 50;
export const MAX_SUGGESTIONS = 8;
export const MAX_CURRENCY_CODE_LENGTH = 10;

const eqIgnoreCase = (a: string | null | undefined, b: string | null | undefined) =>
  a != null && b != null && a.toLowerCase() === b.toLowerCase();

// ---- The form ----

/**
 * An account in the form. [id] is set when the account was picked from suggestions (or loaded from the server) and
 * is dropped as soon as the user edits [text]; a counterparty without an id is sent by name and the server finds or
 * creates it.
 */
export interface AccountField {
  text: string;
  id: string | null;
  /** API display type, e.g. "Asset account", "Loan", "Expense account". */
  type: string | null;
  currency: Currency | null;
  /** Balance as the server formatted it in an autocomplete suggestion ("1 234,00 Kč"), display only. */
  balanceLabel: string | null;
  /** Balance when the account was loaded with `firefly.account(id)`. */
  balance: Big | null;
}

export function accountField(fields: Partial<AccountField> = {}): AccountField {
  return { text: '', id: null, type: null, currency: null, balanceLabel: null, balance: null, ...fields };
}

export const isAccountBlank = (a: AccountField) => a.id === null && a.text.trim() === '';

/** Free-text edit: a different text forgets the picked account. */
export const withAccountText = (a: AccountField, text: string): AccountField => (text === a.text ? a : accountField({ text }));

/** One split (transaction journal) as typed in the form. */
export interface SplitForm {
  /** Stable identity inside the editor (keys, focus, error mapping); not sent to the server. */
  key: number;
  /** Journal id of an existing split (edit mode); null for a new split. */
  journalId: string | null;
  amount: string;
  description: string;
  /** Destination of a withdrawal, source of a deposit; unused for transfers. */
  counterparty: AccountField;
  category: string;
  budgetId: string | null;
  budgetName: string | null;
  tags: string[];
  /** Tag being typed; committed on Enter, comma or save. */
  tagInput: string;
  notes: string;
  foreignAmount: string;
  foreignCurrencyCode: string;
  /** Currency of the stored foreign amount (edit, duplicate); its decimals read [foreignAmount] back. */
  knownForeignCurrency: Currency | null;
  /** Subscription link of a withdrawal, kept when editing or duplicating. */
  subscriptionId: string | null;
  subscriptionName: string | null;
}

export function splitForm(key: number, fields: Partial<SplitForm> = {}): SplitForm {
  return {
    key,
    journalId: null,
    amount: '',
    description: '',
    counterparty: accountField(),
    category: '',
    budgetId: null,
    budgetName: null,
    tags: [],
    tagInput: '',
    notes: '',
    foreignAmount: '',
    foreignCurrencyCode: '',
    knownForeignCurrency: null,
    subscriptionId: null,
    subscriptionName: null,
    ...fields,
  };
}

/** The whole editable transaction group. */
export interface EditorForm {
  type: TransactionType;
  /** Required by the server when there is more than one split. */
  groupTitle: string;
  /** The shared own account: source of a withdrawal or transfer, destination of a deposit (source for other types). */
  asset: AccountField;
  /** Destination of a transfer (and of the types the editor cannot change). */
  destination: AccountField;
  date: LocalDate;
  /** "HH:MM"; null = no time (Firefly III stores midnight). */
  time: string | null;
  splits: SplitForm[];
}

/** Withdrawal, deposit or transfer: type, accounts and splits can be changed. */
export const isFullyEditable = (form: EditorForm) => EDITABLE_TYPES.includes(form.type);
export const isSplitForm = (form: EditorForm) => form.splits.length > 1;

/** Fields that can show an error. Split fields carry the split key. */
export type EditorField =
  | 'GROUP_TITLE' | 'ASSET' | 'DESTINATION' | 'DATE'
  | 'AMOUNT' | 'DESCRIPTION' | 'COUNTERPARTY' | 'CATEGORY' | 'BUDGET' | 'TAGS' | 'NOTES' | 'FOREIGN_AMOUNT' | 'FOREIGN_CURRENCY';

/** A field identity as a string: "ASSET" or "AMOUNT:3". */
export type FieldKey = string;

export const fieldKey = (field: EditorField, splitKey?: number | null): FieldKey => (splitKey == null ? field : `${field}:${splitKey}`);

export function parseFieldKey(key: FieldKey): { field: EditorField; splitKey: number | null } {
  const [field, split] = key.split(':');
  return { field: field as EditorField, splitKey: split === undefined ? null : Number(split) };
}

/**
 * Result of a local check: [text] is the string resource key. [eager] problems (malformed amount, same transfer
 * accounts, ...) are shown while typing; missing required values only after the field was left or a save attempted.
 */
export interface LocalError {
  text: string;
  eager: boolean;
}

/** One autocomplete entry; account fields are set for counterparty suggestions. */
export interface SuggestionItem {
  id: string | null;
  name: string;
  accountType?: string | null;
  currency?: Currency | null;
}

// ---- Structural equality (the form against its baseline) ----

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Big || b instanceof Big) return a instanceof Big && b instanceof Big && a.eq(b);
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * Unsaved changes: for a new transaction only something besides the type, date and time counts (those alone are not
 * worth confirming); for an edit or copy any difference from the loaded form.
 */
export function isFormDirty(mode: EditorMode, form: EditorForm, baseline: EditorForm | null): boolean {
  if (!baseline) return false;
  if (mode === 'NEW') return !deepEqual({ ...form, type: baseline.type, date: baseline.date, time: baseline.time }, baseline);
  return !deepEqual(form, baseline);
}

// ---- Parsing ----

/** Amount or calculation ("120+85,50") typed in a field of [currency] (more decimals for currencies that have them). */
export function parseAmountFor(text: string, currency: Currency | null | undefined): Big | null {
  return evaluateAmount(text, currency?.decimals ?? 2);
}

/** Tags typed into the tag input, split on commas. */
export function parseTagInput(text: string): string[] {
  return text.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
}

/** Adds [newTags] to [tags], skipping duplicates (case-insensitive). */
export function mergeTags(tags: string[], newTags: string[]): string[] {
  const result = [...tags];
  for (const tag of newTags) if (!result.some((t) => eqIgnoreCase(t, tag))) result.push(tag);
  return result;
}

/** Sum of the amounts that parse (the running total of a split transaction). */
export function formTotal(form: EditorForm, currency: Currency | null | undefined): Big {
  return form.splits.reduce((acc, split) => {
    const amount = parseAmountFor(split.amount, currency);
    return amount !== null && amount.gt(0) ? acc.plus(amount) : acc;
  }, ZERO);
}

/**
 * A transfer between own accounts in different currencies needs the amount that arrives on the destination (foreign
 * amount in the destination currency); the server rejects it otherwise.
 */
export function foreignRequired(form: EditorForm): boolean {
  if (form.type !== 'TRANSFER') return false;
  const source = form.asset.currency;
  const target = form.destination.currency;
  if (!source || !target) return false;
  return !eqIgnoreCase(source.code, target.code);
}

/**
 * Currency whose decimals the foreign amount of [split] is typed in: the destination's for a transfer in two
 * currencies, otherwise the stored foreign currency while the code is unchanged (null = 2 decimals).
 */
export function foreignCurrencyOf(form: EditorForm, split: SplitForm): Currency | null {
  if (foreignRequired(form)) return form.destination.currency;
  const known = split.knownForeignCurrency;
  return known && eqIgnoreCase(known.code, split.foreignCurrencyCode.trim()) ? known : null;
}

// ---- Account helpers ----

/** Account type and liability type of an API display type, for icons and labels. */
export function accountKindOf(apiType: string | null | undefined): { type: AccountType; liabilityType: string | null } {
  switch (apiType?.trim().toLowerCase()) {
    case 'asset account':
    case 'default account':
      return { type: 'ASSET', liabilityType: null };
    case 'loan':
      return { type: 'LIABILITY', liabilityType: 'loan' };
    case 'debt':
      return { type: 'LIABILITY', liabilityType: 'debt' };
    case 'mortgage':
      return { type: 'LIABILITY', liabilityType: 'mortgage' };
    case 'credit card':
      return { type: 'LIABILITY', liabilityType: null };
    case 'expense account':
    case 'beneficiary account':
      return { type: 'EXPENSE', liabilityType: null };
    case 'revenue account':
      return { type: 'REVENUE', liabilityType: null };
    case 'cash account':
      return { type: 'CASH', liabilityType: null };
    case 'initial balance account':
      return { type: 'INITIAL_BALANCE', liabilityType: null };
    case 'reconciliation account':
      return { type: 'RECONCILIATION', liabilityType: null };
    default:
      return { type: 'OTHER', liabilityType: null };
  }
}

/** API display type of a loaded account ("Asset account", "Loan", ...), or null for other types. */
export function accountApiType(account: Account): string | null {
  switch (account.type) {
    case 'ASSET':
      return API_TYPE_ASSET;
    case 'LIABILITY':
      switch (account.liabilityType?.toLowerCase()) {
        case 'loan': return 'Loan';
        case 'debt': return 'Debt';
        case 'mortgage': return 'Mortgage';
        default: return null;
      }
    case 'EXPENSE':
      return API_TYPE_EXPENSE;
    case 'REVENUE':
      return API_TYPE_REVENUE;
    case 'CASH':
      return API_TYPE_CASH;
    default:
      return null;
  }
}

export function accountFieldOf(account: Account): AccountField {
  return accountField({ text: account.name, id: account.id, type: accountApiType(account), currency: account.currency, balance: account.balance });
}

/** The balance part of `name_with_balance` ("Běžný účet (1 234,00 Kč)" -> "1 234,00 Kč"), or null. */
export function suggestionBalanceLabel(s: AccountSuggestion): string | null {
  const full = s.nameWithBalance?.trim();
  if (!full) return null;
  const prefix = `${s.name} (`;
  if (!full.startsWith(prefix) || !full.endsWith(')')) return null;
  return full.slice(prefix.length, full.length - 1).trim() || null;
}

export function accountFieldOfSuggestion(s: AccountSuggestion): AccountField {
  return accountField({ text: s.name, id: s.id, type: s.type.trim() || null, currency: s.currency, balanceLabel: suggestionBalanceLabel(s) });
}

export function accountFieldOfItem(item: SuggestionItem): AccountField {
  return accountField({ text: item.name, id: item.id, type: item.accountType ?? null, currency: item.currency ?? null });
}

/**
 * Destination types of a transfer from an account of [sourceType]: asset to asset, liability to liability (the server
 * rejects the other combinations). Unknown source: all own-account types.
 */
export function transferDestinationTypes(sourceType: string | null | undefined): string[] {
  if (sourceType == null) return API_OWN_ACCOUNT_TYPES;
  if (eqIgnoreCase(sourceType, API_TYPE_ASSET)) return [API_TYPE_ASSET];
  if (API_LIABILITY_TYPES.some((t) => eqIgnoreCase(t, sourceType))) return API_LIABILITY_TYPES;
  return API_OWN_ACCOUNT_TYPES;
}

/** Whether [destination] can receive a transfer from [source] (unknown types are allowed). */
export function isTransferCompatible(source: AccountField, destination: AccountField): boolean {
  if (isAccountBlank(destination)) return true;
  if (source.id !== null && source.id === destination.id) return false;
  if (destination.type === null) return true;
  return transferDestinationTypes(source.type).some((t) => eqIgnoreCase(t, destination.type));
}

// ---- Building the form ----

/** An empty form for a new transaction. */
export function newEditorForm(type: TransactionType, date: LocalDate, time: string | null, firstSplitKey: number): EditorForm {
  return {
    type: EDITABLE_TYPES.includes(type) ? type : 'WITHDRAWAL',
    groupTitle: '',
    asset: accountField(),
    destination: accountField(),
    date,
    time,
    splits: [splitForm(firstSplitKey)],
  };
}

/** The type for a new transaction from a URL parameter ("DEPOSIT", "deposit", ...); withdrawal by default. */
export function initialTypeOf(name: string | null | undefined): TransactionType {
  const value = name?.trim() ?? '';
  if (!value) return 'WITHDRAWAL';
  const upper = value.toUpperCase().replace(/ /g, '_');
  const type = (EDITABLE_TYPES as string[]).includes(upper) ? (upper as TransactionType) : null;
  return type ?? 'WITHDRAWAL';
}

const pad2 = (n: number) => String(n).padStart(2, '0');

export const timeText = (hour: number, minute: number) => `${pad2(hour)}:${pad2(minute)}`;

/** "HH:MM" of a stored timestamp in its own offset, or null at exactly midnight. */
export function formTimeOf(dateTime: DateTime): string | null {
  const { hour, minute } = timeOf(dateTime);
  return hour === 0 && minute === 0 ? null : timeText(hour, minute);
}

/** Now as "HH:MM". */
export function nowTime(now: Date = new Date()): string {
  return timeText(now.getHours(), now.getMinutes());
}

function sourceField(s: TransactionSplit, currency: Currency | null): AccountField {
  return accountField({ text: s.sourceName ?? '', id: s.sourceId, type: s.sourceType, currency });
}

function destinationField(s: TransactionSplit, currency: Currency | null): AccountField {
  return accountField({ text: s.destinationName ?? '', id: s.destinationId, type: s.destinationType, currency });
}

/** The special "Cash account" is shown as an empty counterparty (an empty field means cash for the server anyway). */
function withoutCashAccount(a: AccountField): AccountField {
  return eqIgnoreCase(a.type, API_TYPE_CASH) ? accountField() : a;
}

function splitFormOf(s: TransactionSplit, type: TransactionType, keepJournalId: boolean, key: number): SplitForm {
  const foreign = s.foreignAmount !== null && s.foreignAmount.gt(0) && s.foreignCurrency !== null ? s.foreignAmount : null;
  return splitForm(key, {
    journalId: keepJournalId ? s.journalId.trim() || null : null,
    amount: formatAmountPlain(s.amount, s.currency.decimals),
    description: s.description,
    counterparty:
      type === 'WITHDRAWAL' ? withoutCashAccount(destinationField(s, null)) : type === 'DEPOSIT' ? withoutCashAccount(sourceField(s, null)) : accountField(),
    category: s.categoryName ?? '',
    budgetId: s.budgetId,
    budgetName: s.budgetName,
    tags: [...s.tags],
    notes: s.notes ?? '',
    foreignAmount: foreign ? formatAmountPlain(foreign, s.foreignCurrency?.decimals ?? 2) : '',
    foreignCurrencyCode: foreign ? (s.foreignCurrency?.code ?? '') : '',
    knownForeignCurrency: foreign ? s.foreignCurrency : null,
    subscriptionId: s.subscriptionId,
    subscriptionName: s.subscriptionName,
  });
}

/**
 * The form for an existing transaction group. With [keepJournalIds] (edit) every split keeps its journal id so the
 * server updates it in place; without (duplicate) all splits are new.
 */
export function groupToEditorForm(group: TransactionGroup, keepJournalIds: boolean, date: LocalDate, time: string | null, nextKey: () => number): EditorForm {
  const first = group.splits[0];
  const type = first.type;
  let asset: AccountField;
  let destination: AccountField;
  if (type === 'WITHDRAWAL') {
    asset = sourceField(first, first.currency);
    destination = accountField();
  } else if (type === 'DEPOSIT') {
    asset = destinationField(first, first.currency);
    destination = accountField();
  } else {
    asset = sourceField(first, first.currency);
    // A transfer to an account in another currency stores the arriving amount as the foreign amount.
    const destinationCurrency = first.foreignCurrency && first.foreignAmount !== null ? first.foreignCurrency : first.currency;
    destination = destinationField(first, destinationCurrency);
  }
  const split = group.splits.length > 1;
  return {
    type,
    groupTitle: group.title?.trim() || (split ? first.description : ''),
    asset,
    destination,
    date,
    time,
    splits: group.splits.map((s) => splitFormOf(s, type, keepJournalIds, nextKey())),
  };
}

// ---- Existing names ----

/** The item whose name equals [text] (trimmed): exactly, else ignoring case; null for a blank [text]. */
export function matching<T>(items: Iterable<T>, text: string, name: (item: T) => string): T | null {
  const typed = text.trim();
  if (!typed) return null;
  const list = [...items];
  return list.find((i) => name(i) === typed) ?? list.find((i) => eqIgnoreCase(name(i), typed)) ?? null;
}

/**
 * Replaces typed values by existing ones that differ only in case: a counterparty typed without picking it gets the
 * existing account (by id), a category or tag the existing exact name. The server looks names up exactly and creates
 * a new account, category or tag on a miss, so "rohlik.cz" would become a second account next to "Rohlik.cz".
 */
export function withExistingNames(form: EditorForm, counterparties: Iterable<SuggestionItem>, categories: Iterable<string>, tags: Iterable<string>): EditorForm {
  const counterpartyType = form.type === 'WITHDRAWAL' ? API_TYPE_EXPENSE : form.type === 'DEPOSIT' ? API_TYPE_REVENUE : null;
  const accounts = [...counterparties].filter((c) => c.id !== null && eqIgnoreCase(c.accountType, counterpartyType));
  const categoryList = [...categories];
  const tagList = [...tags];
  return {
    ...form,
    splits: form.splits.map((split) => {
      let counterparty = split.counterparty;
      if (counterpartyType !== null && split.counterparty.id === null) {
        const found = matching(accounts, split.counterparty.text, (a) => a.name);
        if (found) counterparty = accountFieldOfItem(found);
      }
      const mappedTags = split.tags.map((tag) => matching(tagList, tag, (x) => x) ?? tag);
      return {
        ...split,
        counterparty,
        category: matching(categoryList, split.category, (x) => x) ?? split.category,
        tags: mappedTags.filter((t, i) => mappedTags.indexOf(t) === i),
      };
    }),
  };
}

// ---- Changes ----

/**
 * Switches the type and clears what does not fit the new type: counterparties of transfers, picked expense/revenue
 * accounts (their typed name is kept as free text), budgets and subscription links outside withdrawals, foreign
 * amounts when a transfer is involved, and the transfer destination.
 */
export function withType(form: EditorForm, newType: TransactionType): EditorForm {
  if (newType === form.type || !EDITABLE_TYPES.includes(newType) || !isFullyEditable(form)) return form;
  const transferInvolved = newType === 'TRANSFER' || form.type === 'TRANSFER';
  const withdrawal = newType === 'WITHDRAWAL';
  return {
    ...form,
    type: newType,
    destination: accountField(),
    splits: form.splits.map((split) => ({
      ...split,
      counterparty: newType === 'TRANSFER' ? accountField() : accountField({ text: split.counterparty.text }),
      budgetId: withdrawal ? split.budgetId : null,
      budgetName: withdrawal ? split.budgetName : null,
      subscriptionId: withdrawal ? split.subscriptionId : null,
      subscriptionName: withdrawal ? split.subscriptionName : null,
      foreignAmount: transferInvolved ? '' : split.foreignAmount,
      foreignCurrencyCode: transferInvolved ? '' : split.foreignCurrencyCode,
    })),
  };
}

export function withFirstCounterparty(form: EditorForm, field: AccountField): EditorForm {
  const first = form.splits[0];
  if (!isAccountBlank(first.counterparty)) return form;
  return { ...form, splits: [{ ...first, counterparty: field }, ...form.splits.slice(1)] };
}

/**
 * New transaction: the account from the URL (or the default account) becomes the own account; an expense or revenue
 * account becomes the counterparty instead (a revenue account turns an unrequested withdrawal into a deposit). Only
 * fields the user has not filled change.
 */
export function withPreselectedAccount(form: EditorForm, account: Account, typeWasRequested: boolean): EditorForm {
  const field = accountFieldOf(account);
  switch (account.type) {
    case 'ASSET':
    case 'LIABILITY':
      return isAccountBlank(form.asset) ? { ...form, asset: field } : form;
    case 'EXPENSE':
      return form.type === 'WITHDRAWAL' ? withFirstCounterparty(form, field) : form;
    case 'REVENUE':
      if (form.type === 'DEPOSIT') return withFirstCounterparty(form, field);
      if (form.type === 'WITHDRAWAL' && !typeWasRequested) return withFirstCounterparty(withType(form, 'DEPOSIT'), field);
      return form;
    default:
      return form;
  }
}

export function updateSplit(form: EditorForm, splitKey: number, transform: (s: SplitForm) => SplitForm): EditorForm {
  return { ...form, splits: form.splits.map((s) => (s.key === splitKey ? transform(s) : s)) };
}

/** Adds an empty split; the group title defaults to the first description, the counterparty is carried over. */
export function withAddedSplit(form: EditorForm, key: number): EditorForm {
  const last = form.splits[form.splits.length - 1];
  return {
    ...form,
    groupTitle: form.groupTitle.trim() ? form.groupTitle : form.splits[0].description.trim(),
    splits: [...form.splits, splitForm(key, { counterparty: form.type !== 'TRANSFER' ? last.counterparty : accountField() })],
  };
}

export function withoutSplit(form: EditorForm, splitKey: number): EditorForm {
  if (form.splits.length <= 1) return form;
  return { ...form, splits: form.splits.filter((s) => s.key !== splitKey) };
}

/** A tag input edit: text before a comma becomes tags, the rest stays typed. */
export function withTagInput(split: SplitForm, text: string): SplitForm {
  if (!text.includes(',')) return { ...split, tagInput: text };
  const parts = text.split(',');
  const committed = parseTagInput(parts.slice(0, -1).join(','));
  return { ...split, tags: mergeTags(split.tags, committed), tagInput: parts[parts.length - 1].trimStart() };
}

/** The typed tag becomes a tag. */
export function withCommittedTagInput(split: SplitForm): SplitForm {
  if (!split.tagInput.trim()) return split;
  return { ...split, tags: mergeTags(split.tags, parseTagInput(split.tagInput)), tagInput: '' };
}

/** Commits the tags still being typed in every split (before a save). */
export function withCommittedTags(form: EditorForm): EditorForm {
  return { ...form, splits: form.splits.map(withCommittedTagInput) };
}

/** The own account picked in the sheet; a transfer destination that no longer fits is cleared. */
export function withPickedAccount(form: EditorForm, target: 'ASSET' | 'DESTINATION', field: AccountField): EditorForm {
  if (target === 'DESTINATION') return { ...form, destination: field };
  const destination = form.type === 'TRANSFER' && !isTransferCompatible(field, form.destination) ? accountField() : form.destination;
  return { ...form, asset: field, destination };
}

export function withSwappedAccounts(form: EditorForm): EditorForm {
  return form.type === 'TRANSFER' ? { ...form, asset: form.destination, destination: form.asset } : form;
}

/**
 * After an earlier description was picked, fills the still empty counterparty, category and budget (and the own
 * account) from that earlier transaction of the same type, the way users usually repeat payments.
 */
export function withEarlierTransaction(form: EditorForm, splitKey: number, description: string, group: TransactionGroup): EditorForm {
  const source = group.splits.find((s) => s.description === description) ?? group.splits[0];
  if (!source || source.type !== form.type || !isFullyEditable(form)) return form;
  let counterparty: AccountField | null = null;
  if (source.type === 'WITHDRAWAL') counterparty = accountField({ text: source.destinationName ?? '', id: source.destinationId, type: source.destinationType });
  else if (source.type === 'DEPOSIT') counterparty = accountField({ text: source.sourceName ?? '', id: source.sourceId, type: source.sourceType });
  if (counterparty && (eqIgnoreCase(counterparty.type, API_TYPE_CASH) || !counterparty.text.trim())) counterparty = null;
  let own: AccountField | null = null;
  if (source.type === 'WITHDRAWAL' || source.type === 'TRANSFER') {
    own = accountField({ text: source.sourceName ?? '', id: source.sourceId, type: source.sourceType, currency: source.currency });
  } else if (source.type === 'DEPOSIT') {
    own = accountField({ text: source.destinationName ?? '', id: source.destinationId, type: source.destinationType, currency: source.currency });
  }
  if (own && own.id === null) own = null;
  const withdrawal = form.type === 'WITHDRAWAL';
  const splits = form.splits.map((split) => {
    if (split.key !== splitKey || split.description !== description) return split;
    const keepBudget = !withdrawal || split.budgetId !== null;
    return {
      ...split,
      counterparty: isAccountBlank(split.counterparty) && counterparty ? counterparty : split.counterparty,
      category: split.category.trim() ? split.category : (source.categoryName ?? ''),
      budgetId: keepBudget ? split.budgetId : source.budgetId,
      budgetName: keepBudget ? split.budgetName : source.budgetName,
    };
  });
  const asset = isAccountBlank(form.asset) && own && !isSplitForm(form) ? own : form.asset;
  return { ...form, splits, asset };
}

// ---- Validation ----

/**
 * Local checks before sending: positive amounts, descriptions, the own account(s), different transfer accounts, a
 * group title for split transactions and complete foreign amounts.
 */
export function validateForm(form: EditorForm, assetCurrency: Currency | null): Map<FieldKey, LocalError> {
  const errors = new Map<FieldKey, LocalError>();
  if (isFullyEditable(form)) {
    if (form.asset.id === null) errors.set(fieldKey('ASSET'), { text: 'editor_error_account_required', eager: false });
    if (form.type === 'TRANSFER') {
      if (form.destination.id === null) errors.set(fieldKey('DESTINATION'), { text: 'editor_error_account_required', eager: false });
      else if (form.destination.id === form.asset.id) errors.set(fieldKey('DESTINATION'), { text: 'editor_error_same_account', eager: true });
    }
  }
  if (isSplitForm(form) && !form.groupTitle.trim()) errors.set(fieldKey('GROUP_TITLE'), { text: 'editor_error_group_title_required', eager: false });
  const required = foreignRequired(form);
  for (const split of form.splits) {
    const amountKey = fieldKey('AMOUNT', split.key);
    if (!split.amount.trim()) {
      errors.set(amountKey, { text: 'editor_error_amount_required', eager: false });
    } else {
      const amount = parseAmountFor(split.amount, assetCurrency);
      if (amount === null) errors.set(amountKey, { text: 'editor_error_amount_invalid', eager: !isAmountExpression(split.amount) });
      else if (amount.lte(0)) errors.set(amountKey, { text: 'editor_error_amount_positive', eager: !isAmountExpression(split.amount) });
    }
    if (!split.description.trim()) errors.set(fieldKey('DESCRIPTION', split.key), { text: 'editor_error_description_required', eager: false });
    const foreignKey = fieldKey('FOREIGN_AMOUNT', split.key);
    if (!split.foreignAmount.trim()) {
      if (required) errors.set(foreignKey, { text: 'editor_error_foreign_amount_required', eager: false });
    } else {
      const foreign = parseAmountFor(split.foreignAmount, foreignCurrencyOf(form, split));
      if (foreign === null) errors.set(foreignKey, { text: 'editor_error_amount_invalid', eager: !isAmountExpression(split.foreignAmount) });
      else if (foreign.lte(0)) errors.set(foreignKey, { text: 'editor_error_amount_positive', eager: !isAmountExpression(split.foreignAmount) });
      else if (!required && !split.foreignCurrencyCode.trim()) errors.set(fieldKey('FOREIGN_CURRENCY', split.key), { text: 'editor_error_currency_required', eager: false });
    }
  }
  return errors;
}

// ---- Draft ----

/**
 * Date and time to send: the stored value when the user did not change date or time (keeps the server's offset),
 * otherwise the chosen local date and time in the browser's time zone.
 */
export function formDateTime(form: EditorForm, original: DateTime | null, originalDate: LocalDate | null, originalTime: string | null): DateTime {
  if (original !== null && form.date === originalDate && form.time === originalTime) return original;
  const [hour, minute] = (form.time ?? '00:00').split(':').map(Number);
  return makeDateTime(form.date, hour, minute);
}

/**
 * The draft for the repository. Expects a form without validateForm errors. Accounts picked from suggestions are sent
 * by id, typed ones by name (the server finds or creates expense/revenue accounts). Rules and webhooks run.
 */
export function toDraft(form: EditorForm, dateTime: DateTime, assetCurrency: Currency | null): TransactionDraft {
  const required = foreignRequired(form);
  const withdrawal = form.type === 'WITHDRAWAL';
  return {
    type: form.type,
    groupTitle: isSplitForm(form) ? form.groupTitle.trim() : null,
    splits: form.splits.map((split): SplitDraft => {
      const [source, target] =
        form.type === 'WITHDRAWAL' ? [form.asset, split.counterparty] : form.type === 'DEPOSIT' ? [split.counterparty, form.asset] : [form.asset, form.destination];
      const parsedForeign = split.foreignAmount.trim() ? parseAmountFor(split.foreignAmount, foreignCurrencyOf(form, split)) : null;
      const foreignAmount = parsedForeign !== null && parsedForeign.gt(0) ? parsedForeign : null;
      const foreignCode = required ? (form.destination.currency?.code ?? null) : split.foreignCurrencyCode.trim().toUpperCase() || null;
      return {
        journalId: split.journalId,
        date: dateTime,
        amount: parseAmountFor(split.amount, assetCurrency) ?? ZERO,
        description: split.description.trim(),
        sourceId: source.id,
        sourceName: source.text.trim() || null,
        destinationId: target.id,
        destinationName: target.text.trim() || null,
        categoryName: split.category.trim() || null,
        budgetId: withdrawal ? split.budgetId : null,
        tags: mergeTags(split.tags, parseTagInput(split.tagInput)),
        notes: split.notes.trim() || null,
        currencyCode: assetCurrency?.code ?? null,
        foreignAmount: foreignCode !== null ? foreignAmount : null,
        foreignCurrencyCode: foreignAmount !== null ? foreignCode : null,
        subscriptionId: withdrawal ? split.subscriptionId : null,
      };
    }),
    applyRules: true,
    fireWebhooks: true,
  };
}

// ---- Server errors ----

export interface MappedServerErrors {
  fields: Map<FieldKey, string>;
  /** Errors without a matching field, for a snackbar. */
  unmapped: Record<string, string[]>;
}

/**
 * Maps 422 field paths ("transactions.0.amount", "transactions.1.destination_name", "group_title") to form fields.
 * Split indexes follow the order of the draft, which is the order of form.splits.
 */
export function mapServerErrors(form: EditorForm, fieldErrors: Record<string, string[]>): MappedServerErrors {
  const fields = new Map<FieldKey, string>();
  const unmapped: Record<string, string[]> = {};
  for (const [path, messages] of Object.entries(fieldErrors)) {
    const message = messages.find((m) => m.trim())?.trim() ?? null;
    const key = serverFieldKey(form, path);
    if (key !== null && message !== null) {
      if (!fields.has(key)) fields.set(key, message);
    } else if (message !== null) {
      unmapped[path] = messages;
    }
  }
  return { fields, unmapped };
}

function serverFieldKey(form: EditorForm, path: string): FieldKey | null {
  if (path === 'group_title') return fieldKey('GROUP_TITLE');
  const parts = path.split('.');
  if (parts.length < 3 || parts[0] !== 'transactions') return null;
  const index = Number(parts[1]);
  const split = Number.isInteger(index) ? form.splits[index] : undefined;
  if (!split) return null;
  const sourceKey = form.type === 'DEPOSIT' ? fieldKey('COUNTERPARTY', split.key) : fieldKey('ASSET');
  const destinationKey =
    form.type === 'WITHDRAWAL' ? fieldKey('COUNTERPARTY', split.key) : form.type === 'DEPOSIT' ? fieldKey('ASSET') : fieldKey('DESTINATION');
  switch (parts[2]) {
    case 'amount': return fieldKey('AMOUNT', split.key);
    case 'description': return fieldKey('DESCRIPTION', split.key);
    case 'date': return fieldKey('DATE');
    case 'source_id': case 'source_name': case 'source_iban': case 'source_number': return sourceKey;
    case 'destination_id': case 'destination_name': case 'destination_iban': case 'destination_number': return destinationKey;
    case 'category_id': case 'category_name': return fieldKey('CATEGORY', split.key);
    case 'budget_id': case 'budget_name': return form.type === 'WITHDRAWAL' ? fieldKey('BUDGET', split.key) : null;
    case 'tags': return fieldKey('TAGS', split.key);
    case 'notes': return fieldKey('NOTES', split.key);
    case 'foreign_amount': return fieldKey('FOREIGN_AMOUNT', split.key);
    // For a transfer in two currencies the code is fixed to the destination's, so show it on the amount.
    case 'foreign_currency_id': case 'foreign_currency_code':
      return foreignRequired(form) ? fieldKey('FOREIGN_AMOUNT', split.key) : fieldKey('FOREIGN_CURRENCY', split.key);
    default:
      return null;
  }
}

/** Fields whose server errors are dropped after a type change (they belonged to the old type's fields). */
export const TYPE_CHANGE_CLEARED: EditorField[] = ['ASSET', 'DESTINATION', 'COUNTERPARTY', 'BUDGET', 'FOREIGN_AMOUNT', 'FOREIGN_CURRENCY'];
