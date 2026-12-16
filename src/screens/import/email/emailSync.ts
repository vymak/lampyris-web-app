/*
 * The logic of "Synchronizovat z e-mailu" between the server's scan and the review:
 *  - every attachment of a message becomes one or more statement files: a ZIP is unpacked (with the rule's password)
 *    and its entries of the rule's types are read; each file is parsed like an uploaded one, and a file that cannot be
 *    read carries its own error without stopping the others;
 *  - for a rule with card payments, the payments in the text of the message are one more file (csobCardMail.ts);
 *  - rows that repeat a row of an earlier file of the same sync (the same payment in a daily and a monthly statement,
 *    or the two sides of a transfer between own accounts) are imported once; a
 *    card payment announced by e-mail gives way to the booked row of a statement;
 *  - a message is marked as processed on the mail server only when every row of every file in it is in Firefly III
 *    afterwards (imported now, or found there); anything failed, unreadable or left out keeps it for the next sync.
 */
import { extensionOf } from '../../../../server/imapRules.mjs';
import type { ImapMessage } from '@/data/imapClient';
import type { ImapRule } from '@/data/imapSettings';
import { daysBetween } from '@/lib/dates';
import { t } from '@/i18n/i18n';
import { DAY_TOLERANCE, type ImportRow } from '../importPlan';
import { parseStatementFile, type TextEncoding } from '../parseStatement';
import { StatementError, type ParsedStatement } from '../statement';
import { mailText, parseCsobCardMail } from './csobCardMail';
import { looksLikeZip, unzip, ZipError, type ZipErrorCode } from './zip';

export type FileErrorCode = ZipErrorCode | 'missing' | 'unknownFormat' | 'noRows' | 'malformed' | 'read' | 'noStatement' | 'noPayments' | 'ai';

export interface EmailFile {
  /** Unique in the sync: "<message>/<n>". */
  key: string;
  messageKey: string;
  /** The file name (inside the archive for a ZIP entry). */
  name: string;
  /** The ZIP it came from. */
  archive: string | null;
  statement: ParsedStatement | null;
  encoding: TextEncoding | null;
  error: { code: FileErrorCode; detail?: string } | null;
}

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

function parsed(base: Omit<EmailFile, 'statement' | 'encoding' | 'error'>, bytes: Uint8Array): EmailFile {
  try {
    const { statement, encoding } = parseStatementFile(bytes);
    return { ...base, statement, encoding, error: null };
  } catch (e) {
    if (e instanceof StatementError) return { ...base, statement: null, encoding: null, error: { code: e.code, detail: e.code === 'malformed' ? e.message : undefined } };
    return { ...base, statement: null, encoding: null, error: { code: 'read' } };
  }
}

const failed = (base: Omit<EmailFile, 'statement' | 'encoding' | 'error'>, code: FileErrorCode): EmailFile => ({ ...base, statement: null, encoding: null, error: { code } });

/** Reads the payments of an e-mail's text with the AI; throws an Error whose message is shown to the user. */
export type AiReader = (text: string, message: ImapMessage) => Promise<ParsedStatement[]>;

