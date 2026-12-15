import { beforeEach, describe, expect, it } from 'vitest';
import { setLanguageForTests } from '@/i18n/i18n';
import type { Attachment } from '@/domain/models';
import {
  attachmentDisplayName, attachmentKind, canExtractAttachment, formatFileSize, inlineViewMime, sanitizeFileName, showAttachmentsCard, splitNumberOf,
} from './attachments';
import { NBSP } from '@/format/money';
import { group, split } from './testData';

describe('attachmentKind', () => {
  it('reads the MIME type first, the extension for a generic one', () => {
    expect(attachmentKind('image/jpeg', 'x.pdf')).toBe('IMAGE');
    expect(attachmentKind('application/pdf; charset=binary')).toBe('PDF');
    expect(attachmentKind('text/csv')).toBe('TEXT');
    expect(attachmentKind('application/zip', 'a.jpg')).toBe('OTHER');
    expect(attachmentKind('application/octet-stream', 'Faktura.PDF')).toBe('PDF');
    expect(attachmentKind(null, 'scan.heic')).toBe('IMAGE');
    expect(attachmentKind('', 'archive')).toBe('OTHER');
  });
});

describe('inlineViewMime', () => {
  it('shows raster images, PDF and plain text', () => {
    expect(inlineViewMime('image/png', 'a.png')).toBe('image/png');
    expect(inlineViewMime('application/pdf', 'a.pdf')).toBe('application/pdf');
    expect(inlineViewMime('text/plain', 'a.txt')).toBe('text/plain;charset=utf-8');
    expect(inlineViewMime('application/octet-stream', 'photo.JPG')).toBe('image/jpeg');
  });

  it('downloads anything that could run scripts in the app origin', () => {
    expect(inlineViewMime('image/svg+xml', 'a.svg')).toBeNull();
    expect(inlineViewMime('image/png', 'trick.svg')).toBeNull();
    expect(inlineViewMime('application/xhtml+xml', 'a.xhtml')).toBeNull();
    expect(inlineViewMime(null, 'page.html')).toBeNull();
    expect(inlineViewMime('application/zip', 'a.zip')).toBeNull();
  });

  it('shows HTML sent as text only as plain text', () => {
    expect(inlineViewMime('text/html', 'a.html')).toBe('text/plain;charset=utf-8');
  });
});

describe('formatFileSize', () => {
  beforeEach(() => setLanguageForTests('cs'));

  it('uses binary steps and one decimal below ten', () => {
    expect(formatFileSize(512)).toBe(`512${NBSP}B`);
    expect(formatFileSize(1536)).toBe(`1,5${NBSP}kB`);
    expect(formatFileSize(820 * 1024)).toBe(`820${NBSP}kB`);
    expect(formatFileSize(20 * 1024 * 1024)).toBe(`20${NBSP}MB`);
    expect(formatFileSize(1024 * 1024)).toBe(`1${NBSP}MB`);
    expect(formatFileSize(-5)).toBe(`0${NBSP}B`);
  });

  it('turns 1023.7 kB into 1 MB', () => {
    expect(formatFileSize(1048268)).toBe(`1${NBSP}MB`);
  });

  it('uses the English decimal point', () => {
    setLanguageForTests('en');
    expect(formatFileSize(1536)).toBe(`1.5${NBSP}kB`);
  });
});

describe('sanitizeFileName', () => {
  it('replaces forbidden characters and leading dots', () => {
    expect(sanitizeFileName('../etc/pa:ss*wd?.txt')).toBe('_etc_pa_ss_wd_.txt');
    expect(sanitizeFileName('  ..hidden ')).toBe('hidden');
    expect(sanitizeFileName('   ')).toBe('priloha');
  });

  it('shortens long names in UTF-8 bytes and keeps the extension', () => {
    const name = `${'č'.repeat(150)}.pdf`;
    const result = sanitizeFileName(name, 40);
    expect(result.endsWith('.pdf')).toBe(true);
    expect(new TextEncoder().encode(result).length).toBeLessThanOrEqual(40);
  });
});

describe('attachment rows', () => {
  const attachment = (over: Partial<Attachment> = {}): Attachment => ({
    id: '1', filename: 'uctenka.jpg', title: null, mime: 'image/jpeg', size: 10, journalId: '11', notes: null, createdAt: null, ...over,
  });

  it('names an attachment by title, file name or fallback', () => {
    expect(attachmentDisplayName(attachment({ title: ' Faktura ' }))).toBe('Faktura');
    expect(attachmentDisplayName(attachment())).toBe('uctenka.jpg');
    expect(attachmentDisplayName(attachment({ filename: ' ' }), 'Bez názvu')).toBe('Bez názvu');
  });

  it('numbers splits only for split transactions', () => {
    const single = group('1', [split('11')]);
    const splitGroup = group('2', [split('21'), split('22')]);
    expect(splitNumberOf(single, '11')).toBeNull();
    expect(splitNumberOf(splitGroup, '22')).toBe(2);
    expect(splitNumberOf(splitGroup, '99')).toBeNull();
  });

  it('shows the card only when there is something to show', () => {
    expect(showAttachmentsCard([], false, false)).toBe(false);
    expect(showAttachmentsCard([attachment()], false, false)).toBe(true);
    expect(showAttachmentsCard(null, false, false)).toBe(false);
    expect(showAttachmentsCard(null, false, true)).toBe(true);
    expect(showAttachmentsCard([], true, false)).toBe(true);
  });
});

describe('canExtractAttachment', () => {
  const attachment = (mime: string | null, filename: string): Attachment => ({
    id: '1', filename, title: null, mime, size: 100, journalId: '11', notes: null, createdAt: null,
  });

  it('offers images and PDFs of editable transactions when the AI is set up', () => {
    expect(canExtractAttachment(attachment('image/jpeg', 'a.jpg'), 'WITHDRAWAL', true)).toBe(true);
    expect(canExtractAttachment(attachment('application/octet-stream', 'faktura.pdf'), 'DEPOSIT', true)).toBe(true);
    expect(canExtractAttachment(attachment('image/heic', 'IMG.HEIC'), 'TRANSFER', true)).toBe(true);
  });

  it('does not offer it without the AI, for other files or other types', () => {
    expect(canExtractAttachment(attachment('image/jpeg', 'a.jpg'), 'WITHDRAWAL', false)).toBe(false);
    expect(canExtractAttachment(attachment('text/plain', 'a.txt'), 'WITHDRAWAL', true)).toBe(false);
    expect(canExtractAttachment(attachment('image/svg+xml', 'logo.svg'), 'WITHDRAWAL', true)).toBe(false);
    expect(canExtractAttachment(attachment('image/png', 'a.png'), 'RECONCILIATION', true)).toBe(false);
  });
});
