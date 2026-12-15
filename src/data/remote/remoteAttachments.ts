/*
 * AttachmentRepository over the Firefly III REST API v1 (Android: RemoteAttachmentRepository.kt + AttachmentFiles.kt;
 * verified against the v6.7.15 source, see the attachments part of docs/AI_ATTACHMENTS_NOTES.md).
 *
 * Upload is two requests: POST attachments (the record, attached to the JOURNAL id) and POST attachments/{id}/upload
 * (the raw bytes as application/octet-stream, never multipart: PHP would see an empty body). When the second one fails
 * the record is deleted again; otherwise it would stay as an empty "ghost" and the split would report
 * `has_attachments: true`. Files larger than MAX_UPLOAD_BYTES are refused before any request. Writes are never
 * retried; the API does not detect duplicates, so a lost answer to the record request can still leave an empty record.
 */
import { FireflyError, isAbort, isFireflyError } from '@/domain/errors';
import type { Attachment } from '@/domain/models';
import type { AttachmentRepository, ChangeEmitter } from '@/domain/repository';
import { t } from '@/i18n/i18n';
import { epochMillis } from '@/lib/dates';
import { int, nonBlank, singleResource, str, text, type Resource } from './dto';
import { parseDateTime } from './apiDates';
import { notify, readOrNull, type Rest } from './rest';

/**
 * Largest file the app uploads (20 MiB). Firefly III itself has no size check on the API path; the limit comes from
 * nginx / PHP / a reverse proxy in front of it (official image: 100M), so stay well below that.
 */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** Largest attachment the app downloads (100 MiB, the upload limit of the official image). */
export const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
/** Longest `filename` and `title` Firefly III accepts (`max:255`). */
export const MAX_NAME_LENGTH = 255;
/** Key of the field errors for every problem with the file itself. */
export const FIELD_FILE = 'file';
/** Case-sensitive; `Transaction` would expect the id of a transaction ROW, which the API never exposes. */
const ATTACHABLE_TYPE_JOURNAL = 'TransactionJournal';
const FALLBACK_NAME = 'priloha';
const HTTP_PAYLOAD_TOO_LARGE = 413;

/** A validation error about the file, with [message] also as the field error of FIELD_FILE. */
export function fileError(message: string): FireflyError {
  return FireflyError.validation(message, { [FIELD_FILE]: [message] });
}

/** Checks [file] before any request; returns its size. */
export function checkUploadable(file: Blob): number {
  if (file.size <= 0) throw fileError(t('data_attachment_empty'));
  if (file.size > MAX_UPLOAD_BYTES) throw fileError(t('data_attachment_too_large'));
  return file.size;
}

/** The journal id trimmed; a blank id is a validation error. */
export function journalIdOf(journalId: string): string {
  const id = journalId.trim();
  if (!id) throw fileError(t('data_attachment_missing_journal'));
  return id;
}

/** Trimmed, at most MAX_NAME_LENGTH characters, null when blank (Firefly rejects an empty title). */
export function titleOf(title: string | null | undefined): string | null {
  const s = title?.trim().slice(0, MAX_NAME_LENGTH).trim();
  return s ? s : null;
}

// eslint-disable-next-line no-control-regex
const INVALID_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;

const clean = (name: string) => name.replace(INVALID_NAME_CHARS, '_').trim().replace(/^\.+|\.+$/g, '').trim();

/**
 * The `filename` sent to Firefly III: [fileName] (or [fallback], the picked file's own name) without path separators,
 * characters that are invalid in file names on common systems and control characters, at most MAX_NAME_LENGTH
 * characters with the extension kept. The server sends `basename(filename)` back on download.
 */
export function safeFileName(fileName: string, fallback?: string | null): string {
  const cleaned = clean(fileName) || clean(fallback ?? '') || FALLBACK_NAME;
  if (cleaned.length <= MAX_NAME_LENGTH) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  const extension = dot >= 0 ? cleaned.slice(dot + 1) : '';
  if (extension && extension.length <= 16) {
    return `${cleaned.slice(0, MAX_NAME_LENGTH - extension.length - 1).trimEnd()}.${extension}`;
  }
  return cleaned.slice(0, MAX_NAME_LENGTH).trimEnd();
}

/** Domain model of an API attachment; size, mime and hash stay 0/"" until the upload finished. */
export function toAttachment(r: Resource): Attachment {
  const a = r.attributes;
  const notes = str(a.notes);
  return {
    id: r.id,
    filename: text(a.filename) ?? `attachment-${r.id}`,
    title: text(a.title),
    mime: text(a.mime),
    size: Math.max(0, int(a.size) ?? 0),
    journalId: text(a.attachable_id),
    notes: notes?.trim() ? notes : null,
    createdAt: parseDateTime(nonBlank(a.created_at)),
  };
}

