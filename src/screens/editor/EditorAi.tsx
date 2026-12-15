/*
 * The AI entry of the transaction editor (Android: ui/editor/EditorAiActions.kt, EditorSentence.kt and the AI parts of
 * EditorMedia.kt and TransactionEditorScreen.kt): one row under the amount ("Z účtenky", "Zadat větou") when a Google
 * AI Studio key and a model are set up, else a dismissible tip for a new transaction. "Z účtenky" opens a sheet with
 * "Vyfotit" (the device camera where the browser offers one) and "Vybrat soubor" (images and PDF); "Zadat větou" a
 * sheet with the sentence field, dictation (Web Speech API, where available) and "Vyplnit". Each feature asks for its
 * own consent first. While a receipt or a sentence is read the row shows the progress with "Zrušit"; afterwards the
 * result card offers "Vrátit".
 */
import { useEffect, useRef, useState } from 'react';
import { useAi, useAiSettings } from '@/app/ai';
import { isAiReady } from '@/domain/ai';
import { language, t, tp } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { BottomSheet } from '@/ui/components/Dialogs';
import { TextField } from '@/ui/components/Fields';
import { useSnackbar } from '@/ui/components/Snackbar';
import { AiConsentDialog, AiTextEntryConsentDialog } from './AiConsentDialogs';
import { dismissAiTip, useAiTipDismissed } from './aiTip';
import { isFullyEditable, isSplitForm } from './editorLogic';
import type { ReceiptResult } from './receiptLogic';
import { MAX_SENTENCE_LENGTH, isSentenceTooLong, speechLanguageTag } from './sentenceLogic';
import { speechRecognitionAvailable, startDictation } from './speech';
import { canFillFromSentence, type TransactionEditor } from './useTransactionEditor';

/** What `?start=` of a new transaction opens right away (Android: EditorAutoStart from launcher shortcuts). */
export type EditorAutoStart = 'RECEIPT' | 'SENTENCE';

export const parseAutoStart = (value: string | null): EditorAutoStart | null => (value === 'RECEIPT' || value === 'SENTENCE' ? value : null);

// ---- Result card ----

function Bullet({ text }: { text: string }) {
  return (
    <div className="ed-ai-bullet">
      <span aria-hidden>•</span>
      <span>{text}</span>
    </div>
  );
}

/**
 * "Vyplněno z účtenky" / "Vyplněno z věty": what to check, the AI's warnings, a currency warning, the tags that were
 * left out and "Vrátit".
 */
