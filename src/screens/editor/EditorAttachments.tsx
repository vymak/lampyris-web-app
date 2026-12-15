/*
 * "Přílohy" of the editor (Android: ui/editor/EditorMedia.kt without the AI and the camera): the files uploaded after
 * saving, the number of files the edited transaction already has, the file picker, the upload progress and the
 * dialog when some uploads failed.
 */
import { useRef } from 'react';
import { t, tp } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { Dialog } from '@/ui/components/Dialogs';
import { ATTACHMENT_PICKER_ACCEPT, attachmentIcon, formatFileSize, type PendingAttachment } from './attachmentLogic';
import { EditorSection } from './EditorFields';

export function AttachmentsSection({ pending, existingCount, enabled, onRemove, onFiles }: { pending: PendingAttachment[]; existingCount: number | null; enabled: boolean; onRemove: (id: number) => void; onFiles: (files: FileList) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <EditorSection title={t('common_attachments')}>
      {existingCount !== null && existingCount > 0 ? (
        <div className="ed-attachment">
          <Icon icon="Attachment" />
          <span className="body-medium on-surface-variant">{tp('editor_existing_attachments', existingCount)}</span>
        </div>
      ) : null}
      {pending.map((item) => (
        <div key={item.id} className="ed-attachment">
          <Icon icon={attachmentIcon(item.mime)} />
          <span className="grow stack">
            <span className="body-large ellipsis">{item.name}</span>
            <span className="body-small on-surface-variant">{formatFileSize(item.size)}</span>
          </span>
          <IconButton icon="Close" label={t('editor_attachment_remove', item.name)} onClick={() => onRemove(item.id)} disabled={!enabled} />
        </div>
      ))}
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
