/*
 * Settings → E-mailové výpisy (web only): the mailbox the import screen syncs statements from, the rules per bank and
 * removing it all. Shown only when the server has the feature on (IMAP_ENABLED); outside a secure context (plain http)
 * only an explanation, because the mail password could not be stored encrypted and the server refuses anyway.
 */
import { useState } from 'react';
import { useWebConfig } from '@/app/App';
import { emailSyncState, removeImapSetup, useImapSetup } from '@/data/imapSettings';
import { t } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { EmailMailboxSheet } from './EmailMailboxSheet';
import { EmailRulesSheet } from './EmailRulesSheet';
import { SettingsItem, SettingsSection } from './SettingsComponents';

export function EmailSettingsSection() {
  const config = useWebConfig();
  const setup = useImapSetup();
  const [dialog, setDialog] = useState<'mailbox' | 'rules' | 'remove' | null>(null);
  const state = emailSyncState(config.imap);
  if (state === 'off') return null;

  const arrow = <Icon icon="KeyboardArrowRight" />;
  return (
    <>
      <SettingsSection title={t('web_imap_section')}>
        {state === 'insecure' ? (
          <SettingsItem title={t('web_imap_insecure_title')} icon="Lock" supporting={t('web_imap_insecure_text')} iconBackground="var(--tertiary-container)" iconColor="var(--on-tertiary-container)" />
        ) : !setup.mailbox ? (
          <SettingsItem title={t('web_imap_setup')} icon="Email" supporting={t('web_imap_setup_supporting')} onClick={() => setDialog('mailbox')} trailing={arrow} />
        ) : (
          <>
            <SettingsItem
              title={t('web_imap_mailbox')}
              icon="Email"
              supporting={
                <>
                  {t('web_imap_mailbox_line', setup.mailbox.user, `${setup.mailbox.host}:${setup.mailbox.port}`)}
                  {setup.keywords !== null ? (
                    <>
                      <br />
                      {t(setup.keywords ? 'web_imap_keywords_on' : 'web_imap_keywords_off')}
                    </>
                  ) : null}
                </>
              }
              onClick={() => setDialog('mailbox')}
              trailing={arrow}
            />
            <SettingsItem
              title={t('web_imap_rules')}
              icon="Rule"
              supporting={setup.rules.length === 0 ? t('web_imap_rules_none') : t('web_imap_rules_count', setup.rules.length)}
              onClick={() => setDialog('rules')}
              trailing={arrow}
            />
            <SettingsItem
              title={t('web_imap_remove')}
              icon="DeleteOutline"
              onClick={() => setDialog('remove')}
              titleColor="var(--error)"
              iconBackground="var(--error-container)"
              iconColor="var(--on-error-container)"
            />
          </>
        )}
      </SettingsSection>
      {dialog === 'mailbox' ? <EmailMailboxSheet onDismiss={() => setDialog(null)} /> : null}
      {dialog === 'rules' ? <EmailRulesSheet onDismiss={() => setDialog(null)} /> : null}
      {dialog === 'remove' ? (
        <ConfirmDialog
          title={t('web_imap_remove_title')}
          text={t('web_imap_remove_text')}
          confirmLabel={t('web_imap_remove')}
          destructive
          icon="DeleteOutline"
          onConfirm={() => {
            setDialog(null);
            void removeImapSetup();
          }}
          onDismiss={() => setDialog(null)}
        />
      ) : null}
    </>
  );
}