/** The statement files of [message] (see the top of the file). */
export async function filesOfMessage(message: ImapMessage, rule: (Pick<ImapRule, 'extensions'> & Partial<Pick<ImapRule, 'cardPayments'>>) | null, zipPassword: string | null, readWithAi?: AiReader): Promise<EmailFile[]> {
  const extensions = rule?.extensions ?? [];
  const out: EmailFile[] = [];
  const next = (name: string, archive: string | null) => ({ key: `${message.trackingId}/${out.length}`, messageKey: message.trackingId, name, archive });
  for (const attachment of message.attachments) {
    if (attachment.error || attachment.content === undefined) {
      out.push(failed(next(attachment.name, null), attachment.error === 'too-large' ? 'tooLarge' : 'missing'));
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = fromBase64(attachment.content);
    } catch {
      out.push(failed(next(attachment.name, null), 'read'));
      continue;
    }
    if (extensionOf(attachment.name) !== 'zip' && !looksLikeZip(bytes)) {
      out.push(parsed(next(attachment.name, null), bytes));
      continue;
    }
    let entries;
    try {
      entries = await unzip(bytes, { password: zipPassword, wanted: (name) => extensions.includes(extensionOf(name)) });
    } catch (e) {
      out.push(failed(next(attachment.name, null), e instanceof ZipError ? e.code : 'corrupt'));
      continue;
    }
    if (entries.length === 0) {
      out.push(failed(next(attachment.name, null), 'noStatement'));
      continue;
    }
    for (const entry of entries) {
      const base = next(entry.name.split('/').pop() ?? entry.name, attachment.name);
      out.push(entry.error || !entry.data ? failed(base, entry.error ?? 'corrupt') : parsed(base, entry.data));
    }
  }
  if (message.body !== undefined) {
    const byAi = rule?.cardPayments === 'ai';
    const name = t(byAi ? 'web_import_format_ai_card' : 'web_import_format_csob_card');
    if (message.body === null) out.push(failed(next(name, null), 'missing'));
    else {
      try {
        if (byAi && !readWithAi) throw new Error(t('web_imap_ai_not_ready'));
        const statements = byAi ? await readWithAi!(mailText(message.body), message) : parseCsobCardMail(message.body);
        for (const statement of statements) out.push({ ...next(name, null), statement, encoding: null, error: null });
        // Nothing in the text is fine next to an attached statement, otherwise it has to be seen.
        if (statements.length === 0 && out.length === 0) out.push(failed(next(name, null), 'noPayments'));
      } catch (e) {
        const error: EmailFile['error'] =
          e instanceof StatementError ? { code: e.code, detail: e.message } : byAi ? { code: 'ai', detail: e instanceof Error ? e.message : undefined } : { code: 'read' };
        out.push({ ...failed(next(name, null), 'read'), error });
      }
    }
  }
  return out;
}

/** A file of the sync with its target account and planned rows. */
export interface PlannedFile {
  key: string;
  messageKey: string;
  accountId: string | null;
  rows: readonly ImportRow[] | null;
  failed: boolean;
}

export const rowId = (fileKey: string, rowKey: string) => `${fileKey}#${rowKey}`;

/**
 * Rows that repeat a row of an earlier file in [files] (in order): id of the later row → id of the first one. Rows
 * found in Firefly III before the sync do not count (the plan already marks them). The same account, amount and bank
 * id, or without an id the same day, amount and description; a transfer between two own accounts also matches the
 * other account's side (opposite sign, same amount, within the duplicate tolerance of days). Equal rows of ONE file
 * are different payments: the second one repeats only the second one of another file.
 *
 * A card payment from an e-mail repeats the same authorisation in another e-mail, or a statement row of that amount
 * within the tolerance (each row stands for one payment), wherever the statement is in [files]. For the card rows in [takenOver] it is the
 * other way round: the statement row (unless already imported) repeats them, so only the card payment is imported.
 */
