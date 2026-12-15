/*
 * One transaction group with all its splits (Android: ui/transactions/TransactionDetailScreen.kt +
 * TransactionDetailViewModel.kt): amount, type, title and date in the header, a card per split (asset, liability,
 * expense and revenue accounts, the category and the budget open their detail), below them the attachments of all
 * splits and the links to other transactions. The top bar edits, duplicates and deletes it.
 */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { isFireflyError } from '@/domain/errors';
import { displayTitle, groupType, isSplit } from '@/domain/transactions';
import { Screen } from '@/ui/components/Screen';
import { Button, IconButton } from '@/ui/components/Buttons';
import { ConfirmDialog, OverflowMenu } from '@/ui/components/Dialogs';
import { MAX_TEMPLATES_PER_SOURCE, addTemplate, dataSourceKey, templateOf } from '@/screens/templates/templateStore';
import { TemplateNameDialog } from '@/screens/templates/TemplateItems';
import { EmptyState, ErrorState } from '@/ui/components/States';
import { useSnackbar } from '@/ui/components/Snackbar';
import { errorMessage } from '@/ui/components/errors';
import { t } from '@/i18n/i18n';
import { canDuplicate, titleOf } from './detail';
import { DetailHeader, DetailSkeleton, SplitCard, type DetailNavigation } from './DetailParts';
import { AttachmentsSection, useAttachments } from './AttachmentsSection';
import { LinksSection, useTransactionLinks } from './LinksSection';
import { LinkEditorDialog } from './LinkEditorDialog';

/** Scroll distance after which the title moves into the top bar (the header has scrolled away). */
const HEADER_SCROLL_THRESHOLD = 136;

export default function TransactionDetailScreen() {
  const { transactionId = '' } = useParams();
  // A linked transaction opens on the same route: start with fresh state (attachments, links, dialogs).
  return <TransactionDetail key={transactionId} transactionId={transactionId} />;
}

