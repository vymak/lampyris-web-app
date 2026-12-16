/*
 * CSV exports of Czech banks, ported from the firefly-iii agent's parser (nastroje/parsovat-vypis.mjs):
 * - KB+ (Komerční banka): "key;value" lines with the account ("Cislo uctu", "IBAN", "Mena", "Vypis od/do"), then the
 *   header "Datum zauctovani;Datum provedeni;…" and one row per payment;
 * - ČSOB: the header "číslo účtu;datum zaúčtování;částka;…" and one row per payment, the own account in every row.
 * Separator ";", fields may be quoted ("" escapes a quote, quoted fields may span lines). Headers are compared without
 * case and diacritics, so exports with and without accents both work. A data row whose date or amount cannot be read
 * stops the import with its line number (a file that differs from the expected layout is never imported in part).
 */
import { t } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import { normalizeAccount } from './accountNumbers';
import { fold, statementDate, StatementError, type ParsedStatement, type StatementRow } from './statement';

/** A CSV record with the (1-based) line it starts on. */
export interface CsvLine {
  line: number;
  cells: string[];
}

/** Splits CSV text into rows of fields. */
export function parseCsv(text: string, separator = ';'): string[][] {
  return parseCsvLines(text, separator).map((r) => r.cells);
}

/** Like parseCsv, with the line number of every record; blank records are dropped. */
export function parseCsvLines(text: string, separator = ';'): CsvLine[] {
  const rows: CsvLine[] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else {
        if (c === '\n') line++;
        field += c;
      }
    } else if (c === '"') quoted = true;
    else if (c === separator) {
      row.push(field.trim());
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim());
      rows.push({ line: start, cells: row });
      row = [];
      field = '';
      line++;
      start = line;
    } else field += c;
  }
  if (field !== '' || row.length > 0) {
    row.push(field.trim());
    rows.push({ line: start, cells: row });
  }
  return rows.filter((r) => r.cells.some((f) => f !== ''));
}

/** A signed amount "-1 234,50" / "1234.5" / "+12" as Big; null when malformed. */
export function csvAmount(raw: string | null | undefined): Big | null {
  const s = (raw ?? '').replace(/[\s ]/g, '').replace(/^\+/, '').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return new Big(s);
}

const KB_HEADER = ['datum zauctovani', 'datum provedeni'];
const CSOB_HEADER = ['cislo uctu', 'datum zauctovani', 'castka'];

const startsWith = (row: string[], header: string[]) => header.every((h, i) => fold(row[i] ?? '') === h);

export type CsvKind = 'KB_CSV' | 'CSOB_CSV';

/** Which bank's CSV [rows] are, or null. */
export function detectCsv(rows: string[][]): CsvKind | null {
  if (rows.some((r) => startsWith(r, KB_HEADER))) return 'KB_CSV';
  if (rows.some((r) => startsWith(r, CSOB_HEADER))) return 'CSOB_CSV';
  return null;
}

type Rec = (name: string) => string;

function recordOf(header: string[], row: string[]): Rec {
  const index = new Map(header.map((h, i) => [fold(h), i]));
  return (name) => {
    const i = index.get(name);
    return i === undefined ? '' : (row[i] ?? '').trim();
  };
}

/** Fails at the header line when a column the parser needs is missing. */
function requireColumns(header: CsvLine, names: string[]): void {
  const present = new Set(header.cells.map(fold));
  const missing = names.find((n) => !present.has(n));
  if (missing) throw StatementError.at(header.line, t('web_import_csv_column', missing));
}

/** The booking date and signed amount of a data row; a value that cannot be read stops the import at that line. */
function dateAndAmount(header: CsvLine, row: CsvLine, rec: Rec): { date: string; amount: Big } {
  const original = (name: string) => header.cells.find((h) => fold(h) === name) ?? name;
  const date = statementDate(rec('datum zauctovani'));
  if (!date) throw StatementError.at(row.line, t('web_import_csv_field', original('datum zauctovani'), rec('datum zauctovani')));
  const amount = csvAmount(rec('castka'));
  if (!amount) throw StatementError.at(row.line, t('web_import_csv_field', original('castka'), rec('castka')));
  return { date, amount };
}

const orNull = (s: string | null | undefined) => (s && s.trim() ? s.trim() : null);

