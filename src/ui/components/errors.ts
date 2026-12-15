/*
 * Localized messages for data-layer errors (Android: ui/components/Errors.kt).
 */
import { FireflyError } from '@/domain/errors';
import type { IconName } from '../Icon';
import { t } from '@/i18n/i18n';

function fieldLabelKey(field: string): string | null {
  const last = field.slice(field.lastIndexOf('.') + 1);
  switch (last) {
    case 'amount': case 'amount_min': case 'amount_max': case 'target_amount': case 'current_amount':
      return 'common_amount';
    case 'foreign_amount':
      return 'common_foreign_amount';
    case 'description':
      return 'common_description';
    case 'name': case 'title': case 'group_title':
      return 'common_name';
    case 'date': case 'start': case 'end': case 'start_date': case 'target_date':
      return 'common_date';
    case 'source_id': case 'source_name':
      return 'common_source_account';
    case 'destination_id': case 'destination_name':
      return 'common_destination_account';
    case 'account_id': case 'accounts':
      return 'common_account';
    case 'category_id': case 'category_name':
      return 'common_category';
    case 'budget_id': case 'budget_name':
      return 'common_budget';
    case 'tags':
      return 'common_tags';
    case 'notes':
      return 'common_notes';
    case 'currency_id': case 'currency_code': case 'foreign_currency_id': case 'foreign_currency_code':
      return 'common_currency';
    default:
      return null;
  }
}

function validationMessage(error: FireflyError): string {
  const first = Object.entries(error.fieldErrors).find(([, msgs]) => msgs.some((m) => m.trim()));
  if (first) {
    const [field, msgs] = first;
    const message = msgs.find((m) => m.trim())!.trim();
    const key = fieldLabelKey(field);
    const fieldText = key ? t('common_error_field', t(key), message) : message;
    return `${t('common_error_validation')}\n${fieldText}`;
  }
  const server = error.message.trim();
  return server ? t('common_error_validation_with_message', server) : t('common_error_validation');
}

function networkMessage(error: FireflyError): string {
  // The browser knows it has no connection: say so rather than blame the server.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return t('web_pwa_error_offline');
  return error.message === 'timeout' ? t('common_error_network_timeout') : t('common_error_network');
}

export function errorMessage(error: unknown): string {
  if (!(error instanceof FireflyError)) return t('common_error_generic');
  switch (error.kind) {
    case 'network':
      return networkMessage(error);
    case 'unauthorized':
      return t('common_error_unauthorized');
    case 'forbidden':
      return t('common_error_forbidden');
    case 'notFound':
      return t('common_error_not_found');
    case 'validation':
      return validationMessage(error);
    case 'server':
      return error.code > 0 ? t('common_error_server', error.code) : t('common_error_server_unreadable');
    case 'notFireflyApi':
      return error.code > 0 ? t('common_error_not_firefly_api', error.code) : t('common_error_not_firefly_api_no_code');
    case 'notConfigured':
      return t('common_error_not_configured');
    case 'proxyForbidden':
      return t('web_proxy_forbidden');
  }
}

export function errorTitle(error: unknown): string {
  if (!(error instanceof FireflyError)) return t('common_error_title');
  const keys: Record<FireflyError['kind'], string> = {
    network: 'common_error_title_network',
    unauthorized: 'common_error_title_unauthorized',
    forbidden: 'common_error_title_forbidden',
    notFound: 'common_error_title_not_found',
    validation: 'common_error_title_validation',
    server: 'common_error_title_server',
    notFireflyApi: 'common_error_title_not_firefly_api',
    notConfigured: 'common_error_title_not_configured',
    proxyForbidden: 'common_error_title_forbidden',
  };
  return t(keys[error.kind]);
}

export function errorIcon(error: unknown): IconName {
  if (!(error instanceof FireflyError)) return 'ErrorOutline';
  const icons: Record<FireflyError['kind'], IconName> = {
    network: 'CloudOff',
    unauthorized: 'Key',
    forbidden: 'Block',
    notFound: 'SearchOff',
    validation: 'ReportProblem',
    server: 'Dns',
    notFireflyApi: 'Language',
    notConfigured: 'LinkOff',
    proxyForbidden: 'Block',
  };
  return icons[error.kind];
}
