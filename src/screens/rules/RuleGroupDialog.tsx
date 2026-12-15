/*
 * Create or edit a rule group (Android: ui/rules/RuleGroupDialog.kt): title (unique, max 100 characters),
 * description and the active switch. Validates locally against [existingTitles] (the other groups) and reports the
 * draft with onSave; the caller saves it and closes the dialog. While saving it cannot be dismissed.
 */
import { useState } from 'react';
import type { RuleGroup, RuleGroupDraft } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { t } from '@/i18n/i18n';
import { Button } from '@/ui/components/Buttons';
import { Dialog } from '@/ui/components/Dialogs';
import { SwitchRow, TextArea, TextField } from '@/ui/components/Fields';
import { MAX_TITLE_LENGTH } from './ruleCatalog';

/** State of the dialog owned by a screen. [group] null = new group. */
export interface RuleGroupDialogState {
  group: RuleGroup | null;
  saving: boolean;
  /** Server error on the title (e.g. not unique); hidden when the user edits the title. */
  error: string | null;
}

/** The server's message on the title field of a failed save, or null. */
export function groupTitleError(e: unknown): string | null {
  if (!(e instanceof FireflyError) || e.kind !== 'validation') return null;
  return e.fieldErrors.title?.find((m) => m.trim()) ?? null;
}

const BG = 'var(--surface-container-high)';

export function RuleGroupDialog({
  state,
  existingTitles,
  onDismiss,
  onSave,
}: {
  state: RuleGroupDialogState;
  existingTitles: string[];
  onDismiss: () => void;
  onSave: (draft: RuleGroupDraft) => void;
}) {
  const group = state.group;
  const [title, setTitle] = useState(group?.title ?? '');
  const [description, setDescription] = useState(group?.description ?? '');
  const [active, setActive] = useState(group?.active ?? true);
  const [showLocalError, setShowLocalError] = useState(false);
  const [serverErrorHidden, setServerErrorHidden] = useState(false);
  const [lastServerError, setLastServerError] = useState(state.error);
  if (lastServerError !== state.error) {
    setLastServerError(state.error);
    setServerErrorHidden(false);
  }

  const trimmed = title.trim();
  // Case-insensitive like the server's comparison on MariaDB; accent differences are left to the server (422).
  const taken = new Set(existingTitles.map((x) => x.trim().toLowerCase()));
  const localError = !trimmed
    ? 'rules_error_title_required'
    : trimmed.length > MAX_TITLE_LENGTH
      ? 'rules_error_title_too_long'
      : taken.has(trimmed.toLowerCase())
        ? 'rules_error_group_title_taken'
        : null;
  const errorText = showLocalError && localError ? t(localError) : !serverErrorHidden && state.error ? state.error : null;

  const save = () => {
    setShowLocalError(true);
    if (localError) return;
    const desc = description.trim();
    onSave({
      title: trimmed,
      // Editing sends "" to clear the description; a new group simply has none.
      description: group === null ? desc || null : desc,
      active,
    });
  };

  return (
    <Dialog
      icon={group === null ? 'CreateNewFolder' : 'FolderOpen'}
      title={t(group === null ? 'rules_group_dialog_new' : 'rules_group_dialog_edit')}
      onDismiss={() => {
        if (!state.saving) onDismiss();
      }}
      blocking={state.saving}
      form
      actions={
        <>
          <Button variant="text" onClick={onDismiss} disabled={state.saving} data-skip-focus>
            {t('common_cancel')}
          </Button>
          <Button variant="text" onClick={save} busy={state.saving}>
            {t(group === null ? 'common_create' : 'common_save')}
          </Button>
        </>
      }
    >
      <form
        className="stack gap-12"
        style={{ paddingTop: 8 }}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <TextField
          label={t('rules_group_title_label')}
          value={title}
          onChange={(v) => {
            setTitle(v);
            setServerErrorHidden(true);
          }}
          error={errorText}
          disabled={state.saving}
          maxLength={MAX_TITLE_LENGTH + 20}
          labelBackground={BG}
          autoFocus
        />
        <TextArea label={t('rules_group_description_label')} value={description} onChange={setDescription} rows={2} disabled={state.saving} labelBackground={BG} />
        <SwitchRow title={t('rules_group_active_label')} supporting={t('rules_group_active_hint')} checked={active} onChange={setActive} disabled={state.saving} />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
