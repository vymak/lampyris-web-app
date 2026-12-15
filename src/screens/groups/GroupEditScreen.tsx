/*
 * Renaming an object group as a screen (web only): on desktop it opens in the pane beside the group list
 * (/groups/:id/edit), with the same form as the dialog that phones and tablets keep (GroupRenameDialog). After saving
 * the pane shows the group's detail.
 */
import { useRef, useState } from 'react';
import { useParams } from 'react-router';
import type { ObjectGroup } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { t } from '@/i18n/i18n';
import { useEditorGuard } from '@/screens/accounts/editorNavigation';
import { Button } from '@/ui/components/Buttons';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { usePaneExit } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { ErrorState, Skeleton } from '@/ui/components/States';
import { GroupTitleField, useGroupRename, useSelectOnOpen } from './GroupRenameDialog';

interface Loaded {
  group: ObjectGroup;
  otherTitles: string[];
}

export default function GroupEditScreen() {
  const { groupId = '' } = useParams();
  // Another group starts a new form.
  return <GroupEditLoader key={groupId} groupId={groupId} />;
}

function GroupEditLoader({ groupId }: { groupId: string }) {
  const exit = usePaneExit();
  const loaded = useLoad<Loaded>(
    async (s) => {
      const all = await s.management.objectGroups();
      const group = all.find((g) => g.id === groupId);
      if (!group) throw FireflyError.notFound(`object group ${groupId}`);
      return { group, otherTitles: all.filter((g) => g.id !== groupId).map((g) => g.title) };
    },
    [groupId],
  );
  // The form starts from the first load; later silent reloads do not overwrite what the user typed.
  const [initial, setInitial] = useState<Loaded | null>(null);
  if (loaded.state.status === 'success' && !initial) setInitial(loaded.state.data);

  if (initial) return <GroupEditForm loaded={initial} />;
  return (
    <Screen title={t('groups_rename_title')} onClose={() => exit.close(paths.objectGroup(groupId))}>
      {loaded.state.status === 'error' ? (
        <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />
      ) : (
        <div style={{ paddingTop: 8 }} aria-busy="true" aria-label={t('common_loading')}>
          <Skeleton height={56} radius={8} />
        </div>
      )}
    </Screen>
  );
}

function GroupEditForm({ loaded }: { loaded: Loaded }) {
  const { group } = loaded;
  const exit = usePaneExit();
  const snackbar = useSnackbar();
  const [leaving, setLeaving] = useState(false);
  const detail = paths.objectGroup(group.id);
  const leave = () => {
    allowLeave();
    setLeaving(true);
    exit.saved(detail, detail);
  };
  const form = useGroupRename(
    group,
    loaded.otherTitles,
    (updated) => {
      snackbar.show(t('groups_renamed', updated.title));
      leave();
    },
    leave,
  );
  const busy = form.saving || leaving;
  const { blocker, allowLeave } = useEditorGuard(form.dirty && !leaving, busy);
  const wrapper = useRef<HTMLFormElement>(null);
  useSelectOnOpen(wrapper);
  const save = () => void form.submit();
  const close = () => {
    if (!busy) exit.close(detail);
  };

  return (
    <Screen
      title={t('groups_rename_title')}
      subtitle={group.title}
      onClose={close}
      onSaveShortcut={busy ? undefined : save}
      actions={
        <Button variant="tonal" onClick={save} busy={busy} style={{ marginRight: 8 }}>
          {t('common_save')}
        </Button>
      }
    >
      <form
        ref={wrapper}
        className="stack gap-8"
        style={{ paddingTop: 8, paddingBottom: 32 }}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <GroupTitleField form={form} />
      </form>
      {blocker.state === 'blocked' && !busy ? (
        <ConfirmDialog
          title={t('editor_discard_title')}
          text={t('editor_discard_text')}
          confirmLabel={t('editor_discard_confirm')}
          dismissLabel={t('editor_keep_editing')}
          destructive
          onConfirm={() => blocker.proceed()}
          onDismiss={() => blocker.reset()}
        />
      ) : null}
    </Screen>
  );
}
