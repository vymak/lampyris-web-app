/*
 * "Účtenky" (web only, /receipts): a batch of receipt photos and PDFs. Files come by drag and drop anywhere on the
 * screen, by pasting (Ctrl+V), from the file picker, or (?shared=1) from the share target of the installed app
 * (src/pwa/sharedInbox.ts). Each file becomes a row with a thumbnail; with the AI set up it reads them two at a time
 * after the receipt consent, otherwise the user fills the rows by hand. A receipt of a stored withdrawal is attached to
 * it unless the user wants a new one; uncertain matches and rows that repeat another row are not selected. "Uložit
 * vybrané" attaches the receipts or creates the withdrawals with them, one by one after a confirmation; failed rows
 * stay selected with the reason.
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { paths } from '@/app/paths';
import { takeSharedItems } from '@/pwa/sharedInbox';
import { t } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { Button } from '@/ui/components/Buttons';
import { Card, InfoBanner } from '@/ui/components/Cards';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { useMoneyString } from '@/ui/components/Money';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { ErrorState } from '@/ui/components/States';
import { AiConsentDialog } from '@/screens/editor/AiConsentDialogs';
import { MAX_ATTACHMENT_BYTES, formatFileSize } from '@/screens/editor/attachmentLogic';
import { useFileDrop, usePasteFiles } from './fileDrop';
import { sharedIntake } from './fileIntake';
import { ReceiptEditDialog, ReceiptRowItem } from './ReceiptRows';
import { totalOf } from './receiptBatch';
import { useReceiptBatch, type ReceiptBatch } from './useReceiptBatch';
import './receipts.css';

export default function ReceiptsScreen() {
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const snackbar = useSnackbar();
  const batch = useReceiptBatch();
  const anchor = useRef<HTMLDivElement>(null);
  const busy = batch.progress !== null;
  const addFiles = (files: File[]) => void batch.addFiles(files);
  const overlay = useFileDrop(anchor, { enabled: !busy, text: t('web_receipts_overlay'), onFiles: addFiles });
  usePasteFiles(!busy, addFiles);

  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [sharedText, setSharedText] = useState<string | null>(null);

  // ?shared=1: the files shared to the installed app wait in IndexedDB; taken once, then the URL is cleaned so a
  // reload does not look again.
  const shared = search.get('shared') === '1';
  const took = useRef(false);
  useEffect(() => {
    if (!shared || took.current) return;
    took.current = true;
    navigate(paths.receipts(), { replace: true });
    takeSharedItems().then(
      (items) => {
        const intake = sharedIntake(items);
        let added = 0;
        // Not read with the AI until the user asks: any website can post a form to /share-target (the service
        // worker cannot tell it from a real share), and the files would go to the Gemini API on the user's key.
        for (const group of intake.groups) added += batch.addFiles(group.files, group.note, false).length;
        if (intake.texts.length > 0) setSharedText(intake.texts.join('\n\n'));
        // Files the service worker did not take (too large, too many) are reported, not silently dropped.
        if (intake.skipped.length > 0) snackbar.show(intake.skipped.join(' '));
        if (added > 0) snackbar.show(t('web_receipts_shared_added', added));
        else if (intake.groups.length === 0 && intake.texts.length === 0 && intake.skipped.length === 0) snackbar.show(t('web_receipts_shared_none'));
      },
      () => snackbar.show(t('common_error_generic')),
    );
    // Once per screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shared]);

  const editingRow = editing ? batch.rows.find((r) => r.key === editing) ?? null : null;
  const savedCount = batch.rows.filter((r) => r.saved).length;
  // Not the ones filled in by hand: those are read one by one.
  const idleKeys = batch.rows.filter((r) => !r.saved && !r.edited && (r.scan === 'idle' || r.scan === 'error')).map((r) => r.key);
  const selectable = batch.rows.filter(batch.isSettled);
  const allSelected = selectable.length > 0 && selectable.every(batch.isSelected);
  const left = batch.reading + batch.queued;

  return (
    <Screen title={t('web_receipts_title')} onBack={() => navigate(-1)} wide>
      <div ref={anchor} className="stack gap-16" style={{ paddingTop: 8, paddingBottom: 24 }}>
        <IntakeCard onFiles={addFiles} disabled={busy} />
        {!batch.aiReady ? (
          <InfoBanner
            icon="AutoAwesome"
            text={t('web_receipts_no_ai')}
            action={
              <Button variant="text" icon="Settings" onClick={() => navigate(paths.settings())}>
                {t('common_settings')}
              </Button>
            }
          />
        ) : null}
        {sharedText !== null ? <SharedTextCard text={sharedText} aiReady={batch.aiReady} onDismiss={() => setSharedText(null)} /> : null}
        {batch.accountsLoad.state.status === 'error' ? <ErrorState error={batch.accountsLoad.state.error} onRetry={() => batch.accountsLoad.reload()} /> : null}

        {batch.rows.length > 0 ? (
          <Card padding="none">
            <div className="rc-head">
              <input
                type="checkbox"
                className="lp-checkbox"
                aria-label={t('web_receipts_select_all')}
                title={t('web_receipts_select_all')}
                checked={allSelected}
                disabled={busy || selectable.length === 0}
                onChange={(e) => batch.setAllSelected(e.target.checked)}
              />
              <h2 className="title-medium grow" style={{ margin: 0 }}>
                {t('web_receipts_rows', batch.rows.length)}
              </h2>
              {left > 0 ? (
                <span className="row gap-8 body-medium">
                  <span className="lp-spinner small" aria-hidden />
                  {t('web_receipts_reading_left', left)}
                </span>
              ) : null}
              {batch.queued > 0 ? (
                <Button variant="text" onClick={batch.stopScan}>
                  {t('web_receipts_stop')}
                </Button>
              ) : null}
              {batch.aiReady && idleKeys.length > 0 ? (
                <Button variant="tonal" icon="AutoAwesome" disabled={busy} onClick={() => batch.requestScan(idleKeys)}>
                  {t('web_receipts_extract_all', idleKeys.length)}
                </Button>
              ) : null}
              {savedCount > 0 ? (
                <Button variant="text" icon="DeleteOutline" disabled={busy} onClick={batch.clearSaved}>
                  {t('web_receipts_clear_saved')}
                </Button>
              ) : null}
            </div>
            <ul className="rc-list">
              {batch.rows.map((row) => (
                <ReceiptRowItem
                  key={row.key}
                  row={row}
                  preview={batch.previews[row.key] ?? null}
                  flag={batch.flags.get(row.key) ?? null}
                  selected={batch.isSelected(row)}
                  attachTo={batch.attachTo(row)}
                  onAsNew={(asNew) => batch.setAsNew(row.key, asNew)}
                  selectable={batch.isSelectable(row)}
                  account={batch.accounts.find((a) => a.id === row.accountId) ?? null}
                  aiReady={batch.aiReady}
                  busy={busy}
                  saving={batch.savingKey === row.key}
                  onToggle={(value) => batch.setSelected(row.key, value)}
                  onEdit={() => setEditing(row.key)}
                  onRemove={() => batch.removeRow(row.key)}
                  onExtract={() => batch.requestScan([row.key])}
                />
              ))}
            </ul>
          </Card>
        ) : null}

        {batch.checkError ? (
          <InfoBanner
            tone="warning"
            text={t('web_receipts_check_failed')}
            action={
              <Button variant="text" onClick={batch.recheck}>
                {t('common_retry')}
              </Button>
            }
          />
        ) : null}
        {batch.summary ? (
          <InfoBanner
            tone={batch.summary.failed > 0 ? 'error' : 'success'}
            text={[
              batch.summary.ok > 0 || batch.summary.attached === 0 ? t('web_receipts_result', batch.summary.ok) : null,
              batch.summary.attached > 0 ? t('web_receipts_result_attached', batch.summary.attached) : null,
              batch.summary.failed > 0 ? t('web_receipts_result_failed', batch.summary.failed) : null,
            ].filter(Boolean).join(' ')}
          />
        ) : null}

        {batch.rows.length > 0 ? (
          <div className="rc-actions-bar">
            {batch.progress ? (
              <div className="grow stack gap-8" role="status">
                <span className="body-medium">{t('web_receipts_progress', Math.min(batch.progress.done + 1, batch.progress.total), batch.progress.total)}</span>
                <div className="lp-progress">
                  <div className="lp-progress-bar" style={{ width: `${(100 * batch.progress.done) / Math.max(1, batch.progress.total)}%`, background: 'var(--primary)' }} />
                </div>
              </div>
            ) : batch.checking ? (
              <span className="grow body-medium on-surface-variant" role="status">{t('web_receipts_checking')}</span>
            ) : batch.selected.length === 0 ? (
              <span className="grow body-medium on-surface-variant">{t('web_receipts_nothing_selected')}</span>
            ) : (
              <span className="grow" />
            )}
            {batch.progress ? (
              <Button variant="text" onClick={batch.stopSave}>
                {t('web_receipts_stop')}
              </Button>
            ) : null}
            <Button icon="Check" disabled={batch.selected.length === 0 || busy || batch.checking} busy={busy} onClick={() => setConfirming(true)}>
              {t('web_receipts_save_button', batch.selected.length)}
            </Button>
          </div>
        ) : null}
      </div>
      {overlay}

      {editingRow ? (
        <ReceiptEditDialog
          row={editingRow}
          preview={batch.previews[editingRow.key] ?? null}
          accounts={batch.accounts}
          budgets={batch.budgets}
          onDismiss={() => setEditing(null)}
          onApply={(change) => {
            batch.update(editingRow.key, { ...change, edited: true });
            setEditing(null);
          }}
        />
      ) : null}
      {confirming ? (
        <ConfirmSave
          batch={batch}
          onDismiss={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            void batch.save();
          }}
        />
      ) : null}
      {batch.consentFor ? <AiConsentDialog onAgree={batch.onConsentAgree} onDismiss={batch.onConsentDismiss} /> : null}
    </Screen>
  );
}

/** The drop area with the file picker (images and PDFs, several at once). */
function IntakeCard({ onFiles, disabled }: { onFiles: (files: File[]) => void; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <Card>
      <div className="stack gap-16">
        <p className="body-medium" style={{ margin: 0 }}>
          {t('web_receipts_intro')}
        </p>
        <div className="rc-drop">
          <Icon icon="ReceiptLong" size={40} style={{ color: 'var(--primary)' }} />
          <span className="title-medium">{t('web_receipts_drop')}</span>
          <span className="body-small on-surface-variant">{t('web_receipts_drop_hint')}</span>
          <input
            ref={input}
            type="file"
            className="rc-file-input"
            aria-label={t('web_receipts_file_input')}
            accept="image/*,application/pdf"
            multiple
            disabled={disabled}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              if (files.length > 0) onFiles(files);
            }}
          />
          <Button variant="tonal" icon="FolderOpen" disabled={disabled} onClick={() => input.current?.click()}>
            {t('web_receipts_pick')}
          </Button>
        </div>
        <span className="body-small on-surface-variant">{t('web_receipts_formats', formatFileSize(MAX_ATTACHMENT_BYTES))}</span>
      </div>
    </Card>
  );
}

