/*
 * Full-screen editor of a transaction (Android: ui/editor/TransactionEditorScreen.kt): a new one
 * (/transactions/new?type=&account=&template=), a copy (?duplicate=id) or an existing one (/transactions/:id/edit).
 * The X closes (unsaved changes are confirmed, also for the browser's back and closing the tab), "Uložit" saves and
 * opens the saved transaction. With a Google AI Studio key the AI row ("Z účtenky", "Zadat větou", EditorAi.tsx) sits
 * under the amount; ?start=RECEIPT|SENTENCE opens it right away, and "Vytěžit" in the transaction detail opens the
 * edit with the attachment to read in the navigation state (extractRequest.ts).
 */
import { useEffect, useRef, useState } from 'react';
import { useBlocker, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { paths } from '@/app/paths';
import { useSettings } from '@/data/settings';
import type { TransactionType } from '@/domain/models';
import { formatNumber } from '@/format/money';
import { t, tp } from '@/i18n/i18n';
import { Button, IconButton } from '@/ui/components/Buttons';
import { InfoBanner } from '@/ui/components/Cards';
import { BottomSheet, ConfirmDialog } from '@/ui/components/Dialogs';
import { SegmentedButtons, TextArea, TextField } from '@/ui/components/Fields';
import { MoneyText } from '@/ui/components/Money';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { ErrorState, Skeleton } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { transactionTypeIcon, transactionTypeLabel } from '@/ui/components/labels';
import { TemplateListRow } from '@/screens/templates/TemplateItems';
import { dataSourceKey, useTemplates } from '@/screens/templates/templateStore';
import { useAi, useAiSettings } from '@/app/ai';
import { isAiReady } from '@/domain/ai';
import { AttachmentsSection, UploadFailureDialog, UploadProgressBar } from './EditorAttachments';
import { AiConsentDialog } from './AiConsentDialogs';
import { AiBlock, parseAutoStart, type EditorAutoStart } from './EditorAi';
import { extractRequestOf } from './extractRequest';
import { scannableKind } from './receiptLogic';
import { useFileDrop, usePasteFiles } from '@/screens/receipts/fileDrop';
import {
  AccountPickerField, AccountPickerSheet, BudgetField, CalculatorAmountField, CounterpartyField, DateTimeFields, EditorSection,
  ForeignAmountSection, HeroAmountField, SECTION_BG, SubscriptionChip, SuggestField, TagsField, TotalHero, useFocusWithin,
} from './EditorFields';
import { EDITABLE_TYPES, fieldKey, foreignRequired, formTotal, isFullyEditable, isSplitForm, type EditorField, type SplitForm } from './editorLogic';
import {
  assetCurrencyOf, isAiBusy, useTransactionEditor, type EditorParams, type EditorState, type TransactionEditor,
} from './useTransactionEditor';
import './editor.css';

export default function TransactionEditorScreen() {
  const { transactionId } = useParams();
  const [search] = useSearchParams();
  const params: EditorParams = {
    transactionId: transactionId ?? null,
    initialType: search.get('type'),
    initialAccountId: search.get('account'),
    duplicateOf: search.get('duplicate'),
    templateId: search.get('template'),
  };
  const autoStart = parseAutoStart(search.get('start'));
  // Other parameters are another editor (like another ViewModel key on Android).
  return <TransactionEditorContent key={JSON.stringify(params)} params={params} autoStart={autoStart} />;
}

function editorTitle(state: EditorState): string {
  switch (state.mode) {
    case 'EDIT':
      return t('editor_title_edit');
    case 'DUPLICATE':
      return t('editor_title_duplicate');
    default:
      switch (state.form.type) {
        case 'WITHDRAWAL':
          return t('editor_title_new_withdrawal');
        case 'DEPOSIT':
          return t('editor_title_new_deposit');
        case 'TRANSFER':
          return t('editor_title_new_transfer');
        default:
          return t('editor_title_new');
      }
  }
}

function TransactionEditorContent({ params, autoStart }: { params: EditorParams; autoStart: EditorAutoStart | null }) {
  const navigate = useNavigate();
  const location = useLocation();
  const aiSettings = useAiSettings();
  const snackbar = useSnackbar();
  /** Set right before the editor navigates away on purpose (saved, discard confirmed): no confirmation then. */
  const leaving = useRef(false);
  const editorRef = useRef<TransactionEditor | null>(null);
  const hasHistory = location.key !== 'default';

  const editor = useTransactionEditor(params, {
    saved: (id) => {
      leaving.current = true;
      snackbar.show(t('common_saved'));
      // A new (or copied) transaction opens its detail; an edit returns to the detail, which reloads.
      if (params.transactionId !== null && hasHistory) navigate(-1);
      else navigate(paths.transaction(id), { replace: true });
    },
    message: (text, long) => snackbar.show(text, { durationMs: long ? 8000 : 4000 }),
    failure: (error) => snackbar.show(errorMessage(error), { durationMs: 8000 }),
    templateApplied: (name, missing) =>
      snackbar.show(t(missing ? 'templates_applied_missing' : 'templates_applied', name), {
        actionLabel: t('common_undo'),
        onAction: () => editorRef.current?.onTemplateUndo(),
        durationMs: missing ? 10000 : 6000,
      }),
  });
  editorRef.current = editor;
  const { state, stateRef } = editor;

  // A template from the URL (the Templates screen) fills the form once it is loaded, after the default account.
  const templateRequested = useRef(false);
  useEffect(() => {
    if (!params.templateId || templateRequested.current) return;
    templateRequested.current = true;
    void editor.requestTemplate(params.templateId);
  }, [editor, params.templateId]);

  // "Vytěžit" from the transaction detail (the receipt consent was given there): read once, then dropped from the
  // history entry so a reload does not send the attachment again.
  const extractRequest = useRef(extractRequestOf(location.state));
  useEffect(() => {
    const request = extractRequest.current;
    if (!request) return;
    extractRequest.current = null;
    navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
    if (isAiReady(aiSettings) && aiSettings.consentGiven) editor.onScanStoredAttachment(request);
    // Once per editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Focus the amount of a new transaction or of an added split.
  useEffect(() => {
    const key = state.focusRequest;
    if (key === null || state.load !== 'success') return;
    const frame = requestAnimationFrame(() => {
      document.querySelector<HTMLInputElement>(`input[data-amount-key="${key}"]`)?.focus();
      editor.onFocusRequestHandled();
    });
    return () => cancelAnimationFrame(frame);
  }, [editor, state.focusRequest, state.load]);

  // Closing the tab or reloading with unsaved changes asks the browser's own question.
  const guard = state.dirty || state.saving;
  useEffect(() => {
    if (!guard) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (leaving.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [guard]);

  // Leaving inside the app (X, browser back, a link) with unsaved changes is confirmed; while saving it is refused.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      !leaving.current &&
      (stateRef.current.dirty || stateRef.current.saving) &&
      (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search),
  );
  useEffect(() => {
    if (blocker.state === 'blocked' && stateRef.current.saving) blocker.reset();
  }, [blocker, stateRef]);

  const close = () => {
    if (stateRef.current.saving) return;
    if (hasHistory) navigate(-1);
    else navigate(params.transactionId !== null ? paths.transaction(params.transactionId) : paths.dashboard(), { replace: true });
  };

  const saveButton = (
    <Button
      variant={state.canSave || state.saving ? 'tonal' : 'outlined'}
      className="ed-save"
      onClick={editor.onSave}
      disabled={!state.canSave}
      busy={state.saving}
      aria-label={state.saving ? t('common_saving') : undefined}
      style={{ marginRight: 8 }}
    >
      {t('common_save')}
    </Button>
  );

  return (
    // Keyboard shortcuts (src/screens/palette): Ctrl+Enter saves like the Save button, only while it is enabled.
    <Screen title={editorTitle(state)} onClose={close} actions={saveButton} onSaveShortcut={state.canSave ? editor.onSave : undefined}>
      {state.load === 'loading' ? (
        <div className="ed-form" aria-busy="true" aria-label={t('common_loading')}>
          <Skeleton height={48} radius={24} />
          <Skeleton height={140} radius={28} />
          <Skeleton height={280} radius={16} />
          <Skeleton height={200} radius={16} />
        </div>
      ) : state.load === 'error' ? (
        <ErrorState error={state.loadError} onRetry={editor.retryLoad} />
      ) : (
        <EditorForm editor={editor} autoStart={autoStart} />
      )}

      {state.picker ? (
        <AccountPickerSheet
          picker={state.picker}
          title={t(state.picker.target === 'DESTINATION' || state.form.type === 'DEPOSIT' ? 'editor_to_account' : 'editor_from_account')}
          selectedId={state.picker.target === 'DESTINATION' ? state.form.destination.id : state.form.asset.id}
          onQueryChange={editor.onAccountPickerQueryChange}
          onPick={editor.onAccountPick}
          onRetry={editor.onAccountPickerRetry}
          onDismiss={editor.onAccountPickerDismiss}
        />
      ) : null}
      {state.upload ? <UploadProgressBar current={state.upload.current} total={state.upload.total} /> : null}
      {state.uploadFailure ? <UploadFailureDialog failed={state.uploadFailure.failed} onConfirm={editor.onUploadFailureAcknowledged} /> : null}
      {blocker.state === 'blocked' && !state.saving ? (
        <ConfirmDialog
          title={t('editor_discard_title')}
          text={t('editor_discard_text')}
          confirmLabel={t('editor_discard_confirm')}
          dismissLabel={t('editor_keep_editing')}
          destructive
          onConfirm={() => {
            leaving.current = true;
            blocker.proceed();
          }}
          onDismiss={() => blocker.reset()}
        />
      ) : null}
    </Screen>
  );
}

function EditorForm({ editor, autoStart }: { editor: TransactionEditor; autoStart: EditorAutoStart | null }) {
  const { state } = editor;
  const ai = useAi();
  const aiReady = isAiReady(useAiSettings());
  /** The attachment "Vytěžit" was clicked for while the receipt consent is open. */
  const [extractConsentFor, setExtractConsentFor] = useState<number | null>(null);
  const extract = (id: number) => {
    if (ai.getSettings().consentGiven) editor.onScanAttachment(id);
    else setExtractConsentFor(id);
  };
  // Files dropped on the editor or pasted (Ctrl+V) become pending attachments; with the AI set up, an image or a PDF
  // offers "Vytěžit" right away (the same reading as the attachment's own button, consent first).
  const snackbar = useSnackbar();
  const dropAnchor = useRef<HTMLDivElement>(null);
  const takeFiles = (files: File[]) => {
    const added = editor.onFilesPicked(files);
    if (added.length === 0) return;
    const scannable = aiReady && isFullyEditable(editor.stateRef.current.form) ? added.find((a) => scannableKind(a.mime, a.name)) : undefined;
    const text = added.length === 1 ? t('web_receipts_added', added[0].name) : t('web_receipts_added_many', added.length);
    if (scannable) snackbar.show(text, { actionLabel: t('editor_attachment_extract'), onAction: () => extract(scannable.id), durationMs: 10000 });
    else snackbar.show(text);
  };
  const dropOverlay = useFileDrop(dropAnchor, { enabled: !state.saving, text: t('web_receipts_drop_editor'), onFiles: takeFiles });
  usePasteFiles(!state.saving, takeFiles);
  const form = state.form;
  const currency = assetCurrencyOf(state);
  const first = form.splits[0];
  const split = isSplitForm(form);
  const error = (field: EditorField, splitKey?: number) => state.errors.get(fieldKey(field, splitKey)) ?? null;

  return (
    <div className="ed-form" ref={dropAnchor}>
      {state.reconciled ? <InfoBanner tone="warning" icon="Verified" text={t('web_editor_reconciled')} /> : null}
      {isFullyEditable(form) ? (
        <SegmentedButtons<TransactionType>
          value={form.type}
          onChange={editor.onTypeChange}
          segments={EDITABLE_TYPES.map((type) => ({ value: type, label: transactionTypeLabel(type), icon: transactionTypeIcon(type), className: type.toLowerCase() }))}
        />
      ) : (
        <InfoBanner text={t('editor_limited_type', transactionTypeLabel(form.type))} icon={transactionTypeIcon(form.type)} />
      )}

      {split ? (
        <TotalHero
          type={form.type}
          count={tp('common_splits_count', form.splits.length)}
          total={
            currency ? (
              <MoneyText amount={formTotal(form, currency)} currency={currency} className="amount-hero" color="inherit" />
            ) : (
              <span className="amount-hero">{formatNumber(formTotal(form, null), 2)}</span>
            )
          }
        />
      ) : (
        <HeroAmountField
          value={first.amount}
          onChange={(v) => editor.onAmountChange(first.key, v)}
          currency={currency}
          type={form.type}
          error={error('AMOUNT', first.key)}
          splitKey={first.key}
          onLeave={() => editor.onFieldBlur('AMOUNT', first.key)}
          disabled={state.saving}
        />
      )}

      <AiBlock editor={editor} autoStart={autoStart} />

      <TemplateRow editor={editor} />

      <EditorSection>
        {split ? <GroupTitleField editor={editor} /> : <DescriptionField editor={editor} split={first} />}
        <AccountsBlock editor={editor} counterpartySplit={split ? null : first} />
        <DateTimeFields date={form.date} time={form.time} onDateChange={editor.onDateChange} onTimeChange={editor.onTimeChange} error={error('DATE')} disabled={state.saving} />
      </EditorSection>

      {split ? (
        form.splits.map((s, index) => (
          <EditorSection
            key={s.key}
            title={t('editor_split_title', index + 1)}
            trailing={<IconButton icon="DeleteOutline" label={t('editor_remove_split', index + 1)} onClick={() => editor.onRemoveSplit(s.key)} disabled={state.saving} />}
          >
            <CalculatorAmountField
              label={t('common_amount')}
              value={s.amount}
              onChange={(v) => editor.onAmountChange(s.key, v)}
              currency={currency}
              error={error('AMOUNT', s.key)}
              splitKey={s.key}
              onLeave={() => editor.onFieldBlur('AMOUNT', s.key)}
              disabled={state.saving}
            />
            <DescriptionField editor={editor} split={s} />
            {form.type === 'WITHDRAWAL' || form.type === 'DEPOSIT' ? <SplitCounterpartyField editor={editor} split={s} /> : null}
            <SplitDetails editor={editor} split={s} />
          </EditorSection>
        ))
      ) : (
        <EditorSection key={first.key} title={t('editor_details')}>
          <SplitDetails editor={editor} split={first} />
        </EditorSection>
      )}

      {isFullyEditable(form) ? (
        <Button variant="outlined" icon={split ? 'Add' : 'CallSplit'} block onClick={editor.onAddSplit} disabled={state.saving} style={{ marginTop: 4 }}>
          {t(split ? 'editor_add_split' : 'editor_split')}
        </Button>
      ) : null}

      <AttachmentsSection
        pending={state.pendingAttachments}
        existingCount={state.existingAttachments}
        enabled={!state.saving}
        onRemove={editor.onRemoveAttachment}
        onFiles={editor.onFilesPicked}
        attachReceipt={state.attachReceipt}
        onAttachReceiptChange={editor.onAttachReceiptChange}
        onExtract={aiReady && isFullyEditable(form) ? extract : null}
        scanningId={state.scanningAttachmentId}
        scanBusy={isAiBusy(state)}
      />

      {extractConsentFor !== null ? (
        // The receipt consent covers attachments read with "Vytěžit" too (the notice names photos and PDFs).
        <AiConsentDialog
          onAgree={() => {
            const id = extractConsentFor;
            setExtractConsentFor(null);
            void ai.setConsent(true).catch(() => undefined).then(() => editor.onScanAttachment(id));
          }}
          onDismiss={() => setExtractConsentFor(null)}
        />
      ) : null}
      {dropOverlay}
    </div>
  );
}

/** "Šablony" under the amount of a new (or copied) transaction without splits, once a template exists. */
function TemplateRow({ editor }: { editor: TransactionEditor }) {
  const { state } = editor;
  const settings = useSettings();
  const templates = useTemplates(dataSourceKey(settings));
  const [open, setOpen] = useState(false);
  const offered = templates.length > 0 && state.mode !== 'EDIT' && isFullyEditable(state.form) && !isSplitForm(state.form);
  if (!offered) return null;
  return (
    <>
      <Button variant="outlined" icon="Bookmarks" block busy={state.applyingTemplate} disabled={state.saving} onClick={() => setOpen(true)}>
        {t('templates_row')}
      </Button>
      {open ? (
        <BottomSheet title={t('templates_sheet_title')} onDismiss={() => setOpen(false)}>
          <div className="ed-template-list">
            {templates.map((template) => (
              <TemplateListRow
                key={template.id}
                template={template}
                onClick={() => {
                  setOpen(false);
                  editor.onTemplatePick(template);
                }}
              />
            ))}
          </div>
        </BottomSheet>
      ) : null}
    </>
  );
}

function GroupTitleField({ editor }: { editor: TransactionEditor }) {
  const { state } = editor;
  const { focused, handlers } = useFocusWithin(() => editor.onFieldBlur('GROUP_TITLE'));
  return (
    <div {...handlers}>
      <TextField
        label={t('editor_group_title')}
        value={state.form.groupTitle}
        onChange={editor.onGroupTitleChange}
        placeholder={focused ? t('editor_group_title_placeholder') : undefined}
        leadingIcon="Title"
        error={state.errors.get(fieldKey('GROUP_TITLE')) ?? null}
        labelBackground={SECTION_BG}
        autoCapitalize="sentences"
        disabled={state.saving}
      />
    </div>
  );
}

function DescriptionField({ editor, split }: { editor: TransactionEditor; split: SplitForm }) {
  const { state } = editor;
  return (
    <SuggestField
      label={t('common_description')}
      value={split.description}
      onChange={(v) => editor.onDescriptionChange(split.key, v)}
      suggest={editor.suggest('DESCRIPTION', split.key)}
      onPick={(item) => editor.onDescriptionPick(split.key, editor.suggestionOf(item))}
      onLeave={() => editor.onFieldBlur('DESCRIPTION', split.key)}
      leadingIcon="ShortText"
      placeholder={t('editor_description_placeholder')}
      error={state.errors.get(fieldKey('DESCRIPTION', split.key)) ?? null}
      disabled={state.saving}
    />
  );
}

function SplitCounterpartyField({ editor, split }: { editor: TransactionEditor; split: SplitForm }) {
  const { state } = editor;
  return (
    <CounterpartyField
      type={state.form.type}
      field={split.counterparty}
      onChange={(v) => editor.onCounterpartyChange(split.key, v)}
      suggest={editor.suggest('COUNTERPARTY', split.key)}
      onPick={(item) => editor.onCounterpartyPick(split.key, editor.suggestionOf(item))}
      onLeave={() => editor.onFieldBlur('COUNTERPARTY', split.key)}
      error={state.errors.get(fieldKey('COUNTERPARTY', split.key)) ?? null}
      disabled={state.saving}
    />
  );
}

/**
 * The accounts: own account(s) through the picker, the counterparty of a single-split withdrawal or deposit as free
 * text with autocomplete (split transactions have it per split).
 */
function AccountsBlock({ editor, counterpartySplit }: { editor: TransactionEditor; counterpartySplit: SplitForm | null }) {
  const { state } = editor;
  const form = state.form;
  const assetError = state.errors.get(fieldKey('ASSET')) ?? null;
  const destinationError = state.errors.get(fieldKey('DESTINATION')) ?? null;
  const enabled = !state.saving;
  if (!isFullyEditable(form)) {
    return (
      <>
        <AccountPickerField label={t('common_source_account')} account={form.asset} onClick={() => undefined} error={assetError} enabled={false} />
        <AccountPickerField label={t('common_destination_account')} account={form.destination} onClick={() => undefined} error={destinationError} enabled={false} />
      </>
    );
  }
  const assetField = (label: string) => (
    <AccountPickerField label={label} account={form.asset} onClick={() => editor.onOpenAccountPicker('ASSET')} error={assetError} enabled={enabled} />
  );
  if (form.type === 'WITHDRAWAL') {
    return (
      <>
        {assetField(t('editor_from_account'))}
        {counterpartySplit ? <SplitCounterpartyField editor={editor} split={counterpartySplit} /> : null}
      </>
    );
  }
  if (form.type === 'DEPOSIT') {
    return (
      <>
        {counterpartySplit ? <SplitCounterpartyField editor={editor} split={counterpartySplit} /> : null}
        {assetField(t('editor_to_account'))}
      </>
    );
  }
  const bothBlank = form.asset.id === null && !form.asset.text.trim() && form.destination.id === null && !form.destination.text.trim();
  return (
    <>
      {assetField(t('editor_from_account'))}
      <div className="ed-swap">
        <IconButton icon="SwapVert" label={t('editor_swap_accounts')} tone="filled-tonal" onClick={editor.onSwapTransferAccounts} disabled={!enabled || bothBlank} />
      </div>
      <AccountPickerField label={t('editor_to_account')} account={form.destination} onClick={() => editor.onOpenAccountPicker('DESTINATION')} error={destinationError} enabled={enabled} />
    </>
  );
}

/** Category, budget (withdrawals), tags, notes, foreign amount and the subscription link of one split. */
function SplitDetails({ editor, split }: { editor: TransactionEditor; split: SplitForm }) {
  const { state } = editor;
  const form = state.form;
  const error = (field: EditorField) => state.errors.get(fieldKey(field, split.key)) ?? null;
  const disabled = state.saving;
  const required = foreignRequired(form);
  const notes = useFocusWithin(() => editor.onFieldBlur('NOTES', split.key));
  return (
    <>
      <SuggestField
        label={t('common_category')}
        value={split.category}
        onChange={(v) => editor.onCategoryChange(split.key, v)}
        suggest={editor.suggest('CATEGORY', split.key)}
        onPick={(item) => editor.onCategoryChange(split.key, item.label)}
        onLeave={() => editor.onFieldBlur('CATEGORY', split.key)}
        leadingIcon="Category"
        placeholder={t('editor_category_placeholder')}
        error={error('CATEGORY')}
        disabled={disabled}
      />
      {form.type === 'WITHDRAWAL' ? (
        <BudgetField
          budgetId={split.budgetId}
          budgetName={split.budgetName}
          budgets={state.budgets}
          onSelect={(b) => editor.onBudgetChange(split.key, b)}
          onOpen={editor.onBudgetMenuOpen}
          error={error('BUDGET')}
          disabled={disabled}
        />
      ) : null}
      <TagsField
        tags={split.tags}
        input={split.tagInput}
        onInputChange={(v) => editor.onTagInputChange(split.key, v)}
        onCommit={() => editor.onTagInputCommit(split.key)}
        onRemove={(tag) => editor.onTagRemove(split.key, tag)}
        suggest={editor.suggest('TAG', split.key)}
        onPick={(item) => editor.onTagPick(split.key, item.label)}
        onLeave={() => editor.onFieldBlur('TAGS', split.key)}
        error={error('TAGS')}
        disabled={disabled}
      />
      <div {...notes.handlers}>
        <TextArea
          label={t('common_notes')}
          value={split.notes}
          onChange={(v) => editor.onNotesChange(split.key, v)}
          leadingIcon="Notes"
          error={error('NOTES')}
          labelBackground={SECTION_BG}
          rows={2}
          disabled={disabled}
        />
      </div>
      <ForeignAmountSection
        amount={split.foreignAmount}
        currencyCode={split.foreignCurrencyCode}
        onAmountChange={(v) => editor.onForeignAmountChange(split.key, v)}
        onCurrencyChange={(v) => editor.onForeignCurrencyChange(split.key, v)}
        onAmountLeave={() => editor.onFieldBlur('FOREIGN_AMOUNT', split.key)}
        required={required}
        lockedCurrency={required ? form.destination.currency : null}
        amountError={error('FOREIGN_AMOUNT')}
        currencyError={error('FOREIGN_CURRENCY')}
        disabled={disabled}
      />
      {form.type === 'WITHDRAWAL' && split.subscriptionId !== null ? (
        <SubscriptionChip name={split.subscriptionName ?? ''} onUnlink={() => editor.onSubscriptionUnlink(split.key)} disabled={disabled} />
      ) : null}
    </>
  );
}
