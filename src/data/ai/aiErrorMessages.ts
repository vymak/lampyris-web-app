/*
 * User-facing texts for AI errors (Android: ui/settings/AiErrors.kt), usable by every AI screen (settings, receipts,
 * sentences, rules, chat). Anything that is not an AiError falls back to the general errorMessage()/errorTitle().
 */
import { AiError } from '@/domain/ai';
import { t } from '@/i18n/i18n';
import { errorMessage, errorTitle } from '@/ui/components/errors';

/** Longest part of a Google error message shown to the user (they can be long and are in English). */
const MAX_DETAIL_LENGTH = 200;

function withDetail(message: string, detail: string | null): string {
  const clean = detail?.trim().replace(/\s+/g, ' ') ?? '';
  if (!clean) return message;
  const shown = clean.length > MAX_DETAIL_LENGTH ? clean.slice(0, MAX_DETAIL_LENGTH - 1).trimEnd() + '…' : clean;
  return t('ai_error_with_detail', message, shown);
}

/** Localized description of an AI error (Gemini API with the user's own key). */
export function aiErrorMessage(e: unknown): string {
  if (!(e instanceof AiError)) return errorMessage(e);
  switch (e.kind) {
    case 'notConfigured':
      return t('ai_error_not_configured');
    case 'invalidKey':
      return t('ai_error_invalid_key');
    // 403 has many causes (blocked or leaked key, unverified project, billing): Google's own text tells which one.
    case 'permissionDenied':
      return withDetail(t('ai_error_permission'), e.detail);
    // 429/402: Google says which limit (per minute, per day, prepaid credit).
    case 'quotaExceeded':
      return withDetail(t('ai_error_quota'), e.detail);
    case 'modelNotFound':
      return t('ai_error_model_not_found', e.detail ?? '');
    case 'blocked':
      return t('ai_error_blocked', e.detail ?? '');
    case 'unreadable':
      return t('ai_error_unreadable');
    case 'network':
      return t(e.detail === 'timeout' ? 'ai_error_network_timeout' : 'ai_error_network');
    case 'server':
      if (e.code >= 500 && e.code <= 599) return t('ai_error_server_unavailable', e.code);
      // E.g. 400 FAILED_PRECONDITION (billing, region) or INVALID_ARGUMENT: only Google's text says what to fix.
      if (e.code > 0) return withDetail(t('ai_error_server', e.code), e.detail);
      return t('ai_error_server_unknown');
    case 'storage':
      return t('web_settings_ai_error_storage');
  }
}

/** A short title for an AI error (error states and banners). */
export function aiErrorTitle(e: unknown): string {
  if (!(e instanceof AiError)) return errorTitle(e);
  switch (e.kind) {
    case 'notConfigured':
    case 'invalidKey':
    case 'permissionDenied':
      return t('web_settings_ai_error_title_key');
    case 'quotaExceeded':
      return t('web_settings_ai_error_title_quota');
    case 'modelNotFound':
      return t('web_settings_ai_error_title_model');
    case 'blocked':
      return t('web_settings_ai_error_title_blocked');
    case 'unreadable':
      return t('web_settings_ai_error_title_unreadable');
    case 'network':
      return t('common_error_title_network');
    case 'server':
      return t('web_settings_ai_error_title_server');
    case 'storage':
      return t('web_settings_ai_error_title_storage');
  }
}

/** True for the errors that a new key can fix (offer "Change key"). */
export function isAiKeyProblem(e: unknown): boolean {
  return e instanceof AiError && (e.kind === 'invalidKey' || e.kind === 'permissionDenied' || e.kind === 'notConfigured');
}
