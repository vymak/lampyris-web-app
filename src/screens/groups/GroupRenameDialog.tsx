/*
 * Renaming an object group, shared by the group list and the group detail (Android: ui/groups/GroupDialogs.kt and
 * GroupRenameController in GroupRename.kt). Firefly III cannot create a group directly, so the only edits are the
 * title, the order and deleting it. On desktop the same form opens in the pane beside the list (GroupEditScreen, web
 * only).
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ObjectGroup } from '@/domain/models';
import { useData } from '@/app/data';
import { t } from '@/i18n/i18n';
import { Button } from '@/ui/components/Buttons';
import { Dialog } from '@/ui/components/Dialogs';
import { TextField } from '@/ui/components/Fields';
import { errorMessage } from '@/ui/components/errors';
import { renameTitleError } from './groupsLogic';
import { MAX_GROUP_TITLE_LENGTH, validateGroupTitle } from './groupTitle';

/** The rename form, shared by the dialog (phones, tablets) and the pane screen (desktop). */
export interface GroupRenameForm {
  text: string;
  setText: (v: string) => void;
  /** The title differs from the stored one. */
  dirty: boolean;
  saving: boolean;
  errorText: string | null;
  failure: unknown;
  /** Checks and sends the title; the same title only calls [onUnchanged]. */
  submit: () => Promise<void>;
}

export function useGroupRename(group: ObjectGroup, otherTitles: string[], onRenamed: (group: ObjectGroup) => void, onUnchanged: () => void): GroupRenameForm {
  const source = useData();
  const [text, setTextState] = useState(group.title);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);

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

  const submit = async () => {
    setAttempted(true);
    if (saving || localError !== null) return;
    const trimmed = text.trim();
    if (trimmed === group.title) {
      onUnchanged();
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

  return {
    text,
    setText: (v) => {
      setTextState(v);
      setFieldError(null);
      setFailure(null);
    },
    dirty: text.trim() !== group.title,
    saving,
    errorText: fieldError ?? localMessage,
    failure,
    submit,
  };
}

/** The title field (Enter sends) and the error of a failed rename under it. */
export function GroupTitleField({ form, labelBackground }: { form: GroupRenameForm; labelBackground?: string }) {
  return (
    <>
      <TextField
        label={t('common_name')}
        value={form.text}
        disabled={form.saving}
        error={form.errorText}
        labelBackground={labelBackground}
        onChange={form.setText}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void form.submit();
          }
        }}
      />
      {form.failure ? (
        <p className="body-medium c-error" style={{ margin: '4px 0 0', whiteSpace: 'pre-line' }}>
          {errorMessage(form.failure)}
        </p>
      ) : null}
    </>
  );
}

/**
 * The dialog starts with the current title (selected), checks it locally against [otherTitles] and sends it. It stays
 * open while saving and shows the server's error when the rename fails. [onRenamed] gets the stored group; the caller
 * closes the dialog there and in [onDismiss]. The same title just closes it.
 */
export function GroupRenameDialog({ group, otherTitles, onRenamed, onDismiss }: { group: ObjectGroup; otherTitles: string[]; onRenamed: (group: ObjectGroup) => void; onDismiss: () => void }) {
  const form = useGroupRename(group, otherTitles, onRenamed, onDismiss);
  const { saving } = form;
  const wrapper = useRef<HTMLDivElement>(null);
  useSelectOnOpen(wrapper);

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
          <Button variant="text" onClick={() => void form.submit()} busy={saving}>
            {t('common_save')}
          </Button>
        </>
      }
    >
      <div ref={wrapper} style={{ paddingTop: 8 }}>
        <GroupTitleField form={form} labelBackground="var(--surface-container-high)" />
      </div>
    </Dialog>
  );
}

/** Focuses the first input inside [wrapper] and selects its text once, like the Android dialog. */
export function useSelectOnOpen(wrapper: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const input = wrapper.current?.querySelector('input');
    requestAnimationFrame(() => {
      input?.focus();
      input?.select();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
