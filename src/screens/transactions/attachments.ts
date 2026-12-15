/*
 * Pure helpers of the attachments card (Android: AttachmentFormat.kt), plus the web's rule which files may be shown
 * in a browser tab.
 */
import type { Attachment, TransactionGroup, TransactionType } from '@/domain/models';
import type { IconName } from '@/ui/Icon';
import { Big } from '@/lib/decimal';
import { NBSP, formatNumber } from '@/format/money';

/**
 * Largest file the app uploads (the Android app cuts the picked document off there). The official Firefly III image
 * rejects bodies over 100 MB; receipts and documents are far smaller.
 */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

/** What the file picker offers (the Android editor's camera is not on the web: images and PDF). */
export const ATTACHMENT_ACCEPT = 'image/*,application/pdf';

export type AttachmentKind = 'IMAGE' | 'PDF' | 'TEXT' | 'OTHER';

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tif', 'tiff', 'svg', 'ico']);
const TEXT_EXTENSIONS = new Set(['txt', 'csv', 'md', 'xml', 'json', 'html', 'htm', 'log']);

const baseMime = (mime: string | null | undefined) => (mime ?? '').split(';')[0].trim().toLowerCase();
const extensionOf = (fileName: string | null | undefined) => {
  const name = (fileName ?? '').trim();
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).trim().toLowerCase() : '';
};

/**
 * Kind of a file by its MIME type (`image/...`, `application/pdf`, `text/...`, anything else). A missing, blank or
 * generic (`application/octet-stream`) type falls back to the extension of [fileName].
 */
export function attachmentKind(mime: string | null | undefined, fileName?: string | null): AttachmentKind {
  const type = baseMime(mime);
  if (type.startsWith('image/')) return 'IMAGE';
  if (type === 'application/pdf') return 'PDF';
  if (type.startsWith('text/') || type === 'application/json' || type === 'application/xml') return 'TEXT';
  if (type && type !== 'application/octet-stream') return 'OTHER';
  const extension = extensionOf(fileName);
  if (IMAGE_EXTENSIONS.has(extension)) return 'IMAGE';
  if (extension === 'pdf') return 'PDF';
  if (TEXT_EXTENSIONS.has(extension)) return 'TEXT';
  return 'OTHER';
}

export function attachmentKindIcon(kind: AttachmentKind): IconName {
  switch (kind) {
    case 'IMAGE': return 'Image';
    case 'PDF': return 'PictureAsPdf';
    case 'TEXT': return 'Description';
    default: return 'InsertDriveFile';
  }
}

const INLINE_IMAGES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
};

/**
 * The MIME type to show a downloaded attachment with in a browser tab, or null when it must be downloaded instead.
 * A blob URL runs in the app's own origin, so only types that cannot run scripts are shown: raster images, PDF and
 * plain text (every text/* file is shown as text/plain). SVG, HTML and anything unknown are downloaded.
 */
export function inlineViewMime(mime: string | null | undefined, fileName?: string | null): string | null {
  const type = baseMime(mime);
  const extension = extensionOf(fileName);
  if (type === 'image/svg+xml' || extension === 'svg') return null;
  if (type === 'application/pdf') return 'application/pdf';
  if (type.startsWith('image/')) return Object.values(INLINE_IMAGES).includes(type) ? type : null;
  if (type.startsWith('text/')) return 'text/plain;charset=utf-8';
  if (!type || type === 'application/octet-stream') {
    if (INLINE_IMAGES[extension]) return INLINE_IMAGES[extension];
    if (extension === 'pdf') return 'application/pdf';
    if (extension === 'txt' || extension === 'csv' || extension === 'log') return 'text/plain;charset=utf-8';
  }
  return null;
}

const FILE_SIZE_UNITS = ['B', 'kB', 'MB', 'GB', 'TB'];
const KIBI = new Big(1024);
const TEN = new Big(10);

/**
 * File size in binary steps (1 kB = 1024 B), with one decimal below 10 units and a no-break space before the unit:
 * "512 B", "1,5 kB", "820 kB", "20 MB". Negative sizes count as 0.
 */
