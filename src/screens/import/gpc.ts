/*
 * GPC statements (the Czech ABO fixed-width format; ČSOB internet banking offers it as "GPC", usually Windows-1250).
 * Lines of 128 characters (shorter lines are padded: some exports trim trailing spaces). Positions are 1-based:
 *
 * 074 header: 4-19 own account (prefix 6 + number 10 digits; no bank code in the file), 20-39 account name,
 *   40-45 date of the old balance (DDMMYY), 46-59 old balance in hundredths + 60 sign, 61-74 new balance + 75 sign,
 *   76-89 debit turnover + 90 sign ("0" = plus), 91-104 credit turnover + 105 sign, 106-108 statement number, 109-114 statement
 *   date.
 * 075 item: 4-19 own account, 20-35 counter-account, 36-48 document number, 49-60 amount in hundredths,
 *   61 accounting code (1 debit, 2 credit, 4 reversal of a debit, 5 reversal of a credit), 62-71 variable symbol,
 *   72-81 "00" + counter-bank code (4) + constant symbol (4), 82-91 specific symbol, 92-97 value date,
 *   98-117 counterparty name (ČSOB puts the cut payment type there when it has no name, e.g. "Trvalý příkaz
 *   elektr"), 118 "0", 119-122 currency (ISO numeric, e.g. 0203), 123-128 booking date.
 * 076 (extended ABO, after each 075 in ČSOB files): 4-29 the bank's transaction id (digits, or letters and digits),
 *   30-35 a date (DDMMYY), 36-70 a short operation text ("ODCHOZÍ IP", "Příkaz k úhradě z …"), 71-105 the payment
 *   type ("Odchozí úhrada okamžitá", "Trvalý příkaz elektronicky").
 * 078 / 079: messages of the preceding item (4-38 and 39-73, 35 characters each).
 *
 * Row texts: description = the merchant of a card payment message ("Misto: … Castka: …"), else the counterparty name, else the message (078/079), else the payment type (076); the
 * external id = the 076 transaction id, else "account:document number" (unique within the file).
 *
 * Nothing is guessed: an unknown record, a non-numeric amount or date, an unknown accounting code, an item of
 * another account, or items that do not add up to the header's balances and turnovers stop the import with the line
 * and the reason, so a file that differs from this description is never imported half-understood. Checked against a
 * real ČSOB GPC export (extended variant with 076 and 078 records) in 2026-12.
 */
import { t } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import { normalizeAccount } from './accountNumbers';
import { csobCardMessage } from './csvStatements';
import { fold, StatementError, type ParsedStatement, type StatementRow } from './statement';

export const GPC_LINE_LENGTH = 128;

/** ISO 4217 numeric codes of the currencies a Czech account is likely to have. */
const CURRENCIES: Record<string, string> = {
  '203': 'CZK', '978': 'EUR', '840': 'USD', '826': 'GBP', '985': 'PLN', '348': 'HUF', '756': 'CHF', '946': 'RON', '975': 'BGN',
  '752': 'SEK', '578': 'NOK', '208': 'DKK', '124': 'CAD', '036': 'AUD', '392': 'JPY',
};

/** Whether [text] looks like a GPC file (the first record is a 074 header). */
export function isGpc(text: string): boolean {
  const first = text.split(/\r?\n/).find((l) => l.trim() !== '');
  return !!first && /^074\d{16}/.test(first);
}

interface Header {
  line: number;
  account: string;
  accountKey: string | null;
  oldBalance: Big;
  newBalance: Big;
  debitTurnover: Big;
  creditTurnover: Big;
  number: string;
  date: string;
  items: Item[];
}

/** An item (075) with what the following 076/078/079 records add. */
interface Item {
  line: number;
  date: string;
  valueDate: string | null;
  amount: Big;
  currency: string;
  counterpartyAccount: string | null;
  name: string | null;
  document: string;
  reversal: boolean;
  symbols: string[];
  bankId: string | null;
  operationShort: string | null;
  paymentType: string | null;
  messages: string[];
}

class Fields {
  constructor(
    readonly text: string,
    readonly line: number,
  ) {}

  /** Characters [from]..[to] (1-based, inclusive). */
  at(from: number, to: number): string {
    return this.text.slice(from - 1, to);
  }

  fail(field: string, value: string): never {
    throw StatementError.at(this.line, t('web_import_gpc_field', field, value.trim()));
  }

  digits(from: number, to: number, field: string): string {
    const v = this.at(from, to);
    if (!/^\d+$/.test(v)) this.fail(field, v);
    return v;
  }

  /** Hundredths as a Big with two decimals. */
  amount(from: number, to: number, field: string): Big {
    return new Big(this.digits(from, to, field)).div(100);
  }

  signed(from: number, to: number, signAt: number, field: string): Big {
    const amount = this.amount(from, to, field);
    const sign = this.at(signAt, signAt);
    // "+" or "-"; turnovers in ČSOB files carry "0" for a positive sign (as some ABO descriptions say).
    if (sign !== '+' && sign !== '-' && sign !== '0') this.fail(field, sign);
    return sign === '-' ? amount.neg() : amount;
  }

