/*
 * Creating and editing a tag in a bottom sheet, shared by the tag list and the tag detail (Android: ui/tags/TagEditor.kt),
 * plus the delete confirmation and the small date label of a dated tag. On desktop the same form opens in the pane
 * beside the list (TagEditorScreen, web only).
 */
import { useState } from 'react';
import type { Tag } from '@/domain/models';
import { useData } from '@/app/data';
import { formatDate } from '@/format/date';
import { t } from '@/i18n/i18n';
import { isValidLocalDate, type LocalDate } from '@/lib/dates';
import { Icon } from '@/ui/Icon';
import { CHART_PALETTE } from '@/ui/charts/Charts';
import { stableColorIndex } from '@/screens/categories/categoryModels';
import { Button, IconButton } from '@/ui/components/Buttons';
import { CircleIcon, InfoBanner } from '@/ui/components/Cards';
import { BottomSheet, ConfirmDialog } from '@/ui/components/Dialogs';
import { TextArea, TextField } from '@/ui/components/Fields';
import { errorMessage } from '@/ui/components/errors';
import {
  MAX_TAG_DATE, MAX_TAG_DESCRIPTION_LENGTH, MAX_TAG_NAME_LENGTH, MIN_TAG_DATE, type TagField, type TagInput, type TagInputError,
  sameTagInput, tagFieldErrors, tagInputToDraft, validateTagInput,
} from './tagLogic';

function tagInputErrorText(error: TagInputError): string {
  switch (error) {
    case 'nameEmpty':
      return t('tags_error_name_empty');
    case 'nameTooLong':
      return t('tags_error_name_too_long', MAX_TAG_NAME_LENGTH);
    case 'descriptionTooLong':
      return t('tags_error_description_too_long', MAX_TAG_DESCRIPTION_LENGTH);
    case 'dateOutOfRange':
      return t('tags_error_date_range', formatDate(MIN_TAG_DATE), formatDate(MAX_TAG_DATE));
  }
}

const SHEET_BG = 'var(--surface-container-low)';

/** The form of the tag editor, shared by the bottom sheet (phones, tablets) and the pane screen (desktop). */
export interface TagForm {
  isNew: boolean;
  name: string;
  description: string;
  date: LocalDate | null;
  setName: (v: string) => void;
  setDescription: (v: string) => void;
  setDate: (v: LocalDate | null) => void;
  dirty: boolean;
  saving: boolean;
  failure: unknown;
  nameError: string | null;
  descriptionError: string | null;
  dateError: string | null;
  /** Validates and stores the tag; [onSaved] gets the stored one and whether it was created. */
  submit: () => Promise<void>;
}

export function useTagForm(tag: Tag | null, onSaved: (tag: Tag, created: boolean) => void): TagForm {
  const source = useData();
  const isNew = tag === null;
  const [initial] = useState<TagInput>(() => ({ name: tag?.name ?? '', description: tag?.description ?? '', date: tag?.date ?? null }));
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [date, setDate] = useState<LocalDate | null>(initial.date);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<TagField, string>>>({});
  const [failure, setFailure] = useState<unknown>(null);

  const input: TagInput = { name, description, date };
  const dirty = !sameTagInput(input, initial);
  const localErrors = validateTagInput(input);

  const edited = (field: TagField) => {
    if (fieldErrors[field] !== undefined || failure) {
      setFieldErrors(({ [field]: _, ...rest }) => rest);
      setFailure(null);
    }
  };

  const nameLocal = localErrors.name && (attempted || localErrors.name !== 'nameEmpty') ? localErrors.name : undefined;

  const submit = async () => {
    setAttempted(true);
    if (saving || Object.keys(localErrors).length > 0) return;
    const draft = tagInputToDraft(input, isNew);
    setSaving(true);
    setFieldErrors({});
    setFailure(null);
    try {
      const saved = tag ? await source.management.updateTag(tag.id, draft) : await source.management.createTag(draft);
      setSaving(false);
      onSaved(saved, isNew);
    } catch (e) {
      const errors = tagFieldErrors(e);
      setSaving(false);
      setFieldErrors(errors);
      setFailure(Object.keys(errors).length === 0 ? e : null);
    }
  };

  return {
    isNew,
    name,
    description,
    date,
    setName: (v) => {
      setName(v);
      edited('name');
    },
    setDescription: (v) => {
      // The server removes line breaks from descriptions; keep what the user sees equal to what is stored.
      setDescription(v.replace(/\n/g, ' '));
      edited('description');
    },
    setDate: (v) => {
      setDate(v);
      edited('date');
    },
    dirty,
    saving,
    failure,
    nameError: fieldErrors.name ?? (nameLocal ? tagInputErrorText(nameLocal) : null),
    descriptionError: fieldErrors.description ?? (localErrors.description ? tagInputErrorText(localErrors.description) : null),
    dateError: fieldErrors.date ?? (localErrors.date ? tagInputErrorText(localErrors.date) : null),
    submit,
  };
}

