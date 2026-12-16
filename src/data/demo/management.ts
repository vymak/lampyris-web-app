/*
 * Create/edit/delete of everything except transactions, rules and recurrences, on the demo ledger (Android:
 * DemoManagementLedger.kt). Validation mirrors Firefly III v6.7.15: the same field keys in the validation errors,
 * messages in the UI language, and the same side effects (renames update rules, deleting an account deletes its
 * transactions, ...). Every function validates first and changes the ledger only when everything is valid.
 */
import { Big, ZERO } from '@/lib/decimal';
import { type LocalDate, addDays, firstOfMonth, dateOf } from '@/lib/dates';
import { FireflyError } from '@/domain/errors';
import { t } from '@/i18n/i18n';
import type {
  Account, AccountDraft, AccountRole, AccountType, Budget, BudgetDraft, BudgetLimit, Category, CategoryDraft, Currency,
  InterestPeriod, LiabilityDirection, LiabilityType, ObjectGroup, ObjectGroupMembers, Page, PiggyBank, PiggyBankDraft,
  RepeatFrequency, Subscription, SubscriptionDraft, Tag, TagDraft, TransactionGroup,
} from '@/domain/models';
import { type DemoLedger, Errors, KIND, validation } from './ledger';
import {
  type DemoAccount, type DemoBudget, type DemoCategory, DemoCurrencies, type DemoObjectGroup, type DemoPiggyBank,
  type DemoRecurrenceTransaction, type DemoSubscription, clean, displayType, money, monthEndOf, periodNext,
  periodStartOf, sumOf,
} from './models';

const msgNameTaken = () => t('demo_name_taken');

const BIC_PATTERN = /^[A-Za-z]{6}[0-9A-Za-z]{2}([0-9A-Za-z]{3})?$/;

const eqIgnoreCase = (a: string | null | undefined, b: string | null | undefined) =>
  a != null && b != null && a.toLowerCase() === b.toLowerCase();

/** The day a seeded account's opening balance is reported at (the day before the generated history). */
export const seededOpeningDate = (l: DemoLedger): LocalDate => addDays(l.historyStart, -1);

/** Applies an object group title from a draft: null/undefined = keep [current], "" = no group, else find or create. */
export function resolveObjectGroup(l: DemoLedger, title: string | null | undefined, current: string | null): string | null {
  if (title == null) return current;
  if (title.trim() === '') return null;
  return l.objectGroupNamed(title).id;
}

function checkNotes(errors: Errors, notes: string | null, max: number, field = 'notes'): void {
  if (notes != null && notes.length > max) errors.add(field, t('demo_notes_too_long', max));
}

function checkName(errors: Errors, name: string, max: number, field: string, missing: string): void {
  if (name === '') errors.add(field, missing);
  else if (name.length > max) errors.add(field, t('demo_name_too_long', max));
}

const monthOf = (today: LocalDate): [LocalDate, LocalDate] => [firstOfMonth(today), monthEndOf(today)];

// =================================================================================================================
// Accounts

interface CleanAccount {
  name: string;
  role: string | null;
  currency: Currency;
  iban: string | null;
  bic: string | null;
  accountNumber: string | null;
  openingBalance: Big;
  openingBalanceDate: LocalDate | null;
  virtualBalance: Big | null;
  monthlyPaymentDate: LocalDate | null;
  liabilityType: string | null;
  liabilityDirection: string | null;
  interest: Big | null;
  interestPeriod: string | null;
  notes: string | null;
}

/** An IBAN may exist once on an expense and once on a revenue account; any other duplicate is refused. */
const isAllowedDuplicate = (type: AccountType, other: AccountType) =>
  (type === 'EXPENSE' && other === 'REVENUE') || (type === 'REVENUE' && other === 'EXPENSE');

