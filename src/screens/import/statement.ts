/*
 * A bank statement read from a file: the account it belongs to and its rows, independent of the file format (KB+ CSV,
 * ČSOB CSV, ISO 20022 camt.053 XML, GPC/ABO). Amounts are signed from the statement account's view (money out negative).
 */
import { t } from '@/i18n/i18n';
import type { LocalDate } from '@/lib/dates';
import type { Big } from '@/lib/decimal';

export type StatementFormat = 'KB_CSV' | 'CSOB_CSV' | 'CAMT053' | 'GPC' | 'CSOB_CARD_MAIL' | 'AI_CARD_MAIL';

export interface StatementRow {
  /** 0-based position in the file. */
  index: number;
  /** Booking date. */
  date: LocalDate;
  /** Value date (card payments: the day of the purchase); null when the file has none. */
  valueDate: LocalDate | null;
  /** Signed: negative = money left the account. */
  amount: Big;
  currency: string;
  /** Normalised account of the other party (see accountNumbers.ts), e.g. "19-2000145399/0800" or an IBAN. */
  counterpartyAccount: string | null;
  counterpartyName: string | null;
  /** The best short text for the transaction (merchant, payee, message). */
  description: string;
  /** The bank's kind of operation ("Platba kartou", "Příchozí úhrada"). */
  operation: string | null;
  /** The bank's own category (ČSOB), a hint only. */
  bankCategory: string | null;
  /** The bank's id of the payment: stored as external_id so a re-import finds it. */
  externalId: string | null;
  /** Amount in the original currency (positive) when it differs from the account currency. */
  foreignAmount: Big | null;
  foreignCurrency: string | null;
  /** Symbols and messages for the notes ("Platba kartou | VS:123 | zpráva"). */
  notes: string | null;
  /** A card payment read from an e-mail: when it was authorised ("15.12.2026 17:02:05"); it has no bank id. */
  cardStamp?: string;
}

/** The note that tells an authorised card payment from another one of the same amount (language-independent). */
export const cardStampNote = (stamp: string) => `Autorizace ${stamp}`;

/** The authorisation time in the notes of a transaction imported from a card payment e-mail, or null. */
export function cardStampOf(notes: string | null | undefined): string | null {
  return /Autorizace (\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}:\d{2})/.exec(notes ?? '')?.[1] ?? null;
}

export interface ParsedStatement {
  format: StatementFormat;
  /** Normalised account number of the statement ("123456789/0100"), when the file has one. */
  accountNumber: string | null;
  iban: string | null;
  currency: string | null;
  start: LocalDate | null;
  end: LocalDate | null;
  /** Closing booked balance when the file states it (camt.053 CLBD). */
  closingBalance: Big | null;
  rows: StatementRow[];
  /** Statements of other accounts in the same file that were left out (camt.053 with several accounts). */
  skippedStatements: number;
  /** Entries left out because they are not booked yet (camt.053 PDNG/INFO). */
  skippedPending: number;
}

/** Why a file could not be read. */
export type StatementErrorCode = 'unknownFormat' | 'noRows' | 'malformed';

export class StatementError extends Error {
  constructor(
    readonly code: StatementErrorCode,
    message: string = code,
  ) {
    super(message);
    this.name = 'StatementError';
  }

  /**
   * A file that does not look as expected at [line] (1-based; for XML the entry number): the import stops instead of
   * guessing, and the message says where and what. [reason] is already a UI text.
   */
  static at(line: number, reason: string): StatementError {
    return new StatementError('malformed', t('web_import_error_line', line, reason));
  }

  /** Like at(), for the [entry]-th entry (Ntry) of an XML statement. */
  static entry(entry: number, reason: string): StatementError {
    return new StatementError('malformed', t('web_import_error_entry', entry, reason));
  }
}

/** Lowercase, no diacritics, trimmed: for comparing headers and names. */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/** "10.12.2026" or "2026-12-10" (or a timestamp starting with it) as a LocalDate; null otherwise. */
export function statementDate(raw: string | null | undefined): LocalDate | null {
  const s = (raw ?? '').trim();
  const cz = /^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})/.exec(s);
  if (cz) return `${cz[3]}-${cz[2].padStart(2, '0')}-${cz[1].padStart(2, '0')}`;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : null;
}
