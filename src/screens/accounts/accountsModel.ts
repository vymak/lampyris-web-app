/*
 * Pure presentation logic of the accounts screens (Android: ui/accounts/AccountsModel.kt, the BalanceRange and
 * BalanceHistory of AccountDetailViewModel.kt, newAccountTypeFor of AccountEditorLogic.kt), unit tested.
 */
import type { Account, AccountListType, AccountType, ChartPeriod, ChartSeries, Currency, Money, TransactionGroup } from '@/domain/models';
import { groupSignedAmount } from '@/domain/transactions';
import { language } from '@/i18n/i18n';
import { addDays, addMonths, dateOf, type LocalDate } from '@/lib/dates';
import { Big, ZERO } from '@/lib/decimal';

/** The account list types shown as tabs, in tab order. */
export const ACCOUNT_TABS: AccountListType[] = ['asset', 'expense', 'revenue', 'liabilities'];

/** The tab of `?tab=`; anything unknown is the assets tab. */
export function parseAccountTab(value: string | null | undefined): AccountListType {
  const v = (value ?? '').trim().toLowerCase();
  if (v === 'liability') return 'liabilities';
  return (ACCOUNT_TABS as string[]).includes(v) ? (v as AccountListType) : 'asset';
}

/** AccountType of a new account created from a tab of the accounts list. */
export function newAccountTypeFor(tab: AccountListType): AccountType {
  switch (tab) {
    case 'expense':
      return 'EXPENSE';
    case 'revenue':
      return 'REVENUE';
    case 'liabilities':
      return 'LIABILITY';
    default:
      return 'ASSET';
  }
}

/** A collator for names in the UI language; 'accent' ignores case (Collator.SECONDARY), 'variant' does not. */
export function nameCollator(sensitivity: 'accent' | 'variant' = 'variant'): Intl.Collator {
  return new Intl.Collator(language() === 'cs' ? 'cs' : 'en', { sensitivity });
}

/** One block of account rows. [title] null = no header; [isOther] = the "Ostatní" block of ungrouped accounts. */
export interface AccountSection {
  title: string | null;
  isOther: boolean;
  accounts: Account[];
}

/** Everything one tab of the accounts list shows. */
export interface AccountsTabModel {
  /** Totals per currency for the header card (primary currency first); empty = no header card. */
  totals: Money[];
  /** Number of accounts counted in [totals]. */
  totalsCount: number;
  /** Active accounts matching the query, grouped. */
  sections: AccountSection[];
  /** Inactive accounts matching the query, sorted. */
  inactive: Account[];
}

export const activeCount = (m: AccountsTabModel) => m.sections.reduce((n, s) => n + s.accounts.length, 0);
export const isTabEmpty = (m: AccountsTabModel) => activeCount(m) === 0 && m.inactive.length === 0;

/** Sort order inside a group: Firefly III's `order`, then name. */
function accountOrder(collator: Intl.Collator): (a: Account, b: Account) => number {
  return (a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || collator.compare(a.name, b.name);
}

/** Lower case without diacritics and with collapsed whitespace ("Spořicí  účet" -> "sporici ucet"). */
export function normalizeForSearch(text: string): string {
  return text.trim().normalize('NFD').replace(/\p{Mn}+/gu, '').toLowerCase().replace(/\s+/g, ' ');
}

function matches(account: Account, needle: string): boolean {
  if (normalizeForSearch(account.name).includes(needle)) return true;
  const compact = needle.replace(/ /g, '');
  if (!compact) return false;
  return [account.iban, account.accountNumber]
    .filter((v): v is string => !!v)
    .some((v) => normalizeForSearch(v).replace(/ /g, '').includes(compact));
}

/**
 * Builds the tab content: filters by [query] (name, IBAN, account number; case and diacritics insensitive), splits
 * active and inactive accounts, groups active ones by groupTitle and computes the header totals. Totals are shown for
 * the assets tab (active accounts included in net worth) and the liabilities tab (active liabilities), and only while
 * there is no query.
 */
export function buildAccountsTabModel(type: AccountListType, accounts: Account[], query: string, primaryCurrency: Currency | null): AccountsTabModel {
  const needle = normalizeForSearch(query);
  const matching = needle ? accounts.filter((a) => matches(a, needle)) : accounts;
  const active = matching.filter((a) => a.active);
  const inactive = matching.filter((a) => !a.active);
  const collator = nameCollator('accent');
  const order = accountOrder(collator);

  const titled = active.filter((a) => a.groupTitle?.trim());
  let sections: AccountSection[];
  if (titled.length === 0) {
    sections = active.length === 0 ? [] : [{ title: null, isOther: false, accounts: [...active].sort(order) }];
  } else {
    // Sorted as a list: the collator ignores case, so "Auto" and "auto" (two groups on PostgreSQL) stay apart.
    const byTitle = new Map<string, Account[]>();
    for (const a of titled) {
      const title = a.groupTitle!.trim();
      const list = byTitle.get(title);
      if (list) list.push(a);
      else byTitle.set(title, [a]);
    }
    sections = [...byTitle.entries()]
      .sort(([a], [b]) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0))
      .map(([title, list]) => ({ title, isOther: false, accounts: [...list].sort(order) }));
    const other = active.filter((a) => !a.groupTitle?.trim());
    if (other.length > 0) sections.push({ title: null, isOther: true, accounts: [...other].sort(order) });
  }

  const counted = needle
    ? []
    : type === 'asset'
      ? accounts.filter((a) => a.active && a.includeInNetWorth)
      : type === 'liabilities'
        ? accounts.filter((a) => a.active)
        : [];
  return {
    totals: currencyTotals(counted, primaryCurrency),
    totalsCount: counted.length,
    sections,
    inactive: [...inactive].sort(order),
  };
}