/** The fields of the form (name, description, optional date) with the error of a failed save above them. */
export function TagFields({ form, labelBackground }: { form: TagForm; labelBackground?: string }) {
  const { saving, date } = form;
  return (
    <>
      {form.failure ? <InfoBanner tone="error" text={errorMessage(form.failure)} className="mt-8" /> : null}
      <TextField
        label={t('common_name')}
        leadingIcon="Sell"
        value={form.name}
        disabled={saving}
        error={form.nameError}
        autoFocus={form.isNew}
        labelBackground={labelBackground}
        onChange={form.setName}
      />
      <TextArea
        label={t('tags_field_description')}
        leadingIcon="Notes"
        value={form.description}
        disabled={saving}
        error={form.descriptionError}
        rows={2}
        labelBackground={labelBackground}
        onChange={form.setDescription}
      />
      <TextField
        type="date"
        label={t('tags_field_date')}
        leadingIcon="Event"
        value={date ?? ''}
        min={MIN_TAG_DATE}
        max={MAX_TAG_DATE}
        disabled={saving}
        error={form.dateError}
        supportingText={t('tags_field_date_hint')}
        labelBackground={labelBackground}
        onChange={(v) => form.setDate(v && isValidLocalDate(v) ? v : null)}
        trailing={date && !saving ? <IconButton icon="Close" label={t('tags_field_date_clear')} onClick={() => form.setDate(null)} /> : undefined}
      />
    </>
  );
}

/**
 * Bottom sheet that creates ([tag] null) or edits a tag (name, description, optional date). Unsaved changes are
 * confirmed before the sheet closes; while saving it cannot be closed. [onSaved] gets the stored tag; the caller
 * closes the sheet in [onDismiss] / [onSaved].
 */
export function TagEditorSheet({ tag, onSaved, onDismiss }: { tag: Tag | null; onSaved: (tag: Tag, created: boolean) => void; onDismiss: () => void }) {
  const form = useTagForm(tag, onSaved);
  const { isNew, saving } = form;
  const [showDiscard, setShowDiscard] = useState(false);

  const requestClose = () => {
    if (saving) return;
    if (form.dirty) setShowDiscard(true);
    else onDismiss();
  };

  return (
    <>
      <BottomSheet onDismiss={requestClose} blocking={saving}>
        <form
          className="stack gap-8"
          onSubmit={(e) => {
            e.preventDefault();
            void form.submit();
          }}
        >
          <div className="row gap-16" style={{ marginBottom: 12 }}>
            <CircleIcon icon="Sell" size={48} background="var(--primary-container)" color="var(--on-primary-container)" />
            <div className="grow stack" style={{ minWidth: 0 }}>
              <h2 className="title-large" style={{ margin: 0 }}>{t(isNew ? 'tags_editor_new_title' : 'tags_editor_edit_title')}</h2>
              <span className="body-medium on-surface-variant clamp-2">{tag?.name ?? t('tags_editor_new_subtitle')}</span>
            </div>
          </div>
          <TagFields form={form} labelBackground={SHEET_BG} />
          <div className="row gap-8 mt-8" style={{ justifyContent: 'flex-end' }}>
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
        <DiscardTagDialog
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

/** "Zahodit změny?" of the tag editor. */
export function DiscardTagDialog({ onConfirm, onDismiss }: { onConfirm: () => void; onDismiss: () => void }) {
  return (
    <ConfirmDialog
      title={t('tags_discard_title')}
      text={t('tags_discard_text')}
      confirmLabel={t('tags_discard_confirm')}
      dismissLabel={t('tags_keep_editing')}
      destructive
      onConfirm={onConfirm}
      onDismiss={onDismiss}
    />
  );
}

/** Confirmation of deleting [tag]: says that the transactions stay and only lose the tag. */
export function DeleteTagDialog({ tag, busy, onConfirm, onDismiss }: { tag: Tag; busy?: boolean; onConfirm: () => void; onDismiss: () => void }) {
  return (
    <ConfirmDialog
      title={t('tags_delete_title')}
      text={t('tags_delete_text', tag.name)}
      confirmLabel={t('common_delete')}
      destructive
      icon="DeleteOutline"
      busy={busy}
      onConfirm={onConfirm}
      onDismiss={onDismiss}
    />
  );
}

/** Small "calendar icon + date" line of a dated tag. */
export function TagDateLabel({ date }: { date: LocalDate }) {
  return (
    <span className="row label-medium on-surface-variant" style={{ gap: 4 }}>
      <Icon icon="Event" size={14} />
      {formatDate(date)}
    </span>
  );
}

/** A stable colour for a tag name (Android: categoryColor). */
export function tagColor(name: string): string {
  return CHART_PALETTE[stableColorIndex(name, CHART_PALETTE.length)];
}

/** The colour at 18 % on transparent, the tint behind the tag icon. */
export const tint = (color: string) => `color-mix(in srgb, ${color} 18%, transparent)`;