export function batchDuplicates(files: readonly PlannedFile[], takenOver: ReadonlySet<string> = new Set()): Map<string, string> {
  const out = new Map<string, string>();
  const first = new Map<string, string>();
  const counts = new Map<string, number>();
  /** The row of an earlier file that [id] repeats, or undefined when it is new. */
  const occurrence = (id: string, fileKey: string, signature: unknown[]): string | undefined => {
    const key = JSON.stringify(signature);
    const inFile = JSON.stringify([fileKey, key]);
    const number = (counts.get(inFile) ?? 0) + 1;
    counts.set(inFile, number);
    const numbered = `${number}|${key}`;
    const known = first.get(numbered);
    if (known === undefined) first.set(numbered, id);
    return known;
  };
  const transfers: { id: string; account: string; from: string; to: string; amount: string; date: string }[] = [];
  for (const file of files) {
    if (!file.accountId || !file.rows) continue;
    for (const r of file.rows) {
      if (r.row.cardStamp) continue;
      // Rows imported in this sync still count: their repeats in later files must stay repeats.
      if (r.duplicate && r.duplicate.reason !== 'imported') continue;
      const id = rowId(file.key, r.key);
      const bankId = r.row.externalId?.trim();
      const amountText = r.row.amount.toFixed();
      const repeated = occurrence(id, file.key, bankId ? ['id', file.accountId, bankId, amountText] : ['row', file.accountId, r.row.date, amountText, r.row.description]);
      if (repeated !== undefined) {
        out.set(id, repeated);
        continue;
      }
      if (r.type === 'TRANSFER' && r.transferAccount) {
        const out_ = r.row.amount.lt(0);
        const from = out_ ? file.accountId : r.transferAccount.id;
        const to = out_ ? r.transferAccount.id : file.accountId;
        const amount = r.row.amount.abs().toString();
        // The other side is in the other account's statement; two equal rows of one account are two transfers.
        const match = transfers.find((t) => t.account !== file.accountId && t.from === from && t.to === to && t.amount === amount && Math.abs(daysBetween(t.date, r.row.date)) <= DAY_TOLERANCE);
        if (match) {
          out.set(id, match.id);
          transfers.splice(transfers.indexOf(match), 1);
          continue;
        }
        transfers.push({ id, account: file.accountId, from, to, amount, date: r.row.date });
      }
    }
  }
  const taken = new Set<string>();
  for (const file of files) {
    if (!file.accountId || !file.rows) continue;
    for (const r of file.rows) {
      if (!r.row.cardStamp || (r.duplicate && r.duplicate.reason !== 'imported')) continue;
      const id = rowId(file.key, r.key);
      const repeated = occurrence(id, file.key, ['card', file.accountId, r.row.cardStamp, r.row.amount.toFixed(), r.row.description]);
      if (repeated !== undefined) {
        out.set(id, repeated);
        continue;
      }
      let best: { id: string; days: number; imported: boolean } | null = null;
      for (const other of files) {
        if (other.accountId !== file.accountId) continue;
        for (const s of other.rows ?? []) {
          const otherId = rowId(other.key, s.key);
          if (s.row.cardStamp || taken.has(otherId) || out.has(otherId) || !s.row.amount.eq(r.row.amount)) continue;
          if (s.duplicate && s.duplicate.reason !== 'imported') continue;
          const days = Math.min(...[s.row.date, s.row.valueDate].filter((d) => d !== null).map((d) => Math.abs(daysBetween(d, r.row.date))));
          if (days <= DAY_TOLERANCE && (!best || days < best.days)) best = { id: otherId, days, imported: s.duplicate !== null };
        }
      }
      if (best) {
        taken.add(best.id);
        // A card payment imported in this sync keeps its statement row a repeat.
        if (!best.imported && (takenOver.has(id) || r.duplicate)) out.set(best.id, id);
        else out.set(id, best.id);
      }
    }
  }
  return out;
}

/** Whether a row is in Firefly III: found there, imported now, or the repeat of a row that is. */
function covered(id: string, rows: Map<string, ImportRow>, repeats: ReadonlyMap<string, string>, depth = 0): boolean {
  const r = rows.get(id);
  if (!r) return false;
  if (r.duplicate) return true;
  const origin = repeats.get(id);
  return origin !== undefined && depth < 10 && covered(origin, rows, repeats, depth + 1);
}

/**
 * The messages that may be marked as processed: every file read, planned for an account, and every row covered.
 * [files] carry the rows as they are after the import (a written row has duplicate.reason "imported").
 */
export function ackableMessages(messageKeys: readonly string[], files: readonly PlannedFile[], repeats: ReadonlyMap<string, string>): string[] {
  const rows = new Map<string, ImportRow>();
  for (const f of files) for (const r of f.rows ?? []) rows.set(rowId(f.key, r.key), r);
  return messageKeys.filter((m) => {
    const mine = files.filter((f) => f.messageKey === m);
    if (mine.length === 0) return false;
    return mine.every((f) => !f.failed && f.accountId && f.rows && f.rows.every((r) => covered(rowId(f.key, r.key), rows, repeats)));
  });
}