export function ReceiptResultCard({ result, enabled, onUndo, onDismiss }: { result: ReceiptResult; enabled: boolean; onUndo: () => void; onDismiss: () => void }) {
  const warn = result.warnings.length > 0 || result.receiptCurrency !== null || result.skippedTags.length > 0;
  const currency = result.receiptCurrency;
  const mismatchKey =
    result.source === 'RECEIPT' ? 'editor_receipt_currency_mismatch' : result.foreignFilled ? 'editor_sentence_currency_foreign' : 'editor_sentence_currency_mismatch';
  return (
    <div className={`ed-ai-result${warn ? ' warn' : ''}`} role="status" aria-live="polite">
      <div className="ed-ai-result-head">
        <Icon icon={warn ? 'Warning' : 'CheckCircle'} />
        <h2 className="grow">{t(result.source === 'RECEIPT' ? 'editor_receipt_filled_title' : 'editor_sentence_filled_title')}</h2>
        <IconButton icon="Close" label={t('editor_receipt_hide')} onClick={onDismiss} className="ed-ai-inherit" />
      </div>
      <div className="ed-ai-result-body">
        <div>{t('editor_receipt_filled_text')}</div>
        {currency !== null ? <Bullet text={t(mismatchKey, currency, result.accountCurrency ?? '')} /> : null}
        {result.warnings.map((w) => (
          <Bullet key={w} text={w} />
        ))}
        {result.skippedTags.length > 0 ? <Bullet text={t('editor_sentence_skipped_tags', result.skippedTags.join(', '))} /> : null}
      </div>
      {result.canUndo ? (
        <div className="ed-ai-result-actions">
          <Button variant="text" icon="Undo" onClick={onUndo} disabled={!enabled} className="ed-ai-inherit">
            {t('editor_receipt_undo')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

// ---- Progress rows ----

function ReadingRow({ title, hint, onCancel }: { title: string; hint?: string; onCancel: () => void }) {
  return (
    <div className="ed-ai-reading" role="status" aria-live="polite">
      <span className="lp-spinner small ed-ai-spinner" aria-hidden />
      <span className="grow stack">
        <span className="title-small">{title}</span>
        {hint ? <span className="body-small ed-ai-dim">{hint}</span> : null}
      </span>
      <Button variant="text" onClick={onCancel} className="ed-ai-inherit">
        {t('common_cancel')}
      </Button>
    </div>
  );
}

// ---- The block under the amount ----

type ReceiptSource = 'CAMERA' | 'FILE';
type SentenceAction = 'FILL' | 'VOICE';

/**
 * Under the amount: the AI row with its sheets when the AI is set up (or a small tip for a new transaction when it is
 * not), and the result of the last scan or sentence with undo. Only for withdrawals, deposits and transfers; the
 * sentence only for a new (or copied) transaction without splits. [autoStart] opens a sheet once (`?start=`).
 */
export function AiBlock({ editor, autoStart }: { editor: TransactionEditor; autoStart: EditorAutoStart | null }) {
  const { state } = editor;
  const ai = useAi();
  const snackbar = useSnackbar();
  const settings = useAiSettings();
  const ready = isAiReady(settings);
  const tipDismissed = useAiTipDismissed();
  const [receiptSheetOpen, setReceiptSheetOpen] = useState(false);
  const [sentenceSheetOpen, setSentenceSheetOpen] = useState(false);
  /** The source chosen while the receipt consent dialog is open. */
  const [consentFor, setConsentFor] = useState<ReceiptSource | null>(null);
  /** "Vyplnit" or the microphone was clicked before the text-entry consent was given. */
  const [sentenceConsentFor, setSentenceConsentFor] = useState<SentenceAction | null>(null);
  const [listening, setListening] = useState(false);
  const stopDictation = useRef<(() => void) | null>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const editable = isFullyEditable(state.form);
  // A running fill keeps its progress (and "Zrušit") even if a split was added meanwhile.
  const sentenceOffered = state.parsingSentence || (state.mode !== 'EDIT' && !isSplitForm(state.form));
  const enabled = !state.saving && !state.parsingSentence;

  // Leaving the editor stops a running dictation.
  useEffect(() => () => stopDictation.current?.(), []);

  // A sentence that filled the form closes the sheet, so the result card and the filled fields show.
  const wasParsing = useRef(false);
  useEffect(() => {
    if (wasParsing.current && !state.parsingSentence && state.receiptResult !== null) setSentenceSheetOpen(false);
    wasParsing.current = state.parsingSentence;
  }, [state.parsingSentence, state.receiptResult]);

  // ?start=RECEIPT|SENTENCE: opens the sheet once the editor is loaded and the AI is set up.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (autoStarted.current || autoStart === null || state.load !== 'success') return;
    autoStarted.current = true;
    if (!ready || !editable) return;
    if (autoStart === 'RECEIPT') setReceiptSheetOpen(true);
    else if (sentenceOffered) setSentenceSheetOpen(true);
  }, [autoStart, editable, ready, sentenceOffered, state.load]);

  const launchReceipt = (source: ReceiptSource) => (source === 'CAMERA' ? cameraInput : fileInput).current?.click();

  const chooseReceiptSource = (source: ReceiptSource) => {
    setReceiptSheetOpen(false);
    // The file picker opens inside the click; without the consent its dialog comes first (its button is a click too).
    if (ai.getSettings().consentGiven) launchReceipt(source);
    else setConsentFor(source);
  };

  const launchVoice = () => {
    if (listening) {
      stopDictation.current?.();
      return;
    }
    setListening(true);
    stopDictation.current = startDictation(speechLanguageTag(language(), typeof navigator !== 'undefined' ? navigator.languages ?? [] : []), {
      onText: editor.onSentenceRecognized,
      onError: (key) => snackbar.show(t(key), { durationMs: 8000 }),
      onEnd: () => {
        stopDictation.current = null;
        setListening(false);
      },
    });
  };

  const onFill = () => {
    if (ai.getSettings().textEntryConsentGiven) editor.onSentenceSubmit();
    else setSentenceConsentFor('FILL');
  };

  // The consent also covers the speech service (it may send the audio to its servers), so it comes first.
  const onVoice = () => {
    if (listening || ai.getSettings().textEntryConsentGiven) launchVoice();
    else setSentenceConsentFor('VOICE');
  };

  const fileInputs = (
    <>
      <input
        ref={cameraInput}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) editor.onReceiptFilePicked(file);
        }}
      />
      <input
        ref={fileInput}
        type="file"
        accept="image/*,application/pdf"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) editor.onReceiptFilePicked(file);
        }}
      />
    </>
  );

  let row = null;
  if (editable && ready) {
    if (state.scanningReceipt) {
      row = <ReadingRow title={t('editor_receipt_reading')} hint={t('editor_receipt_reading_hint')} onCancel={editor.onReceiptScanCancel} />;
    } else if (state.parsingSentence && !sentenceSheetOpen) {
      row = <ReadingRow title={t('editor_sentence_parsing')} onCancel={editor.onSentenceCancel} />;
    } else {
      row = (
        <div className="ed-ai-row">
          <Button variant="tonal" icon="ReceiptLong" className="ed-ai-button" disabled={!enabled} onClick={() => setReceiptSheetOpen(true)}>
            {t('editor_ai_receipt_button')}
          </Button>
          {sentenceOffered ? (
            <Button variant="tonal" icon="AutoAwesome" className="ed-ai-button" disabled={!enabled} onClick={() => setSentenceSheetOpen(true)}>
              {t('editor_ai_sentence_button')}
            </Button>
          ) : null}
        </div>
      );
    }
  } else if (editable && !ready && !tipDismissed && state.mode !== 'EDIT') {
    row = (
      <div className="ed-ai-tip">
        <Icon icon="AutoAwesome" size={20} />
        <span className="grow body-small">{t('editor_ai_tip')}</span>
        <IconButton icon="Close" label={t('editor_ai_tip_dismiss')} size={20} onClick={dismissAiTip} />
      </div>
    );
  }

  const result = state.receiptResult;
  return (
    <>
      {fileInputs}
      {row}
      {result ? <ReceiptResultCard result={result} enabled={!state.saving} onUndo={editor.onReceiptUndo} onDismiss={editor.onReceiptResultDismiss} /> : null}

      {receiptSheetOpen && ready ? (
        <BottomSheet title={t('editor_receipt_title')} onDismiss={() => setReceiptSheetOpen(false)}>
          <div className="stack gap-16">
            <p className="body-medium on-surface-variant" style={{ margin: '-8px 0 0' }}>
              {t('editor_receipt_subtitle')}
            </p>
            <div className="ed-ai-row">
              <Button icon="PhotoCamera" className="ed-ai-button" onClick={() => chooseReceiptSource('CAMERA')}>
                {t('editor_receipt_camera')}
              </Button>
              <Button variant="outlined" icon="FolderOpen" className="ed-ai-button" onClick={() => chooseReceiptSource('FILE')}>
                {t('web_editor_receipt_file')}
              </Button>
            </div>
          </div>
        </BottomSheet>
      ) : null}

      {sentenceSheetOpen && sentenceOffered && ready ? (
        <BottomSheet title={t('editor_sentence_label')} onDismiss={() => setSentenceSheetOpen(false)}>
          <SentenceEntry
            editor={editor}
            listening={listening}
            voiceAvailable={speechRecognitionAvailable()}
            onFill={onFill}
            onVoice={onVoice}
          />
        </BottomSheet>
      ) : null}

      {consentFor ? (
        <AiConsentDialog
          onAgree={() => {
            const source = consentFor;
            setConsentFor(null);
            void ai.setConsent(true).catch(() => undefined); // Not stored: the dialog is shown again next time.
            launchReceipt(source);
          }}
          onDismiss={() => setConsentFor(null)}
        />
      ) : null}
      {sentenceConsentFor ? (
        <AiTextEntryConsentDialog
          onAgree={() => {
            const action = sentenceConsentFor;
            setSentenceConsentFor(null);
            // Stored first, so the AI layer sees it; not stored = the dialog is shown again next time.
            const stored = ai.setTextEntryConsent(true).catch(() => undefined);
            if (action === 'FILL') void stored.then(() => editor.onSentenceSubmit());
            else launchVoice();
          }}
          onDismiss={() => setSentenceConsentFor(null)}
        />
      ) : null}
    </>
  );
}

