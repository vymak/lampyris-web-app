/*
 * Bottom sheet of the AI setup (Android: AiKeySheet.kt + the sheet part of AiSettingsViewModel.kt): enter and verify a
 * key, then pick a model and save it (the repository runs a smoke test first), or only pick another model for the
 * saved key. It cannot be dismissed while saving. The typed key lives only in this component's state.
 */
import { useEffect, useRef, useState } from 'react';
import { canEncrypt } from '@/data/secretBox';
import { useAi, useAiSettings } from '@/app/ai';
import { aiErrorMessage } from '@/data/ai';
import { isAiKeyProblem } from '@/data/ai/aiErrorMessages';
import type { AiModel } from '@/domain/ai';
import { t } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { BottomSheet } from '@/ui/components/Dialogs';
import { Button, IconButton } from '@/ui/components/Buttons';
import { CircleIcon, InfoBanner } from '@/ui/components/Cards';
import { HttpsHowTo } from '@/ui/components/HttpsHowTo';
import { TextField } from '@/ui/components/Fields';
import {
  AI_STUDIO_KEY_URL, type AiSheetMode, type AiSheetState, KEY_FIELD_TEXT, MAX_AI_KEY_LENGTH, aiKeyFieldMessage, backToKey, initialSheet,
  keyFieldInError, modelDescriptionKey, preselectModel, sanitizeAiKey, selectedModel, sheetBusy, withKeyPasted, withKeyTyped,
  withModelSelected,
} from './aiSettingsLogic';

/** What the sheet reports when it finished. */
export type AiSheetResult = { kind: 'keySaved' } | { kind: 'modelChanged'; displayName: string } | { kind: 'unchanged' };

export function AiKeySheet({ mode, onDone, onDismiss }: { mode: AiSheetMode; onDone: (result: AiSheetResult) => void; onDismiss: () => void }) {
  const ai = useAi();
  const settings = useAiSettings();
  const [sheet, setSheet] = useState<AiSheetState>(() => initialSheet(mode, settings.modelId));
  // Results of a request are ignored once a newer one started or the sheet changed its flow.
  const generation = useRef(0);
  const alive = useRef(true);

  const run = <T,>(start: (s: AiSheetState) => AiSheetState, task: () => Promise<T>, done: (s: AiSheetState, value: T) => AiSheetState, failed: (s: AiSheetState, e: unknown) => AiSheetState) => {
    const id = ++generation.current;
    setSheet(start);
    task().then(
      (value) => alive.current && id === generation.current && setSheet((s) => done(s, value)),
      (e: unknown) => alive.current && id === generation.current && setSheet((s) => failed(s, e)),
    );
  };

  const loadSavedKeyModels = () =>
    run(
      (s) => ({ ...s, loadingModels: true, error: null }),
      () => ai.listModelsWithSavedKey(),
      (s, models) => ({ ...s, loadingModels: false, models, selectedModelId: preselectModel(models, s.selectedModelId) }),
      (s, e) => ({ ...s, loadingModels: false, error: e }),
    );

  useEffect(() => {
    alive.current = true;
    // Only once per opening.
    if (mode === 'CHANGE_MODEL') loadSavedKeyModels();
    return () => {
      alive.current = false;
    };
  }, []);

  const verify = () => {
    if (sheetBusy(sheet) || sheet.step !== 'KEY') return;
    const key = sanitizeAiKey(sheet.key);
    const local = aiKeyFieldMessage(key);
    if (local) {
      setSheet((s) => ({ ...s, key, keyMessage: local, error: null }));
      return;
    }
    // When replacing a key, keep the current model selected if the new key offers it.
    const preferred = sheet.mode === 'CHANGE_KEY' ? settings.modelId : null;
    run(
      (s) => ({ ...s, key, keyMessage: null, error: null, verifying: true }),
      () => ai.listModels(key),
      (s, models) => ({ ...s, verifying: false, step: 'MODEL', models, selectedModelId: preselectModel(models, preferred) }),
      (s, e) => ({ ...s, verifying: false, error: e }),
    );
  };

  const save = () => {
    const model = selectedModel(sheet);
    if (sheetBusy(sheet) || sheet.step !== 'MODEL' || !model) return;
    const changeModel = sheet.mode === 'CHANGE_MODEL';
    if (changeModel && model.id === settings.modelId) {
      onDone({ kind: 'unchanged' });
      return;
    }
    const key = sheet.key;
    const id = ++generation.current;
    setSheet((s) => ({ ...s, saving: true, error: null }));
    (changeModel ? ai.setModel(model) : ai.saveKey(key, model)).then(
      () => {
        if (!alive.current) return;
        // The typed key is dropped together with the sheet.
        onDone(changeModel ? { kind: 'modelChanged', displayName: model.displayName } : { kind: 'keySaved' });
      },
      (e: unknown) => alive.current && id === generation.current && setSheet((s) => ({ ...s, saving: false, error: e })),
    );
  };

  const switchToNewKey = () => {
    if (sheetBusy(sheet)) return;
    generation.current++;
    setSheet(initialSheet('CHANGE_KEY'));
  };

  const close = () => {
    if (!sheet.saving) onDismiss();
  };

  const title = t(sheet.mode === 'ADD_KEY' ? 'ai_sheet_add_title' : sheet.mode === 'CHANGE_KEY' ? 'ai_sheet_change_key_title' : 'ai_sheet_change_model_title');
  const subtitle = t(sheet.mode === 'CHANGE_MODEL' ? 'ai_sheet_model_subtitle' : sheet.step === 'KEY' ? 'ai_sheet_step_key' : 'ai_sheet_step_model');

  return (
    <BottomSheet onDismiss={close} blocking={sheet.saving}>
      <div className="stack gap-16">
        <div className="row gap-16">
          <CircleIcon icon={sheet.step === 'KEY' ? 'Key' : 'AutoAwesome'} size={48} background="var(--primary-container)" color="var(--on-primary-container)" />
          <div className="grow stack">
            <h2 className="title-large" style={{ margin: 0 }}>{title}</h2>
            <span className="body-medium on-surface-variant">{subtitle}</span>
          </div>
        </div>
        {sheet.step === 'KEY' ? (
          <KeyStep sheet={sheet} setSheet={setSheet} onVerify={verify} onCancel={close} />
        ) : (
          <ModelStep
            sheet={sheet}
            currentModelId={settings.modelId}
            onSelect={(id) => setSheet((s) => withModelSelected(s, id))}
            onBack={() => {
              generation.current++;
              setSheet(backToKey);
            }}
            onCancel={close}
            onSave={save}
            onRetry={() => {
              if (!sheetBusy(sheet) && !sheet.loadingModels) loadSavedKeyModels();
            }}
            onSwitchToNewKey={switchToNewKey}
          />
        )}
      </div>
    </BottomSheet>
  );
}

