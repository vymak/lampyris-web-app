/*
 * Texts of the connection header of "Více" (Android: MoreScreen.kt ConnectionHeader).
 */
import { t } from '@/i18n/i18n';

export interface ConnectionHeaderInput {
  demo: boolean;
  serverUrl: string | null;
  /** From the server's /about; null while loading or when it failed. */
  serverVersion: string | null;
  userEmail: string | null;
}

/** Demo: "Ukázková data" + the demo hint; server: its address without the scheme + "Firefly III 6.7.15 · e-mail". */
export function connectionHeaderText(input: ConnectionHeaderInput): { title: string; subtitle: string | null } {
  if (input.demo) return { title: t('common_demo_mode'), subtitle: t('more_header_demo_text') };
  const url = input.serverUrl;
  const title = url ? (url.includes('://') ? url.slice(url.indexOf('://') + 3) : url) : t('common_unknown');
  const parts = [
    input.serverVersion ? t('more_header_server_version', input.serverVersion) : null,
    input.userEmail?.trim() ? input.userEmail : null,
  ].filter((p): p is string => !!p);
  return { title, subtitle: parts.length ? parts.join(' · ') : null };
}
