/*
 * The consent dialogs of the AI features in the editor and the transaction detail (Android: AiConsentDialog and
 * AiTextEntryConsentDialog in ui/settings/AiSettingsSection.kt). Kept apart from the editor so the detail can show the
 * receipt consent without loading the editor's code. The callers store the consent (useAi().setConsent ...).
 */
import { t } from '@/i18n/i18n';
import { Button } from '@/ui/components/Buttons';
import { Dialog } from '@/ui/components/Dialogs';
import { webTextConsentText } from './sentenceLogic';

function ConsentDialog({ icon, title, text, onAgree, onDismiss }: { icon: 'CloudUpload' | 'TextFields'; title: string; text: string; onAgree: () => void; onDismiss: () => void }) {
  return (
    <Dialog
      icon={icon}
      title={title}
      onDismiss={onDismiss}
      narrow
      actions={
        <>
          <Button variant="text" onClick={onDismiss} data-skip-focus>
            {t('common_cancel')}
          </Button>
          <Button variant="text" onClick={onAgree}>
            {t('ai_consent_agree')}
          </Button>
        </>
      }
    >
      {/* Long text: scrolls on small screens. */}
      <div style={{ whiteSpace: 'pre-line', maxHeight: '50dvh', overflowY: 'auto' }}>{text}</div>
    </Dialog>
  );
}

/** Before the first receipt scan or "Vytěžit": photos and PDFs go to Google. The caller stores the consent. */
export function AiConsentDialog({ onAgree, onDismiss }: { onAgree: () => void; onDismiss: () => void }) {
  return <ConsentDialog icon="CloudUpload" title={t('ai_consent_title')} text={t('ai_consent_text')} onAgree={onAgree} onDismiss={onDismiss} />;
}

/**
 * Before the first "Vyplnit" or dictation of "Zadat větou", separate from the receipt consent: the sentence and the
 * names of accounts, categories and budgets go to Google, and the browser's speech service may receive the audio.
 */
export function AiTextEntryConsentDialog({ onAgree, onDismiss }: { onAgree: () => void; onDismiss: () => void }) {
  const text = webTextConsentText(t('ai_text_consent_text'), t('web_editor_text_consent_voice'));
  return <ConsentDialog icon="TextFields" title={t('ai_text_consent_title')} text={text} onAgree={onAgree} onDismiss={onDismiss} />;
}
