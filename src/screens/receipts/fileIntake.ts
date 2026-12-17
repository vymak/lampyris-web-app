/*
 * Files that come in by drag and drop, by pasting (Ctrl+V) or from the share target (web only): which of them are
 * taken, the name of a pasted image, and whether a paste belongs to a text field rather than to the screen. Pure, so
 * the editor, the transaction detail and the receipts screen share the rules.
 */
import type { SharedItem } from '@/pwa/sharedInbox';
import { MAX_ATTACHMENT_BYTES, isAllowedAttachmentMime } from '@/screens/editor/attachmentLogic';
import { scannableKind, type ScannableKind } from '@/screens/editor/receiptLogic';
import { inlineViewMime } from '@/screens/transactions/attachments';

/** Why a file was left out. */
export type RejectReason = 'type' | 'size' | 'empty' | 'duplicate';

export interface Rejected {
  name: string;
  reason: RejectReason;
}

/** What a receipt is made of before the AI reads it. */
export interface IntakeFile {
  file: File;
  kind: ScannableKind;
}

/** A file's identity for "the same file twice" (name, size and modification time). */
/**
 * The file of a receipt row for its preview. A blob URL lives in the app's own origin and a file names its own type
 * (a shared one may have none, or a wrong one), so the preview gets a type that can only be shown as a picture or a
 * PDF: opened in a tab, anything else is downloaded instead of running as a page.
 */
export function previewBlob(file: Blob, name: string, kind: ScannableKind): Blob {
  const type = kind === 'PDF' ? 'application/pdf' : inlineViewMime(file.type, name) ?? 'application/octet-stream';
  return new Blob([file], { type });
}

export const fileIdentity = (f: { name: string; size: number; lastModified?: number }) => `${f.name}|${f.size}|${f.lastModified ?? 0}`;

/**
 * Receipts for the batch: images and PDFs (what the AI reads) up to the attachment limit, each file once ([known]
 * identities are taken already). Everything else is listed in [rejected] with its reason.
 */
export function intakeReceipts(files: readonly File[], known: ReadonlySet<string> = new Set()): { accepted: IntakeFile[]; rejected: Rejected[] } {
  const accepted: IntakeFile[] = [];
  const rejected: Rejected[] = [];
  const seen = new Set(known);
  for (const file of files) {
    const kind = scannableKind(file.type, file.name);
    if (kind === null) rejected.push({ name: file.name, reason: 'type' });
    else if (file.size <= 0) rejected.push({ name: file.name, reason: 'empty' });
    else if (file.size > MAX_ATTACHMENT_BYTES) rejected.push({ name: file.name, reason: 'size' });
    else if (seen.has(fileIdentity(file))) rejected.push({ name: file.name, reason: 'duplicate' });
    else {
      seen.add(fileIdentity(file));
      accepted.push({ file, kind });
    }
  }
  return { accepted, rejected };
}

/** Attachments of a transaction: what Firefly III accepts, up to the limit. */
export function intakeAttachments(files: readonly File[]): { accepted: File[]; rejected: Rejected[] } {
  const accepted: File[] = [];
  const rejected: Rejected[] = [];
  for (const file of files) {
    if (!isAllowedAttachmentMime(file.type)) rejected.push({ name: file.name, reason: 'type' });
    else if (file.size <= 0) rejected.push({ name: file.name, reason: 'empty' });
    else if (file.size > MAX_ATTACHMENT_BYTES) rejected.push({ name: file.name, reason: 'size' });
    else accepted.push(file);
  }
  return { accepted, rejected };
}

const pad = (n: number) => String(n).padStart(2, '0');

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'application/pdf': 'pdf',
};

/** Names browsers give to every pasted image ("image.png" in Chromium, Firefox and Safari). */
const GENERIC_NAMES = /^(image|blob|untitled|clipboard)(\.\w+)?$/i;

/** "obrazek-20261215-143005.png" for a pasted image without a useful name (Czech like the receipt "uctenka-…"). */
export function pastedFileName(mime: string, at: Date): string {
  const extension = EXTENSIONS[mime.split(';')[0].trim().toLowerCase()] ?? 'bin';
  const stamp = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
  return `obrazek-${stamp}.${extension}`;
}

