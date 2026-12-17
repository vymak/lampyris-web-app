/*
 * Card payments in the text of a ČSOB e-mail "Moje info - Platba kartou" (no AI: the e-mail has a fixed form). One
 * e-mail may carry several payments, each as
 *   "dne 15.12.2026 17:02:05 byla autorizována transakce platební kartou."
 *   Částka transakce | Částka blokace | Místo | Číslo karty | Účet ke kartě | Zbývající částka do celkového limitu
 * The labels are looked up in the plain text, so the layout of the HTML does not matter. Anything unexpected (another
 * kind of message, an unreadable amount) stops the reading with an error instead of a guess.
 *
 * These are authorisations: they have no bank id, and the booked amount may differ (foreign currency, tips, deposits).
 */
import { t } from '@/i18n/i18n';
import { isValidLocalDate, localDate, maxDate, minDate } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import { normalizeAccount } from '../accountNumbers';
import { StatementError, cardStampNote, type ParsedStatement, type StatementRow } from '../statement';

const NAMED: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—', uring: 'ů' };
const ACCENTS: Record<string, string> = { acute: '\u0301', caron: '\u030c', uml: '\u0308' };

function entity(whole: string, name: string): string {
  if (name[0] === '#') {
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  }
  const plain = NAMED[name] ?? NAMED[name.toLowerCase()];
  if (plain) return name === 'Uring' ? 'Ů' : plain;
  const accented = /^([a-z])(acute|caron|uml)$/i.exec(name);
  return accented ? (accented[1] + ACCENTS[accented[2].toLowerCase()]).normalize('NFC') : whole;
}

/*
 * The HTML of an e-mail is stripped in single passes with indexOf. As regular expressions ("<!--[\s\S]*?-->",
 * "<[^>]*>") the same steps searched for the end again from every "<" of a text that has none, and a crafted e-mail
 * of 1 MB froze the page for minutes. An opening without its end is left as it is, as before.
 */

function withoutComments(text: string): string {
  let out = '';
  let from = 0;
  for (;;) {
    const start = text.indexOf('<!--', from);
    const end = start < 0 ? -1 : text.indexOf('-->', start + 4);
    if (end < 0) break;
    out += `${text.slice(from, start)} `;
    from = end + 3;
  }
  return out + text.slice(from);
}

/** Without the elements whose content is not text of the message: style, script, head and title. */
function withoutHidden(text: string): string {
  const open = /<(style|script|head|title)\b/gi;
  const unclosed = new Set<string>();
  let out = '';
  let from = 0;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    const name = m[1].toLowerCase();
    if (unclosed.has(name)) continue;
    const close = new RegExp(`</${name}\\s*>`, 'gi');
    close.lastIndex = open.lastIndex;
    if (!close.exec(text)) {
      // No end behind this one, so none behind the later ones either: not searched for again.
      unclosed.add(name);
      continue;
    }
    out += `${text.slice(from, m.index)} `;
    from = close.lastIndex;
    open.lastIndex = from;
  }
  return out + text.slice(from);
}

const INLINE_TAG = /<\/?(?:b|strong|i|em|u|span|font|a)\b/iy;

/** Every tag ([only] null) or the tags that begin like [only], from "<" to the next ">", replaced by [by]. */
function withoutTags(text: string, only: RegExp | null, by: string): string {
  let out = '';
  let from = 0;
  let lt = text.indexOf('<');
  while (lt >= 0) {
    if (only) {
      only.lastIndex = lt;
      if (!only.test(text)) {
        lt = text.indexOf('<', lt + 1);
        continue;
      }
    }
    const gt = text.indexOf('>', lt + 1);
    if (gt < 0) break;
    out += text.slice(from, lt) + by;
    from = gt + 1;
    lt = text.indexOf('<', from);
  }
  return out + text.slice(from);
}

/** The visible text of an e-mail on one line. */
export function mailText(body: { html: boolean; text: string }): string {
  let text = body.text;
  if (body.html) {
    // Inline tags may sit inside a word or a number; every other tag separates.
    text = withoutTags(withoutTags(withoutHidden(withoutComments(text)), INLINE_TAG, ''), null, ' ').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, entity);
  }
  return text.normalize('NFC').replace(/[\u200b\u200c\u200d\ufeff\u00ad]/g, '').replace(/\s+/g, ' ').trim();
}

const START = /\bdne (\d{1,2})\. ?(\d{1,2})\. ?(\d{4}) (\d{1,2}):(\d{2}):(\d{2}) /gi;
const AUTHORISED = /^byla autorizována transakce platební kartou\b/i;
const LABELS = { amount: 'Částka transakce', blocked: 'Částka blokace', place: 'Místo', card: 'Číslo karty', account: 'Účet ke kartě', limit: 'Zbývající částka' };
/** Where the last value ends. */
const FOOTER = ['V internetovém bankovnictví', 'V případě dotazů'];