function KeyStep({ sheet, setSheet, onVerify, onCancel }: { sheet: AiSheetState; setSheet: (update: (s: AiSheetState) => AiSheetState) => void; onVerify: () => void; onCancel: () => void }) {
  const [visible, setVisible] = useState(false);
  const enabled = !sheetBusy(sheet);
  const pasteFromClipboard = async () => {
    let text: string | null = null;
    try {
      text = (await navigator.clipboard?.readText()) ?? null;
    } catch {
      // Denied or not supported: reported as an empty clipboard.
      text = null;
    }
    setSheet((s) => withKeyPasted(s, text));
  };
  const error = keyFieldInError(sheet, isAiKeyProblem(sheet.error));
  const supporting = t(KEY_FIELD_TEXT[sheet.keyMessage ?? 'NONE']);

  return (
    <form
      className="stack gap-12"
      onSubmit={(e) => {
        e.preventDefault();
        onVerify();
      }}
    >
      <p className="body-medium on-surface-variant" style={{ margin: 0 }}>{t('ai_key_intro')}</p>
      <a className="lp-btn text has-icon" href={AI_STUDIO_KEY_URL} target="_blank" rel="noreferrer noopener" style={{ alignSelf: 'flex-start' }} aria-label={t('ai_open_studio')}>
        {t('ai_open_studio_button')}
        <Icon icon="OpenInNew" size={18} />
      </a>
      {!canEncrypt() ? <InfoBanner tone="warning" icon="LockOpen" text={t('web_insecure_ai_key')} action={<HttpsHowTo />} /> : null}
      <TextField
        label={t('ai_key_label')}
        value={sheet.key}
        onChange={(v) => setSheet((s) => withKeyTyped(s, v))}
        onPaste={(e) => {
          // A key copied from a web page often carries spaces or a line break: clean it like the paste button.
          e.preventDefault();
          setSheet((s) => withKeyPasted(s, e.clipboardData.getData('text')));
        }}
        leadingIcon="Key"
        type={visible ? 'text' : 'password'}
        maxLength={MAX_AI_KEY_LENGTH}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        disabled={!enabled}
        error={error ? supporting : null}
        supportingText={error ? undefined : supporting}
        labelBackground="var(--surface-container-low)"
        trailing={
          sheet.key === '' ? (
            <Button variant="text" icon="ContentPaste" onClick={() => void pasteFromClipboard()} disabled={!enabled}>
              {t('ai_paste')}
            </Button>
          ) : (
            <span className="row">
              <IconButton icon="ContentPaste" label={t('ai_paste_description')} onClick={() => void pasteFromClipboard()} disabled={!enabled} />
              <IconButton icon={visible ? 'VisibilityOff' : 'Visibility'} label={t(visible ? 'ai_key_hide' : 'ai_key_show')} onClick={() => setVisible((v) => !v)} />
            </span>
          )
        }
      />
      {sheet.error ? <ErrorBanner error={sheet.error} /> : null}
      <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
        <Button variant="text" onClick={onCancel} disabled={sheet.saving}>{t('common_cancel')}</Button>
        <Button variant="filled" type="submit" disabled={!enabled} busy={sheet.verifying}>
          {t(sheet.verifying ? 'ai_verifying' : 'ai_verify')}
        </Button>
      </div>
    </form>
  );
}

