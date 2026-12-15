/*
 * Shared field for every editor that can put an object (account, category, piggy bank, subscription) into an object
 * group (Android: ui/groups/ObjectGroupField.kt): free text with a dropdown of the existing groups, filtered as the
 * user types, and a clear button. Saving the object with a title that matches no group creates that group; the field
 * says so in its supporting text. [value] is the group title; an empty value means "no group".
 *
 * The groups are loaded once per field; when that fails the field still works as plain text.
 */
import { useEffect, useState } from 'react';
import type { ObjectGroup } from '@/domain/models';
import { useData } from '@/app/data';
import { t } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/components/Buttons';
import { AutocompleteField } from '@/ui/components/Fields';
import { MAX_GROUP_TITLE_LENGTH, groupSuggestions, isNewGroupTitle } from './groupTitle';

/** The user's object groups, or null while they load or when loading failed. */
function useObjectGroups(): ObjectGroup[] | null {
  const source = useData();
  const [groups, setGroups] = useState<ObjectGroup[] | null>(null);
  useEffect(() => {
    let alive = true;
    source.management.objectGroups().then(
      (g) => alive && setGroups(g),
      () => alive && setGroups(null),
    );
    return () => {
      alive = false;
    };
  }, [source]);
  return groups;
}

export function ObjectGroupField({
  value,
  onChange,
  disabled,
  error,
  labelBackground,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  error?: string | null;
  labelBackground?: string;
}) {
  const groups = useObjectGroups();
  const isNew = isNewGroupTitle(groups, value);
  return (
    <AutocompleteField
      label={t('groups_field_label')}
      leadingIcon="Workspaces"
      value={value}
      disabled={disabled}
      error={error}
      labelBackground={labelBackground}
      maxLength={MAX_GROUP_TITLE_LENGTH}
      onChange={(v) => onChange(v.slice(0, MAX_GROUP_TITLE_LENGTH))}
      suggest={async (query) => {
        const q = query.trim();
        const list = groupSuggestions(groups ?? [], q);
        // Nothing to offer when the only suggestion is the group that is already typed in.
        if (list.length === 1 && list[0].title === q) return [];
        return list.map((g) => ({ key: g.id, label: g.title, icon: g.title === q ? 'Check' : 'Workspaces' }));
      }}
      onSelect={(item) => onChange(item.label)}
      trailing={value && !disabled ? <IconButton icon="Close" label={t('groups_field_clear')} onClick={() => onChange('')} /> : undefined}
      supportingText={
        isNew ? (
          <span className="row gap-4">
            <Icon icon="AddCircleOutline" size={14} />
            {t('groups_field_new_group')}
          </span>
        ) : undefined
      }
    />
  );
}