function TransactionDetail({ transactionId }: { transactionId: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  const source = useData();
  const snackbar = useSnackbar();

  const loaded = useLoad((s) => s.firefly.transaction(transactionId), [transactionId]);
  const group = loaded.data;
  const attachments = useAttachments(transactionId, group);
  const links = useTransactionLinks(group);

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [linkEditorOpen, setLinkEditorOpen] = useState(false);

  // The title moves into the top bar once the header has scrolled away.
  const [titleInBar, setTitleInBar] = useState(false);
  useEffect(() => {
    const onScroll = () => setTitleInBar(window.scrollY > HEADER_SCROLL_THRESHOLD);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const title = group ? titleOf(group) : null;
  useEffect(() => {
    document.title = `${title ?? t('common_transactions')} · Lampyris`;
  }, [title]);

  // Leaving during a delete or an upload would leave it half-way: the back arrow waits.
  const blocked = deleting || attachments.uploading != null;
  const canGoBack = location.key !== 'default';
  const leave = () => {
    if (canGoBack) navigate(-1);
    else navigate(paths.transactions(), { replace: true });
  };
  const back = () => {
    if (!blocked) leave();
  };

  const remove = () => {
    if (deleting || attachments.busy) return;
    setDeleting(true);
    source.firefly
      .deleteTransaction(transactionId)
      .catch((e: unknown) => {
        // Already gone (deleted elsewhere): the result is the same.
        if (!(isFireflyError(e) && e.kind === 'notFound')) throw e;
      })
      .then(() => {
        setDeleting(false);
        leave();
        snackbar.show(t('web_transactions_deleted'));
      })
      .catch((e: unknown) => {
        setDeleting(false);
        snackbar.show(errorMessage(e));
      });
  };

  const navigation: DetailNavigation = {
    onOpenAccount: (id) => navigate(paths.account(id)),
    onOpenCategory: (id) => navigate(paths.category(id)),
    onOpenBudget: (id) => navigate(paths.budget(id)),
  };

  const actionsEnabled = group != null && !deleting && !attachments.uploading;
  const state = loaded.state;
  const [saveTemplate, setSaveTemplate] = useState(false);
  const onSaveTemplate = (name: string) => {
    setSaveTemplate(false);
    const template = group ? templateOf(group, name) : null;
    if (!template) return;
    const result = addTemplate(template);
    if (result === 'ADDED') snackbar.show(t('templates_saved', name.trim()));
    else if (result === 'FULL') snackbar.show(t('templates_limit', MAX_TEMPLATES_PER_SOURCE));
  };
  const notFound = state.status === 'error' && isFireflyError(state.error) && state.error.kind === 'notFound';

  return (
    <Screen
      title={
        group && titleInBar ? (
          title
        ) : (
          <span className="sr-only">{title ?? t('common_transactions')}</span>
        )
      }
      onBack={back}
      actions={
        group ? (
          <>
            <IconButton icon="Edit" label={t('common_edit')} tone="on-surface" disabled={!actionsEnabled} onClick={() => navigate(paths.editTransaction(group.id))} />
            {actionsEnabled ? (
              <OverflowMenu
                items={[
                  canDuplicate(groupType(group)) && {
                    label: t('common_duplicate'),
                    icon: 'ContentCopy',
                    onClick: () => navigate(paths.newTransaction({ duplicateOf: group.id })),
                  },
                  canDuplicate(groupType(group)) && dataSourceKey() !== null && {
                    label: t('templates_save'),
                    icon: 'BookmarkAdd',
                    onClick: () => setSaveTemplate(true),
                  },
                  { label: t('common_delete'), icon: 'DeleteOutline', danger: true, onClick: () => setConfirmDelete(true) },
                ]}
              />
            ) : (
              <IconButton icon="MoreVert" label={t('common_more_options')} tone="on-surface" disabled />
            )}
          </>
        ) : undefined
      }
    >
      <div style={{ height: 4, margin: '0 -16px' }}>{blocked ? <div className="lp-linear-progress" /> : null}</div>

      {state.status === 'loading' ? <DetailSkeleton /> : null}
      {notFound ? (
        <EmptyState
          icon="SearchOff"
          title={t('tx_detail_not_found_title')}
          message={t('tx_detail_not_found_message')}
          action={<Button variant="tonal" onClick={leave}>{t('common_back')}</Button>}
        />
      ) : null}
      {state.status === 'error' && !notFound ? <ErrorState error={state.error} onRetry={() => { loaded.reload(); attachments.list.reload(); }} /> : null}

      {group ? (
        <div className="stack gap-12" style={{ paddingTop: 8 }}>
          <DetailHeader group={group} />
          {group.splits.map((split, index) => (
            <SplitCard key={split.journalId || index} split={split} index={index} count={group.splits.length} navigation={navigation} />
          ))}
          <AttachmentsSection group={group} controller={attachments} enabled={!deleting} />
          <LinksSection
            group={group}
            controller={links}
            enabled={!deleting}
            onOpen={(id) => navigate(paths.transaction(id))}
            onAdd={() => {
              if (!deleting) setLinkEditorOpen(true);
            }}
          />
          <p className="label-medium on-surface-variant" style={{ textAlign: 'center', margin: 0, paddingTop: 8, userSelect: 'text' }}>
            {t('tx_detail_id', group.id)}
          </p>
        </div>
      ) : null}

      {confirmDelete && group ? (
        <ConfirmDialog
          title={t('tx_detail_delete_title')}
          text={isSplit(group) ? t('tx_detail_delete_text_split', titleOf(group), group.splits.length) : t('tx_detail_delete_text', titleOf(group))}
          confirmLabel={t('common_delete')}
          destructive
          icon="DeleteOutline"
          onDismiss={() => setConfirmDelete(false)}
          onConfirm={() => {
            setConfirmDelete(false);
            remove();
          }}
        />
      ) : null}

      {linkEditorOpen && group ? (
        <LinkEditorDialog
          ownGroup={group}
          existingLinks={links.state.rows?.map((r) => r.link) ?? []}
          linkTypes={links.linkTypes}
          onClose={() => setLinkEditorOpen(false)}
          onCreated={(row) => {
            setLinkEditorOpen(false);
            links.addRow(row);
          }}
          onWriteOutcomeUnknown={links.reload}
        />
      ) : null}
      {saveTemplate && group ? (
        <TemplateNameDialog title={t('templates_save_title')} text={t('templates_save_text')} initial={displayTitle(group)} onConfirm={onSaveTemplate} onDismiss={() => setSaveTemplate(false)} />
      ) : null}
    </Screen>
  );
}