function noteOf(parts: (string | null | undefined)[]): string | null {
  const kept = parts.map(orNull).filter((p): p is string => p !== null);
  return kept.length > 0 ? kept.join(' | ') : null;
}

function datesOf(rows: StatementRow[]): [string | null, string | null] {
  const dates = rows.map((r) => r.date).sort();
  return [dates[0] ?? null, dates[dates.length - 1] ?? null];
}

export function parseKbCsv(rows: CsvLine[]): ParsedStatement {
  const headerIndex = rows.findIndex((r) => startsWith(r.cells, KB_HEADER));
  if (headerIndex < 0) throw new StatementError('unknownFormat');
  const meta = new Map<string, string>();
  for (const { cells: r } of rows.slice(0, headerIndex)) if (r[0] && r[1] !== undefined) meta.set(fold(r[0]), r[1].trim());
  const header = rows[headerIndex];
  requireColumns(header, ['datum zauctovani', 'castka']);
  const accountCurrency = (meta.get('mena') || meta.get('mena uctu / hlavni mena uctu') || 'CZK').toUpperCase();
  const out: StatementRow[] = [];
  for (const raw of rows.slice(headerIndex + 1)) {
    const rec = recordOf(header.cells, raw.cells);
    const { date, amount } = dateAndAmount(header, raw, rec);
    const currency = (rec('mena') || accountCurrency).toUpperCase();
    const counterpartyName = orNull(rec('nazev protiuctu'));
    const operation = orNull(rec('typ transakce'));
    const message = orNull(rec('zprava pro prijemce'));
    const description = orNull(rec('popis pro me')) ?? message ?? counterpartyName ?? operation ?? t('web_import_default_description');
    const originalAmount = csvAmount(rec('originalni castka'));
    const originalCurrency = rec('originalni mena').toUpperCase();
    const foreign = originalAmount && originalCurrency && originalCurrency !== currency;
    out.push({
      index: out.length,
      date,
      valueDate: statementDate(rec('datum provedeni')) ?? date,
      amount,
      currency,
      counterpartyAccount: normalizeAccount(rec('protistrana')),
      counterpartyName,
      description,
      operation,
      bankCategory: null,
      externalId: orNull(rec('identifikace transakce')),
      foreignAmount: foreign ? originalAmount.abs() : null,
      foreignCurrency: foreign ? originalCurrency : null,
      notes: noteOf([
        operation,
        rec('vs') && `VS:${rec('vs')}`,
        rec('ks') && `KS:${rec('ks')}`,
        rec('ss') && `SS:${rec('ss')}`,
        message !== description ? message : null,
      ]),
    });
  }
  if (out.length === 0) throw new StatementError('noRows');
  const [first, last] = datesOf(out);
  const iban = orNull(meta.get('iban'));
  return {
    format: 'KB_CSV',
    // A KB+ export writes the number without the bank code.
    accountNumber: normalizeAccount(meta.get('cislo uctu'), '0100'),
    iban: iban ? iban.replace(/\s/g, '').toUpperCase() : null,
    currency: accountCurrency,
    start: statementDate(meta.get('vypis od')) ?? first,
    end: statementDate(meta.get('vypis do')) ?? last,
    closingBalance: null,
    rows: out,
    skippedStatements: 0,
    skippedPending: 0,
  };
}

export interface CsobCardDetails {
  /** The day of the purchase (the booking may come several days later). */
  valueDate: string | null;
  merchant: string | null;
  /** The amount at the merchant, in its currency. */
  amount: Big | null;
  currency: string | null;
}

/**
 * A ČSOB card payment from its message: "Místo: Rohlik.cz, Částka: 459,90 CZK 08.12.2026" in the CSV, "Misto:
 * CLOUDFLARE CLOUDFLARE.CO Castka: 8.2 USD 10.12.2026" in GPC and XML. GPC cuts the message into pieces of 35
 * characters, so a space may stand inside the currency or the date.
 */
export function csobCardDetails(message: string | null): CsobCardDetails {
  const paid = /[ČC][aá]stka:\s*([\d.,\s]+?)\s*([A-Z]\s?[A-Z]\s?[A-Z])\s*((?:\d\s?){1,2}\.\s?(?:\d\s?){1,2}\.\s?(?:\d\s?){3}\d)/i.exec(message ?? '');
  const place = /M[ií]sto:\s*([^,;\n]+?)\s*(?:[,;\n]|[ČC][aá]stka:|$)/i.exec(message ?? '');
  return {
    valueDate: paid ? statementDate(paid[3].replace(/\s/g, '')) : null,
    merchant: place ? place[1].trim() : null,
    amount: paid ? csvAmount(paid[1]) : null,
    currency: paid ? paid[2].replace(/\s/g, '').toUpperCase() : null,
  };
}

