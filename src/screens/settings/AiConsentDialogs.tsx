/*
 * Data-use notices shown before something is sent to Google for the first time (Android: AiConsentDialog,
 * AiTextEntryConsentDialog and AiChatConsentDialog in AiSettingsSection.kt). Each feature has its own consent. Like
 * every dialog they do not close themselves: clear your open flag in both callbacks, and call the repository's
 * setConsent / setTextEntryConsent / setChatConsent / setMailConsent / setImportConsent with true in onAgree.
 */
import { t } from '@/i18n/i18n';
import type { IconName } from '@/ui/Icon';
import { Button } from '@/ui/components/Buttons';
import { Dialog } from '@/ui/components/Dialogs';
import { webTextConsentText } from '@/screens/editor/sentenceLogic';

export type AiConsentKind = 'receipts' | 'text' | 'chat' | 'mail' | 'import';

const CONTENT: Record<AiConsentKind, { icon: IconName; title: string; text: string }> = {
  receipts: { icon: 'CloudUpload', title: 'ai_consent_title', text: 'ai_consent_text' },
  text: { icon: 'TextFields', title: 'ai_text_consent_title', text: 'ai_text_consent_text' },
  chat: { icon: 'Chat', title: 'ai_chat_consent_title', text: 'ai_chat_consent_text' },
  mail: { icon: 'Email', title: 'web_imap_ai_consent_title', text: 'web_imap_ai_consent_text' },
  import: { icon: 'AutoAwesome', title: 'web_import_ai_consent_title', text: 'web_import_ai_consent_text' },
};

export function AiConsentDialog({ kind, onAgree, onDismiss }: { kind: AiConsentKind; onAgree: () => void; onDismiss: () => void }) {
  const content = CONTENT[kind];
  return (
    <Dialog
      title={t(content.title)}
      icon={content.icon}
      onDismiss={onDismiss}
      actions={
        <>
          <Button variant="text" onClick={onDismiss} data-skip-focus>{t('common_cancel')}</Button>
          <Button variant="text" onClick={onAgree}>{t('ai_consent_agree')}</Button>
        </>
      }
    >
      {/* Long text: the dialog body scrolls on small screens. */}
      <div style={{ whiteSpace: 'pre-line' }}>
        {/* The web wording of the dictation paragraph (the browser's speech service, not the phone's), as in the editor. */}
        {kind === 'text' ? webTextConsentText(t(content.text), t('web_editor_text_consent_voice')) : t(content.text)}
      </div>
    </Dialog>
  );
}
