/*
 * The "Přílohy" card of the transaction detail (Android: AttachmentsCard.kt and the attachment part of
 * TransactionDetailViewModel.kt): the attachments of all splits (open in a browser tab or download, delete after a
 * confirmation), a running or failed upload and "Přidat přílohu" (a file picker: images and PDF). With the AI set up an
 * image or PDF also offers "Vytěžit", which opens the edit of the transaction filled from it (TransactionDetailScreen).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Attachment, TransactionGroup } from '@/domain/models';
import { isFireflyError } from '@/domain/errors';
import { isSplit } from '@/domain/transactions';
import { useData, useLoad, type Loaded } from '@/app/data';
import { Card, CircleIcon } from '@/ui/components/Cards';
import { Button } from '@/ui/components/Buttons';
import { ConfirmDialog, Dialog, OverflowMenu } from '@/ui/components/Dialogs';
import { MoneyText } from '@/ui/components/Money';
import { Skeleton } from '@/ui/components/States';
import { useSnackbar } from '@/ui/components/Snackbar';
import { errorMessage } from '@/ui/components/errors';
import type { IconName } from '@/ui/Icon';
import { formatDate } from '@/format/date';
import { dateOf } from '@/lib/dates';
import { t, tp } from '@/i18n/i18n';
import { useFileDrop, usePasteFiles } from '@/screens/receipts/fileDrop';
import { intakeAttachments } from '@/screens/receipts/fileIntake';
import {
  ATTACHMENT_ACCEPT, MAX_ATTACHMENT_BYTES, attachmentDisplayName, attachmentKind, attachmentKindIcon, formatFileSize,
  inlineViewMime, sanitizeFileName, showAttachmentsCard, splitNumberOf, uploadFileName,
} from './attachments';

/** A picked file on its way to the server; journalId is null until the user has chosen the split. */
interface PendingFile {
  file: Blob;
  name: string;
  journalId: string | null;
}

const isNotFound = (e: unknown) => isFireflyError(e) && e.kind === 'notFound';

