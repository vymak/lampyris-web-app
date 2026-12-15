/*
 * Reads a statement file: detects the text encoding (Czech bank CSVs come in UTF-8 or Windows-1250) and the format
 * (KB+ CSV, ČSOB CSV, camt.053 XML, GPC/ABO) and parses it.
 */
import { isCamt053, parseCamt053 } from './camt053';
import { detectCsv, parseCsobCsv, parseCsvLines, parseKbCsv } from './csvStatements';
import { isGpc, parseGpc } from './gpc';
import { StatementError, type ParsedStatement } from './statement';

export type TextEncoding = 'utf-8' | 'windows-1250';

/**
 * The text of [bytes]: UTF-8 when it has a UTF-8 BOM or decodes as valid UTF-8, otherwise Windows-1250 (the other
 * encoding Czech banks export; every byte sequence is valid there). An XML declaration naming windows-1250 wins.
 */
export function decodeStatement(bytes: Uint8Array): { text: string; encoding: TextEncoding } {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const declared = /^\s*<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i.exec(head)?.[1]?.toLowerCase();
  if (declared === 'windows-1250' || declared === 'cp1250') return { text: new TextDecoder('windows-1250').decode(bytes), encoding: 'windows-1250' };
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    return { text, encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('windows-1250').decode(bytes), encoding: 'windows-1250' };
  }
}

/** Parses the decoded text of a statement; throws StatementError when the format is unknown or holds no rows. */
export function parseStatementText(text: string): ParsedStatement {
  const clean = text.replace(/^﻿/, '');
  if (/^\s*</.test(clean)) {
    if (!isCamt053(clean)) throw new StatementError('unknownFormat');
    return parseCamt053(clean);
  }
  if (isGpc(clean)) return parseGpc(clean);
  const rows = parseCsvLines(clean);
  switch (detectCsv(rows.map((r) => r.cells))) {
    case 'KB_CSV':
      return parseKbCsv(rows);
    case 'CSOB_CSV':
      return parseCsobCsv(rows);
    default:
      throw new StatementError('unknownFormat');
  }
}

export function parseStatementFile(bytes: Uint8Array): { statement: ParsedStatement; encoding: TextEncoding } {
  const { text, encoding } = decodeStatement(bytes);
  return { statement: parseStatementText(text), encoding };
}
