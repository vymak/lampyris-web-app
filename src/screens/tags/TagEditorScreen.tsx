/*
 * The tag editor as a screen (web only): on desktop it opens in the pane beside the tag list (/tags/new,
 * /tags/:id/edit), with the same form as the bottom sheet that phones and tablets keep (TagEditorSheet). After saving
 * the pane shows the tag's detail.
 */
import { useState } from 'react';
import { useParams } from 'react-router';
import type { Tag } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { t } from '@/i18n/i18n';
import { useEditorGuard } from '@/screens/accounts/editorNavigation';
import { Button } from '@/ui/components/Buttons';
import { usePaneExit } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { ErrorState, Skeleton } from '@/ui/components/States';
import { DiscardTagDialog, TagFields, useTagForm } from './TagEditorSheet';

export default function TagEditorScreen() {
  const { tagId } = useParams();
  // Another tag starts a new form.
  return <TagEditorLoader key={tagId ?? 'new'} tagId={tagId ?? null} />;
}

function TagEditorLoader({ tagId }: { tagId: string | null }) {
  const exit = usePaneExit();
  const loaded = useLoad<Tag | null>(
    async (s) => {
      if (!tagId) return null;
      const tag = (await s.firefly.tags()).find((x) => x.id === tagId);
      if (!tag) throw FireflyError.notFound(`tag ${tagId}`);
      return tag;
    },
    [tagId],
  );
  // The form starts from the first load; later silent reloads do not overwrite what the user typed.
  const [initial, setInitial] = useState<{ tag: Tag | null } | null>(null);
  if (loaded.state.status === 'success' && !initial) setInitial({ tag: loaded.state.data });

  if (initial) return <TagEditorForm tag={initial.tag} />;
  return (
    <Screen title={t(tagId ? 'tags_editor_edit_title' : 'tags_editor_new_title')} onClose={() => exit.close(tagId ? paths.tag(tagId) : paths.tags())}>
      {loaded.state.status === 'error' ? (
        <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />
      ) : (
        <div className="stack gap-16" aria-busy="true" aria-label={t('common_loading')} style={{ paddingTop: 8 }}>
          <Skeleton height={56} radius={8} />
          <Skeleton height={80} radius={8} />
          <Skeleton height={56} radius={8} />
        </div>
      )}
    </Screen>
  );
}

function TagEditorForm({ tag }: { tag: Tag | null }) {
  const exit = usePaneExit();
  const snackbar = useSnackbar();
  const [leaving, setLeaving] = useState(false);
  const form = useTagForm(tag, (saved, created) => {
    allowLeave();
    setLeaving(true);
    snackbar.show(t(created ? 'tags_created' : 'tags_updated', saved.name));
    exit.saved(paths.tag(saved.id), paths.tag(saved.id));
  });
  const busy = form.saving || leaving;
  const { blocker, allowLeave } = useEditorGuard(form.dirty && !leaving, busy);
  const save = () => void form.submit();
  const close = () => {
    if (!busy) exit.close(tag ? paths.tag(tag.id) : paths.tags());
  };

  return (
    <Screen
      title={t(form.isNew ? 'tags_editor_new_title' : 'tags_editor_edit_title')}
      subtitle={tag?.name}
      onClose={close}
      onSaveShortcut={busy ? undefined : save}
      actions={
        <Button variant="tonal" onClick={save} busy={busy} style={{ marginRight: 8 }}>
          {t('common_save')}
        </Button>
      }
    >
      <form
        className="stack gap-8"
        style={{ paddingTop: 8, paddingBottom: 32 }}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <TagFields form={form} />
      </form>
      {blocker.state === 'blocked' && !busy ? <DiscardTagDialog onConfirm={() => blocker.proceed()} onDismiss={() => blocker.reset()} /> : null}
    </Screen>
  );
}
