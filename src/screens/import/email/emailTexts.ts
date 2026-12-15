/* UI texts of the e-mail sync's error codes (shared by the import screen and Settings → E-mailové výpisy). */
import { ImapError } from '@/data/imapClient';
import { t } from '@/i18n/i18n';
import type { EmailFile } from './emailSync';

/** The text of a failed /imap request (or of anything else thrown on the way). */
export function imapErrorText(e: unknown): string {
  const code = e instanceof ImapError ? e.code : 'imap-error';
  return t(`web_imap_error_${code}`);
}

/** Why one statement file of an e-mail could not be read. */
export function fileProblemText(error: NonNullable<EmailFile['error']>): string {
  switch (error.code) {
    case 'unknownFormat':
      return t('web_import_error_unknown');
    case 'noRows':
      return t('web_import_error_empty');
    case 'malformed':
      return t('web_import_error_malformed', error.detail ?? '');
    case 'read':
      return t('web_import_error_read');
    default:
      return t(`web_imap_file_error_${error.code}`);
  }
}
