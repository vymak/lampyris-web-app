/*
 * Detail of one tag (Android: ui/tags/TagDetailScreen.kt): name, description and date in a header card and all
 * transactions with the tag (paged, newest first). The top bar edits the tag (bottom sheet; on desktop the editor
 * screen in the pane) or deletes it after a confirmation, then goes back (on desktop the pane clears).
 */
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useData, useInView, useLoad, usePagedTransactions } from '@/app/data';
import { paths } from '@/app/paths';
import { FireflyError } from '@/domain/errors';
import { t } from '@/i18n/i18n';
import { IconButton } from '@/ui/components/Buttons';
import { CircleIcon, SectionHeader } from '@/ui/components/Cards';
import { useMasterDetail, usePaneExit } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState, Skeleton, SkeletonList } from '@/ui/components/States';
import { DayGroupedTransactions } from '@/ui/components/TransactionList';
import { errorMessage } from '@/ui/components/errors';
import { PagingFooter, UpdatingIndicator } from '@/screens/categories/CategoryParts';
import { DeleteTagDialog, TagDateLabel, TagEditorSheet, tagColor, tint } from './TagEditorSheet';

export default function TagDetailScreen() {
  const { tagId = '' } = useParams();
  const navigate = useNavigate();
  const source = useData();
  const snackbar = useSnackbar();
  const [editorSession, setEditorSession] = useState<number | null>(null);
  const split = !!useMasterDetail()?.split;
  const exit = usePaneExit();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loaded = useLoad(async (s) => {
    const tag = (await s.firefly.tags()).find((x) => x.id === tagId);
    if (!tag) throw FireflyError.notFound(`tag ${tagId}`);
    return tag;
  }, [tagId]);
  const transactions = usePagedTransactions((s, page) => s.management.tagTransactions(tagId, page), [tagId]);
  const moreRef = useInView(transactions.loadMore, transactions.status === 'success' && transactions.hasMore && !transactions.loadingMore && !transactions.moreError && !deleting);

  const tag = loaded.data;

  const remove = async () => {
    if (deleting || !tag) return;
    setDeleting(true);
    try {
      await source.management.deleteTag(tag.id);
      exit.deleted(paths.tags());
    } catch (e) {
      setDeleting(false);
      snackbar.show(t('tags_delete_failed_short', errorMessage(e)));
    }
  };

  const enabled = !!tag && !deleting;
  return (
    <Screen
      title={tag?.name ?? t('tags_detail_title')}
      onBack={deleting ? undefined : () => navigate(-1)}
      actions={
        <>
          <IconButton
            icon="Edit"
            label={t('common_edit')}
            tone="on-surface"
            disabled={!enabled}
            onClick={() => (split ? navigate(paths.editTag(tagId), { state: { fromDetail: true } }) : setEditorSession((n) => (n ?? 0) + 1))}
          />
          <IconButton icon="DeleteOutline" label={t('common_delete')} tone="on-surface" disabled={!enabled} onClick={() => setConfirmDelete(true)} />
        </>
      }
    >
      <UpdatingIndicator visible={deleting} />
      {loaded.state.status === 'loading' ? (
        <div style={{ paddingTop: 8 }}>
          <Skeleton height={112} radius={28} />
          <div style={{ height: 24 }} />
          <SkeletonList rows={6} />
        </div>
      ) : loaded.state.status === 'error' ? (
        <ErrorState error={loaded.state.error} onRetry={() => { loaded.reload(); transactions.reload(); }} />
      ) : tag ? (
        <div style={{ paddingTop: 8, paddingBottom: 24, opacity: deleting ? 0.5 : 1, transition: 'opacity 0.2s' }}>
          <TagHeaderCard name={tag.name} description={tag.description} date={tag.date} />
          <div className="mt-16">
            <SectionHeader title={t('common_transactions')} />
          </div>
          {transactions.status === 'loading' ? (
            <SkeletonList rows={6} />
          ) : transactions.status === 'error' ? (
            <ErrorState error={transactions.error} onRetry={transactions.reload} />
          ) : transactions.items.length === 0 && !transactions.hasMore ? (
            <EmptyState icon="ReceiptLong" title={t('common_empty_transactions')} message={t('tags_detail_empty_message')} />
          ) : (
            <>
              <DayGroupedTransactions groups={transactions.items} onOpen={(id) => navigate(paths.transaction(id))} showDayTotals={false} />
              <div ref={moreRef} />
              <PagingFooter loading={transactions.loadingMore} error={transactions.moreError} onRetry={transactions.loadMore} />
            </>
          )}
        </div>
      ) : null}

      {editorSession !== null && tag ? (
        <TagEditorSheet
          key={editorSession}
          tag={tag}
          onDismiss={() => setEditorSession(null)}
          onSaved={(saved) => {
            setEditorSession(null);
            snackbar.show(t('tags_updated', saved.name));
          }}
        />
      ) : null}

      {confirmDelete && tag ? (
        <DeleteTagDialog
          tag={tag}
          onDismiss={() => setConfirmDelete(false)}
          onConfirm={() => {
            setConfirmDelete(false);
            void remove();
          }}
        />
      ) : null}
    </Screen>
  );
}

/** Name, description and date of the tag on a tonal card. */
function TagHeaderCard({ name, description, date }: { name: string; description: string | null; date: string | null }) {
  const color = tagColor(name);
  return (
    <div className="lp-card" style={{ borderRadius: 'var(--shape-xl)', padding: 20 }}>
      <div className="row gap-16" style={{ alignItems: 'flex-start' }}>
        <CircleIcon icon="Sell" size={56} background={tint(color)} color={color} />
        <div className="grow stack" style={{ gap: 6, minWidth: 0 }}>
          <span className="title-large" style={{ overflowWrap: 'anywhere' }}>{name}</span>
          <span className="body-medium on-surface-variant">{description?.trim() ? description : t('tags_detail_no_description')}</span>
          {date ? <TagDateLabel date={date} /> : null}
        </div>
      </div>
    </div>
  );
}
