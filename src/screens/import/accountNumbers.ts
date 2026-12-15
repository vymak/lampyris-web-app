/*
 * Czech account numbers and IBANs, so a statement's account and its counterparties can be matched with the user's own
 * accounts in Firefly III (account_number and iban as the user typed them, with or without spaces and zeros).
 *
 * Canonical form: "[prefix-]number/bank" without leading zeros (prefix omitted when 0); a Czech IBAN
 * (CZkk BBBB PPPPPP NNNNNNNNNN) converts to the same form, so "CZ65 0800 0000 1920 0014 5399" equals
 * "19-2000145399/0800". Foreign IBANs stay as they are (uppercase, no spaces).
 */

const strip = (s: string) => s.replace(/[\s ]/g, '').toUpperCase();
const noZeros = (digits: string) => digits.replace(/^0+/, '') || '0';

/** Canonical "prefix-number/bank" of a Czech account number, or null when [raw] is not one. */
function czechAccount(raw: string, bankCode?: string | null): string | null {
  const m = /^(?:(\d{1,6})-)?(\d{1,10})(?:\/(\d{4}))?$/.exec(raw);
  if (!m) return null;
  const bank = m[3] ?? (bankCode && /^\d{1,4}$/.test(bankCode.trim()) ? bankCode.trim().padStart(4, '0') : null);
  const prefix = m[1] ? noZeros(m[1]) : '0';
  const number = noZeros(m[2]);
  return `${prefix === '0' ? '' : `${prefix}-`}${number}${bank ? `/${bank}` : ''}`;
}

/** The Czech account of a CZ IBAN in canonical form, or null. */
export function czechAccountFromIban(iban: string): string | null {
  const m = /^CZ\d{2}(\d{4})(\d{6})(\d{10})$/.exec(strip(iban));
  return m ? czechAccount(`${m[2]}-${m[3]}/${m[1]}`) : null;
}

/**
 * The canonical form of an account number or IBAN as a statement or the user wrote it; [bankCode] completes a
 * number given without one (ČSOB has the counterparty's bank code in its own column). Null for blank input.
 */
export function normalizeAccount(raw: string | null | undefined, bankCode?: string | null): string | null {
  const s = strip(raw ?? '');
  if (!s) return null;
  if (/^[A-Z]{2}\d{2}[A-Z0-9]{4,30}$/.test(s)) return czechAccountFromIban(s) ?? s;
  return czechAccount(s, bankCode) ?? s;
}

/** Every canonical key of an account (its number and its IBAN). */
export function accountKeys(accountNumber: string | null | undefined, iban: string | null | undefined): Set<string> {
  const keys = new Set<string>();
  for (const raw of [accountNumber, iban]) {
    const key = normalizeAccount(raw);
    if (key) keys.add(key);
    if (raw && /^[A-Z]{2}\d{2}/.test(strip(raw))) keys.add(strip(raw));
  }
  return keys;
}

/** The key without the bank code ("19-2000145399"), for numbers whose bank is missing on one side. */
const withoutBank = (key: string) => key.split('/')[0];

/**
 * The account among [accounts] whose number or IBAN is [key]. A key or account number without a bank code matches
 * on the number alone (KB+ statements and some users leave out "/0100"), but only when exactly one account fits.
 */
export function findAccountByNumber<T extends { accountNumber: string | null; iban: string | null }>(key: string | null, accounts: readonly T[]): T | null {
  if (!key) return null;
  const exact = accounts.filter((a) => accountKeys(a.accountNumber, a.iban).has(key));
  if (exact.length > 0) return exact[0];
  if (/^[A-Z]{2}\d{2}/.test(key)) return null;
  const bare = withoutBank(key);
  const loose = accounts.filter((a) => {
    const keys = [...accountKeys(a.accountNumber, a.iban)];
    return keys.some((k) => withoutBank(k) === bare && (!k.includes('/') || !key.includes('/')));
  });
  return loose.length === 1 ? loose[0] : null;
}
