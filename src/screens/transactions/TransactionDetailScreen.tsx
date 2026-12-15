/*
 * One transaction group with all its splits (Android: ui/transactions/TransactionDetailScreen.kt +
 * TransactionDetailViewModel.kt): amount, type, title and date in the header, a card per split (asset, liability,
 * expense and revenue accounts, the category and the budget open their detail), below them the attachments of all
 * splits and the links to other transactions. The top bar edits, duplicates and deletes it. With a Google AI Studio key
 * "Vytěžit" on an image or PDF attachment opens the edit of the transaction filled from it (after the receipt consent).
 */
import { useState, useRef } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { useAi, useAiReady } from '@/app/ai';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { isFireflyError } from '@/domain/errors';
import type { Attachment } from '@/domain/models';
import { displayTitle, groupType, isSplit } from '@/domain/transactions';
import { Screen, useDocumentTitle, useScrolledPast } from '@/ui/components/Screen';
import { useMasterDetail } from '@/ui/components/MasterDetail';
import { Button, IconButton } from '@/ui/components/Buttons';
import { ConfirmDialog, OverflowMenu } from '@/ui/components/Dialogs';
import { MAX_TEMPLATES_PER_SOURCE, addTemplate, dataSourceKey, templateOf } from '@/screens/templates/templateStore';
import { TemplateNameDialog } from '@/screens/templates/TemplateItems';
import { AiConsentDialog } from '@/screens/editor/AiConsentDialogs';
import { extractNavigationState } from '@/screens/editor/extractRequest';
import { EmptyState, ErrorState } from '@/ui/components/States';
import { useSnackbar } from '@/ui/components/Snackbar';
import { errorMessage } from '@/ui/components/errors';
import { t } from '@/i18n/i18n';
import { canDuplicate, titleOf } from './detail';
import { DetailHeader, DetailSkeleton, SplitCard, type DetailNavigation } from './DetailParts';
import { AttachmentsSection, useAttachments } from './AttachmentsSection';
import { canExtractAttachment } from './attachments';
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

  // While (and after) the transaction is deleted, the writes elsewhere must not reload it: it would only answer 404.
  const goneRef = useRef(false);
  const skipReload = () => goneRef.current;
  const loaded = useLoad((s) => s.firefly.transaction(transactionId), [transactionId], { skipReload });
  const group = loaded.data;
  const attachments = useAttachments(transactionId, group, skipReload);
  const links = useTransactionLinks(group);

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [linkEditorOpen, setLinkEditorOpen] = useState(false);
  const ai = useAi();
  const aiReady = useAiReady();
  /** The attachment "Vytěžit" was clicked for while the receipt consent is open. */
  const [extractConsentFor, setExtractConsentFor] = useState<Attachment | null>(null);

  // The title moves into the top bar once the header has scrolled away (the window, or the pane on desktop).
  const titleInBar = useScrolledPast(HEADER_SCROLL_THRESHOLD);

  const title = group ? titleOf(group) : null;
  useDocumentTitle(title ?? t('common_transactions'));
  const masterDetail = useMasterDetail();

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
    goneRef.current = true;
    source.firefly
      .deleteTransaction(transactionId)
      .catch((e: unknown) => {
        // Already gone (deleted elsewhere): the result is the same.
        if (!(isFireflyError(e) && e.kind === 'notFound')) throw e;
      })
      .then(() => {
        setDeleting(false);
        // Beside the list (desktop) the pane is cleared; elsewhere back to where the detail was opened from.
        if (masterDetail?.split) masterDetail.close();
        else leave();
        snackbar.show(t('web_transactions_deleted'));
      })
      .catch((e: unknown) => {
        goneRef.current = false;
        setDeleting(false);
        snackbar.show(errorMessage(e));
      });
  };

  /** Opens the edit of this transaction, which reads [attachment] with the AI and fills the form from it. */
  const openExtract = (attachment: Attachment) => {
    if (deleting || attachments.busy) return;
    navigate(paths.editTransaction(transactionId), {
      state: extractNavigationState({ id: attachment.id, name: attachment.filename, mime: attachment.mime }),
    });
  };

  /** "Vytěžit": the receipt consent first (once), then the editor. */
  const extract = (attachment: Attachment) => {
    if (ai.getSettings().consentGiven) openExtract(attachment);
    else setExtractConsentFor(attachment);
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
          <AttachmentsSection
            group={group}
            controller={attachments}
            enabled={!deleting}
            extractFor={(a) => (canExtractAttachment(a, groupType(group), aiReady) ? () => extract(a) : null)}
          />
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

      {extractConsentFor && group ? (
        // The receipt consent covers attachments read with "Vytěžit" (the notice names photos and PDFs).
        <AiConsentDialog
          onAgree={() => {
            const attachment = extractConsentFor;
            setExtractConsentFor(null);
            // Stored before the editor opens: it reads the attachment only with the consent given.
            void ai.setConsent(true).then(() => openExtract(attachment), () => undefined);
          }}
          onDismiss={() => setExtractConsentFor(null)}
        />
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