/** Order of every attachment list: by creation time (unknown last), then by numeric id. */
export function attachmentOrder(x: Attachment, y: Attachment): number {
  const tx = x.createdAt ? epochMillis(x.createdAt) : null;
  const ty = y.createdAt ? epochMillis(y.createdAt) : null;
  const byTime = tx === ty ? 0 : tx === null ? 1 : ty === null ? -1 : tx - ty;
  const num = (id: string) => (/^\d+$/.test(id) ? Number(id) : Number.MAX_SAFE_INTEGER);
  return byTime || num(x.id) - num(y.id) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
}

export class RemoteAttachmentRepository implements AttachmentRepository {
  constructor(
    private readonly rest: Rest,
    private readonly changes: ChangeEmitter,
  ) {}

  /** Attachments of every split of a transaction GROUP; records whose upload never finished (size 0) are skipped. */
  async transactionAttachments(groupId: string): Promise<Attachment[]> {
    return (await this.rest.allPages(`transactions/${groupId.trim()}/attachments`))
      .map(toAttachment)
      .filter((a) => a.size > 0)
      .sort(attachmentOrder);
  }

  async upload(journalId: string, file: Blob, fileName: string, title?: string | null): Promise<Attachment> {
    const fallback = typeof File !== 'undefined' && file instanceof File ? file.name : null;
    const body: Record<string, string> = {
      filename: safeFileName(fileName, fallback),
      attachable_id: journalIdOf(journalId),
      attachable_type: ATTACHABLE_TYPE_JOURNAL,
    };
    const cleanTitle = titleOf(title);
    if (cleanTitle) body.title = cleanTitle; // an empty title would fail `min:1`
    const length = checkUploadable(file);
    // Creates the metadata record only: 200 (not 201) with size 0, mime "" and hash "".
    const created = singleResource(await this.rest.post('attachments', body));
    try {
      // 204 on success; 422 with the body `[]` for an empty body, a MIME type the server does not allow (detected
      // from the content) or a disk write failure (the three cannot be told apart).
      await this.rest.raw('POST', `attachments/${created.id}/upload`, { body: file, contentType: 'application/octet-stream' });
    } catch (e) {
      await this.deleteQuietly(created.id);
      notify(this.changes);
      throw uploadError(e);
    }
    notify(this.changes);
    // The stored record tells the size and the MIME type the server detected (for the viewer). The upload already
    // succeeded, so a failed read must not turn it into an error.
    const stored = await readOrNull(async () => toAttachment(singleResource(await this.rest.get(`attachments/${created.id}`))));
    return stored && stored.size > 0 ? stored : { ...toAttachment(created), size: length, mime: null };
  }

  /** Always application/octet-stream on success, whatever the stored type. */
  async download(attachmentId: string): Promise<Blob> {
    // Accept: application/json, so errors come back as JSON and not as HTML or a redirect to /login.
    const response = await this.rest.raw('GET', `attachments/${attachmentId.trim()}/download`, { accept: 'application/json' });
    // The file always comes as application/octet-stream (even a JSON file); JSON here is not the file.
    if ((response.headers.get('Content-Type') ?? '').toLowerCase().includes('json')) {
      throw new FireflyError('server', 'JSON instead of the file', response.status);
    }
    const tooLarge = () => new FireflyError('server', `The server sent more than ${MAX_DOWNLOAD_BYTES / (1024 * 1024)} MiB`, 0);
    if (Number(response.headers.get('Content-Length') ?? 0) > MAX_DOWNLOAD_BYTES) throw tooLarge();
    const blob = await response.blob();
    if (blob.size > MAX_DOWNLOAD_BYTES) throw tooLarge();
    return blob;
  }

  /** 204. Deletes the stored file and soft-deletes the record; cannot be undone through the API. */
  async delete(attachmentId: string): Promise<void> {
    await this.rest.del(`attachments/${attachmentId.trim()}`);
    notify(this.changes);
  }

  /** Removes the record of a failed upload; a failure leaves the ghost (the original error is what matters). */
  private async deleteQuietly(id: string): Promise<void> {
    try {
      await this.rest.del(`attachments/${id}`);
    } catch {
      // Nothing more to do.
    }
  }
}

/**
 * Error of POST attachments/{id}/upload: 422 with `[]` (no message, no field errors) means the server did not take the
 * file; 413 comes from nginx or a proxy in front of it.
 */
function uploadError(e: unknown): unknown {
  if (isAbort(e) || !isFireflyError(e)) return e;
  if (e.code === HTTP_PAYLOAD_TOO_LARGE) return fileError(t('data_attachment_server_too_large'));
  if (e.kind === 'validation' && Object.keys(e.fieldErrors).length === 0 && (e.message === '' || e.message === `HTTP ${e.code}`)) {
    return fileError(t('data_attachment_rejected'));
  }
  return e;
}
