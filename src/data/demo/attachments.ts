/*
 * AttachmentRepository of the offline demo (Android: data/attachments/DemoAttachmentRepository.kt): files are kept in
 * memory as Blobs (lost on reload), at most MAX_TOTAL_BYTES together, each subject to the same checks as on a server
 * upload. There are no seeded sample attachments. Attachments belong to a split (journal id) like on the server; the
 * demo ledger's hasAttachments flags are not updated. When the memory limit is reached, attachments of journals that
 * no longer exist are dropped first.
 */
import { FireflyError } from '@/domain/errors';
import type { Attachment } from '@/domain/models';
import type { AttachmentRepository } from '@/domain/repository';
import { t } from '@/i18n/i18n';
import type { DemoStore } from './store';

/** Memory the demo keeps for attachments (all files together). */
export const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
/** Largest file the app uploads. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_NAME_LENGTH = 255;
const FALLBACK_NAME = 'priloha';

const fileError = (message: string) => FireflyError.validation(message, { file: [message] });

const INVALID_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;

function cleanName(name: string): string {
  return name.replace(INVALID_NAME_CHARS, '_').trim().replace(/^\.+|\.+$/g, '').trim();
}

/** The file name without path separators and invalid characters, at most 255 characters with the extension kept. */
export function safeFileName(fileName: string): string {
  const cleaned = cleanName(fileName) || FALLBACK_NAME;
  if (cleaned.length <= MAX_NAME_LENGTH) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  const extension = dot >= 0 ? cleaned.slice(dot + 1) : '';
  if (extension && extension.length <= 16) {
    return cleaned.slice(0, MAX_NAME_LENGTH - extension.length - 1).trimEnd() + '.' + extension;
  }
  return cleaned.slice(0, MAX_NAME_LENGTH).trimEnd();
}

const EXTENSION_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
};

/** MIME type by the first bytes (the formats the app can create), else by the extension of [fileName]. */
export function sniffMime(head: Uint8Array, fileName: string): string {
  const startsWith = (bytes: number[], offset = 0) =>
    head.length >= offset + bytes.length && bytes.every((b, i) => head[offset + i] === b);
  if (startsWith([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith([0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (startsWith([0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  if (startsWith([0x25, 0x50, 0x44, 0x46])) return 'application/pdf';
  const dot = fileName.lastIndexOf('.');
  return EXTENSION_MIME[dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : ''] ?? 'application/octet-stream';
}

export function createDemoAttachments(store: DemoStore): AttachmentRepository {
  const stored = new Map<string, { attachment: Attachment; blob: Blob }>();
  let lastId = 0;
  const usedBytes = () => [...stored.values()].reduce((sum, s) => sum + s.blob.size, 0);

  /** By creation time, then by numeric id. */
  const order = (a: Attachment, b: Attachment) =>
    (a.createdAt ?? '￿').localeCompare(b.createdAt ?? '￿') || Number(a.id) - Number(b.id);

  return {
    async transactionAttachments(groupId) {
      const journals = await store.read((l) => new Set(l.transaction(groupId.trim()).splits.map((s) => s.journalId)));
      return [...stored.values()]
        .map((s) => s.attachment)
        .filter((a) => a.journalId != null && journals.has(a.journalId) && a.size > 0)
        .sort(order)
        .map((a) => ({ ...a }));
    },

    async upload(journalId, file, fileName, title) {
      const journal = journalId.trim();
      if (!journal) throw fileError(t('data_attachment_missing_journal'));
      const name = safeFileName(fileName);
      if (file.size <= 0) throw fileError(t('data_attachment_empty'));
      if (file.size > MAX_UPLOAD_BYTES) throw fileError(t('data_attachment_too_large'));
      let head: Uint8Array;
      try {
        head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
      } catch {
        throw fileError(t('data_attachment_unreadable'));
      }
      const existing = await store.read((l) => l.journalIds());
      if (usedBytes() + file.size > MAX_TOTAL_BYTES) {
        for (const [id, s] of stored) if (s.attachment.journalId != null && !existing.has(s.attachment.journalId)) stored.delete(id);
      }
      if (usedBytes() + file.size > MAX_TOTAL_BYTES) throw fileError(t('data_attachment_demo_full'));
      lastId++;
      const cleanTitle = title?.trim().slice(0, MAX_NAME_LENGTH).trim() || null;
      const attachment: Attachment = {
        id: String(lastId),
        filename: name,
        title: cleanTitle,
        mime: sniffMime(head, name),
        size: file.size,
        journalId: journal,
        notes: null,
        createdAt: store.now(),
      };
      // Keep a copy, so later changes of the caller's Blob (impossible) or File handle do not matter.
      stored.set(attachment.id, { attachment, blob: file.slice(0, file.size, attachment.mime ?? undefined) });
      store.changes.emit();
      return { ...attachment };
    },

    async download(attachmentId) {
      await store.delay();
      const s = stored.get(attachmentId.trim());
      if (!s) throw FireflyError.notFound();
      return s.blob;
    },

    async delete(attachmentId) {
      await store.delay();
      if (!stored.delete(attachmentId.trim())) throw FireflyError.notFound();
      store.changes.emit();
    },
  };
}