/** [file] with a dated name when its name says nothing (a pasted screenshot); otherwise [file] itself. */
export function withUsefulName(file: File, at: Date): File {
  const name = file.name.trim();
  if (name && !GENERIC_NAMES.test(name)) return file;
  return new File([file], pastedFileName(file.type || 'application/octet-stream', at), { type: file.type, lastModified: file.lastModified });
}

/** Whether a drag carries files (not text or a link). */
export function dragHasFiles(types: readonly string[] | DOMStringList | null | undefined): boolean {
  if (!types) return false;
  return Array.from(types as ArrayLike<string>).includes('Files');
}

/** The files of a drop or a paste (DataTransfer.files, else the file items). */
export function filesOf(data: Pick<DataTransfer, 'files' | 'items'> | null | undefined): File[] {
  if (!data) return [];
  const files = Array.from(data.files ?? []);
  if (files.length > 0) return files;
  const out: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file) out.push(file);
  }
  return out;
}

/** Minimal shape of the element a paste is aimed at. */
export interface PasteTarget {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  readOnly?: boolean;
  disabled?: boolean;
}

const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'url', 'tel', 'email', 'password', 'number', 'date', 'time', 'datetime-local', 'month', 'week']);

/** A field that takes typed (and pasted) text. */
export function isTextTarget(target: PasteTarget | null | undefined): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName ?? '').toUpperCase();
  if (tag === 'TEXTAREA') return !target.readOnly && !target.disabled;
  if (tag === 'INPUT') return TEXT_INPUT_TYPES.has((target.type ?? '').toLowerCase()) && !target.readOnly && !target.disabled;
  return false;
}

/**
 * Whether a paste becomes files for the screen: only when the clipboard holds files, and not when a text field has
 * the focus while the clipboard also holds text (that text is what the user pastes there).
 */
export function pasteTakesFiles(fileCount: number, clipboardHasText: boolean, target: PasteTarget | null | undefined): boolean {
  if (fileCount === 0) return false;
  return !(clipboardHasText && isTextTarget(target));
}

/** What came in through the share target, grouped for the receipts screen. */
export interface SharedIntake {
  /** Files with the text shared together with them (for their notes; "" when none). */
  groups: { files: File[]; note: string }[];
  /** Texts shared without any file (a link, an order confirmation). */
  texts: string[];
  /** Notes of the service worker about files it did not take (too large, too many: its "skipped.txt" item). */
  skipped: string[];
}

/** The name of the service worker's item that explains skipped files (public/sw.js). */
export const SKIPPED_ITEM_NAME = 'skipped.txt';

/**
 * Turns the waiting share items (src/pwa/sharedInbox.ts, written by public/sw.js) into files and texts. Items of one
 * share have the same `at`; an item with `text` is the shared text (title, text and URL), the others are files. A text
 * shared with files becomes their note, a text shared alone is returned in [texts]. Empty blobs are not files.
 */
export function sharedIntake(items: readonly SharedItem[]): SharedIntake {
  const skipped: string[] = [];
  const byShare = new Map<number, { files: File[]; texts: string[] }>();
  for (const item of items) {
    let share = byShare.get(item.at);
    if (!share) {
      share = { files: [], texts: [] };
      byShare.set(item.at, share);
    }
    // The service worker stores the shared text as its own item ("shared.txt" with `text`): never a receipt file.
    const text = item.text?.trim();
    if (text && item.name === SKIPPED_ITEM_NAME) {
      // Files it did not take: a warning, never part of a transaction's notes.
      if (!skipped.includes(text)) skipped.push(text);
    } else if (text) {
      if (!share.texts.includes(text)) share.texts.push(text);
    } else if (item.blob && item.blob.size > 0) {
      const type = item.type || item.blob.type || '';
      share.files.push(item.blob instanceof File && item.blob.name === item.name ? item.blob : new File([item.blob], item.name || 'soubor', { type, lastModified: item.at }));
    }
  }
  const groups: SharedIntake['groups'] = [];
  const texts: string[] = [];
  for (const share of byShare.values()) {
    if (share.files.length > 0) groups.push({ files: share.files, note: share.texts.join('\n') });
    else texts.push(...share.texts);
  }
  return { groups, texts, skipped };
}
