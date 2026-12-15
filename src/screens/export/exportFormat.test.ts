import { describe, expect, it } from 'vitest';
import { setLanguageForTests } from '@/i18n/i18n';
import { NBSP } from '@/format/money';
import { countCsvDataRows, exportFileName, exportPeriod, formatFileSize } from './exportFormat';

// Ported from the Android TransactionExportTest and AttachmentFormatTest.
setLanguageForTests('cs');

const HEADER = 'user_id,group_id,journal_id,description,amount,notes';
const TODAY = '2026-12-10';

describe('countCsvDataRows', () => {
  it('header only and empty input have no data rows', () => {
    expect(countCsvDataRows('')).toBe(0);
    expect(countCsvDataRows(HEADER)).toBe(0);
    expect(countCsvDataRows(`${HEADER}\n`)).toBe(0);
    expect(countCsvDataRows(`${HEADER}\n\n\n`)).toBe(0);
  });

  it('counts records with or without a final line break', () => {
    expect(countCsvDataRows(`${HEADER}\n1,a\n2,b\n`)).toBe(2);
    expect(countCsvDataRows(`${HEADER}\n1,a\n2,b`)).toBe(2);
    expect(countCsvDataRows(`${HEADER}\r\n1,a\r\n2,b\r\n`)).toBe(2);
  });

  it('keeps line breaks and doubled quotes inside quoted fields in the record', () => {
    expect(countCsvDataRows(`${HEADER}\n1,"first\nsecond\r\nthird"\n`)).toBe(1);
    expect(countCsvDataRows(`${HEADER}\n1,"say ""hi""\nthere"\n2,"a,b"\n`)).toBe(2);
    expect(countCsvDataRows(`${HEADER}\n1,""\n`)).toBe(1);
  });

  it('does not count blank lines between records', () => {
    expect(countCsvDataRows(`${HEADER}\n\n1,a\n   \n2,b\n`)).toBe(2);
  });
});

describe('export periods and file names', () => {
  it('names the file by the ISO dates of the period', () => {
    expect(exportFileName({ start: '2026-01-01', end: '2026-12-31' })).toBe('lampyris-transakce-2026-01-01-2026-12-31.csv');
  });

  it('resolves presets against today', () => {
    expect(exportPeriod('THIS_MONTH', TODAY, null)).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    expect(exportPeriod('LAST_MONTH', TODAY, null)).toEqual({ start: '2026-11-01', end: '2026-11-30' });
    expect(exportPeriod('THIS_YEAR', TODAY, null)).toEqual({ start: '2026-01-01', end: '2026-12-31' });
    expect(exportPeriod('CUSTOM', TODAY, null)).toBeNull();
    const custom = { start: '2024-01-01', end: TODAY };
    expect(exportPeriod('CUSTOM', TODAY, custom)).toEqual(custom);
  });
});

describe('formatFileSize', () => {
  it('shows bytes below one kilobyte as bytes', () => {
    expect(formatFileSize(0)).toBe(`0${NBSP}B`);
    expect(formatFileSize(-5)).toBe(`0${NBSP}B`);
    expect(formatFileSize(512)).toBe(`512${NBSP}B`);
    expect(formatFileSize(1023)).toBe(`1${NBSP}023${NBSP}B`);
  });

  it('gives kilobytes one decimal below ten and none above', () => {
    expect(formatFileSize(1024)).toBe(`1${NBSP}kB`);
    expect(formatFileSize(1536)).toBe(`1,5${NBSP}kB`);
    expect(formatFileSize(10_137)).toBe(`9,9${NBSP}kB`);
    expect(formatFileSize(10 * 1024)).toBe(`10${NBSP}kB`);
    expect(formatFileSize(86_016)).toBe(`84${NBSP}kB`);
    expect(formatFileSize(820 * 1024)).toBe(`820${NBSP}kB`);
  });

  it('changes the unit when rounding reaches the next step', () => {
    expect(formatFileSize(10_239)).toBe(`10${NBSP}kB`);
    expect(formatFileSize(1_048_575)).toBe(`1${NBSP}MB`);
  });

  it('formats megabytes', () => {
    expect(formatFileSize(1_048_576)).toBe(`1${NBSP}MB`);
    expect(formatFileSize(1_482_113)).toBe(`1,4${NBSP}MB`);
    expect(formatFileSize(20 * 1024 * 1024)).toBe(`20${NBSP}MB`);
  });
});