  /** DDMMYY as YYYY-MM-DD; [optional] accepts a blank or zero date as null. */
  date(from: number, to: number, field: string, optional = false): string | null {
    const v = this.at(from, to);
    if (optional && /^(\s*|0+)$/.test(v)) return null;
    const m = /^(\d{2})(\d{2})(\d{2})$/.exec(v);
    if (!m) this.fail(field, v);
    const [day, month, yy] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const year = yy < 70 ? 2000 + yy : 1900 + yy;
    const iso = `${year}-${m[2]}-${m[1]}`;
    const check = new Date(Date.UTC(year, month - 1, day));
    if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) this.fail(field, v);
    return iso;
  }

  textOf(from: number, to: number): string | null {
    const v = this.at(from, to).trim();
    return v === '' ? null : v;
  }
}

/** "prefix(6)+number(10)" as "prefix-number[/bank]" in the canonical form; null for all zeros. */
function accountOf(sixteen: string, bank: string | null): string | null {
  if (/^0+$/.test(sixteen)) return null;
  return normalizeAccount(`${sixteen.slice(0, 6)}-${sixteen.slice(6)}${bank && !/^0+$/.test(bank) ? `/${bank}` : ''}`);
}

const symbol = (value: string | null) => (value && !/^0+$/.test(value) ? value.replace(/^0+/, '') : null);

/** Whether [name] (075, 20 characters) is just the cut payment type of the 076 record, not a counterparty. */
function isTypeText(name: string, paymentType: string | null): boolean {
  return !!paymentType && fold(paymentType).startsWith(fold(name));
}

/** The first word of a text, folded (to drop "ODCHOZÍ IP" next to "Odchozí úhrada okamžitá"). */
const firstWord = (s: string) => fold(s).split(/\s+/)[0] ?? '';