type Field = keyof typeof LABELS;

/** The values of a payment by label: each runs to the next label. */
function fieldsOf(block: string): Partial<Record<Field, string>> {
  const marks: { at: number; end: number; field: Field | null }[] = [];
  for (const [field, label] of Object.entries(LABELS) as [Field, string][]) {
    const at = block.indexOf(label);
    if (at >= 0) marks.push({ at, end: at + label.length, field });
  }
  for (const text of FOOTER) {
    const at = block.indexOf(text);
    if (at >= 0) marks.push({ at, end: at, field: null });
  }
  marks.sort((a, b) => a.at - b.at);
  const out: Partial<Record<Field, string>> = {};
  marks.forEach((m, i) => {
    if (m.field) out[m.field] = block.slice(m.end, marks[i + 1]?.at).replace(/^\s*:/, '').trim();
  });
  return out;
}

/** "1 294,00 CZK"; null when it is anything else (a sign included: these are payments). */
function money(raw: string | undefined): { amount: Big; currency: string } | null {
  const m = /^(\d{1,3}(?:[ .]\d{3})+|\d+)(?:,(\d{1,2}))? ([A-Z]{3})$/.exec(raw ?? '');
  if (!m) return null;
  const amount = new Big(`${m[1].replace(/[ .]/g, '')}.${m[2] ?? '0'}`);
  return amount.gt(0) ? { amount, currency: m[3] } : null;
}

/**
 * The card payments of an e-mail as statements, one per account; [] when the e-mail has none. Throws StatementError
 * ("malformed") when it has some but one of them cannot be read.
 */
export function parseCsobCardMail(body: { html: boolean; text: string }): ParsedStatement[] {
  const text = mailText(body);
  const starts = [...text.matchAll(START)];
  if (starts.length === 0) {
    // The labels without the known sentence: the bank changed the e-mail.
    if (text.includes(LABELS.amount)) throw new StatementError('malformed', t('web_imap_card_error_kind', 1));
    return [];
  }
  const statements = new Map<string, ParsedStatement>();
  starts.forEach((m, i) => {
    const nth = i + 1;
    const block = text.slice(m.index + m[0].length, starts[i + 1]?.index);
    if (!AUTHORISED.test(block)) throw new StatementError('malformed', t('web_imap_card_error_kind', nth));
    const date = localDate(Number(m[3]), Number(m[2]), Number(m[1]));
    if (!isValidLocalDate(date)) throw new StatementError('malformed', t('web_imap_card_error_value', nth));
    const f = fieldsOf(block);
    const paid = money(f.amount);
    const blocked = f.blocked === undefined ? paid : money(f.blocked);
    if (!paid || !blocked) throw new StatementError('malformed', t('web_imap_card_error_value', nth));
    const accountNumber = normalizeAccount(/^[\d-]+\/\d{4}/.exec(f.account ?? '')?.[0]);
    const two = (s: string) => s.padStart(2, '0');
    const stamp = `${two(m[1])}.${two(m[2])}.${m[3]} ${two(m[4])}:${m[5]}:${m[6]}`;
    const foreign = paid.currency !== blocked.currency;
    const key = `${accountNumber ?? ''}|${blocked.currency}`;
    let statement = statements.get(key);
    if (!statement) {
      statement = {
        format: 'CSOB_CARD_MAIL', accountNumber, iban: null, currency: blocked.currency, start: date, end: date, closingBalance: null, rows: [], skippedStatements: 0, skippedPending: 0,
      };
      statements.set(key, statement);
    }
    statement.start = minDate(statement.start ?? date, date);
    statement.end = maxDate(statement.end ?? date, date);
    const card = /^\*?\d{4}$/.test(f.card ?? '') ? ` ${f.card}` : '';
    const row: StatementRow = {
      index: statement.rows.length,
      date,
      valueDate: null,
      amount: blocked.amount.times(-1),
      currency: blocked.currency,
      counterpartyAccount: null,
      counterpartyName: f.place || null,
      description: f.place || 'Platba kartou',
      operation: 'Platba kartou',
      bankCategory: null,
      externalId: null,
      foreignAmount: foreign ? paid.amount : null,
      foreignCurrency: foreign ? paid.currency : null,
      notes: `Platba kartou${card} | ${cardStampNote(stamp)}`,
      cardStamp: stamp,
    };
    statement.rows.push(row);
  });
  return [...statements.values()];
}