function ModelStep({
  sheet, currentModelId, onSelect, onBack, onCancel, onSave, onRetry, onSwitchToNewKey,
}: {
  sheet: AiSheetState;
  currentModelId: string | null;
  onSelect: (id: string) => void;
  onBack: () => void;
  onCancel: () => void;
  onSave: () => void;
  onRetry: () => void;
  onSwitchToNewKey: () => void;
}) {
  const changeModel = sheet.mode === 'CHANGE_MODEL';
  const enabled = !sheetBusy(sheet);
  const error = sheet.error;
  const dismissLabel = t(changeModel ? 'common_cancel' : 'common_back');
  const onDismiss = changeModel ? onCancel : onBack;

  if (sheet.loadingModels) {
    return (
      <div className="stack" style={{ alignItems: 'center', justifyContent: 'center', minHeight: 160, gap: 12 }} role="status">
        <div className="lp-spinner" />
        <span className="body-medium on-surface-variant">{t('ai_models_loading')}</span>
      </div>
    );
  }

  if (sheet.models.length === 0) {
    return (
      <div className="stack gap-12">
        {error ? <ErrorBanner error={error} /> : <InfoBanner text={t('ai_models_empty')} tone="warning" />}
        <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
          {changeModel && error ? <Button variant="outlined" onClick={onRetry}>{t('common_retry')}</Button> : null}
          {changeModel && (!error || isAiKeyProblem(error)) ? <Button variant="outlined" onClick={onSwitchToNewKey}>{t('ai_change_key')}</Button> : null}
        </div>
        <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
          <Button variant="text" onClick={onDismiss} disabled={!enabled}>{dismissLabel}</Button>
          <Button variant="filled" disabled>{t('common_save')}</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="stack gap-12">
      <p className="body-medium on-surface-variant" style={{ margin: 0 }}>{t('ai_models_intro')}</p>
      <div role="radiogroup" aria-label={t('ai_sheet_step_model')} className="stack">
        {sheet.models.map((model) => (
          <ModelOption
            key={model.id}
            model={model}
            selected={model.id === sheet.selectedModelId}
            current={changeModel && model.id === currentModelId}
            enabled={enabled}
            onSelect={() => onSelect(model.id)}
          />
        ))}
      </div>
      {error ? (
        <div className="stack gap-8">
          <ErrorBanner error={error} />
          {changeModel && isAiKeyProblem(error) ? (
            <Button variant="text" onClick={onSwitchToNewKey} disabled={!enabled} style={{ alignSelf: 'flex-end' }}>
              {t('ai_change_key')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
        <Button variant="text" onClick={onDismiss} disabled={!enabled}>{dismissLabel}</Button>
        <Button variant="filled" onClick={onSave} disabled={!enabled || selectedModel(sheet) === null} busy={sheet.saving}>
          {t(sheet.saving ? 'ai_saving' : 'common_save')}
        </Button>
      </div>
    </div>
  );
}

/** One radio option: the whole row is the target, with the name, badges and a short description. */
function ModelOption({ model, selected, current, enabled, onSelect }: { model: AiModel; selected: boolean; current: boolean; enabled: boolean; onSelect: () => void }) {
  const description = modelDescriptionKey(model.id);
  return (
    <label
      className="row gap-12"
      style={{ minHeight: 56, padding: '8px 4px', borderRadius: 'var(--shape-md)', cursor: enabled ? 'pointer' : 'default', color: 'var(--on-surface)', opacity: enabled ? 1 : 0.6 }}
    >
      <input type="radio" className="lp-radio" name="ai-model" checked={selected} onChange={onSelect} disabled={!enabled} />
      <span className="grow stack" style={{ gap: 2 }}>
        <span className="row" style={{ flexWrap: 'wrap', gap: '4px 8px' }}>
          <span className="body-large">{model.displayName}</span>
          {model.recommended ? <ModelBadge background="var(--primary-container)" color="var(--on-primary-container)">{t('ai_model_recommended')}</ModelBadge> : null}
          {current ? <ModelBadge background="var(--secondary-container)" color="var(--on-secondary-container)">{t('ai_model_current')}</ModelBadge> : null}
          {/* A free key fails on these, so say it before the smoke test does. */}
          {model.paidTierOnly ? <ModelBadge background="var(--tertiary-container)" color="var(--on-tertiary-container)">{t('ai_model_paid_only')}</ModelBadge> : null}
          {model.preview ? <ModelBadge background="var(--surface-container-highest)" color="var(--on-surface-variant)">{t('ai_model_preview')}</ModelBadge> : null}
        </span>
        {description ? <span className="body-small on-surface-variant">{t(description)}</span> : null}
      </span>
    </label>
  );
}

function ModelBadge({ background, color, children }: { background: string; color: string; children: string }) {
  return (
    <span className="lp-badge" style={{ background, color }}>
      {children}
    </span>
  );
}

function ErrorBanner({ error }: { error: unknown }) {
  return (
    <div aria-live="polite">
      <InfoBanner text={<span style={{ whiteSpace: 'pre-line' }}>{aiErrorMessage(error)}</span>} tone="error" />
    </div>
  );
}