export function parseGpc(text: string): ParsedStatement {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const headers: Header[] = [];
  let current: Header | null = null;
  let lastItem: Item | null = null;

  lines.forEach((raw, i) => {
    const line = i + 1;
    const trimmed = raw.replace(/[\s\u001a]+$/, '');
    if (trimmed === '') return;
    if (trimmed.length > GPC_LINE_LENGTH) throw StatementError.at(line, t('web_import_gpc_length', trimmed.length, GPC_LINE_LENGTH));
    const f = new Fields(trimmed.padEnd(GPC_LINE_LENGTH, ' '), line);
    const type = f.at(1, 3);
    switch (type) {
      case '074': {
        const account = f.digits(4, 19, t('web_import_gpc_f_account'));
        current = {
          line,
          account,
          accountKey: accountOf(account, null),
          oldBalance: f.signed(46, 59, 60, t('web_import_gpc_f_old_balance')),
          newBalance: f.signed(61, 74, 75, t('web_import_gpc_f_new_balance')),
          debitTurnover: f.signed(76, 89, 90, t('web_import_gpc_f_turnover')),
          creditTurnover: f.signed(91, 104, 105, t('web_import_gpc_f_turnover')),
          number: f.at(106, 108).trim().replace(/^0+(?=\d)/, ''),
          date: f.date(109, 114, t('web_import_gpc_f_statement_date'))!,
          items: [],
        };
        headers.push(current);
        lastItem = null;
        return;
      }
      case '075': {
        const header: Header | null = current;
        if (!header) throw StatementError.at(line, t('web_import_gpc_no_header'));
        const own = f.digits(4, 19, t('web_import_gpc_f_account'));
        if (own !== header.account) throw StatementError.at(line, t('web_import_gpc_account', own, header.account));
        const counter = f.digits(20, 35, t('web_import_gpc_f_counter_account'));
        const document = f.digits(36, 48, t('web_import_gpc_f_document')).replace(/^0+/, '');
        const amount = f.amount(49, 60, t('web_import_gpc_f_amount'));
        const code = f.at(61, 61);
        if (!['1', '2', '4', '5'].includes(code)) throw StatementError.at(line, t('web_import_gpc_code', code.trim()));
        const vs = symbol(f.digits(62, 71, 'VS'));
        const ksField = f.digits(72, 81, 'KS');
        const ks = symbol(ksField.slice(6, 10));
        const ss = symbol(f.digits(82, 91, 'SS'));
        const valueDate = f.date(92, 97, t('web_import_gpc_f_value_date'), true);
        const currencyCode = f.at(119, 122).trim();
        if (currencyCode !== '' && !/^\d{1,4}$/.test(currencyCode)) f.fail(t('web_import_gpc_f_currency'), currencyCode);
        const currency = currencyCode === '' ? 'CZK' : CURRENCIES[currencyCode.padStart(4, '0').slice(1)];
        if (!currency) f.fail(t('web_import_gpc_f_currency'), currencyCode);
        // 1 debit (out), 2 credit (in), 4 reversal of a debit (money back), 5 reversal of a credit (money out again).
        const out = code === '1' || code === '5';
        const item: Item = {
          line,
          date: f.date(123, 128, t('web_import_gpc_f_booking_date'), true) ?? valueDate ?? header.date,
          valueDate,
          amount: out ? amount.neg() : amount,
          currency,
          counterpartyAccount: accountOf(counter, ksField.slice(2, 6)),
          name: f.textOf(98, 117),
          document,
          reversal: code === '4' || code === '5',
          symbols: [vs && `VS:${vs}`, ks && `KS:${ks}`, ss && `SS:${ss}`].filter((x): x is string => !!x),
          bankId: null,
          operationShort: null,
          paymentType: null,
          messages: [],
        };
        header.items.push(item);
        lastItem = item;
        return;
      }
      case '076': {
        const item: Item | null = lastItem;
        if (!item) throw StatementError.at(line, t('web_import_gpc_orphan'));
        const id = f.textOf(4, 29);
        item.bankId = id && !/^0+$/.test(id) ? id : null;
        f.date(30, 35, t('web_import_gpc_f_date'), true);
        item.operationShort = f.textOf(36, 70);
        item.paymentType = f.textOf(71, 105);
        return;
      }
      case '078':
      case '079': {
        const item: Item | null = lastItem;
        if (!item) throw StatementError.at(line, t('web_import_gpc_orphan'));
        item.messages.push(...[f.textOf(4, 38), f.textOf(39, 73)].filter((x): x is string => x !== null));
        return;
      }
      default:
        throw StatementError.at(line, t('web_import_gpc_record', type));
    }
  });

  if (headers.length === 0) throw new StatementError('unknownFormat');
  const other = headers.find((h) => h.account !== headers[0].account);
  if (other) throw StatementError.at(other.line, t('web_import_gpc_account', other.account, headers[0].account));
  for (const h of headers) {
    // Every statement must add up: old balance + items = new balance (catches a misread sign or column) ...
    const items = h.items.reduce((sum, r) => sum.plus(r.amount), new Big(0));
    if (!h.oldBalance.plus(items).eq(h.newBalance)) {
      throw StatementError.at(h.line, t('web_import_gpc_balance', h.number || '?', h.oldBalance.toFixed(2), items.toFixed(2), h.newBalance.toFixed(2)));
    }
    // ... and, without reversals (how banks count them in the turnovers is not known), the turnovers too.
    if (!h.items.some((i) => i.reversal)) {
      const debits = h.items.filter((i) => i.amount.lt(0)).reduce((sum, i) => sum.plus(i.amount.abs()), new Big(0));
      const credits = h.items.filter((i) => i.amount.gt(0)).reduce((sum, i) => sum.plus(i.amount), new Big(0));
      if (!debits.eq(h.debitTurnover.abs()) || !credits.eq(h.creditTurnover.abs())) {
        throw StatementError.at(
          h.line,
          t('web_import_gpc_turnover', h.number || '?', debits.toFixed(2), h.debitTurnover.abs().toFixed(2), credits.toFixed(2), h.creditTurnover.abs().toFixed(2)),
        );
      }
    }
  }

  const seen = new Map<string, number>();
  const unique = (base: string) => {
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}#${n}`;
  };
  const accountKey = headers[0].accountKey ?? headers[0].account;
  const rows: StatementRow[] = headers.flatMap((h) => h.items).map((item, index) => {
    const counterpartyName = item.name && !isTypeText(item.name, item.paymentType) ? item.name : null;
    const message = item.messages.length > 0 ? item.messages.join(' ') : null;
    const reversal = item.reversal ? t('web_import_gpc_reversal') : null;
    const operation = item.paymentType ?? item.operationShort ?? reversal;
    const card = csobCardMessage(message, item.currency);
    const description = card?.merchant ?? counterpartyName ?? message ?? operation ?? item.name ?? t('web_import_default_description');
    const short = item.operationShort && (!item.paymentType || firstWord(item.operationShort) !== firstWord(item.paymentType)) ? item.operationShort : null;
    const notes = [reversal, item.paymentType, short, ...item.symbols, message !== description ? message : null].filter((x): x is string => !!x);
    const base = item.bankId ?? (item.document ? `${accountKey}:${item.document}` : null);
    return {
      index,
      date: item.date,
      valueDate: card?.valueDate ?? item.valueDate ?? item.date,
      amount: item.amount,
      currency: item.currency,
      counterpartyAccount: item.counterpartyAccount,
      counterpartyName,
      description,
      operation,
      bankCategory: null,
      externalId: base ? unique(base) : null,
      foreignAmount: card?.foreign?.amount ?? null,
      foreignCurrency: card?.foreign?.currency ?? null,
      notes: notes.length > 0 ? [...new Set(notes)].join(' | ') : null,
    };
  });
  if (rows.length === 0) throw new StatementError('noRows');
  const dates = rows.map((r) => r.date).sort();
  const last = [...headers].sort((a, b) => (a.date < b.date ? -1 : 1)).at(-1)!;
  return {
    format: 'GPC',
    accountNumber: headers[0].accountKey,
    iban: null,
    currency: rows[0].currency,
    start: dates[0],
    end: dates[dates.length - 1] > last.date ? dates[dates.length - 1] : last.date,
    closingBalance: last.newBalance,
    rows,
    skippedStatements: 0,
    skippedPending: 0,
  };
}
