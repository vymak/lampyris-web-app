import { beforeEach, describe, expect, it } from 'vitest';
import { setLanguageForTests } from '@/i18n/i18n';
import { NBSP } from '@/format/money';
import { attachmentTargetJournal, formatFileSize, isAllowedAttachmentMime, uploadAttachments, type PendingAttachment } from './attachmentLogic';
import { group, split } from './testFixtures';

beforeEach(() => setLanguageForTests('cs'));

describe('formatFileSize', () => {
  it('uses binary multiples, one decimal below 10', () => {
    expect(formatFileSize(512)).toBe(`512${NBSP}B`);
    expect(formatFileSize(1536)).toBe(`1,5${NBSP}kB`);
    expect(formatFileSize(1024)).toBe(`1${NBSP}kB`);
    expect(formatFileSize(245_760)).toBe(`240${NBSP}kB`);
    expect(formatFileSize(1_468_006)).toBe(`1,4${NBSP}MB`);
    expect(formatFileSize(20 * 1024 * 1024)).toBe(`20${NBSP}MB`);
  });

  it('follows the English number style', () => {
    setLanguageForTests('en');
    expect(formatFileSize(1536)).toBe(`1.5${NBSP}kB`);
  });
});

describe('isAllowedAttachmentMime', () => {
  it('lets known and unknown types through, refuses others', () => {
    expect(isAllowedAttachmentMime('image/png')).toBe(true);
    expect(isAllowedAttachmentMime('application/pdf; charset=binary')).toBe(true);
    expect(isAllowedAttachmentMime('')).toBe(true);
    expect(isAllowedAttachmentMime('application/octet-stream')).toBe(true);
    expect(isAllowedAttachmentMime('application/zip')).toBe(false);
    expect(isAllowedAttachmentMime('image/heic', ['image/*'])).toBe(true);
  });
});

describe('attachmentTargetJournal', () => {
  it('prefers the known first split, then the lowest order and journal id', () => {
    const g = group([split({ journalId: '15', order: 0 }), split({ journalId: '12', order: 0 }), split({ journalId: '9', order: 1 })]);
    expect(attachmentTargetJournal(g, '9')).toBe('9');
    expect(attachmentTargetJournal(g, '99')).toBe('12');
    expect(attachmentTargetJournal(g, null)).toBe('12');
  });
});

describe('uploadAttachments', () => {
  const files: PendingAttachment[] = [1, 2, 3].map((id) => ({ id, file: new Blob(['x']), name: `f${id}.pdf`, mime: 'application/pdf', size: 1 }));

  it('uploads one after another and counts the failures', async () => {
    const calls: string[] = [];
    const progress: string[] = [];
    const failed = await uploadAttachments(
      {
        upload: async (journalId, _file, name) => {
          calls.push(`${journalId}:${name}`);
          if (name === 'f2.pdf') throw new Error('nope');
          return { id: '1', filename: name, title: null, mime: null, size: 1, journalId, notes: null, createdAt: null };
        },
      },
      '12',
      files,
      (current, total) => progress.push(`${current}/${total}`),
    );
    expect(failed).toBe(1);
    expect(calls).toEqual(['12:f1.pdf', '12:f2.pdf', '12:f3.pdf']);
    expect(progress).toEqual(['1/3', '2/3', '3/3']);
  });

  it('fails every file without a journal', async () => {
    expect(await uploadAttachments({ upload: async () => Promise.reject(new Error()) }, null, files, () => undefined)).toBe(3);
  });
});
