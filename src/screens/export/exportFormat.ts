/*
 * Pure helpers of the CSV export (Android: ui/export/ExportFormat.kt and ui/transactions/AttachmentFormat.kt's
 * formatFileSize), unit-tested in exportFormat.test.ts.
 */
import { Big } from '@/lib/decimal';
import type { LocalDate } from '@/lib/dates';
import { type Period, lastMonth, thisMonth, thisYear } from '@/domain/period';
import { NBSP, formatNumber } from '@/format/money';

/** MIME type of the exported file. */
export const CSV_MIME_TYPE = 'text/csv';

/** Period choices of the export. */
export type ExportPeriodPreset = 'THIS_MONTH' | 'LAST_MONTH' | 'THIS_YEAR' | 'CUSTOM';
export const EXPORT_PRESETS: ExportPeriodPreset[] = ['THIS_MONTH', 'LAST_MONTH', 'THIS_YEAR', 'CUSTOM'];

/** The inclusive period of preset on today; custom for CUSTOM (null while none is picked). */
export function exportPeriod(preset: ExportPeriodPreset, today: LocalDate, custom: Period | null): Period | null {
  switch (preset) {
    case 'THIS_MONTH': return thisMonth(today);
    case 'LAST_MONTH': return lastMonth(today);
    case 'THIS_YEAR': return thisYear(today);
    case 'CUSTOM': return custom;
  }
}

/**
 * Our own name of the exported file (the server's name is a timestamp): `lampyris-transakce-2026-12-01-2026-12-31.csv`,
 * the same as the Android app. ASCII only, so every system accepts it.
 */
export function exportFileName(period: Period): string {
  return `lampyris-transakce-${period.start}-${period.end}.csv`;
}

/**
 * Number of data records (without the header line) in a CSV text. Line breaks inside quoted fields (Firefly III keeps
 * the newlines of notes) do not end a record, `""` inside a quoted field is an escaped quote, CRLF and LF both end a
 * record and blank lines are not counted. Firefly III writes one record per split.
 */
export function countCsvDataRows(text: string): number {
  let records = 0;
  let inQuotes = false;
  let hasContent = false;
  for (const char of text) {
    if (char === '"') {
      // A doubled quote toggles twice, so it never leaves the field.
      inQuotes = !inQuotes;
      hasContent = true;
    } else if (char === '\n') {
      if (inQuotes) {
        hasContent = true;
      } else {
        if (hasContent) records++;
        hasContent = false;
      }
    } else if (char === '\r') {
      if (inQuotes) hasContent = true;
    } else if (!/\s/.test(char) || inQuotes) {
      hasContent = true;
    }
  }
  if (hasContent) records++;
  return Math.max(records - 1, 0);
}

const FILE_SIZE_UNITS = ['B', 'kB', 'MB', 'GB', 'TB'];
const KIBI = 1024;

/**
 * File size in binary steps (1 kB = 1024 B), with one decimal below 10 units and a no-break space before the unit:
 * "512 B", "1,5 kB", "820 kB", "20 MB". Negative sizes count as 0.
 */
export function formatFileSize(bytes: number): string {
  let value = new Big(Math.max(bytes, 0));
  let unit = 0;
  while (value.gte(KIBI) && unit < FILE_SIZE_UNITS.length - 1) {
    value = value.div(KIBI);
    unit++;
  }
  if (unit === 0) return `${formatNumber(value, 0)}${NBSP}${FILE_SIZE_UNITS[0]}`;
  let rounded = value.round(value.lt(10) ? 1 : 0, Big.roundHalfUp);
  // 1023.7 kB rounds to 1024 kB: show it as 1 MB instead.
  if (rounded.gte(KIBI) && unit < FILE_SIZE_UNITS.length - 1) {
    value = value.div(KIBI);
    unit++;
    rounded = value.round(1, Big.roundHalfUp);
  }
  // "1,0 MB" reads better as "1 MB".
  const decimals = rounded.eq(rounded.round(0)) ? 0 : 1;
  return `${formatNumber(rounded, decimals)}${NBSP}${FILE_SIZE_UNITS[unit]}`;
}