function saveUrl(url: string, fileName: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export interface AttachmentsController {
  list: Loaded<Attachment[]>;
  /** The attachments shown (without those deleted here). */
  items: Attachment[] | null;
  openingIds: Set<string>;
  deletingIds: Set<string>;
  pending: PendingFile | null;
  uploading: PendingFile | null;
  failed: PendingFile | null;
  /** A file waits for its split or is uploading: "Přidat přílohu" is disabled meanwhile, leaving is blocked. */
  busy: boolean;
  open: (a: Attachment) => void;
  download: (a: Attachment) => void;
  remove: (id: string) => void;
  pick: (file: File) => void;
  /** Several files (dropped or pasted): uploaded one after another. */
  pickFiles: (files: File[]) => void;
  chooseSplit: (journalId: string) => void;
  cancelPending: () => void;
  retryUpload: () => void;
  discardFailed: () => void;
}

/** The attachments of the group [transactionId] and what can be done with them. */
export function useAttachments(transactionId: string, group: TransactionGroup | undefined, skipReload?: () => boolean): AttachmentsController {
  const source = useData();
  const snackbar = useSnackbar();
  const list = useLoad((s) => s.attachments.transactionAttachments(transactionId), [transactionId], { skipReload });
  const [openingIds, setOpeningIds] = useState<Set<string>>(new Set());
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<PendingFile | null>(null);
  const [uploading, setUploading] = useState<PendingFile | null>(null);
  const [failed, setFailed] = useState<PendingFile | null>(null);
  const groupRef = useRef(group);
  groupRef.current = group;
  const uploadingRef = useRef(false);
  /** Dropped or pasted files waiting for the current upload (or split choice) to finish. */
  const queue = useRef<File[]>([]);
  const nextQueued = () => {
    const next = queue.current.shift();
    if (next) pick(next);
  };

  // Downloaded files as object URLs (Android: the cached download), released a while after leaving the screen so
  // a tab that has just been opened can still finish loading.
  const urls = useRef(new Map<string, { url: string; inline: boolean }>());
  useEffect(() => {
    const cache = urls.current;
    return () => {
      const all = [...cache.values()].map((v) => v.url);
      cache.clear();
      window.setTimeout(() => all.forEach((u) => URL.revokeObjectURL(u)), 60_000);
    };
  }, []);

  const fetchUrl = useCallback(
    async (a: Attachment, inlineMime: string | null): Promise<string> => {
      const cached = urls.current.get(a.id);
      if (cached && cached.inline === (inlineMime != null)) return cached.url;
      const blob = await source.attachments.download(a.id);
      // Only harmless types are shown in a tab (see inlineViewMime); everything else is a plain download.
      const url = URL.createObjectURL(new Blob([blob], { type: inlineMime ?? 'application/octet-stream' }));
      if (cached) URL.revokeObjectURL(cached.url);
      urls.current.set(a.id, { url, inline: inlineMime != null });
      return url;
    },
    [source],
  );

  const setIn = (setter: typeof setOpeningIds, id: string, on: boolean) =>
    setter((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const open = (a: Attachment) => {
    if (openingIds.has(a.id) || deletingIds.has(a.id)) return;
    const inline = inlineViewMime(a.mime, a.filename);
    // The tab has to be opened inside the click, or the browser blocks it; it gets the file once downloaded.
    const tab = inline ? window.open('', '_blank') : null;
    if (tab) tab.opener = null;
    setIn(setOpeningIds, a.id, true);
    fetchUrl(a, inline)
      .then((url) => {
        if (tab) tab.location.href = url;
        else saveUrl(url, sanitizeFileName(a.filename));
      })
      .catch((e: unknown) => {
        tab?.close();
        snackbar.show(errorMessage(e));
      })
      .finally(() => setIn(setOpeningIds, a.id, false));
  };

  const download = (a: Attachment) => {
    if (openingIds.has(a.id) || deletingIds.has(a.id)) return;
    setIn(setOpeningIds, a.id, true);
    fetchUrl(a, null)
      .then((url) => saveUrl(url, sanitizeFileName(a.filename)))
      .catch((e: unknown) => snackbar.show(errorMessage(e)))
      .finally(() => setIn(setOpeningIds, a.id, false));
  };

  const remove = (id: string) => {
    if (deletingIds.has(id)) return;
    setIn(setDeletingIds, id, true);
    source.attachments
      .delete(id)
      .catch((e: unknown) => {
        // Already gone (deleted elsewhere): the result is the same.
        if (!isNotFound(e)) throw e;
      })
      .then(() => {
        setIn(setHiddenIds, id, true);
        const cached = urls.current.get(id);
        if (cached) {
          URL.revokeObjectURL(cached.url);
          urls.current.delete(id);
        }
        snackbar.show(t('tx_attachment_deleted'));
      })
      .catch((e: unknown) => snackbar.show(errorMessage(e)))
      .finally(() => setIn(setDeletingIds, id, false));
  };

  const upload = (file: PendingFile) => {
    const journalId = file.journalId;
    if (!journalId) return;
    if (uploadingRef.current) {
      setPending(file);
      return;
    }
    uploadingRef.current = true;
    setPending(null);
    setFailed(null);
    setUploading(file);
    source.attachments
      .upload(journalId, file.file, file.name)
      .then(() => {
        snackbar.show(t('tx_attachment_uploaded'));
        list.reload(true);
      })
      .catch((e: unknown) => {
        setFailed(file);
        snackbar.show(errorMessage(e));
      })
      .finally(() => {
        uploadingRef.current = false;
        setUploading(null);
        nextQueued();
      });
  };

  /** Uploads to the only split, or keeps the file until the user chooses a split (split transaction). */
  const offer = (file: PendingFile) => {
    const g = groupRef.current;
    if (g && !isSplit(g)) upload({ ...file, journalId: g.splits[0].journalId });
    else setPending(file);
  };

  const pick = (file: File) => {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      snackbar.show(t('tx_attachment_too_large', formatFileSize(MAX_ATTACHMENT_BYTES)));
      return;
    }
    if (file.size <= 0) {
      snackbar.show(t('tx_attachment_read_failed'));
      return;
    }
    offer({ file, name: uploadFileName(file.name), journalId: null });
  };

  const pickFiles = (files: File[]) => {
    if (files.length === 0) return;
    if (uploadingRef.current || pending) {
      queue.current.push(...files);
      return;
    }
    queue.current.push(...files.slice(1));
    pick(files[0]);
  };

  const retryUpload = () => {
    if (!failed) return;
    if (failed.journalId && groupRef.current?.splits.some((s) => s.journalId === failed.journalId)) {
      upload(failed);
    } else {
      // The split is gone (transaction edited meanwhile): ask again.
      setFailed(null);
      offer({ ...failed, journalId: null });
    }
  };

  const raw = list.data ?? null;
  return {
    list,
    items: raw ? raw.filter((a) => !hiddenIds.has(a.id)) : null,
    openingIds,
    deletingIds,
    pending,
    uploading,
    failed,
    busy: pending != null || uploading != null,
    open,
    download,
    remove,
    pick,
    pickFiles,
    chooseSplit: (journalId) => {
      if (pending) upload({ ...pending, journalId });
    },
    cancelPending: () => {
      setPending(null);
      nextQueued();
    },
    retryUpload,
    discardFailed: () => setFailed(null),
  };
}

// ------------------------------------------------------------------------------------------ UI

/** A tonal round icon of 40 px in a 48 px box; [busy] draws a spinning ring around it. */
export function BusyIcon({ icon, busy, background, color }: { icon: IconName; busy: boolean; background?: string; color?: string }) {
  return (
    <span style={{ position: 'relative', width: 48, height: 48, flex: '0 0 48px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
      <CircleIcon icon={icon} size={40} background={background} color={color} />
      {busy ? <span className="lp-spinner" aria-hidden style={{ position: 'absolute', inset: 0, width: 48, height: 48, borderWidth: 3, borderColor: 'transparent', borderTopColor: 'var(--primary)' }} /> : null}
    </span>
  );
}

function AddAttachmentButton({ enabled, outlined, onClick }: { enabled: boolean; outlined: boolean; onClick: () => void }) {
  return outlined ? (
    <Button variant="outlined" icon="AttachFile" block disabled={!enabled} onClick={onClick} style={{ height: 48 }}>
      {t('tx_attachments_add')}
    </Button>
  ) : (
    <Button variant="text" icon="Add" disabled={!enabled} onClick={onClick}>
      {t('tx_attachments_add')}
    </Button>
  );
}

const rowStyle = { padding: '6px 4px 6px 20px', gap: 12, minHeight: 64, background: 'transparent' } as const;

function AttachmentRow({
  attachment,
  group,
  opening,
  deleting,
  enabled,
  onOpen,
  onDownload,
  onDelete,
  onExtract,
}: {
  attachment: Attachment;
  group: TransactionGroup;
  opening: boolean;
  deleting: boolean;
  enabled: boolean;
  onOpen: () => void;
  onDownload: () => void;
  onDelete: () => void;
  /** "Vytěžit" (null when not offered). */
  onExtract: (() => void) | null;
}) {
  const name = attachmentDisplayName(attachment, t('tx_attachment_unnamed'));
  const kind = attachmentKind(attachment.mime, attachment.filename);
  const splitNumber = splitNumberOf(group, attachment.journalId);
  const details = [
    attachment.size > 0 ? formatFileSize(attachment.size) : null,
    attachment.createdAt ? formatDate(dateOf(attachment.createdAt)) : null,
    splitNumber != null ? t('tx_attachment_split_part', splitNumber) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const status = opening ? t('tx_attachment_downloading') : deleting ? t('tx_attachment_deleting') : null;
  const supporting = status ?? details;
  return (
    <div className="row" style={{ paddingRight: 4 }}>
      <button
        type="button"
        className="lp-list-item plain"
        style={rowStyle}
        disabled={!enabled || opening || deleting}
        aria-label={`${name}, ${t('tx_attachment_open')}`}
        aria-busy={opening || deleting || undefined}
        onClick={onOpen}
      >
        <BusyIcon icon={attachmentKindIcon(kind)} busy={opening || deleting} />
        <span className="lp-list-item-text">
          <span className="body-large clamp-2" style={{ overflowWrap: 'anywhere' }}>{name}</span>
          {supporting ? <span className="body-medium on-surface-variant clamp-2">{supporting}</span> : null}
        </span>
      </button>
      <OverflowMenu
        label={t('tx_attachment_options', name)}
        items={[
          onExtract ? { label: t('editor_attachment_extract'), icon: 'AutoAwesome', onClick: onExtract, disabled: !enabled || deleting } : null,
          { label: t('web_transactions_attachment_download'), icon: 'FileDownload', onClick: onDownload, disabled: !enabled || deleting || opening },
          { label: t('common_delete'), icon: 'DeleteOutline', onClick: onDelete, danger: true, disabled: !enabled || deleting },
        ]}
      />
    </div>
  );
}

function AttachmentSkeletonRows({ rows }: { rows: number }) {
  return (
    <div aria-busy="true" aria-label={t('common_loading')}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="row gap-16" style={{ padding: '12px 20px 12px 24px', minHeight: 64 }}>
          <Skeleton width={40} height={40} radius={20} />
          <div className="grow stack gap-8">
            <Skeleton height={16} width="60%" />
            <Skeleton height={12} width="40%" />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * The card below the split cards. Without any attachment only the add button is shown. [enabled] is false while the
 * transaction itself is being deleted. [extractFor] gives "Vytěžit" per attachment.
 */
export function AttachmentsSection({
  group,
  controller: c,
  enabled,
  extractFor,
}: {
  group: TransactionGroup;
  controller: AttachmentsController;
  enabled: boolean;
  /** "Vytěžit" of [attachment], or null where it is not offered (no AI, not an image or PDF, ...). */
  extractFor?: (attachment: Attachment) => (() => void) | null;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  // Files dropped anywhere on the detail or pasted (Ctrl+V) are uploaded like picked ones.
  const snackbar = useSnackbar();
  const dropAnchor = useRef<HTMLDivElement>(null);
  const takeFiles = (files: File[]) => {
    const { accepted, rejected } = intakeAttachments(files);
    if (rejected.length > 0) {
      const tooLarge = rejected.some((r) => r.reason === 'size');
      snackbar.show(tooLarge ? t('tx_attachment_too_large', formatFileSize(MAX_ATTACHMENT_BYTES)) : t('editor_attachment_type_not_allowed'), { durationMs: 8000 });
    }
    c.pickFiles(accepted);
  };
  const dropOverlay = useFileDrop(dropAnchor, { enabled, text: t('web_receipts_drop_detail'), onFiles: takeFiles });
  usePasteFiles(enabled, takeFiles);
  const flaggedSplits = group.splits.filter((s) => s.hasAttachments).length;
  const addEnabled = enabled && !c.busy;
  const items = c.items;
  const confirmAttachment = confirmDeleteId ? items?.find((a) => a.id === confirmDeleteId) ?? null : null;

  // Deleted or gone meanwhile: the question has nothing to ask about.
  useEffect(() => {
    if (confirmDeleteId && items && !confirmAttachment) setConfirmDeleteId(null);
  }, [confirmDeleteId, items, confirmAttachment]);

  const picker = (
    <input
      ref={input}
      type="file"
      accept={ATTACHMENT_ACCEPT}
      hidden
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) c.pick(file);
      }}
    />
  );
  const choose = () => input.current?.click();

  const showCard = showAttachmentsCard(items, c.uploading != null || c.failed != null, flaggedSplits > 0);

  return (
    <>
      <div ref={dropAnchor} hidden />
      {dropOverlay}
      {picker}
      {!showCard ? (
        <AddAttachmentButton enabled={addEnabled} outlined onClick={choose} />
      ) : (
        <Card padding="none">
          <div style={{ padding: '8px 0 4px' }}>
            <div className="row" style={{ padding: '8px 20px 4px' }}>
              <h2 className="title-medium grow" style={{ margin: 0 }}>{t('common_attachments')}</h2>
              {items && items.length > 0 ? <span className="label-large on-surface-variant">{tp('tx_attachments_count', items.length)}</span> : null}
            </div>
            {c.list.state.status === 'loading' && !items ? <AttachmentSkeletonRows rows={Math.min(3, Math.max(1, flaggedSplits))} /> : null}
            {c.list.state.status === 'error' && !items ? (
              <div className="row" style={{ padding: '4px 8px 4px 20px' }}>
                <span className="body-medium c-error grow">{t('tx_attachments_load_error')}</span>
                <Button variant="text" onClick={() => c.list.reload()}>{t('common_retry')}</Button>
              </div>
            ) : null}
            {items ? (
              <>
                {items.length === 0 && !c.uploading ? (
                  <p className="body-medium on-surface-variant" style={{ margin: 0, padding: '12px 20px' }}>{t('tx_attachments_none')}</p>
                ) : null}
                {items.map((a) => (
                  <AttachmentRow
                    key={a.id}
                    attachment={a}
                    group={group}
                    opening={c.openingIds.has(a.id)}
                    deleting={c.deletingIds.has(a.id)}
                    enabled={enabled}
                    onOpen={() => c.open(a)}
                    onDownload={() => c.download(a)}
                    onDelete={() => setConfirmDeleteId(a.id)}
                    onExtract={extractFor?.(a) ?? null}
                  />
                ))}
              </>
            ) : null}
            {c.uploading ? (
              <div className="row gap-12" aria-live="polite" style={{ padding: '6px 20px', minHeight: 64 }}>
                <BusyIcon icon="UploadFile" busy />
                <span className="body-large grow clamp-2" style={{ overflowWrap: 'anywhere' }}>{t('tx_attachment_uploading', c.uploading.name)}</span>
              </div>
            ) : null}
            {c.failed ? (
              <div className="row gap-12 align-start" style={{ padding: '6px 8px 2px 20px' }}>
                <BusyIcon icon="ErrorOutline" busy={false} background="var(--error-container)" color="var(--on-error-container)" />
                <div className="grow stack">
                  <span className="body-large" style={{ paddingTop: 12, overflowWrap: 'anywhere' }}>{t('tx_attachment_upload_failed', c.failed.name)}</span>
                  <div className="row gap-8">
                    <Button variant="text" disabled={!enabled || c.uploading != null} onClick={c.retryUpload}>{t('common_retry')}</Button>
                    <Button variant="danger-text" disabled={!enabled || c.uploading != null} onClick={c.discardFailed}>{t('tx_attachment_discard')}</Button>
                  </div>
                </div>
              </div>
            ) : null}
            <hr className="lp-divider" style={{ margin: '4px 20px' }} />
            <div style={{ padding: '0 8px' }}>
              <AddAttachmentButton enabled={addEnabled} outlined={false} onClick={choose} />
            </div>
          </div>
        </Card>
      )}

      {confirmAttachment ? (
        <ConfirmDialog
          title={t('tx_attachment_delete_title')}
          text={t('tx_attachment_delete_text', attachmentDisplayName(confirmAttachment, t('tx_attachment_unnamed')))}
          confirmLabel={t('common_delete')}
          destructive
          icon="DeleteOutline"
          onDismiss={() => setConfirmDeleteId(null)}
          onConfirm={() => {
            setConfirmDeleteId(null);
            c.remove(confirmAttachment.id);
          }}
        />
      ) : null}

      {c.pending && isSplit(group) && enabled ? (
        <ChooseAttachmentSplitDialog group={group} fileName={c.pending.name} onChoose={c.chooseSplit} onDismiss={c.cancelPending} />
      ) : null}
    </>
  );
}

/** Asks which split of a split transaction gets the file; cancel drops the file. */
function ChooseAttachmentSplitDialog({
  group,
  fileName,
  onChoose,
  onDismiss,
}: {
  group: TransactionGroup;
  fileName: string;
  onChoose: (journalId: string) => void;
  onDismiss: () => void;
}) {
  return (
    <Dialog
      title={t('tx_attachment_choose_split_title')}
      icon="AttachFile"
      narrow
      onDismiss={onDismiss}
      actions={<Button variant="text" onClick={onDismiss}>{t('common_cancel')}</Button>}
    >
      <div className="stack" style={{ overflowY: 'auto' }}>
        <p style={{ margin: '0 0 12px' }}>{t('tx_attachment_choose_split_text', fileName)}</p>
        {group.splits.map((split, index) => (
          <button
            key={split.journalId}
            type="button"
            className="lp-list-item plain"
            style={{ padding: '8px', gap: 12, minHeight: 56 }}
            onClick={() => onChoose(split.journalId)}
          >
            <span className="lp-list-item-text">
              <span className="label-medium c-primary">{t('tx_detail_split_part', index + 1, group.splits.length)}</span>
              <span className="body-large on-surface clamp-2">{split.description.trim() || t('tx_detail_no_description')}</span>
            </span>
            <MoneyText amount={split.amount} currency={split.currency} type={split.type} className="body-medium" />
          </button>
        ))}
      </div>
    </Dialog>
  );
}
