/*
 * Card payments the AI read from a bank's e-mail (data/ai/mailPayments.ts) as statements for the import review. The
 * account is never sent to the AI: it is looked up here, and only when the text names exactly one.
 */
import type { MailPayment } from '@/domain/ai';
import { addDays, maxDate, minDate, type LocalDate } from '@/lib/dates';
import { normalizeAccount } from '../accountNumbers';
import { cardStampNote, type ParsedStatement } from '../statement';

const ACCOUNT = /(?<![\d/-])(?:\d{1,6}-\d{2,10}|\d{6,10})\/\d{4}(?![\d/])|\bCZ\d{2}(?: ?\d{4}){5}\b/g;
/** An e-mail comes soon after the payment; a date further away is a misreading. */
const MAX_AGE_DAYS = 31;

/** The only account named in [text], or null. */
export function accountInText(text: string): string | null {
  const found = new Set([...text.matchAll(ACCOUNT)].map(([raw]) => normalizeAccount(raw)));
  return found.size === 1 ? [...found][0] : null;
}

/** [sent]: when the e-mail was sent ("2026-12-15T17:13:00", local time), for payments without their own date or time. */
export function statementsOfPayments(payments: readonly MailPayment[], text: string, sent: string): ParsedStatement[] {
  const accountNumber = accountInText(text);
  const mailDate: LocalDate = sent.slice(0, 10);
  const statements = new Map<string, ParsedStatement>();
  for (const p of payments) {
    const date = p.date !== null && p.date <= addDays(mailDate, 1) && p.date >= addDays(mailDate, -MAX_AGE_DAYS) ? p.date : mailDate;
    const [y, m, d] = date.split('-');
    const stamp = `${d}.${m}.${y} ${p.time ?? sent.slice(11, 19)}`;
    const amount = p.accountAmount ?? p.amount;
    const currency = p.accountCurrency ?? p.currency;
    let statement = statements.get(currency);
    if (!statement) {
      statement = { format: 'AI_CARD_MAIL', accountNumber, iban: null, currency, start: date, end: date, closingBalance: null, rows: [], skippedStatements: 0, skippedPending: 0 };
      statements.set(currency, statement);
    }
    statement.start = minDate(statement.start ?? date, date);
    statement.end = maxDate(statement.end ?? date, date);
    statement.rows.push({
      index: statement.rows.length,
      date,
      valueDate: null,
      amount: amount.times(-1),
      currency,
      counterpartyAccount: null,
      counterpartyName: p.merchant,
      description: p.merchant ?? 'Platba kartou',
      operation: 'Platba kartou',
      bankCategory: null,
      externalId: null,
      foreignAmount: p.accountAmount ? p.amount : null,
      foreignCurrency: p.accountAmount ? p.currency : null,
      notes: `Platba kartou | ${cardStampNote(stamp)}`,
      cardStamp: stamp,
    });
  }
  return [...statements.values()];
}
