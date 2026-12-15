/*
 * The category editor as a screen (web only): on desktop it opens in the pane beside the category list
 * (/categories/new, /categories/:id/edit), with the same form as the bottom sheet that phones and tablets keep
 * (CategoryEditorSheet). After saving the pane shows the category's detail.
 */
import { useState } from 'react';
import { useParams } from 'react-router';
import type { Category } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { thisMonth } from '@/domain/period';
import { useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { t } from '@/i18n/i18n';
import { useEditorGuard } from '@/screens/accounts/editorNavigation';
import { Button } from '@/ui/components/Buttons';
import { usePaneExit } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { ErrorState, Skeleton } from '@/ui/components/States';
import { CategoryFields, DiscardCategoryDialog, useCategoryForm } from './CategoryEditorSheet';

export default function CategoryEditorScreen() {
  const { categoryId } = useParams();
  // Another category starts a new form.
  return <CategoryEditorLoader key={categoryId ?? 'new'} categoryId={categoryId ?? null} />;
}

function CategoryEditorLoader({ categoryId }: { categoryId: string | null }) {
  const exit = usePaneExit();
  const loaded = useLoad<Category | null>(
    async (s) => {
      if (!categoryId) return null;
      const month = thisMonth();
      const category = (await s.firefly.categories(month.start, month.end)).find((c) => c.id === categoryId);
      if (!category) throw FireflyError.notFound(`category ${categoryId}`);
      return category;
    },
    [categoryId],
  );
  // The form starts from the first load; later silent reloads do not overwrite what the user typed.
  const [initial, setInitial] = useState<{ category: Category | null } | null>(null);
  if (loaded.state.status === 'success' && !initial) setInitial({ category: loaded.state.data });

  if (initial) return <CategoryEditorForm category={initial.category} />;
  return (
    <Screen title={t(categoryId ? 'categories_editor_edit_title' : 'categories_editor_new_title')} onClose={() => exit.close(categoryId ? paths.category(categoryId) : paths.categories())}>
      {loaded.state.status === 'error' ? (
        <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />
      ) : (
        <div className="stack gap-16" aria-busy="true" aria-label={t('common_loading')} style={{ paddingTop: 8 }}>
          <Skeleton height={56} radius={8} />
          <Skeleton height={96} radius={8} />
          <Skeleton height={56} radius={8} />
        </div>
      )}
    </Screen>
  );
}

function CategoryEditorForm({ category }: { category: Category | null }) {
  const exit = usePaneExit();
  const snackbar = useSnackbar();
  const [leaving, setLeaving] = useState(false);
  const form = useCategoryForm(category, (saved, created) => {
    allowLeave();
    setLeaving(true);
    snackbar.show(t(created ? 'categories_created' : 'categories_updated', saved.name));
    exit.saved(paths.category(saved.id), paths.category(saved.id));
  });
  const busy = form.saving || leaving;
  const { blocker, allowLeave } = useEditorGuard(form.dirty && !leaving, busy);
  const save = () => void form.submit();
  const close = () => {
    if (!busy) exit.close(category ? paths.category(category.id) : paths.categories());
  };

  return (
    <Screen
      title={t(form.isNew ? 'categories_editor_new_title' : 'categories_editor_edit_title')}
      subtitle={category?.name}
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
        <CategoryFields form={form} />
      </form>
      {blocker.state === 'blocked' && !busy ? (
        <DiscardCategoryDialog onConfirm={() => blocker.proceed()} onDismiss={() => blocker.reset()} />
      ) : null}
    </Screen>
  );
}