/** ISO 13616 check: country code, check digits and mod 97 == 1. */
export function isValidIban(iban: string): boolean {
  if (iban.length < 15 || iban.length > 34 || !/^[A-Za-z0-9]+$/.test(iban)) return false;
  if (!/^[A-Za-z]{2}[0-9]{2}/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let digits = '';
  for (const char of rearranged) digits += /\d/.test(char) ? char : String(char.toUpperCase().charCodeAt(0) - 55);
  return BigInt(digits) % 97n === 1n;
}

/** Validates [draft] for an account of [type] ([existing] when updating) like POST/PUT /api/v1/accounts. */
function checkAccount(l: DemoLedger, draft: AccountDraft, type: AccountType, existing: DemoAccount | null): CleanAccount {
  const errors = new Errors();
  const name = draft.name.trim();
  checkName(errors, name, 1024, 'name', t('demo_account_name_missing'));
  const taken = l.accounts.some((a) => a.id !== existing?.id && a.type === type && eqIgnoreCase(a.name, name));
  if (name !== '' && taken) errors.add('name', t('demo_account_name_taken'));
  const ownCurrency = type === 'ASSET' || type === 'LIABILITY';

  let role: string | null = null;
  let monthlyPaymentDate: LocalDate | null = null;
  let virtualBalance: Big | null = null;
  if (type === 'ASSET') {
    role = draft.role ?? existing?.role ?? null;
    if (role == null) errors.add('account_role', t('demo_account_role_missing'));
    if (role === 'ccAsset') {
      monthlyPaymentDate = draft.monthlyPaymentDate ?? null;
      if (monthlyPaymentDate == null) errors.add('monthly_payment_date', t('demo_credit_card_payment_date_missing'));
    }
    virtualBalance = draft.virtualBalance != null ? money(draft.virtualBalance) : null;
    if (virtualBalance != null && virtualBalance.lte(0)) errors.add('virtual_balance', t('demo_virtual_balance_not_positive'));
  }

  let liabilityType: string | null = null;
  let liabilityDirection: string | null = null;
  let interest: Big | null = null;
  let interestPeriod: string | null = null;
  if (type === 'LIABILITY') {
    liabilityType = draft.liabilityType ?? existing?.liabilityType ?? null;
    if (liabilityType == null) errors.add('liability_type', t('demo_liability_type_missing'));
    liabilityDirection = draft.liabilityDirection ?? existing?.liabilityDirection ?? null;
    if (liabilityDirection == null) errors.add('liability_direction', t('demo_liability_direction_missing'));
    interest = draft.interest ?? null;
    if (interest != null && (interest.lt(0) || interest.gt(100))) errors.add('interest', t('demo_interest_range'));
    interestPeriod = draft.interestPeriod ?? null;
  }

  let currency: Currency;
  if (!ownCurrency) {
    currency = existing?.currency ?? l.primary;
  } else {
    const code = clean(draft.currencyCode);
    const chosen = code == null ? (existing?.currency ?? l.primary) : DemoCurrencies.byCode(code);
    if (chosen == null) {
      errors.add('currency_code', t('demo_currency_unknown'));
      currency = l.primary;
    } else {
      if (existing != null && chosen.code !== existing.currency.code && l.piggyBanks.some((p) => p.savedByAccount.has(existing.id))) {
        errors.add('currency_code', t('demo_currency_linked_piggy'));
      }
      currency = chosen;
    }
  }

  const iban = draft.iban?.replace(/\s/g, '').toUpperCase() || null;
  if (iban != null) {
    if (!isValidIban(iban)) errors.add('iban', t('demo_iban_invalid'));
    else if (l.accounts.some((o) => o.id !== existing?.id && o.iban === iban && !isAllowedDuplicate(type, o.type))) {
      errors.add('iban', t('demo_iban_taken'));
    }
  }
  const bic = clean(draft.bic);
  if (bic != null && !BIC_PATTERN.test(bic)) errors.add('bic', t('demo_bic_invalid'));
  const accountNumber = draft.accountNumber?.replace(/\s/g, '') || null;
  if (accountNumber != null) {
    if (accountNumber.length > 255) {
      errors.add('account_number', t('demo_account_number_too_long'));
    } else if (
      type !== 'LIABILITY' &&
      l.accounts.some(
        (o) => o.id !== existing?.id && o.type !== 'LIABILITY' && o.accountNumber === accountNumber && !isAllowedDuplicate(type, o.type),
      )
    ) {
      errors.add('account_number', t('demo_account_number_taken'));
    }
  }

  let openingBalance = ZERO;
  let openingBalanceDate: LocalDate | null = null;
  if (ownCurrency) {
    const rounded = draft.openingBalance != null ? money(draft.openingBalance) : null;
    const amount = rounded != null && !rounded.eq(0) ? rounded : null;
    const date = draft.openingBalanceDate ?? null;
    if (amount != null && date == null) errors.add('opening_balance_date', t('demo_opening_balance_date_missing'));
    if (date != null && draft.openingBalance == null) errors.add('opening_balance', t('demo_opening_balance_missing'));
    if (amount != null && date != null) {
      openingBalance = type === 'LIABILITY' ? (liabilityDirection === 'credit' ? amount.abs() : amount.abs().neg()) : amount;
      // A seeded account keeps "before all history" when the editor sends back the date it was shown.
      openingBalanceDate =
        existing != null && existing.openingBalanceDate == null && date === seededOpeningDate(l) && openingBalance.eq(existing.openingBalance)
          ? null
          : date;
    }
  }
  const notes = clean(draft.notes);
  checkNotes(errors, notes, 32768);
  errors.throwIfAny();
  return {
    name, role, currency, iban, bic, accountNumber, openingBalance, openingBalanceDate, virtualBalance,
    monthlyPaymentDate, liabilityType, liabilityDirection, interest, interestPeriod, notes,
  };
}

export function accountDraft(l: DemoLedger, id: string): AccountDraft {
  const account = l.requireAccount(id);
  const ownCurrency = account.type === 'ASSET' || account.type === 'LIABILITY';
  const hasOpening = ownCurrency && !account.openingBalance.eq(0);
  return {
    name: account.name,
    type: account.type,
    role: (account.role as AccountRole | null) ?? null,
    currencyCode: ownCurrency ? account.currency.code : null,
    iban: account.iban,
    bic: account.bic,
    accountNumber: account.accountNumber,
    openingBalance: !hasOpening ? null : account.type === 'LIABILITY' ? account.openingBalance.abs() : account.openingBalance,
    openingBalanceDate: hasOpening ? (account.openingBalanceDate ?? seededOpeningDate(l)) : null,
    virtualBalance: account.virtualBalance,
    active: account.active,
    includeInNetWorth: account.includeInNetWorth,
    notes: account.notes,
    monthlyPaymentDate: account.monthlyPaymentDate,
    liabilityType: (account.liabilityType as LiabilityType | null) ?? null,
    liabilityDirection: (account.liabilityDirection as LiabilityDirection | null) ?? null,
    interest: account.interest,
    interestPeriod: (account.interestPeriod as InterestPeriod | null) ?? null,
    groupTitle: l.findObjectGroup(account.groupId)?.title ?? null,
  };
}

export function createAccount(l: DemoLedger, draft: AccountDraft, today: LocalDate): Account {
  const type = draft.type;
  if (type !== 'ASSET' && type !== 'EXPENSE' && type !== 'REVENUE' && type !== 'LIABILITY') {
    throw validation('type', t('demo_account_type_unsupported'));
  }
  const c = checkAccount(l, draft, type, null);
  const ordered = type === 'ASSET' || type === 'LIABILITY';
  const account: DemoAccount = {
    id: l.nextId(KIND.ACCOUNT),
    name: c.name,
    type,
    role: c.role,
    currency: c.currency,
    openingBalance: c.openingBalance,
    openingBalanceDate: c.openingBalanceDate,
    active: draft.active ?? true,
    includeInNetWorth: draft.includeInNetWorth ?? true,
    accountNumber: c.accountNumber,
    iban: c.iban,
    bic: c.bic,
    liabilityType: c.liabilityType,
    liabilityDirection: c.liabilityDirection,
    interest: c.interest,
    interestPeriod: c.interestPeriod,
    virtualBalance: c.virtualBalance,
    monthlyPaymentDate: c.monthlyPaymentDate,
    notes: c.notes,
    order: ordered ? Math.max(0, ...l.accounts.filter((a) => a.type === type).map((a) => a.order ?? 0)) + 1 : null,
    groupId: resolveObjectGroup(l, draft.groupTitle, null),
  };
  l.accounts.push(account);
  l.invalidate();
  return l.accountToDomain(account, l.balanceOf(account, today), null);
}

const ACCOUNT_NAME_TRIGGERS = new Set(
  ['source_account', 'destination_account', 'account'].flatMap((f) => ['_is', '_contains', '_starts', '_ends'].map((s) => f + s)),
);

/** [draft].type is ignored: an account never changes its family (a liability may switch loan/debt/mortgage). */
export function updateAccount(l: DemoLedger, id: string, draft: AccountDraft, today: LocalDate): Account {
  const existing = l.requireAccount(id);
  const c = checkAccount(l, draft, existing.type, existing);
  const updated: DemoAccount = {
    ...existing,
    name: c.name,
    role: c.role,
    currency: c.currency,
    openingBalance: c.openingBalance,
    openingBalanceDate: c.openingBalanceDate,
    active: draft.active ?? true,
    includeInNetWorth: draft.includeInNetWorth ?? true,
    accountNumber: c.accountNumber,
    iban: c.iban,
    bic: c.bic,
    liabilityType: c.liabilityType,
    liabilityDirection: c.liabilityDirection,
    interest: c.interest,
    interestPeriod: c.interestPeriod,
    virtualBalance: c.virtualBalance,
    monthlyPaymentDate: c.monthlyPaymentDate,
    notes: c.notes,
    groupId: resolveObjectGroup(l, draft.groupTitle, existing.groupId),
  };
  l.accounts[l.accounts.findIndex((a) => a.id === id)] = updated;
  if (updated.name !== existing.name) {
    const type = displayType(updated);
    l.rewriteSplits((split) => {
      let result = split;
      if (split.sourceId === id) result = { ...result, sourceName: updated.name, sourceType: type };
      if (split.destinationId === id) result = { ...result, destinationName: updated.name, destinationType: type };
      return result;
    });
    renameInRules(
      l,
      existing.name,
      updated.name,
      ACCOUNT_NAME_TRIGGERS,
      new Set(['set_source_account', 'set_destination_account', 'convert_withdrawal', 'convert_deposit', 'convert_transfer']),
    );
  }
  l.invalidate();
  return l.accountToDomain(updated, l.balanceOf(updated, today), l.index.lastActivity.get(id) ?? null);
}

/**
 * Deletes the account like the server: every transaction group with a split on it (also transfers, which changes
 * other balances), every recurrence that uses it, its share in piggy banks (a piggy bank left without accounts is
 * deleted too, the server would make it unreachable).
 */
export function deleteAccount(l: DemoLedger, id: string): void {
  l.requireAccount(id);
  const doomedGroups = new Set(
    l.groups.filter((g) => g.splits.some((s) => s.sourceId === id || s.destinationId === id)).map((g) => g.id),
  );
  l.groups = l.groups.filter((g) => !doomedGroups.has(g.id));
  for (const groupId of doomedGroups) l.recurrenceOfGroup.delete(groupId);
  const doomedRecurrences = new Set(
    l.recurrences.filter((r) => r.transactions.some((x) => x.sourceId === id || x.destinationId === id)).map((r) => r.id),
  );
  l.recurrences = l.recurrences.filter((r) => !doomedRecurrences.has(r.id));
  for (const [groupId, recurrenceId] of [...l.recurrenceOfGroup]) {
    if (doomedRecurrences.has(recurrenceId)) l.recurrenceOfGroup.delete(groupId);
  }
  const emptied = new Set<string>();
  l.piggyBanks = l.piggyBanks.map((p) => {
    if (!p.savedByAccount.has(id)) return p;
    const remaining = new Map(p.savedByAccount);
    remaining.delete(id);
    if (remaining.size === 0) emptied.add(p.id);
    return { ...p, savedByAccount: remaining };
  });
  l.piggyBanks = l.piggyBanks.filter((p) => !emptied.has(p.id));
  if (emptied.size) clearRecurrenceLinks(l, (x) => (x.piggyBankId != null && emptied.has(x.piggyBankId) ? { ...x, piggyBankId: null } : x));
  l.accounts = l.accounts.filter((a) => a.id !== id);
  l.invalidate();
}

export const currencyList = (): Currency[] => DemoCurrencies.all;

// =================================================================================================================
// Rules and recurrences touched by renames and deletes

/** Rewrites trigger values of [triggerTypes] and action values of [actionTypes] equal to [oldName]. */
export function renameInRules(l: DemoLedger, oldName: string, newName: string, triggerTypes: Set<string>, actionTypes: Set<string>): void {
  l.rules = l.rules.map((rule) => {
    let changed = false;
    const triggers = rule.triggers.map((x) => {
      if (!triggerTypes.has(x.type) || !eqIgnoreCase(x.value, oldName)) return x;
      changed = true;
      return { ...x, value: newName };
    });
    const actions = rule.actions.map((x) => {
      if (!actionTypes.has(x.type) || !eqIgnoreCase(x.value, oldName)) return x;
      changed = true;
      return { ...x, value: newName };
    });
    return changed ? { ...rule, triggers, actions } : rule;
  });
}

/** Applies [transform] to every recurrence transaction (returning the same object when unchanged). */
export function clearRecurrenceLinks(l: DemoLedger, transform: (x: DemoRecurrenceTransaction) => DemoRecurrenceTransaction): void {
  l.recurrences = l.recurrences.map((r) => {
    const transactions = r.transactions.map(transform);
    return transactions.every((x, i) => x === r.transactions[i]) ? r : { ...r, transactions };
  });
}

// =================================================================================================================
// Categories

function checkCategory(l: DemoLedger, draft: CategoryDraft, existingId: string | null): [string, string | null] {
  const errors = new Errors();
  const name = draft.name.trim();
  checkName(errors, name, 100, 'name', t('demo_category_name_missing'));
  if (name !== '' && l.categories.some((c) => c.id !== existingId && eqIgnoreCase(c.name, name))) errors.add('name', msgNameTaken());
  const notes = clean(draft.notes);
  checkNotes(errors, notes, 65535);
  errors.throwIfAny();
  return [name, notes];
}

export function requireCategory(l: DemoLedger, id: string): DemoCategory {
  const category = l.findCategory(id);
  if (!category) throw FireflyError.notFound(t('demo_category_not_found', id));
  return category;
}

export function createCategory(l: DemoLedger, draft: CategoryDraft): Category {
  const [name, notes] = checkCategory(l, draft, null);
  const category = l.addCategory(name, notes, resolveObjectGroup(l, draft.groupTitle, null));
  return l.categoryToDomain(category, [], []);
}

/** A rename also renames the category in transactions and in rule triggers (category_is) and actions (set_category). */
export function updateCategory(l: DemoLedger, id: string, draft: CategoryDraft): Category {
  const existing = requireCategory(l, id);
  const [name, notes] = checkCategory(l, draft, id);
  const updated: DemoCategory = { ...existing, name, notes, groupId: resolveObjectGroup(l, draft.groupTitle, existing.groupId) };
  l.categories[l.categories.findIndex((c) => c.id === id)] = updated;
  if (name !== existing.name) {
    l.rewriteSplits((s) => (s.categoryId === id ? { ...s, categoryName: name } : s));
    renameInRules(l, existing.name, name, new Set(['category_is']), new Set(['set_category']));
  }
  l.invalidate();
  return l.categoryToDomain(updated, [], []);
}

/** Transactions keep existing without the category; recurrences lose it too. Rules keep the old name. */
export function deleteCategory(l: DemoLedger, id: string): void {
  requireCategory(l, id);
  l.categories = l.categories.filter((c) => c.id !== id);
  l.rewriteSplits((s) => (s.categoryId === id ? { ...s, categoryId: null, categoryName: null } : s));
  clearRecurrenceLinks(l, (x) => (x.categoryId === id ? { ...x, categoryId: null } : x));
  l.invalidate();
}

// =================================================================================================================
// Tags

export function requireTag(l: DemoLedger, id: string): Tag {
  const tag = l.tags.find((x) => x.id === id);
  if (!tag) throw FireflyError.notFound(t('demo_tag_not_found', id));
  return tag;
}

function checkTag(l: DemoLedger, draft: TagDraft, existingId: string | null): Tag {
  const errors = new Errors();
  const name = draft.name.trim();
  checkName(errors, name, 1024, 'tag', t('demo_tag_name_missing'));
  if (name !== '' && l.tags.some((x) => x.id !== existingId && eqIgnoreCase(x.name, name))) errors.add('tag', msgNameTaken());
  // The server strips line breaks from tag descriptions.
  const description = clean(draft.description?.replace(/[\r\n\t]/g, ' '));
  checkNotes(errors, description, 32768, 'description');
  errors.throwIfAny();
  return { id: existingId ?? '', name, description, date: draft.date ?? null };
}

export function createTag(l: DemoLedger, draft: TagDraft): Tag {
  const c = checkTag(l, draft, null);
  return l.addTag(c.name, c.description, c.date);
}

/** Renames the tag on its transactions too (rules and recurrences keep the old name, like the server). */
export function updateTag(l: DemoLedger, id: string, draft: TagDraft): Tag {
  const existing = requireTag(l, id);
  const updated = checkTag(l, draft, id);
  l.tags[l.tags.findIndex((x) => x.id === id)] = updated;
  if (updated.name !== existing.name) {
    l.rewriteSplits((s) =>
      s.tags.some((x) => eqIgnoreCase(x, existing.name))
        ? { ...s, tags: s.tags.map((x) => (eqIgnoreCase(x, existing.name) ? updated.name : x)) }
        : s,
    );
  }
  l.invalidate();
  return updated;
}

export function deleteTag(l: DemoLedger, id: string): void {
  const tag = requireTag(l, id);
  l.tags = l.tags.filter((x) => x.id !== id);
  l.rewriteSplits((s) =>
    s.tags.some((x) => eqIgnoreCase(x, tag.name)) ? { ...s, tags: s.tags.filter((x) => !eqIgnoreCase(x, tag.name)) } : s,
  );
  l.invalidate();
}

export function tagTransactions(l: DemoLedger, tagId: string, page: number, start?: LocalDate | null, end?: LocalDate | null): Page<TransactionGroup> {
  const tag = requireTag(l, tagId);
  return l.paginate(
    l.index.newestFirst.filter((g) =>
      g.splits.some((s) => s.tags.some((x) => eqIgnoreCase(x, tag.name)) && (!start || !end || (dateOf(s.date) >= start && dateOf(s.date) <= end))),
    ),
    page,
  );
}

// =================================================================================================================
// Object groups

export function requireObjectGroup(l: DemoLedger, id: string): DemoObjectGroup {
  const group = l.findObjectGroup(id);
  if (!group) throw FireflyError.notFound(t('demo_object_group_not_found', id));
  return group;
}

export function objectGroupList(l: DemoLedger): ObjectGroup[] {
  return [...l.objectGroups]
    .sort((a, b) => a.order - b.order || l.collator.compare(a.title, b.title))
    .map((g) => ({ id: g.id, title: g.title, order: g.order }));
}

/** Members of the group; categories with their spending and subscriptions with their pay dates in today's month. */
export function objectGroupMembers(l: DemoLedger, id: string, today: LocalDate): ObjectGroupMembers {
  requireObjectGroup(l, id);
  const [monthStart, monthEnd] = monthOf(today);
  return {
    accounts: l.accounts
      .filter((a) => a.groupId === id)
      .sort(l.accountOrder)
      .map((a) => l.accountToDomain(a, l.balanceOf(a, today), l.index.lastActivity.get(a.id) ?? null)),
    categories: l.categoryList(monthStart, monthEnd).filter((c) => c.groupId === id),
    piggyBanks: l.piggyBankList().filter((p) => p.groupId === id),
    subscriptions: l.subscriptions
      .filter((s) => s.groupId === id)
      .sort(l.byName)
      .map((s) => l.subscriptionToDomain(s, monthStart, monthEnd, today)),
  };
}

/** Renames the group and/or moves it to position [order] (1-based); the others shift and are renumbered 1..n. */
export function updateObjectGroup(l: DemoLedger, id: string, title: string, order: number | null | undefined): ObjectGroup {
  const existing = requireObjectGroup(l, id);
  const errors = new Errors();
  const cleanTitle = title.trim();
  checkName(errors, cleanTitle, 1024, 'title', t('demo_group_title_missing'));
  if (cleanTitle !== '' && l.objectGroups.some((g) => g.id !== id && eqIgnoreCase(g.title, cleanTitle))) {
    errors.add('title', t('demo_group_title_taken'));
  }
  errors.throwIfAny();
  const sorted = [...l.objectGroups].sort((a, b) => a.order - b.order);
  const position = sorted.findIndex((g) => g.id === id);
  const [moved] = sorted.splice(position, 1);
  const target = Math.min(Math.max((order ?? existing.order) - 1, 0), sorted.length);
  sorted.splice(target, 0, { ...moved, title: cleanTitle });
  l.objectGroups = sorted.map((g, i) => ({ ...g, order: i + 1 }));
  l.invalidate();
  const result = l.objectGroups.find((g) => g.id === id)!;
  return { id: result.id, title: result.title, order: result.order };
}

/** Detaches every member (accounts, categories, piggy banks, subscriptions), deletes the group, renumbers the rest. */
export function deleteObjectGroup(l: DemoLedger, id: string): void {
  requireObjectGroup(l, id);
  l.accounts = l.accounts.map((x) => (x.groupId === id ? { ...x, groupId: null } : x));
  l.categories = l.categories.map((x) => (x.groupId === id ? { ...x, groupId: null } : x));
  l.piggyBanks = l.piggyBanks.map((x) => (x.groupId === id ? { ...x, groupId: null } : x));
  l.subscriptions = l.subscriptions.map((x) => (x.groupId === id ? { ...x, groupId: null } : x));
  l.objectGroups = l.objectGroups
    .filter((g) => g.id !== id)
    .sort((a, b) => a.order - b.order)
    .map((g, i) => ({ ...g, order: i + 1 }));
  l.invalidate();
}

// =================================================================================================================
// Budgets

export function requireBudget(l: DemoLedger, id: string): DemoBudget {
  const budget = l.findBudget(id);
  if (!budget) throw FireflyError.notFound(t('demo_budget_not_found', id));
  return budget;
}

/** The budget with spending and limits of today's month. */
export function budget(l: DemoLedger, id: string, today: LocalDate): Budget {
  const [start, end] = monthOf(today);
  return l.budgetToDomain(requireBudget(l, id), start, end);
}

export function budgetDraft(l: DemoLedger, id: string): BudgetDraft {
  const b = requireBudget(l, id);
  const auto = b.autoType !== 'none';
  return {
    name: b.name,
    active: b.active,
    notes: b.notes,
    autoBudgetType: b.autoType,
    autoBudgetAmount: auto ? b.autoAmount : null,
    autoBudgetPeriod: b.autoPeriod,
    autoBudgetCurrencyCode: auto ? b.autoCurrency.code : null,
  };
}

interface CleanBudget {
  name: string;
  notes: string | null;
  amount: Big | null;
  currency: Currency;
}

function checkBudget(l: DemoLedger, draft: BudgetDraft, existing: DemoBudget | null): CleanBudget {
  const errors = new Errors();
  const name = draft.name.trim();
  checkName(errors, name, 100, 'name', t('demo_budget_name_missing'));
  if (name !== '' && l.budgets.some((b) => b.id !== existing?.id && eqIgnoreCase(b.name, name))) errors.add('name', msgNameTaken());
  // The server strips line breaks from budget notes.
  const notes = clean(draft.notes?.replace(/[\r\n\t]/g, ' '));
  checkNotes(errors, notes, 32768);
  const auto = (draft.autoBudgetType ?? 'none') !== 'none';
  const amount = draft.autoBudgetAmount != null ? money(draft.autoBudgetAmount) : null;
  if (auto && (amount == null || amount.lte(0))) errors.add('auto_budget_amount', t('demo_auto_budget_amount_missing'));
  const code = clean(draft.autoBudgetCurrencyCode);
  let currency: Currency;
  if (code == null) currency = existing?.autoCurrency ?? l.primary;
  else if (existing == null) currency = DemoCurrencies.byCode(code) ?? l.primary; // POST silently falls back
  else {
    const found = DemoCurrencies.byCode(code);
    if (!found) errors.add('auto_budget_currency_code', t('demo_currency_unknown'));
    currency = found ?? l.primary;
  }
  errors.throwIfAny();
  return { name, notes, amount: auto ? amount : null, currency };
}

/** With an auto-budget the limit of the current period exists at once (POST creates it, like the server). */
export function createBudget(l: DemoLedger, draft: BudgetDraft, today: LocalDate): Budget {
  const c = checkBudget(l, draft, null);
  const autoType = draft.autoBudgetType ?? 'none';
  const autoPeriod = draft.autoBudgetPeriod ?? 'monthly';
  const b: DemoBudget = {
    id: l.nextId(KIND.BUDGET),
    name: c.name,
    active: draft.active ?? true,
    notes: c.notes,
    order: Math.max(0, ...l.budgets.map((x) => x.order)) + 1,
    autoType,
    autoAmount: c.amount,
    autoPeriod,
    autoCurrency: c.currency,
    autoFrom: autoType !== 'none' ? periodStartOf(autoPeriod, today) : null,
  };
  l.budgets.push(b);
  l.invalidate();
  const [start, end] = monthOf(today);
  return l.budgetToDomain(b, start, end);
}

/**
 * Updates the budget. Changing the auto-budget (or the active flag) keeps the limits that already exist, as the server
 * does: the generated limits up to the current period are stored, and new settings generate limits from the next
 * period on. A rename also renames the budget in transactions and in rules (budget_is, set_budget).
 */
export function updateBudget(l: DemoLedger, id: string, draft: BudgetDraft, today: LocalDate): Budget {
  const existing = requireBudget(l, id);
  const c = checkBudget(l, draft, existing);
  const autoType = draft.autoBudgetType ?? 'none';
  const autoPeriod = draft.autoBudgetPeriod ?? 'monthly';
  const active = draft.active ?? true;
  const autoChanged =
    autoType !== existing.autoType ||
    (c.amount != null && (existing.autoAmount == null || !existing.autoAmount.eq(c.amount))) ||
    (autoType !== 'none' && autoPeriod !== existing.autoPeriod) ||
    c.currency.code !== existing.autoCurrency.code ||
    active !== existing.active;
  let updated: DemoBudget = { ...existing, name: c.name, notes: c.notes, active };
  if (autoChanged) {
    freezeGeneratedLimits(l, existing, today);
    updated = {
      ...updated,
      autoType,
      autoAmount: c.amount,
      autoPeriod,
      autoCurrency: c.currency,
      autoFrom: autoType !== 'none' ? periodNext(autoPeriod, periodStartOf(autoPeriod, today)) : null,
    };
  }
  l.budgets[l.budgets.findIndex((b) => b.id === id)] = updated;
  if (c.name !== existing.name) {
    l.rewriteSplits((s) => (s.budgetId === id ? { ...s, budgetName: c.name } : s));
    renameInRules(l, existing.name, c.name, new Set(['budget_is']), new Set(['set_budget']));
  }
  l.invalidate();
  const [start, end] = monthOf(today);
  return l.budgetToDomain(updated, start, end);
}

/** Stores the generated limits of [b] up to the period containing [today] as explicit limits. */
function freezeGeneratedLimits(l: DemoLedger, b: DemoBudget, today: LocalDate): void {
  const from = b.autoFrom;
  if (from == null) return;
  const periodEnd = addDays(periodNext(b.autoPeriod, periodStartOf(b.autoPeriod, today)), -1);
  if (periodEnd < from) return;
  for (const limit of l.generatedLimits(b, from, periodEnd)) {
    l.budgetLimits.push({ ...limit, id: l.nextId(KIND.BUDGET_LIMIT) });
  }
  l.invalidate();
}

/** Also deletes all its limits; transactions and recurrences lose the budget. */
export function deleteBudget(l: DemoLedger, id: string): void {
  requireBudget(l, id);
  l.budgets = l.budgets.filter((b) => b.id !== id);
  l.budgetLimits = l.budgetLimits.filter((x) => x.budgetId !== id);
  for (const key of [...l.suppressedAutoLimits]) if (key.startsWith(`${id}|`)) l.suppressedAutoLimits.delete(key);
  l.rewriteSplits((s) => (s.budgetId === id ? { ...s, budgetId: null, budgetName: null } : s));
  clearRecurrenceLinks(l, (x) => (x.budgetId === id ? { ...x, budgetId: null } : x));
  l.invalidate();
}

/** Whether the auto-budget of [b] has a period of exactly [start]..[end] (deleted or not). */
function generatesPeriod(b: DemoBudget, start: LocalDate, end: LocalDate): boolean {
  const from = b.autoFrom;
  if (from == null || b.autoType === 'none' || !b.active || start < from) return false;
  return periodStartOf(b.autoPeriod, start) === start && addDays(periodNext(b.autoPeriod, start), -1) === end;
}

/**
 * Sets the amount of exactly [start]..[end]: updates the limit with these dates and currency, creates one (which
 * replaces a generated auto-budget limit), or deletes it when [amount] is null or zero.
 */
export function setBudgetLimit(
  l: DemoLedger,
  budgetId: string,
  start: LocalDate,
  end: LocalDate,
  amount: Big | null,
  currencyCode: string | null | undefined,
): BudgetLimit | null {
  const b = requireBudget(l, budgetId);
  const errors = new Errors();
  if (!(start < end)) errors.add('start', t('demo_period_start_after_end'));
  const code = clean(currencyCode);
  const currency = code == null ? b.autoCurrency : DemoCurrencies.byCode(code);
  if (currency == null) errors.add('currency_code', t('demo_currency_unknown'));
  const value = amount != null ? money(amount) : null;
  if (value != null && value.lt(0)) errors.add('amount', t('demo_amount_not_positive'));
  errors.throwIfAny();
  const cur = currency!;
  const key = l.autoLimitKey(budgetId, start, end);
  const position = l.budgetLimits.findIndex(
    (x) => x.budgetId === budgetId && x.start === start && x.end === end && x.currency.code === cur.code,
  );
  if (value == null || value.eq(0)) {
    if (position >= 0) l.budgetLimits.splice(position, 1);
    if (generatesPeriod(b, start, end) && cur.code === b.autoCurrency.code) l.suppressedAutoLimits.add(key);
    l.invalidate();
    return null;
  }
  let limit;
  if (position >= 0) {
    limit = { ...l.budgetLimits[position], amount: value };
    l.budgetLimits[position] = limit;
  } else {
    limit = { id: l.nextId(KIND.BUDGET_LIMIT), budgetId, start, end, amount: value, currency: cur };
    l.budgetLimits.push(limit);
  }
  l.suppressedAutoLimits.delete(key);
  l.invalidate();
  return l.limitToDomain(limit);
}

// =================================================================================================================
// Subscriptions

const REPEAT_FREQUENCIES: RepeatFrequency[] = ['weekly', 'monthly', 'quarterly', 'half-year', 'yearly'];

export function requireSubscription(l: DemoLedger, id: string): DemoSubscription {
  const s = l.findSubscription(id);
  if (!s) throw FireflyError.notFound(t('demo_subscription_not_found', id));
  return s;
}

export function subscriptionDraft(l: DemoLedger, id: string): SubscriptionDraft {
  const s = requireSubscription(l, id);
  const supported = REPEAT_FREQUENCIES.includes(s.repeatFrequency as RepeatFrequency);
  return {
    name: s.name,
    amountMin: s.amountMin,
    amountMax: s.amountMax,
    date: s.date,
    repeatFrequency: supported ? (s.repeatFrequency as RepeatFrequency) : 'monthly',
    skip: s.skip,
    endDate: s.endDate,
    extensionDate: s.extensionDate,
    active: s.active,
    currencyCode: s.currency.code,
    notes: s.notes,
    groupTitle: l.findObjectGroup(s.groupId)?.title ?? null,
    unsupportedFrequency: supported ? null : s.repeatFrequency,
  };
}

function checkSubscription(l: DemoLedger, draft: SubscriptionDraft, existing: DemoSubscription | null): DemoSubscription {
  const errors = new Errors();
  const name = draft.name.trim();
  checkName(errors, name, 255, 'name', t('demo_subscription_name_missing'));
  if (name !== '' && l.subscriptions.some((s) => s.id !== existing?.id && eqIgnoreCase(s.name, name))) errors.add('name', msgNameTaken());
  const min = money(draft.amountMin);
  const max = money(draft.amountMax);
  if (min.lte(0)) errors.add('amount_min', t('demo_amount_not_positive'));
  if (max.lte(0)) errors.add('amount_max', t('demo_amount_not_positive'));
  if (min.gt(0) && max.gt(0) && min.gt(max)) errors.add('amount_min', t('demo_subscription_min_over_max'));
  const endDate = draft.endDate ?? null;
  if (endDate != null && !(endDate > draft.date)) errors.add('end_date', t('demo_subscription_end_before_first'));
  const extensionDate = draft.extensionDate ?? null;
  if (extensionDate != null && !(extensionDate > draft.date)) errors.add('extension_date', t('demo_subscription_extension_before_first'));
  const skip = draft.skip ?? 0;
  if (!(skip >= 0 && skip <= 31)) errors.add('skip', t('demo_skip_range'));
  const code = clean(draft.currencyCode);
  const currency = code == null ? (existing?.currency ?? l.primary) : DemoCurrencies.byCode(code);
  if (currency == null) errors.add('currency_code', t('demo_currency_unknown'));
  const notes = clean(draft.notes);
  checkNotes(errors, notes, 32768);
  errors.throwIfAny();
  return {
    id: existing?.id ?? '',
    name,
    currency: currency ?? l.primary,
    amountMin: min,
    amountMax: max,
    date: draft.date,
    endDate,
    extensionDate,
    repeatFrequency: draft.repeatFrequency,
    skip,
    notes,
    active: draft.active ?? true,
    order: existing?.order ?? Math.max(0, ...l.subscriptions.map((s) => s.order)) + 1,
    groupId: resolveObjectGroup(l, draft.groupTitle, existing?.groupId ?? null),
  };
}

export function createSubscription(l: DemoLedger, draft: SubscriptionDraft, today: LocalDate): Subscription {
  const s = { ...checkSubscription(l, draft, null), id: l.nextId(KIND.SUBSCRIPTION) };
  l.subscriptions.push(s);
  l.invalidate();
  const [start, end] = monthOf(today);
  return l.subscriptionToDomain(s, start, end, today);
}

/** A rename also renames it in transactions and rules (bill_* triggers, link_to_bill). */
export function updateSubscription(l: DemoLedger, id: string, draft: SubscriptionDraft, today: LocalDate): Subscription {
  const existing = requireSubscription(l, id);
  const updated = checkSubscription(l, draft, existing);
  l.subscriptions[l.subscriptions.findIndex((s) => s.id === id)] = updated;
  if (updated.name !== existing.name) {
    l.rewriteSplits((s) => (s.subscriptionId === id ? { ...s, subscriptionName: updated.name } : s));
    renameInRules(l, existing.name, updated.name, new Set(['bill_is', 'bill_contains', 'bill_starts', 'bill_ends']), new Set(['link_to_bill']));
  }
  l.invalidate();
  const [start, end] = monthOf(today);
  return l.subscriptionToDomain(updated, start, end, today);
}

/** Linked transactions stay (without the link); recurrences lose it. */
export function deleteSubscription(l: DemoLedger, id: string): void {
  requireSubscription(l, id);
  l.subscriptions = l.subscriptions.filter((s) => s.id !== id);
  l.rewriteSplits((s) => (s.subscriptionId === id ? { ...s, subscriptionId: null, subscriptionName: null } : s));
  clearRecurrenceLinks(l, (x) => (x.subscriptionId === id ? { ...x, subscriptionId: null } : x));
  l.invalidate();
}

// =================================================================================================================
// Piggy banks

export function requirePiggyBank(l: DemoLedger, id: string): DemoPiggyBank {
  const p = l.findPiggyBank(id);
  if (!p) throw FireflyError.notFound(t('demo_piggy_bank_not_found', id));
  return p;
}

export function piggyBankDraft(l: DemoLedger, id: string): PiggyBankDraft {
  const p = requirePiggyBank(l, id);
  return {
    name: p.name,
    accountIds: [...p.savedByAccount.keys()],
    targetAmount: p.targetAmount,
    currencyId: p.currency.id,
    startDate: p.startDate,
    targetDate: p.targetDate,
    notes: p.notes,
    groupTitle: l.findObjectGroup(p.groupId)?.title ?? null,
  };
}

function checkPiggyBank(l: DemoLedger, draft: PiggyBankDraft, existing: DemoPiggyBank | null, today: LocalDate): DemoPiggyBank {
  const errors = new Errors();
  const name = draft.name.trim();
  checkName(errors, name, 255, 'name', t('demo_piggy_name_missing'));
  if (name !== '' && l.piggyBanks.some((p) => p.id !== existing?.id && eqIgnoreCase(p.name, name))) errors.add('name', msgNameTaken());
  const accountIds = [...new Set(draft.accountIds.map((x) => x.trim()).filter(Boolean))];
  if (accountIds.length === 0) errors.add('accounts', t('demo_piggy_accounts_missing'));
  const linked: DemoAccount[] = [];
  accountIds.forEach((accountId, i) => {
    const account = l.findAccount(accountId);
    if (!account || (account.type !== 'ASSET' && account.type !== 'LIABILITY')) {
      errors.add(`accounts.${i}.account_id`, t('demo_piggy_account_type'));
    } else {
      linked.push(account);
    }
  });
  const currencyId = clean(draft.currencyId);
  const currency = currencyId != null ? DemoCurrencies.byId(currencyId) : (linked[0]?.currency ?? existing?.currency ?? l.primary);
  if (currency == null) errors.add('transaction_currency_id', t('demo_currency_unknown'));
  else if (linked.some((a) => a.currency.code !== currency.code)) errors.add('accounts', t('demo_piggy_accounts_currency', currency.code));
  const rounded = draft.targetAmount != null ? money(draft.targetAmount) : null;
  const target = rounded != null && !rounded.eq(0) ? rounded : null;
  if (target != null && target.lt(0)) errors.add('target_amount', t('demo_piggy_target_negative'));
  const startDate = draft.startDate ?? existing?.startDate ?? today;
  const targetDate = draft.targetDate ?? null;
  if (targetDate != null && !(targetDate > startDate)) errors.add('target_date', t('demo_piggy_target_date_before_start'));
  const notes = clean(draft.notes);
  checkNotes(errors, notes, 65000);
  errors.throwIfAny();

  // Kept accounts keep their saved amount, new ones start empty, removed ones lose their share (like PUT).
  const saved = new Map<string, Big>();
  for (const account of linked) saved.set(account.id, existing?.savedByAccount.get(account.id) ?? ZERO);
  if (target != null) {
    // A lower target removes the excess, from the last account backwards.
    let excess = sumOf(saved.values()).minus(target);
    for (const accountId of [...saved.keys()].reverse()) {
      if (excess.lte(0)) break;
      const amount = saved.get(accountId)!;
      const taken = amount.lt(excess) ? amount : excess;
      saved.set(accountId, money(amount.minus(taken)));
      excess = excess.minus(taken);
    }
  }
  return {
    id: existing?.id ?? '',
    name,
    currency: currency ?? l.primary,
    targetAmount: target,
    startDate,
    targetDate,
    savedByAccount: saved,
    notes,
    order: existing?.order ?? Math.max(0, ...l.piggyBanks.map((p) => p.order)) + 1,
    groupId: resolveObjectGroup(l, draft.groupTitle, existing?.groupId ?? null),
  };
}

export function createPiggyBank(l: DemoLedger, draft: PiggyBankDraft, today: LocalDate): PiggyBank {
  const p = { ...checkPiggyBank(l, draft, null, today), id: l.nextId(KIND.PIGGY_BANK) };
  l.piggyBanks.push(p);
  l.invalidate();
  return l.piggyBankToDomain(p);
}

export function updatePiggyBank(l: DemoLedger, id: string, draft: PiggyBankDraft, today: LocalDate): PiggyBank {
  const existing = requirePiggyBank(l, id);
  const updated = checkPiggyBank(l, draft, existing, today);
  l.piggyBanks[l.piggyBanks.findIndex((p) => p.id === id)] = updated;
  l.invalidate();
  return l.piggyBankToDomain(updated);
}

export function deletePiggyBank(l: DemoLedger, id: string): void {
  requirePiggyBank(l, id);
  l.piggyBanks = l.piggyBanks.filter((p) => p.id !== id);
  clearRecurrenceLinks(l, (x) => (x.piggyBankId === id ? { ...x, piggyBankId: null } : x));
  l.invalidate();
}
