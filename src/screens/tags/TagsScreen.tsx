/*
 * "Štítky" (Android: ui/tags/TagsScreen.kt): all tags with a search field. The FAB creates a tag in a bottom sheet; a
 * row opens the tag, its menu edits or deletes it (deleting keeps the transactions, they only lose the tag). On desktop
 * (web only) the detail and the editor open in the pane beside the list (MasterDetail).
 */
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import type { Tag } from '@/domain/models';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { t, tp } from '@/i18n/i18n';
import { Button, Fab } from '@/ui/components/Buttons';
import { CircleIcon } from '@/ui/components/Cards';
import { OverflowMenu } from '@/ui/components/Dialogs';
import { SearchField } from '@/ui/components/Fields';
import { useMasterDetail, useMasterSearchParams, useSelectedDetail } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState, Skeleton } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { GROUP_GAP, groupedRadius } from '@/screens/categories/CategoryParts';
import { DeleteTagDialog, TagDateLabel, TagEditorSheet, tagColor, tint } from './TagEditorSheet';
import { filterTags, sortTags } from './tagLogic';

export default function TagsScreen() {
  const navigate = useNavigate();
  const source = useData();
  const snackbar = useSnackbar();
  const [params, setParams] = useMasterSearchParams();
  const md = useMasterDetail();
  const split = !!md?.split;
  const selected = useSelectedDetail();
  const query = params.get('q') ?? '';
  const loaded = useLoad(async (s) => sortTags(await s.firefly.tags()), []);
  const [editor, setEditor] = useState<{ tag: Tag | null; session: number } | null>(null);
  const [deleteTag, setDeleteTag] = useState<Tag | null>(null);
  const [deletingIds, setDeletingIds] = useState<ReadonlySet<string>>(new Set());
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(new Set());

  const setQuery = (q: string) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (q) next.set('q', q);
        else next.delete('q');
        return next;
      },
      { replace: true },
    );

  // Desktop: the editor opens in the pane beside the list; elsewhere in a bottom sheet as on Android.
  const openEditor = (tag: Tag | null) => {
    if (split) navigate(tag ? paths.editTag(tag.id) : paths.newTag());
    else setEditor((e) => ({ tag, session: (e?.session ?? 0) + 1 }));
  };

  /** Deletes [tag] after the user confirmed it; the row disappears as soon as the server confirms. */
  const remove = async (tag: Tag) => {
    if (deletingIds.has(tag.id)) return;
    setDeletingIds((s) => new Set(s).add(tag.id));
    try {
      await source.management.deleteTag(tag.id);
      setDeletedIds((s) => new Set(s).add(tag.id));
      // The deleted tag's detail or editor beside the list goes too.
      if (md?.split && md.selected === tag.id) md.close();
      snackbar.show(t('tags_deleted', tag.name));
    } catch (e) {
      snackbar.show(t('tags_delete_failed', tag.name, errorMessage(e)));
    } finally {
      setDeletingIds((s) => {
        const next = new Set(s);
        next.delete(tag.id);
        return next;
      });
    }
  };

  const tags = useMemo(() => (loaded.data ?? []).filter((tag) => !deletedIds.has(tag.id)), [loaded.data, deletedIds]);
  const filtered = useMemo(() => filterTags(tags, query), [tags, query]);

  return (
    <Screen
      title={t('common_tags')}
      onBack={() => navigate(-1)}
      fab={loaded.state.status === 'success' ? <Fab label={t('tags_new')} onClick={() => openEditor(null)} /> : undefined}
    >
      {loaded.state.status === 'loading' ? (
        <TagsSkeleton />
      ) : loaded.state.status === 'error' ? (
        <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />
      ) : (
        <div className="stack" style={{ paddingTop: 4, paddingBottom: 96 }}>
          {tags.length > 0 ? <SearchField value={query} onChange={setQuery} placeholder={t('tags_search_placeholder')} /> : null}
          {tags.length === 0 ? (
            <EmptyState
              icon="Sell"
              title={t('tags_empty_title')}
              message={t('tags_empty_message')}
              action={
                <Button variant="tonal" icon="Add" onClick={() => openEditor(null)}>
                  {t('tags_new')}
                </Button>
              }
            />
          ) : filtered.length === 0 ? (
            <div style={{ paddingTop: 32 }}>
              <EmptyState icon="SearchOff" title={t('common_empty_search')} message={t('tags_search_empty_message', query.trim())} />
            </div>
          ) : (
            <>
              <h2 className="title-small on-surface-variant" style={{ margin: '16px 4px 8px' }}>
                {tp('tags_count', filtered.length)}
              </h2>
              <div className="stack" style={{ gap: GROUP_GAP }}>
                {filtered.map((tag, i) => (
                  <TagRow
                    key={tag.id}
                    tag={tag}
                    index={i}
                    count={filtered.length}
                    deleting={deletingIds.has(tag.id)}
                    selected={tag.id === selected}
                    onClick={() => navigate(paths.tag(tag.id))}
                    onEdit={() => openEditor(tag)}
                    onDelete={() => setDeleteTag(tag)}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {editor ? (
        <TagEditorSheet
          key={editor.session}
          tag={editor.tag}
          onDismiss={() => setEditor(null)}
          onSaved={(saved, created) => {
            setEditor(null);
            if (created) {
              snackbar.show(t('tags_created', saved.name), { actionLabel: t('tags_open'), onAction: () => navigate(paths.tag(saved.id)) });
            } else {
              snackbar.show(t('tags_updated', saved.name));
            }
          }}
        />
      ) : null}

      {deleteTag ? (
        <DeleteTagDialog
          tag={deleteTag}
          onDismiss={() => setDeleteTag(null)}
          onConfirm={() => {
            const tag = deleteTag;
            setDeleteTag(null);
            void remove(tag);
          }}
        />
      ) : null}
    </Screen>
  );
}

/**
 * One tag: a tinted tag icon, the name, the description and the date. A click opens it; the menu button offers Edit
 * and Delete. While its delete request runs the row is dimmed and shows a progress indicator.
 */
function TagRow({ tag, index, count, deleting, selected, onClick, onEdit, onDelete }: { tag: Tag; index: number; count: number; deleting: boolean; selected: boolean; onClick: () => void; onEdit: () => void; onDelete: () => void }) {
  const color = tagColor(tag.name);
  const description = tag.description?.trim() ? tag.description : null;
  return (
    <div className={`lp-list-item${selected ? ' selected' : ''}`} style={{ ...groupedRadius(index, count), padding: '0 4px 0 0', gap: 0, opacity: deleting ? 0.45 : 1, transition: 'opacity 0.2s' }}>
      <button
        type="button"
        data-row
        className="row gap-16 grow"
        aria-current={selected ? 'true' : undefined}
        disabled={deleting}
        onClick={onClick}
        aria-label={`${tag.name}, ${t('common_open_detail')}`}
        style={{ minHeight: 64, padding: '10px 0 10px 16px', border: 0, background: 'none', color: 'inherit', textAlign: 'left', cursor: deleting ? 'default' : 'pointer', font: 'inherit', minWidth: 0 }}
      >
        <CircleIcon icon="Sell" background={tint(color)} color={color} />
        <span className="lp-list-item-text" style={{ gap: 2 }}>
          <span className="lp-list-item-headline">{tag.name}</span>
          {description ? <span className="lp-list-item-supporting">{description}</span> : null}
          {tag.date ? <TagDateLabel date={tag.date} /> : null}
        </span>
      </button>
      {deleting ? (
        <span className="row" style={{ width: 48, height: 48, justifyContent: 'center' }}>
          <span className="lp-spinner small" role="progressbar" aria-label={t('common_loading')} />
        </span>
      ) : (
        <OverflowMenu
          label={t('tags_row_menu_description', tag.name)}
          items={[
            { label: t('common_edit'), icon: 'Edit', onClick: onEdit },
            { label: t('common_delete'), icon: 'DeleteOutline', onClick: onDelete, danger: true },
          ]}
        />
      )}
    </div>
  );
}

function TagsSkeleton() {
  return (
    <div className="stack" style={{ gap: GROUP_GAP, paddingTop: 8 }} aria-busy="true" aria-label={t('common_loading')}>
      <Skeleton height={56} radius={28} />
      <div style={{ height: 36 }} />
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} height={68} style={groupedRadius(i, 6)} />
      ))}
    </div>
  );
}
