/*
 * "Artificial intelligence" section of the settings (Android: AiSettingsSection.kt + the AI part of SettingsScreen.kt
 * and AiSettingsViewModel.kt). Without a key: an invitation to add one and a link to Google AI Studio. With a key: its
 * state (never any character of the key), the model, change / remove actions and the three consent switches. Below the
 * card a short note on how Google handles the data, with a link to the Gemini API terms.
 *
 * On the web there is no Google Play purchase (the key alone enables the features) and no sharing into the app, so the
 * purchase items and "Read shared receipts right away" are left out.
 */
import { useState } from 'react';
import { useWebConfig } from '@/app/App';
import { useAi, useAiSettings } from '@/app/ai';
import { aiErrorMessage } from '@/data/ai';
import { t } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { useSnackbar } from '@/ui/components/Snackbar';
import { AiConsentDialog, type AiConsentKind } from './AiConsentDialogs';
import { AiKeySheet, type AiSheetResult } from './AiKeySheet';
import { AI_STUDIO_KEY_URL, type AiSheetMode, GEMINI_TERMS_URL } from './aiSettingsLogic';
import { SettingsItem, SettingsSection, SettingsSwitchItem } from './SettingsComponents';

const arrow = <Icon icon="KeyboardArrowRight" />;

export function AiSettingsSection() {
  const ai = useAi();
  const settings = useAiSettings();
  const config = useWebConfig();
  const snackbar = useSnackbar();
  const [sheet, setSheet] = useState<AiSheetMode | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [consent, setConsent] = useState<AiConsentKind | null>(null);
  const [removing, setRemoving] = useState(false);

  const report = (e: unknown) => snackbar.show(aiErrorMessage(e));

  const setConsentValue = (kind: AiConsentKind, given: boolean) => {
    const write =
      kind === 'receipts' ? ai.setConsent(given) : kind === 'text' ? ai.setTextEntryConsent(given) : kind === 'mail' ? ai.setMailConsent(given) : kind === 'import' ? ai.setImportConsent(given) : ai.setChatConsent(given);
    write.catch(report);
  };
  // Turning a consent on shows the data-use notice first; off takes effect at once.
  const onConsentChange = (kind: AiConsentKind) => (given: boolean) => (given ? setConsent(kind) : setConsentValue(kind, false));

  const removeKey = () => {
    if (removing) return;
    setRemoving(true);
    ai.removeKey().then(
      () => {
        setRemoving(false);
        snackbar.show(t('ai_snackbar_key_removed'));
      },
      (e: unknown) => {
        setRemoving(false);
        report(e);
      },
    );
  };

  const onSheetDone = (result: AiSheetResult) => {
    setSheet(null);
    if (result.kind === 'keySaved') snackbar.show(t('ai_snackbar_key_saved'));
    else if (result.kind === 'modelChanged') snackbar.show(t('ai_snackbar_model_changed', result.displayName));
  };

  return (
    <div className="stack">
      <SettingsSection title={t('ai_section')}>
        {!settings.hasKey ? (
          <>
            <SettingsItem
              title={t('ai_add_key')}
              icon="AutoAwesome"
              supporting={t('ai_add_key_supporting')}
              onClick={() => setSheet('ADD_KEY')}
              titleColor="var(--primary)"
              iconBackground="var(--primary-container)"
              iconColor="var(--on-primary-container)"
              trailing={arrow}
            />
            <SettingsItem
              title={t('ai_get_key')}
              icon="Key"
              supporting={t('ai_get_key_supporting')}
              href={AI_STUDIO_KEY_URL}
              actionLabel={t('ai_open_studio')}
              iconBackground="var(--tertiary-container)"
              iconColor="var(--on-tertiary-container)"
              trailing={<Icon icon="OpenInNew" />}
            />
          </>
        ) : (
          <>
            {/* Deliberately no part of the key: once saved it is only replaceable (never shown, not even masked). */}
            <SettingsItem
              title={t('ai_key_saved')}
              icon="Key"
              supporting={t('web_settings_ai_key_saved_supporting')}
              iconBackground="var(--primary-container)"
              iconColor="var(--on-primary-container)"
            />
            <SettingsItem
              title={t('ai_change_model')}
              icon="Tune"
              supporting={settings.modelDisplayName?.trim() || settings.modelId || t('ai_model_missing')}
              onClick={() => setSheet('CHANGE_MODEL')}
              enabled={!removing}
              trailing={arrow}
            />
            <SettingsItem
              title={t('ai_change_key')}
              icon="Autorenew"
              supporting={t('ai_change_key_supporting')}
              onClick={() => setSheet('CHANGE_KEY')}
              enabled={!removing}
              trailing={arrow}
            />
            <SettingsSwitchItem
              title={t('ai_consent')}
              icon="CloudUpload"
              supporting={t(settings.consentGiven ? 'ai_consent_on' : 'ai_consent_off')}
              checked={settings.consentGiven}
              onChange={onConsentChange('receipts')}
              enabled={!removing}
            />
            <SettingsSwitchItem
              title={t('ai_text_consent')}
              icon="TextFields"
              supporting={t(settings.textEntryConsentGiven ? 'ai_text_consent_on' : 'ai_text_consent_off')}
              checked={settings.textEntryConsentGiven}
              onChange={onConsentChange('text')}
              enabled={!removing}
            />
            <SettingsSwitchItem
              title={t('ai_chat_consent')}
              icon="Chat"
              supporting={t(settings.chatConsentGiven ? 'ai_chat_consent_on' : 'ai_chat_consent_off')}
              checked={settings.chatConsentGiven}
              onChange={onConsentChange('chat')}
              enabled={!removing}
            />
            <SettingsSwitchItem
              title={t('web_import_ai_consent')}
              icon="AutoAwesome"
              supporting={t(settings.importConsentGiven ? 'web_import_ai_consent_on' : 'web_import_ai_consent_off')}
              checked={settings.importConsentGiven}
              onChange={onConsentChange('import')}
              enabled={!removing}
            />
            {config.imap ? (
              <SettingsSwitchItem
                title={t('web_imap_ai_consent')}
                icon="Email"
                supporting={t(settings.mailConsentGiven ? 'web_imap_ai_consent_on' : 'web_imap_ai_consent_off')}
                checked={settings.mailConsentGiven}
                onChange={onConsentChange('mail')}
                enabled={!removing}
              />
            ) : null}
            <SettingsItem
              title={t(removing ? 'ai_removing_key' : 'ai_remove_key')}
              icon="KeyOff"
              onClick={() => setConfirmRemove(true)}
              enabled={!removing}
              titleColor="var(--error)"
              iconBackground="var(--error-container)"
              iconColor="var(--on-error-container)"
              trailing={removing ? <span className="lp-spinner small" /> : null}
            />
          </>
        )}
      </SettingsSection>

      {/* What is sent to Google and when, and a link to the Gemini API terms. */}
      <div className="stack" style={{ padding: '8px 8px 0 16px' }}>
        <p className="body-small on-surface-variant" style={{ margin: 0, paddingRight: 8 }}>{t('ai_privacy_note')}</p>
        <a className="lp-btn text has-icon" href={GEMINI_TERMS_URL} target="_blank" rel="noreferrer noopener" style={{ alignSelf: 'flex-start' }}>
          <Icon icon="PrivacyTip" size={18} />
          {t('ai_terms_link')}
          <Icon icon="OpenInNew" size={18} label={t('ai_open_terms')} />
        </a>
      </div>

      {sheet ? <AiKeySheet mode={sheet} onDone={onSheetDone} onDismiss={() => setSheet(null)} /> : null}
      {confirmRemove ? (
        <ConfirmDialog
          title={t('ai_remove_title')}
          text={t('ai_remove_text')}
          confirmLabel={t('ai_remove_confirm')}
          destructive
          icon="KeyOff"
          onConfirm={() => {
            setConfirmRemove(false);
            removeKey();
          }}
          onDismiss={() => setConfirmRemove(false)}
        />
      ) : null}
      {consent ? (
        <AiConsentDialog
          kind={consent}
          onAgree={() => {
            setConsent(null);
            setConsentValue(consent, true);
          }}
          onDismiss={() => setConsent(null)}
        />
      ) : null}
    </div>
  );
}