/** A text shared without a receipt: shown with Copy and a new transaction (the AI's "Zadat větou" when set up). */
function SharedTextCard({ text, aiReady, onDismiss }: { text: string; aiReady: boolean; onDismiss: () => void }) {
  const navigate = useNavigate();
  const snackbar = useSnackbar();
  return (
    <Card>
      <div className="stack gap-12">
        <div className="row gap-8">
          <Icon icon="Notes" style={{ color: 'var(--primary)' }} />
          <h2 className="title-medium grow" style={{ margin: 0 }}>
            {t('web_receipts_shared_text_title')}
          </h2>
        </div>
        <p className="rc-shared-text body-medium">{text}</p>
        <span className="body-small on-surface-variant">{t('web_receipts_shared_text_hint')}</span>
        <div className="row gap-8" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <Button variant="text" onClick={onDismiss}>
            {t('common_close')}
          </Button>
          <Button
            variant="text"
            icon="ContentCopy"
            onClick={() =>
              void navigator.clipboard?.writeText(text).then(
                () => snackbar.show(t('web_receipts_copied')),
                () => undefined,
              )
            }
          >
            {t('web_receipts_copy')}
          </Button>
          <Button variant="tonal" icon="Add" onClick={() => navigate(paths.newTransaction({ autoStart: aiReady ? 'SENTENCE' : null }))}>
            {t('tx_add')}
          </Button>
        </div>
      </div>
    </Card>
  );
}

function ConfirmSave({ batch, onConfirm, onDismiss }: { batch: ReceiptBatch; onConfirm: () => void; onDismiss: () => void }) {
  const money = useMoneyString();
  const rows = batch.selected.filter((r) => !batch.attachTo(r));
  const attached = batch.selected.length - rows.length;
  const currencies = new Set(rows.map((r) => batch.accounts.find((a) => a.id === r.accountId)?.currency.code ?? ''));
  const currency = currencies.size === 1 ? (batch.accounts.find((a) => a.id === rows[0]?.accountId)?.currency ?? null) : null;
  return (
    <ConfirmDialog
      title={t(rows.length === 0 ? 'web_receipts_confirm_title_attach' : 'web_receipts_confirm_title')}
      icon="ReceiptLong"
      text={[
        attached > 0 ? t('web_receipts_confirm_attach', attached) : null,
        rows.length === 0 ? null : currency ? t('web_receipts_confirm_text', rows.length, money(totalOf(rows), currency)) : t('web_receipts_confirm_text_mixed', rows.length),
      ]
        .filter(Boolean)
        .join(' ')}
      confirmLabel={t('common_save')}
      onConfirm={onConfirm}
      onDismiss={onDismiss}
    />
  );
}