/**
 * The sentence field ("Např. včera benzín 1 250 z karty") with the microphone, the line saying what is sent to the AI
 * and "Vyplnit"; while the AI reads the sentence, a progress row with "Zrušit" instead.
 */
function SentenceEntry({ editor, listening, voiceAvailable, onFill, onVoice }: { editor: TransactionEditor; listening: boolean; voiceAvailable: boolean; onFill: () => void; onVoice: () => void }) {
  const { state } = editor;
  const parsing = state.parsingSentence;
  const enabled = !state.saving && !parsing;
  const tooLong = isSentenceTooLong(state.sentence);
  const canFill = canFillFromSentence(state);
  const fill = () => {
    (document.activeElement as HTMLElement | null)?.blur();
    onFill();
  };
  return (
    <div className="stack gap-8">
      <TextField
        label={t('editor_sentence_label')}
        value={state.sentence}
        onChange={editor.onSentenceChange}
        placeholder={listening ? t('editor_sentence_voice_prompt') : t('editor_sentence_placeholder')}
        leadingIcon="AutoAwesome"
        autoCapitalize="sentences"
        autoFocus={!listening}
        disabled={!enabled}
        error={tooLong ? tp('editor_sentence_too_long', MAX_SENTENCE_LENGTH, MAX_SENTENCE_LENGTH) : null}
        labelBackground="var(--surface-container-low)"
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (canFill) fill();
          }
        }}
        trailing={
          voiceAvailable ? (
            <IconButton
              icon="Mic"
              label={t(listening ? 'web_editor_voice_stop' : 'editor_sentence_voice')}
              tone={listening ? 'filled-tonal' : 'default'}
              className={listening ? 'ed-ai-listening' : undefined}
              aria-pressed={listening}
              onClick={onVoice}
              disabled={!enabled}
            />
          ) : undefined
        }
      />
      {parsing ? (
        <div className="ed-ai-sheet-row" role="status" aria-live="polite">
          <span className="lp-spinner small" aria-hidden />
          <span className="grow body-medium">{t('editor_sentence_parsing')}</span>
          <Button variant="text" onClick={editor.onSentenceCancel}>
            {t('common_cancel')}
          </Button>
        </div>
      ) : (
        <div className="ed-ai-sheet-row">
          <span className="grow body-small on-surface-variant">{t('editor_sentence_hint')}</span>
          <Button variant="tonal" icon="AutoAwesome" onClick={fill} disabled={!canFill || listening}>
            {t('editor_sentence_fill')}
          </Button>
        </div>
      )}
    </div>
  );
}

