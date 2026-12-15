/*
 * The transactions CSV of Firefly III v6.7.15 (Android: ExportCsv.kt; docs/PHASE4_NOTES.md B.5): UTF-8 without BOM,
 * `,` delimiter, `"` enclosure, LF line endings, minimal quoting like PHP fputcsv, and formula escaping since v6.7.0 (a
 * TEXT cell starting with `=` `-` `+` `@` TAB CR or `'` gets a leading `'`, so a withdrawal's amount is `'-1360.00`).
 * Notes may contain line breaks inside a quoted field.
 */
import { FireflyError } from '@/domain/errors';
import type { LocalDate } from '@/lib/dates';
import { parseLocalDate } from './apiDates';

/** Name of the journal date column (ATOM in the server's zone; its first 10 characters are the day). */
export const DATE_COLUMN = 'date';

const FORMULA_STARTS = new Set(['=', '-', '+', '@', '\t', '\r', "'"]);
const BOM = '﻿';
/** About 1 M characters: far above any real row (notes included), far below what would exhaust memory. */
export const MAX_RECORD_CHARS = 1 << 20;

/** Reverses the formula escaping: drops a leading `'` when the next character is one that is escaped. */
export function unescapeFormula(value: string): string {
  return value.length >= 2 && value[0] === "'" && FORMULA_STARTS.has(value[1]) ? value.slice(1) : value;
}

/** A CSV record: its exact text (with the line end) and its unquoted fields. */
export interface CsvRecord {
  raw: string;
  fields: string[];
}

/**
 * Reads RFC 4180 records (quoted fields with doubled quotes and line breaks inside, LF or CRLF line ends) from
 * [text]. A blank line is a record with one empty field. One record may be at most [maxRecordChars] long: a quote that
 * is never closed would otherwise read the rest of the input as a single record.
 */
export function* csvRecords(text: string, maxRecordChars = MAX_RECORD_CHARS): Generator<CsvRecord> {
  let i = 0;
  while (i < text.length) {
    const start = i;
    const fields: string[] = [];
    let field = '';
    let inQuotes = false;
    let fieldStarted = false;
    let done = false;
    while (i < text.length && !done) {
      if (i - start >= maxRecordChars) throw new FireflyError('server', `A CSV record is longer than ${maxRecordChars} characters`, 0);
      const ch = text[i++];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
        continue;
      }
      switch (ch) {
        case '"':
          if (!fieldStarted) {
            inQuotes = true;
            fieldStarted = true;
          } else {
            field += ch;
          }
          break;
        case ',':
          fields.push(field);
          field = '';
          fieldStarted = false;
          break;
        case '\n':
          done = true;
          break;
        case '\r':
          break; // part of CRLF (kept in raw); a bare CR is not a line end
        default:
          field += ch;
          fieldStarted = true;
      }
    }
    fields.push(field);
    yield { raw: text.slice(start, i), fields };
  }
}

/**
 * The header and every record whose date column is on [day]. Used for a single-day export, which the server only
 * gives as day..day+1 (start must be strictly before end). Records are kept as they came (quoting, escaping and line
 * breaks inside fields). Without a date column in the header nothing is filtered.
 */
export function rowsOfDay(text: string, day: LocalDate): string {
  const records = csvRecords(text);
  const header = records.next();
  if (header.done) return '';
  const out = [header.value.raw];
  const dateIndex = header.value.fields.findIndex((f) => f.trim().replace(BOM, '') === DATE_COLUMN);
  for (const record of records) {
    const value = record.fields[dateIndex];
    const keep = dateIndex < 0 || (value !== undefined && parseLocalDate(unescapeFormula(value.trim())) === day);
    if (keep) out.push(record.raw);
  }
  return out.join('');
}