export function formatFileSize(bytes: number): string {
  let value = new Big(Math.max(0, Math.floor(bytes)));
  let unit = 0;
  while (value.gte(KIBI) && unit < FILE_SIZE_UNITS.length - 1) {
    value = value.div(KIBI);
    unit++;
  }
  if (unit === 0) return `${formatNumber(value, 0)}${NBSP}${FILE_SIZE_UNITS[0]}`;
  let rounded = value.round(value.lt(TEN) ? 1 : 0, Big.roundHalfUp);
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

const FORBIDDEN_FILE_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
const EXTENSION = /\.[A-Za-z0-9]{1,10}$/;
const FALLBACK_FILE_NAME = 'priloha';

const utf8Length = (s: string) => new TextEncoder().encode(s).length;

function truncateUtf8(s: string, maxBytes: number): string {
  let bytes = 0;
  let out = '';
  for (const ch of s) {
    const size = utf8Length(ch);
    if (bytes + size > maxBytes) break;
    bytes += size;
    out += ch;
  }
  return out;
}

/**
 * A file name that is safe as one path segment: path separators, characters Windows rejects and control characters
 * become `_`, leading dots and spaces go and the name is shortened to [maxUtf8Bytes] bytes in UTF-8 while keeping its
 * extension. A blank result becomes "priloha".
 */
export function sanitizeFileName(name: string, maxUtf8Bytes = 160): string {
  const cleaned = name.replace(FORBIDDEN_FILE_NAME_CHARS, '_').trim().replace(/^[. ]+/, '').trimEnd();
  if (!cleaned) return FALLBACK_FILE_NAME;
  const limit = Math.max(16, maxUtf8Bytes);
  if (utf8Length(cleaned) <= limit) return cleaned;
  const extension = cleaned.match(EXTENSION)?.[0] ?? '';
  const base = cleaned.slice(0, cleaned.length - extension.length);
  const shortened = truncateUtf8(base, limit - extension.length).trimEnd();
  return shortened ? shortened + extension : FALLBACK_FILE_NAME + extension;
}

/** The name sent to Firefly III for a picked file (the server stores up to 255 characters). */
export const uploadFileName = (displayName: string) => sanitizeFileName(displayName, 200);

/** Title of an attachment row: its title when set, else its file name ([fallback] when both are blank). */
export function attachmentDisplayName(attachment: Attachment, fallback: string = FALLBACK_FILE_NAME): string {
  return attachment.title?.trim() || attachment.filename.trim() || fallback;
}

/** 1-based number of the split with [journalId], or null for a single-split transaction or an unknown split. */
export function splitNumberOf(group: TransactionGroup, journalId: string | null | undefined): number | null {
  if (group.splits.length < 2 || !journalId) return null;
  const index = group.splits.findIndex((s) => s.journalId === journalId);
  return index >= 0 ? index + 1 : null;
}

/**
 * Whether the "Přílohy" card is shown. It is hidden only when the server lists no attachments and no split reports
 * any; while the list loads (or failed to load) it is shown only when a split reports attachments, so a transaction
 * without any does not flash a skeleton. A running or failed upload always shows it.
 */
export function showAttachmentsCard(list: Attachment[] | null, busyOrFailed: boolean, anySplitHasAttachments: boolean): boolean {
  if (busyOrFailed) return true;
  return list ? list.length > 0 || anySplitHasAttachments : anySplitHasAttachments;
}

/**
 * Whether "Vytěžit" is offered for [attachment] of a transaction of [type]: the AI is set up ([aiReady]), the attachment
 * is an image or a PDF, and the editor can change the transaction (withdrawal, deposit or transfer), since the scan
 * fills the edit form.
 */
export function canExtractAttachment(attachment: Attachment, type: TransactionType, aiReady: boolean): boolean {
  if (!aiReady || (type !== 'WITHDRAWAL' && type !== 'DEPOSIT' && type !== 'TRANSFER')) return false;
  const kind = attachmentKind(attachment.mime, attachment.filename);
  if (kind === 'PDF') return true;
  // SVG is an image the AI does not read (it is not converted to a JPEG).
  return kind === 'IMAGE' && baseMime(attachment.mime) !== 'image/svg+xml' && extensionOf(attachment.filename) !== 'svg';
}
