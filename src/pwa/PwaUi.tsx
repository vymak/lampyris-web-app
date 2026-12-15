/*
 * The PWA parts of the UI (web only): the shell's offline banner, the "new version" snackbar, the overview's one-time
 * install hint and the Settings section "Web app" (install, offline reading, update).
 */
import { useEffect, useState } from 'react';
import { updateSettings, useSettings } from '@/data/settings';
import { formatClock, formatDate } from '@/format/date';
import { t } from '@/i18n/i18n';
import { Button } from '@/ui/components/Buttons';
import { InfoBanner } from '@/ui/components/Cards';
import { useSnackbar } from '@/ui/components/Snackbar';
import { SettingsItem, SettingsSection, SettingsSwitchItem } from '@/screens/settings/SettingsComponents';
import { dismissInstallHint, installHintDismissed, promptInstall, useInstallState } from './install';
import { disableOfflineReading, offlineReadingAvailable, useOnline, useServedFromStore } from './offlineReading';
import { applyUpdate, serviceWorkerSupported, useUpdateAvailable } from './serviceWorker';
import './pwa.css';

/** "15. 12. 2026 14:05" in the browser's time zone. */
function formatStamp(at: number): string {
  const d = new Date(at);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `${formatDate(date)} ${formatClock(d.getHours(), d.getMinutes())}`;
}

/**
 * Above the screens while the browser is offline, or while the screens show answers kept for offline reading
 * because the server cannot be reached. Server connections only (the demo works offline).
 */
export function OfflineBanner() {
  const online = useOnline();
  const servedAt = useServedFromStore();
  const { connectionMode } = useSettings();
  if (connectionMode !== 'server' || (online && servedAt === null)) return null;
  const title = online ? t('web_pwa_stored_title') : t('web_pwa_offline_title');
  const text = servedAt !== null ? t('web_pwa_offline_stored', formatStamp(servedAt)) : t('web_pwa_offline_text');
  return (
    <div className="lp-offline-banner" role="status">
      <InfoBanner tone="warning" icon="CloudOff" title={title} text={text} />
    </div>
  );
}

/** Shows "A new version is available · Reload" when a new service worker waits. Render inside SnackbarProvider. */
export function PwaUpdates() {
  const available = useUpdateAvailable();
  // show is stable (the context value object is not: depending on it would show the snackbar again and again).
  const { show } = useSnackbar();
  useEffect(() => {
    if (!available) return;
    show(t('web_pwa_update_available'), { actionLabel: t('web_pwa_update_reload'), onAction: applyUpdate, durationMs: 24 * 60 * 60 * 1000 });
  }, [available, show]);
  return null;
}

/** The overview's install hint: once, until installed or dismissed. */
export function InstallHint() {
  const state = useInstallState();
  const [dismissed, setDismissed] = useState(installHintDismissed);
  if (dismissed || (state !== 'prompt' && state !== 'ios')) return null;
  const dismiss = () => {
    dismissInstallHint();
    setDismissed(true);
  };
  return (
    <div className="lp-install-hint">
      <InfoBanner
        icon="AddToHomeScreen"
        title={t('web_pwa_hint_title')}
        text={state === 'ios' ? t('web_pwa_hint_ios_text') : t('web_pwa_hint_text')}
        action={
          <div className="row gap-8">
            {state === 'prompt' ? (
              <Button
                variant="tonal"
                icon="AddToHomeScreen"
                onClick={() => {
                  void promptInstall().then((done) => {
                    if (done) dismiss();
                  });
                }}
              >
                {t('web_pwa_hint_install')}
              </Button>
            ) : null}
            <Button variant="text" onClick={dismiss}>
              {state === 'ios' ? t('web_pwa_hint_ok') : t('web_pwa_hint_dismiss')}
            </Button>
          </div>
        }
      />
    </div>
  );
}

/** Settings → "Web app": installation, offline reading (server connections), a waiting update. */
export function PwaSettingsSection() {
  const settings = useSettings();
  const install = useInstallState();
  const update = useUpdateAvailable();
  const secure = typeof window !== 'undefined' && window.isSecureContext;
  const server = settings.connectionMode === 'server';
  const available = offlineReadingAvailable();
  const offlinePossible = available.secure && available.remembered;

  let installItem;
  if (install === 'installed') {
    installItem = <SettingsItem title={t('web_pwa_installed')} icon="AddToHomeScreen" supporting={t('web_pwa_installed_supporting')} />;
  } else if (install === 'prompt') {
    installItem = (
      <SettingsItem
        title={t('web_pwa_install')}
        icon="AddToHomeScreen"
        supporting={t('web_pwa_install_supporting')}
        onClick={() => void promptInstall()}
        titleColor="var(--primary)"
        iconBackground="var(--primary-container)"
        iconColor="var(--on-primary-container)"
      />
    );
  } else if (install === 'ios') {
    installItem = <SettingsItem title={t('web_pwa_install_ios_title')} icon="AddToHomeScreen" supporting={t('web_pwa_install_ios')} />;
  } else {
    installItem = (
      <SettingsItem
        title={t('web_pwa_install')}
        icon="AddToHomeScreen"
        supporting={secure ? t('web_pwa_install_unavailable') : t('web_pwa_install_needs_https')}
      />
    );
  }

  return (
    <SettingsSection title={t('web_pwa_section')}>
      {installItem}
      {server ? (
        <SettingsSwitchItem
          title={t('web_pwa_offline_reading')}
          icon="CloudOff"
          supporting={
            offlinePossible
              ? t('web_pwa_offline_reading_supporting')
              : !available.secure
                ? t('web_pwa_offline_reading_needs_https')
                : t('web_pwa_offline_reading_needs_remember')
          }
          checked={settings.offlineReading && offlinePossible}
          enabled={offlinePossible}
          onChange={(on) => {
            if (on) updateSettings({ offlineReading: true });
            else void disableOfflineReading(updateSettings);
          }}
        />
      ) : null}
      {update && serviceWorkerSupported() ? (
        <SettingsItem
          title={t('web_pwa_update_available')}
          icon="Update"
          supporting={t('web_pwa_update_supporting')}
          onClick={applyUpdate}
          actionLabel={t('web_pwa_update_reload')}
          titleColor="var(--primary)"
          iconBackground="var(--primary-container)"
          iconColor="var(--on-primary-container)"
        />
      ) : null}
    </SettingsSection>
  );
}
