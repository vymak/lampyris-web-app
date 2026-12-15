/*
 * "Přílohy" of the editor (Android: ui/editor/EditorMedia.kt without the camera): the files uploaded after saving (the
 * scanned receipt with its switch, "Vytěžit" on an image or PDF when the AI is set up), the number of files the edited
 * transaction already has, the file picker, the upload progress and the dialog when some uploads failed.
 */
import { useRef } from 'react';
import { t, tp } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { Dialog } from '@/ui/components/Dialogs';
import { Switch } from '@/ui/components/Fields';
import { ATTACHMENT_PICKER_ACCEPT, attachmentIcon, formatFileSize, type PendingAttachment } from './attachmentLogic';
import { EditorSection } from './EditorFields';
import { scannableKind } from './receiptLogic';

export function AttachmentsSection({
  pending,
  existingCount,
  enabled,
  onRemove,
  onFiles,
  attachReceipt,
  onAttachReceiptChange,
  onExtract,
  scanningId,
  scanBusy,
}: {
  pending: PendingAttachment[];
  existingCount: number | null;
  enabled: boolean;
  onRemove: (id: number) => void;
  onFiles: (files: FileList) => void;
  attachReceipt: boolean;
  onAttachReceiptChange: (attach: boolean) => void;
  /** "Vytěžit" of an image or PDF (the screen asks for the receipt consent first); null without the AI. */
  onExtract: ((id: number) => void) | null;
  scanningId: number | null;
  /** A scan or a sentence fill is running: "Vytěžit" waits. */
  scanBusy: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <EditorSection title={t('common_attachments')}>
      {existingCount !== null && existingCount > 0 ? (
        <div className="ed-attachment">
          <Icon icon="Attachment" />
          <span className="body-medium on-surface-variant">{tp('editor_existing_attachments', existingCount)}</span>
        </div>
      ) : null}
      {pending.map((item) =>
        item.isReceipt ? (
          <ReceiptFileRow key={item.id} item={item} attach={attachReceipt} enabled={enabled} onChange={onAttachReceiptChange} />
        ) : (
          <div key={item.id} className="ed-attachment">
            <Icon icon={attachmentIcon(item.mime)} />
            <span className="grow stack" style={{ minWidth: 0 }}>
              <span className="body-large ellipsis">{item.name}</span>
              <span className="body-small on-surface-variant">{formatFileSize(item.size)}</span>
            </span>
            {scanningId === item.id ? (
              <span className="lp-spinner small ed-attachment-scan" role="status" aria-label={t('editor_attachment_extracting', item.name)} />
            ) : onExtract && scannableKind(item.mime, item.name) ? (
              <Button variant="text" icon="AutoAwesome" onClick={() => onExtract(item.id)} disabled={!enabled || scanBusy} aria-label={t('editor_attachment_extract_label', item.name)}>
                {t('editor_attachment_extract')}
              </Button>
            ) : null}
            <IconButton icon="Close" label={t('editor_attachment_remove', item.name)} onClick={() => onRemove(item.id)} disabled={!enabled} />
          </div>
        ),
      )}
      <div className="body-small on-surface-variant">{t(pending.length === 0 ? 'editor_attachments_hint_empty' : 'editor_attachments_hint_pending')}</div>
      <Button variant="outlined" icon="AttachFile" block onClick={() => input.current?.click()} disabled={!enabled}>
        {t('editor_attachments_add_file')}
      </Button>
      <input
        ref={input}
        type="file"
        accept={ATTACHMENT_PICKER_ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) onFiles(e.target.files);
          e.target.value = '';
        }}
      />
    </EditorSection>
  );
}

/** The scanned receipt: "Přiložit fotku účtenky" with a switch (the whole row toggles it). */
function ReceiptFileRow({ item, attach, enabled, onChange }: { item: PendingAttachment; attach: boolean; enabled: boolean; onChange: (attach: boolean) => void }) {
  return (
    <label className={`ed-attachment ed-receipt-row${enabled ? '' : ' disabled'}`}>
      <Icon icon="ReceiptLong" />
      <span className="grow stack" style={{ minWidth: 0 }}>
        <span className="body-large">{t('editor_attachment_receipt_switch')}</span>
        <span className="body-small on-surface-variant ellipsis">{`${item.name} · ${formatFileSize(item.size)}`}</span>
      </span>
      <Switch checked={attach} onChange={onChange} disabled={!enabled} label={t('editor_attachment_receipt_switch')} />
    </label>
  );
}

/** Bottom bar while the pending files are uploaded after the save. */
export function UploadProgressBar({ current, total }: { current: number; total: number }) {
  return (
    <div className="ed-upload-bar" role="status" aria-live="polite">
      <div className="body-medium">{t('editor_uploading', current, total)}</div>
      <div className="lp-linear-progress" />
    </div>
  );
}

/** The transaction is saved but [failed] files are missing; OK closes the editor. */
export function UploadFailureDialog({ failed, onConfirm }: { failed: number; onConfirm: () => void }) {
  return (
    <Dialog
      title={t('editor_upload_failed_title')}
      icon="Warning"
      onDismiss={onConfirm}
      narrow
      actions={
        <Button variant="text" onClick={onConfirm}>
          {t('common_ok')}
        </Button>
      }
    >
      {tp('editor_upload_failed_text', failed)}
    </Dialog>
  );
}
