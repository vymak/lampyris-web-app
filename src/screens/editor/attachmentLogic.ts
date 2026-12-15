/*
 * The editor's pending attachments (Android: ui/editor/AttachmentLogic.kt): file sizes, the MIME check and the
 * sequential upload to the first split after the transaction was saved.
 */
import { Big, scaleOf } from '@/lib/decimal';
import type { TransactionGroup } from '@/domain/models';
import type { AttachmentRepository } from '@/domain/repository';
import { NBSP, formatNumber } from '@/format/money';

/** A file picked in the editor; uploaded to the first split after the transaction was saved. */
export interface PendingAttachment {
  id: number;
  file: Blob;
  name: string;
  mime: string | null;
  size: number;
  /** The scanned receipt (photo or PDF): it has a switch (EditorState.attachReceipt) instead of a remove button. */
  isReceipt?: boolean;
}

/** Largest file the editor takes (as Android's copy limit). */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

/**
 * Types Firefly III accepts (config/firefly.php allowedMimes): JPEG, PNG, WebP and GIF images, PDF, plain text and
 * CSV, MS Office and OpenDocument files.
 */
export const ATTACHMENT_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
  'text/csv',
  'text/comma-separated-values',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
];

/** What the file picker offers: images and PDF. */
export const ATTACHMENT_PICKER_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,application/pdf';

const KIB = 1024;
const MIB = 1024 * 1024;

/**
 * Size of a file with NBSP before the unit: "512 B", "1,5 kB", "245 kB", "1,4 MB", "20 MB" (binary multiples like the
 * 20 MB limit, one decimal below 10, a trailing ",0" dropped).
 */
export function formatFileSize(bytes: number): string {
  const size = Math.max(0, Math.floor(bytes));
  if (size < KIB) return `${size}${NBSP}B`;
  const [divisor, unit] = size < MIB ? [KIB, 'kB'] : [MIB, 'MB'];
  const value = new Big(size).div(divisor).round(3, Big.roundHalfUp);
  const decimals = value.lt(10) ? 1 : 0;
  const rounded = new Big(value.round(decimals, Big.roundHalfUp).toString());
  return formatNumber(rounded, scaleOf(rounded)) + NBSP + unit;
}

/**
 * Whether Firefly III accepts a file of [mime]; entries of [allowed] may use a wildcard subtype. An unknown type
 * (null, blank or application/octet-stream) is let through: the server decides.
 */
export function isAllowedAttachmentMime(mime: string | null | undefined, allowed: string[] = ATTACHMENT_MIME_TYPES): boolean {
  const type = mime?.split(';')[0].trim().toLowerCase() || null;
  if (type === null || type === 'application/octet-stream') return true;
  return allowed.some((pattern) => {
    const wanted = pattern.trim().toLowerCase();
    if (wanted === '*/*') return true;
    if (wanted.endsWith('/*')) return type.startsWith(wanted.slice(0, -1));
    return wanted === type;
  });
}

export function attachmentIcon(mime: string | null): 'Image' | 'PictureAsPdf' | 'Description' {
  const type = mime?.toLowerCase() ?? '';
  if (type.startsWith('image/')) return 'Image';
  if (type === 'application/pdf') return 'PictureAsPdf';
  return 'Description';
}

/**
 * Journal of [saved] that gets the editor's files: the form's first split. That is [firstFormJournalId] when it is an
 * existing split that is still there (edit mode); otherwise the split with the lowest `order`, then the lowest
 * journal id. Never simply the first split of the answer: the server lists splits with the same order newest first.
 */
export function attachmentTargetJournal(saved: TransactionGroup, firstFormJournalId: string | null): string | null {
  if (firstFormJournalId !== null && saved.splits.some((s) => s.journalId === firstFormJournalId)) return firstFormJournalId;
  const numeric = (id: string) => (/^\d+$/.test(id) ? Number(id) : Number.MAX_SAFE_INTEGER);
  const sorted = [...saved.splits].sort(
    (a, b) => a.order - b.order || numeric(a.journalId) - numeric(b.journalId) || (a.journalId < b.journalId ? -1 : a.journalId > b.journalId ? 1 : 0),
  );
  return sorted[0]?.journalId ?? null;
}

/**
 * Uploads [files] one after another to the split [journalId] and returns how many failed. A failed file does not stop
 * the others; without a journal id every file fails. [onProgress] is called before each file (1-based).
 */
export async function uploadAttachments(
  attachments: Pick<AttachmentRepository, 'upload'>,
  journalId: string | null,
  files: PendingAttachment[],
  onProgress: (current: number, total: number) => void,
): Promise<number> {
  const target = journalId?.trim() ? journalId : null;
  let failed = 0;
  for (let i = 0; i < files.length; i++) {
    onProgress(i + 1, files.length);
    if (target === null) {
      failed++;
      continue;
    }
    try {
      await attachments.upload(target, files[i].file, files[i].name);
    } catch {
      // The user adds the file again in the transaction detail.
      failed++;
    }
  }
  return failed;
}
