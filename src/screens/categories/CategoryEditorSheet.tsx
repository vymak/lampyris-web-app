/*
 * Creating and editing a category in a bottom sheet (name, notes, object group), shared by the category overview and
 * the category detail (Android: ui/categories/CategoryEditor.kt). Unsaved changes are confirmed before the sheet
 * closes; while saving it cannot be closed.
 */
import { useState } from 'react';
import type { Category } from '@/domain/models';
import { useData } from '@/app/data';
import { t } from '@/i18n/i18n';
import { MAX_GROUP_TITLE_LENGTH } from '@/screens/groups/groupTitle';
import { ObjectGroupField } from '@/screens/groups/ObjectGroupField';
import { Button } from '@/ui/components/Buttons';
import { CircleIcon, InfoBanner } from '@/ui/components/Cards';
import { BottomSheet, ConfirmDialog } from '@/ui/components/Dialogs';
import { TextArea, TextField } from '@/ui/components/Fields';
import { errorMessage } from '@/ui/components/errors';
import {
  MAX_CATEGORY_NAME_LENGTH, MAX_CATEGORY_NOTES_LENGTH, categoryFieldErrors, categoryInputToDraft, validateCategoryInput,
  type CategoryField, type CategoryInput, type CategoryInputError,
} from './categoryEditor';

function inputErrorText(error: CategoryInputError): string {
  switch (error) {
    case 'nameEmpty':
      return t('categories_error_name_empty');
    case 'nameTooLong':
      return t('categories_error_name_too_long', MAX_CATEGORY_NAME_LENGTH);
    case 'notesTooLong':
      return t('categories_error_notes_too_long', MAX_CATEGORY_NOTES_LENGTH);
    case 'groupTooLong':
      return t('categories_error_group_too_long', MAX_GROUP_TITLE_LENGTH);
  }
}

const SHEET_BG = 'var(--surface-container-low)';

/**
 * The sheet for [category] (null = a new category). [onSaved] gets the stored category and whether it was created;
 * the caller closes the sheet then. [onDismiss] closes it without saving.
 */
export function CategoryEditorSheet({
  category,
  onSaved,
  onDismiss,
}: {
  category: Category | null;
  onSaved: (saved: Category, created: boolean) => void;
  onDismiss: () => void;
}) {
  const { management } = useData();
  const isNew = category === null;
  const [initial] = useState<CategoryInput>(() => ({ name: category?.name ?? '', notes: category?.notes ?? '', groupTitle: category?.groupTitle ?? '' }));
  const [name, setName] = useState(initial.name);
  const [notes, setNotes] = useState(initial.notes);
  const [group, setGroup] = useState(initial.groupTitle);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [serverErrors, setServerErrors] = useState<Partial<Record<CategoryField, string>>>({});
  const [failure, setFailure] = useState<unknown>(null);
  const [showDiscard, setShowDiscard] = useState(false);

  const input: CategoryInput = { name, notes, groupTitle: group };
  const dirty = name !== initial.name || notes !== initial.notes || group !== initial.groupTitle;
  const localErrors = validateCategoryInput(input);
  const nameLocal = localErrors.name && (attempted || localErrors.name !== 'nameEmpty') ? localErrors.name : undefined;
  const nameError = serverErrors.name ?? (nameLocal ? inputErrorText(nameLocal) : null);
  const notesError = serverErrors.notes ?? (localErrors.notes ? inputErrorText(localErrors.notes) : null);
  const groupError = serverErrors.group ?? (localErrors.group ? inputErrorText(localErrors.group) : null);

  const edited = (field: CategoryField) => {
    if (serverErrors[field] !== undefined || failure !== null) {
      setServerErrors((e) => {
        const next = { ...e };
        delete next[field];
        return next;
      });
      setFailure(null);
    }
  };

  const requestClose = () => {
    if (saving) return;
    if (dirty) setShowDiscard(true);
    else onDismiss();
  };

  const submit = async () => {
    setAttempted(true);
    if (saving || Object.keys(localErrors).length > 0) return;
    setSaving(true);
    setServerErrors({});
    setFailure(null);
    const draft = categoryInputToDraft(input, category);
    try {
      const saved = isNew ? await management.createCategory(draft) : await management.updateCategory(category.id, draft);
      setSaving(false);
      onSaved(saved, isNew);
    } catch (e) {
      const fieldErrors = categoryFieldErrors(e);
      setServerErrors(fieldErrors);
      setFailure(Object.keys(fieldErrors).length === 0 ? e : null);
      setSaving(false);
    }
  };

  return (
    <>
      <BottomSheet onDismiss={requestClose} blocking={saving || showDiscard}>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="row gap-16">
            <CircleIcon icon="Category" size={48} background="var(--primary-container)" color="var(--on-primary-container)" />
            <div className="grow stack" style={{ minWidth: 0 }}>
              <span className="title-large">{t(isNew ? 'categories_editor_new_title' : 'categories_editor_edit_title')}</span>
              <span className="body-medium on-surface-variant clamp-2">{category?.name ?? t('categories_editor_new_subtitle')}</span>
            </div>
          </div>
          <div className="stack gap-8" style={{ marginTop: 20 }}>
            {failure !== null ? <InfoBanner tone="error" text={errorMessage(failure)} className="mt-8" /> : null}
            <TextField
              label={t('common_name')}
              leadingIcon="Category"
              value={name}
              onChange={(v) => {
                setName(v);
                edited('name');
              }}
              error={nameError}
              disabled={saving}
              autoFocus={isNew}
              autoCapitalize="sentences"
              labelBackground={SHEET_BG}
            />
            <TextArea
              label={t('categories_field_notes')}
              leadingIcon="Notes"
              value={notes}
              onChange={(v) => {
                setNotes(v);
                edited('notes');
              }}
              error={notesError}
              disabled={saving}
              rows={3}
              labelBackground={SHEET_BG}
            />
            <ObjectGroupField
              value={group}
              onChange={(v) => {
                setGroup(v);
                edited('group');
              }}
              disabled={saving}
              error={groupError}
              labelBackground={SHEET_BG}
            />
          </div>
          <div className="row gap-8 mt-16" style={{ justifyContent: 'flex-end' }}>
            <Button variant="text" onClick={requestClose} disabled={saving}>
              {t('common_cancel')}
            </Button>
            <Button type="submit" busy={saving}>
              {t(isNew ? 'common_create' : 'common_save')}
            </Button>
          </div>
        </form>
      </BottomSheet>
      {showDiscard ? (
        <ConfirmDialog
          title={t('categories_discard_title')}
          text={t('categories_discard_text')}
          confirmLabel={t('categories_discard_confirm')}
          dismissLabel={t('categories_keep_editing')}
          destructive
          onConfirm={() => {
            setShowDiscard(false);
            onDismiss();
          }}
          onDismiss={() => setShowDiscard(false)}
        />
      ) : null}
    </>
  );
}

/** Confirmation of deleting the category [name]: its transactions stay, only without a category. */
export function DeleteCategoryDialog({ name, busy, onConfirm, onDismiss }: { name: string; busy?: boolean; onConfirm: () => void; onDismiss: () => void }) {
  return (
    <ConfirmDialog
      title={t('categories_delete_title')}
      text={t('categories_delete_text', name)}
      confirmLabel={t('common_delete')}
      destructive
      icon="DeleteOutline"
      busy={busy}
      onConfirm={onConfirm}
      onDismiss={onDismiss}
    />
  );
}
