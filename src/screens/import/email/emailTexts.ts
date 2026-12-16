/* UI texts of the e-mail sync's error codes (shared by the import screen and Settings → E-mailové výpisy). */
import { ImapError, type ImapScanResult } from '@/data/imapClient';
import { t } from '@/i18n/i18n';
import type { EmailFile } from './emailSync';

/** The text of a failed /imap request (or of anything else thrown on the way). */
export function imapErrorText(e: unknown): string {
  const code = e instanceof ImapError ? e.code : 'imap-error';
  return t(`web_imap_error_${code}`);
}

/** Why a scan found no statement; null when there is nothing to add (a folder error says it already). */
export function emptyScanText(scan: Pick<ImapScanResult, 'stats' | 'folderErrors'>): string | null {
  const s = scan.stats;
  if (!s) return null;
  if (s.searched === 0) return scan.folderErrors.length > 0 ? null : t('web_imap_sync_none_empty');
  if (s.matched === 0) return t('web_imap_sync_none_no_match', s.searched);
  if (s.matched === s.processed) return t('web_imap_sync_none_processed', s.processed);
  const text = t('web_imap_sync_none_no_attachment', s.matched - s.processed);
  return s.otherAttachments.length > 0 ? `${text} ${t('web_imap_sync_none_attachments', s.otherAttachments.join(', '))}` : text;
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
    case 'ai':
      return t('web_imap_file_error_ai', error.detail ?? '');
    case 'read':
      return t('web_import_error_read');
    default:
      return t(`web_imap_file_error_${error.code}`);
  }
}
