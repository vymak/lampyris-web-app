/*
 * Renaming an object group, shared by the group list and the group detail (Android: ui/groups/GroupDialogs.kt and
 * GroupRenameController in GroupRename.kt). Firefly III cannot create a group directly, so the only edits are the
 * title, the order and deleting it.
 */
import { useEffect, useRef, useState } from 'react';
import type { ObjectGroup } from '@/domain/models';
import { useData } from '@/app/data';
import { t } from '@/i18n/i18n';
import { Button } from '@/ui/components/Buttons';
import { Dialog } from '@/ui/components/Dialogs';
import { TextField } from '@/ui/components/Fields';
import { errorMessage } from '@/ui/components/errors';
import { renameTitleError } from './groupsLogic';
import { MAX_GROUP_TITLE_LENGTH, validateGroupTitle } from './groupTitle';

/**
 * The dialog starts with the current title (selected), checks it locally against [otherTitles] and sends it. It stays
 * open while saving and shows the server's error when the rename fails. [onRenamed] gets the stored group; the caller
 * closes the dialog there and in [onDismiss]. The same title just closes it.
 */
export function GroupRenameDialog({ group, otherTitles, onRenamed, onDismiss }: { group: ObjectGroup; otherTitles: string[]; onRenamed: (group: ObjectGroup) => void; onDismiss: () => void }) {
  const source = useData();
  const [text, setText] = useState(group.title);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const wrapper = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Select the current title, like the Android dialog.
    const input = wrapper.current?.querySelector('input');
    requestAnimationFrame(() => {
      input?.focus();
      input?.select();
    });
  }, []);

  const localError = validateGroupTitle(text, otherTitles);
  const shown = attempted || text !== '' ? localError : null;
  const localMessage =
    shown === 'empty'
      ? t('groups_rename_error_empty')
      : shown === 'tooLong'
        ? t('groups_rename_error_too_long', MAX_GROUP_TITLE_LENGTH)
        : shown === 'duplicate'
          ? t('groups_rename_error_duplicate')
          : null;
  const errorText = fieldError ?? localMessage;

  const submit = async () => {
    setAttempted(true);
    if (saving || localError !== null) return;
    const trimmed = text.trim();
    if (trimmed === group.title) {
      onDismiss();
      return;
    }
    setSaving(true);
    setFieldError(null);
    setFailure(null);
    try {
      const updated = await source.management.updateObjectGroup(group.id, trimmed, null);
      onRenamed(updated);
    } catch (e) {
      const message = renameTitleError(e);
      setSaving(false);
      setFieldError(message);
      setFailure(message === null ? e : null);
    }
  };

  return (
    <Dialog
      title={t('groups_rename_title')}
      icon="DriveFileRenameOutline"
      onDismiss={() => !saving && onDismiss()}
      blocking={saving}
      narrow
      form
      actions={
        <>
          <Button variant="text" onClick={onDismiss} disabled={saving}>
            {t('common_cancel')}
          </Button>
          <Button variant="text" onClick={() => void submit()} busy={saving}>
            {t('common_save')}
          </Button>
        </>
      }
    >
      <div ref={wrapper} style={{ paddingTop: 8 }}>
        <TextField
          label={t('common_name')}
          value={text}
          disabled={saving}
          error={errorText}
          labelBackground="var(--surface-container-high)"
          onChange={(v) => {
            setText(v);
            setFieldError(null);
            setFailure(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void submit();
            }
          }}
        />
        {failure ? (
          <p className="body-medium c-error" style={{ margin: '4px 0 0', whiteSpace: 'pre-line' }}>
            {errorMessage(failure)}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