/** The details when [message] is a whole card payment text (place and day), otherwise null: for GPC and XML. */
export function csobCardMessage(message: string | null, currency: string): { valueDate: string; merchant: string; foreign: { amount: Big; currency: string } | null } | null {
  const d = csobCardDetails(message);
  if (!d.valueDate || !d.merchant) return null;
  return { valueDate: d.valueDate, merchant: d.merchant, foreign: d.amount && d.currency && d.currency !== currency.toUpperCase() ? { amount: d.amount.abs(), currency: d.currency } : null };
}

/** "12,50 EUR" (ČSOB "původní transakce") as a foreign amount when the currency differs from [currency]. */
function csobForeign(raw: string, currency: string): { amount: Big; currency: string } | null {
  const m = /^(-?[\d\s .,]+)\s+([A-Z]{3})$/i.exec(raw.trim());
  if (!m || m[2].toUpperCase() === currency.toUpperCase()) return null;
  const amount = csvAmount(m[1]);
  return amount ? { amount: amount.abs(), currency: m[2].toUpperCase() } : null;
}

export function parseCsobCsv(rows: CsvLine[]): ParsedStatement {
  const headerIndex = rows.findIndex((r) => startsWith(r.cells, CSOB_HEADER));
  if (headerIndex < 0) throw new StatementError('unknownFormat');
  const header = rows[headerIndex];
  requireColumns(header, ['cislo uctu', 'datum zauctovani', 'castka']);
  const out: StatementRow[] = [];
  let accountNumber: string | null = null;
  let mainCurrency = 'CZK';
  for (const raw of rows.slice(headerIndex + 1)) {
    const rec = recordOf(header.cells, raw.cells);
    const own = normalizeAccount(rec('cislo uctu'));
    // One file, one account: a row of another account means the file is not what it seems.
    if (accountNumber && own && own !== accountNumber) throw StatementError.at(raw.line, t('web_import_csv_other_account', own, accountNumber));
    accountNumber ??= own;
    const { date, amount } = dateAndAmount(header, raw, rec);
    const currency = (rec('mena') || mainCurrency).toUpperCase();
    mainCurrency = currency;
    const counterpartyName = orNull(rec('jmeno protistrany'));
    const operation = orNull(rec('oznaceni operace'));
    const standingOrder = orNull(rec('nazev trvaleho prikazu'));
    const ownNote = orNull(rec('vlastni poznamka'));
    const message = orNull(rec('zprava'));
    const card = /kartou/i.test(operation ?? '') ? csobCardDetails(message) : csobCardDetails(null);
    const description =
      card.merchant ??
      standingOrder ??
      (counterpartyName && ownNote ? `${counterpartyName} – ${ownNote}` : null) ??
      counterpartyName ??
      ownNote ??
      message ??
      operation ??
      t('web_import_default_description');
    const foreign = csobForeign(rec('puvodni transakce'), currency);
    out.push({
      index: out.length,
      date,
      valueDate: card.valueDate ?? date,
      amount,
      currency,
      counterpartyAccount: normalizeAccount(rec('cislo protiuctu'), rec('kod banky protiuctu')),
      counterpartyName,
      description,
      operation,
      bankCategory: orNull(rec('kategorie')),
      externalId: orNull(rec('id transakce')),
      foreignAmount: foreign?.amount ?? null,
      foreignCurrency: foreign?.currency ?? null,
      notes: noteOf([
        operation,
        rec('variabilni symbol') && `VS:${rec('variabilni symbol')}`,
        rec('konstantni symbol') && `KS:${rec('konstantni symbol')}`,
        rec('specificky symbol') && `SS:${rec('specificky symbol')}`,
        message !== description ? message : null,
      ]),
    });
  }
  if (out.length === 0) throw new StatementError('noRows');
  const [start, end] = datesOf(out);
  return {
    format: 'CSOB_CSV',
    accountNumber,
    iban: null,
    currency: mainCurrency,
    start,
    end,
    closingBalance: null,
    rows: out,
    skippedStatements: 0,
    skippedPending: 0,
  };
}