/** Sum of balances per currency (by currency code), the primary currency first, then by code. */
export function currencyTotals(accounts: Account[], primaryCurrency: Currency | null): Money[] {
  const byCode = new Map<string, Money>();
  for (const a of accounts) {
    const m = byCode.get(a.currency.code);
    byCode.set(a.currency.code, { amount: (m?.amount ?? ZERO).plus(a.balance), currency: m?.currency ?? a.currency });
  }
  const rank = (m: Money) => (primaryCurrency && m.currency.code === primaryCurrency.code ? 0 : 1);
  return [...byCode.values()].sort((a, b) => rank(a) - rank(b) || (a.currency.code < b.currency.code ? -1 : a.currency.code > b.currency.code ? 1 : 0));
}

/**
 * Short form of the account's IBAN or number for a list subtitle: "CZ65 … 5399" for an IBAN, "…6789/0800" for a
 * Czech account number with a bank code, else the last four characters. Short values are returned as they are.
 */
export function shortAccountNumber(account: Pick<Account, 'iban' | 'accountNumber'>): string | null {
  const iban = (account.iban ?? '').replace(/\s/g, '');
  if (iban) return iban.length > 10 ? `${iban.slice(0, 4)} … ${iban.slice(-4)}` : iban;
  const number = (account.accountNumber ?? '').trim();
  if (!number) return null;
  const slash = number.lastIndexOf('/');
  if (slash > 0) {
    const main = number.slice(0, slash).trim();
    const bank = number.slice(slash).trim();
    return main.length > 6 ? `…${main.slice(-4)}${bank}` : number;
  }
  return number.length > 10 ? `…${number.slice(-4)}` : number;
}

/** IBAN in groups of four characters: "CZ65 0800 0000 1920 0014 5399". */
export function formatIban(iban: string): string {
  return (iban.replace(/\s/g, '').toUpperCase().match(/.{1,4}/g) ?? []).join(' ');
}

/** "Česká koruna (CZK)", or just the code when the server gives no name. */
export function currencyText(currency: Currency): string {
  return currency.name.trim() && currency.name !== currency.code ? `${currency.name} (${currency.code})` : currency.code;
}

// ------------------------------------------------------------------------------------------- Balance history

/**
 * Range of the balance chart. Weekly ranges start a whole number of weeks before today, so the last sample of the
 * server's chart lands exactly on today (Firefly III samples at start + n * period).
 */
export type BalanceRange = 'ONE_MONTH' | 'THREE_MONTHS' | 'SIX_MONTHS' | 'ONE_YEAR';
export const BALANCE_RANGES: BalanceRange[] = ['ONE_MONTH', 'THREE_MONTHS', 'SIX_MONTHS', 'ONE_YEAR'];

export function balanceRangePeriod(range: BalanceRange): ChartPeriod {
  return range === 'ONE_MONTH' || range === 'THREE_MONTHS' ? '1D' : '1W';
}

export function balanceRangeStart(range: BalanceRange, today: LocalDate): LocalDate {
  switch (range) {
    case 'ONE_MONTH':
      return addMonths(today, -1);
    case 'THREE_MONTHS':
      return addMonths(today, -3);
    case 'SIX_MONTHS':
      return addDays(today, -26 * 7);
    case 'ONE_YEAR':
      return addDays(today, -52 * 7);
  }
}

/** Balance samples of one account; [values] are chart geometry only, [first]/[last] keep exact amounts. */
export interface BalanceHistory {
  dates: LocalDate[];
  values: number[];
  currency: Currency | null;
  first: Big | null;
  last: Big | null;
}

/** Change between the first and the last sample, or null with fewer than two samples. */
export function historyChange(h: BalanceHistory): Big | null {
  return h.first && h.last && h.dates.length > 1 ? h.last.minus(h.first) : null;
}

/** The account's series (by id, else the first one) as a history sorted by date. */
export function toBalanceHistory(series: ChartSeries[], accountId: string): BalanceHistory {
  const s = series.find((x) => x.id === accountId) ?? series[0];
  if (!s || s.points.length === 0) return { dates: [], values: [], currency: null, first: null, last: null };
  const points = [...s.points].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return {
    dates: points.map((p) => p.date),
    values: points.map((p) => Number(p.value.toString())),
    currency: s.currency,
    first: points[0].value,
    last: points[points.length - 1].value,
  };
}

// ------------------------------------------------------------------------------------------- Transactions

/** Transactions grouped by local date in first-appearance order (each date appears once). */
export function groupByDay(groups: TransactionGroup[]): { date: LocalDate; items: TransactionGroup[] }[] {
  const byDay = new Map<LocalDate, TransactionGroup[]>();
  for (const g of groups) {
    const d = dateOf(g.splits[0].date);
    const list = byDay.get(d);
    if (list) list.push(g);
    else byDay.set(d, [g]);
  }
  return [...byDay.entries()].map(([date, items]) => ({ date, items }));
}

/** The day's net movement on the account, only when all its transactions use the account's currency. */
export function dayTotalOnAccount(groups: TransactionGroup[], account: Pick<Account, 'id' | 'currency'>): Big | null {
  if (!groups.every((g) => g.splits[0].currency.code === account.currency.code)) return null;
  return groups.reduce((acc, g) => acc.plus(groupSignedAmount(g, account.id)), new Big(0));
}
