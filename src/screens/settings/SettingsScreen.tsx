/*
 * App settings (Android: ui/settings/SettingsScreen.kt + SettingsViewModel.kt): appearance (language, theme),
 * privacy (Hide amounts), the default account of new withdrawals, artificial intelligence (AiSettingsSection: the
 * Google AI Studio key, the model and the consents), the connection (server, Firefly III version, custom headers, the
 * token page, sign out / leave the demo) and the app version.
 *
 * Not on the web (see docs/WEB_PORTING_GUIDE.md): dynamic colour, the app lock, notifications, payments from
 * notifications, the watch, and the Google Play purchase of the AI features (the web needs only the key).
 */
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { type LoadState, useLoad } from '@/app/data';
import { useWebConfig } from '@/app/App';
import { paths } from '@/app/paths';
import { type ThemeMode, signOut, updateSettings, useSettings } from '@/data/settings';
import { ACCENT_LABEL, AccentDialog } from './AccentDialog';
import { dataSourceKey, removeTemplateSource } from '@/screens/templates/templateStore';
import type { Account } from '@/domain/models';
import { LANGUAGES, type UiLanguage, language, languageChosen, setLanguage, t } from '@/i18n/i18n';
import type { IconName } from '@/ui/Icon';
import { Screen } from '@/ui/components/Screen';
import { Button, IconButton } from '@/ui/components/Buttons';
import { CircleIcon } from '@/ui/components/Cards';
import { ConfirmDialog, Dialog } from '@/ui/components/Dialogs';
import { MoneyText } from '@/ui/components/Money';
import { errorMessage, errorTitle } from '@/ui/components/errors';
import { accountIconOf } from '@/ui/components/labels';
import { Icon } from '@/ui/Icon';
import { LanguageFlag } from '@/ui/components/LanguageFlag';
import { AiSettingsSection } from './AiSettingsSection';
import { CustomHeadersSheet } from './CustomHeadersSheet';
import { EmailSettingsSection } from './EmailSettingsSection';
import { PwaSettingsSection } from '@/pwa/PwaUi';
import { forgetRecent, openShortcutsHelp } from '@/screens/palette/paletteStore';
import { RadioRow, SettingsItem, SettingsSection, SettingsSwitchItem } from './SettingsComponents';

/** Options of the theme dialog: dark (the default) first. */
const THEME_ORDER: ThemeMode[] = ['dark', 'light', 'system'];
const THEME_LABEL: Record<ThemeMode, string> = { system: 'settings_theme_system', light: 'settings_theme_light', dark: 'settings_theme_dark' };
const THEME_ICON: Record<ThemeMode, IconName> = { system: 'BrightnessAuto', light: 'LightMode', dark: 'DarkMode' };

/**
 * The server's "Remote access and tokens" page (Firefly III 6.7: Options > Profile, route GET /profile/oauth), where
 * Personal Access Tokens are created and revoked.
 */
export function tokenPageUrl(serverUrl: string): string {
  return `${serverUrl.replace(/\/+$/, '')}/profile/oauth`;
}

/** The browser's language as the app would pick it without a choice (Czech only for a Czech browser). */
function browserLanguage(): UiLanguage {
  const nav = typeof navigator !== 'undefined' ? (navigator.languages ?? [navigator.language]) : [];
  return nav.some((l) => l?.toLowerCase().startsWith('cs')) ? 'cs' : 'en';
}
const endonym = (lang: UiLanguage) => LANGUAGES.find((l) => l.tag === lang)?.endonym ?? lang;

export default function SettingsScreen() {
  const navigate = useNavigate();
  const settings = useSettings();
  const config = useWebConfig();
  const server = settings.connectionMode === 'server';
  const accounts = useLoad(async (s) => (await s.firefly.accounts('asset')).filter((a) => a.active && a.type === 'ASSET'), []);
  const serverInfo = useLoad((s) => (server ? s.firefly.serverInfo() : Promise.resolve(null)), [server]);

  const [dialog, setDialog] = useState<'theme' | 'accent' | 'language' | 'account' | 'signOut' | 'headers' | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const doSignOut = async () => {
    setSigningOut(true);
    // The next connection starts on the overview, not here.
    window.history.replaceState(null, '', paths.dashboard());
    // Templates belong to the server (Android deletes them on sign out too).
    const key = dataSourceKey();
    if (key) {
      removeTemplateSource(key);
      // So do the quick search's recent items.
      forgetRecent(key);
    }
    await signOut();
  };

  const followsBrowser = !languageChosen();
  const defaultAccountLabel = (() => {
    const id = settings.defaultAccountId;
    if (id === null) return t('settings_default_account_none');
    if (accounts.state.status === 'loading') return t('common_loading');
    if (accounts.state.status === 'error') return errorTitle(accounts.state.error);
    return accounts.state.data.find((a) => a.id === id)?.name ?? t('settings_default_account_missing');
  })();

  return (
    <Screen title={t('common_settings')} onBack={() => navigate(-1)}>
      <div className="stack gap-24" style={{ paddingTop: 8 }}>
        <SettingsSection title={t('settings_section_appearance')}>
          <SettingsItem
            title={t('settings_language')}
            icon="Language"
            supporting={followsBrowser ? t('web_settings_language_browser', endonym(browserLanguage())) : endonym(language())}
            trailing={<LanguageFlag lang={language()} size={24} />}
            onClick={() => setDialog('language')}
          />
          <SettingsItem title={t('settings_theme')} icon={THEME_ICON[settings.themeMode]} supporting={t(THEME_LABEL[settings.themeMode])} onClick={() => setDialog('theme')} />
          {/* Web only: the accent colour (theme.css). */}
          <SettingsItem title={t('web_accent_title')} icon="Palette" supporting={t(ACCENT_LABEL[settings.accentColor ?? 'lampyris'])} onClick={() => setDialog('accent')} />
          {/* Web only: the keyboard shortcuts (src/screens/palette). */}
          <SettingsItem title={t('web_palette_shortcuts')} icon="Keyboard" supporting={t('web_palette_shortcuts_supporting')} onClick={openShortcutsHelp} />
        </SettingsSection>

        <SettingsSection title={t('settings_section_privacy')}>
          <SettingsSwitchItem
            title={t('common_hide_amounts')}
            icon="VisibilityOff"
            supporting={t('settings_hide_amounts_supporting')}
            checked={settings.hideAmounts}
            onChange={(v) => updateSettings({ hideAmounts: v })}
          />
        </SettingsSection>

        <SettingsSection title={t('common_transactions')}>
          <SettingsItem
            title={t('settings_default_account')}
            icon="AccountBalanceWallet"
            supporting={defaultAccountLabel}
            onClick={() => {
              if (accounts.state.status === 'error') accounts.reload();
              setDialog('account');
            }}
          />
        </SettingsSection>

        <AiSettingsSection />

        <EmailSettingsSection />

        <SettingsSection title={t('settings_section_connection')}>
          {server ? (
            <>
              {settings.serverUrl ? <SettingsItem title={t('settings_server_url')} icon="Dns" supporting={settings.serverUrl} /> : null}
              {serverInfo.state.status === 'loading' ? <SettingsItem title={t('settings_server_version')} icon="NewReleases" supporting={t('common_loading')} /> : null}
              {serverInfo.state.status === 'error' ? (
                <SettingsItem
                  title={t('settings_server_version')}
                  icon="NewReleases"
                  supporting={t('settings_server_info_error')}
                  trailing={<IconButton icon="Refresh" label={t('common_retry')} onClick={() => serverInfo.reload()} />}
                />
              ) : null}
              {serverInfo.state.status === 'success' && serverInfo.state.data ? (
                <>
                  <SettingsItem
                    title={t('settings_server_version')}
                    icon="NewReleases"
                    supporting={t('settings_server_version_value', serverInfo.state.data.version, serverInfo.state.data.apiVersion)}
                  />
                  {serverInfo.state.data.userEmail?.trim() ? <SettingsItem title={t('settings_user')} icon="Person" supporting={serverInfo.state.data.userEmail} /> : null}
                </>
              ) : null}
              <SettingsItem
                title={t('settings_headers_title')}
                icon="VpnKey"
                supporting={t('settings_headers_supporting')}
                onClick={() => setDialog('headers')}
                enabled={!signingOut}
              />
              {settings.serverUrl ? (
                // Informational: tokens are created and revoked in Firefly III; replacing one means signing out below.
                <SettingsItem
                  title={t('settings_manage_token')}
                  icon="Key"
                  supporting={t('settings_manage_token_supporting')}
                  href={tokenPageUrl(settings.serverUrl)}
                  actionLabel={t('settings_manage_token_open')}
                  enabled={!signingOut}
                  iconBackground="var(--tertiary-container)"
                  iconColor="var(--on-tertiary-container)"
                  trailing={<Icon icon="OpenInNew" />}
                />
              ) : null}
              <SettingsItem
                title={t(signingOut ? 'settings_signing_out' : 'settings_sign_out')}
                icon="Logout"
                onClick={() => setDialog('signOut')}
                enabled={!signingOut}
                titleColor="var(--error)"
                iconBackground="var(--error-container)"
                iconColor="var(--on-error-container)"
                trailing={signingOut ? <span className="lp-spinner small" /> : null}
              />
            </>
          ) : (
            <>
              <SettingsItem
                title={t('settings_demo_title')}
                icon="Science"
                supporting={t('web_settings_demo_text')}
                iconBackground="var(--tertiary-container)"
                iconColor="var(--on-tertiary-container)"
              />
              <SettingsItem
                title={t('settings_connect_own_server')}
                icon="AddLink"
                onClick={() => void doSignOut()}
                enabled={!signingOut}
                titleColor="var(--primary)"
                iconBackground="var(--primary-container)"
                iconColor="var(--on-primary-container)"
                trailing={signingOut ? <span className="lp-spinner small" /> : <Icon icon="KeyboardArrowRight" />}
              />
            </>
          )}
        </SettingsSection>

        <PwaSettingsSection />

        <SettingsSection title={t('settings_section_about')}>
          <SettingsItem title={t('settings_app_version')} icon="Info" supporting={`${t('app_name')} ${config.version}`} />
        </SettingsSection>
      </div>

      {dialog === 'language' ? <LanguageDialog followsBrowser={followsBrowser} onDismiss={() => setDialog(null)} /> : null}
      {dialog === 'theme' ? (
        <ThemeDialog
          current={settings.themeMode}
          onSelect={(mode) => {
            setDialog(null);
            updateSettings({ themeMode: mode });
          }}
          onDismiss={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'accent' ? (
        <AccentDialog current={settings.accentColor ?? 'lampyris'} onSelect={(accentColor) => updateSettings({ accentColor })} onDismiss={() => setDialog(null)} />
      ) : null}
      {dialog === 'account' ? (
        <DefaultAccountDialog
          selectedId={settings.defaultAccountId}
          state={accounts.state}
          onRetry={() => accounts.reload()}
          onSelect={(id) => {
            setDialog(null);
            updateSettings({ defaultAccountId: id });
          }}
          onDismiss={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'headers' ? <CustomHeadersSheet onDismiss={() => setDialog(null)} /> : null}
      {dialog === 'signOut' ? (
        <ConfirmDialog
          title={t('settings_sign_out_title')}
          text={t('settings_sign_out_text')}
          confirmLabel={t('settings_sign_out')}
          destructive
          icon="Logout"
          onConfirm={() => {
            setDialog(null);
            void doSignOut();
          }}
          onDismiss={() => setDialog(null)}
        />
      ) : null}
    </Screen>
  );
}

/** The language picker: the browser's language or one of the app's, each in its own name. A change reloads the app. */
function LanguageDialog({ followsBrowser, onDismiss }: { followsBrowser: boolean; onDismiss: () => void }) {
  const current = language();
  const choose = (lang: UiLanguage | null) => {
    onDismiss();
    const selected = followsBrowser ? null : current;
    if (lang !== selected) setLanguage(lang);
  };
  return (
    <Dialog title={t('settings_language')} icon="Language" onDismiss={onDismiss} narrow form actions={<Button variant="text" onClick={onDismiss}>{t('common_cancel')}</Button>}>
      <div role="radiogroup" className="stack">
        <RadioRow name="language" selected={followsBrowser} onSelect={() => choose(null)}>
          <span className="body-large">{t('web_settings_language_browser', endonym(browserLanguage()))}</span>
        </RadioRow>
        {LANGUAGES.map((l) => (
          <RadioRow key={l.tag} name="language" selected={!followsBrowser && current === l.tag} onSelect={() => choose(l.tag)}>
            <LanguageFlag lang={l.tag} />
            <span className="body-large" lang={l.tag}>{l.endonym}</span>
          </RadioRow>
        ))}
      </div>
    </Dialog>
  );
}

function ThemeDialog({ current, onSelect, onDismiss }: { current: ThemeMode; onSelect: (m: ThemeMode) => void; onDismiss: () => void }) {
  return (
    <Dialog title={t('settings_theme')} icon="Palette" onDismiss={onDismiss} narrow form actions={<Button variant="text" onClick={onDismiss}>{t('common_cancel')}</Button>}>
      <div role="radiogroup" className="stack">
        {THEME_ORDER.map((mode) => (
          <RadioRow key={mode} name="theme" selected={mode === current} onSelect={() => onSelect(mode)}>
            <Icon icon={THEME_ICON[mode]} style={{ color: 'var(--on-surface-variant)' }} />
            <span className="body-large">{t(mode === 'dark' ? 'settings_theme_dark_default' : THEME_LABEL[mode])}</span>
          </RadioRow>
        ))}
      </div>
    </Dialog>
  );
}

function DefaultAccountDialog({
  selectedId, state, onRetry, onSelect, onDismiss,
}: {
  selectedId: string | null;
  state: LoadState<Account[]>;
  onRetry: () => void;
  onSelect: (id: string | null) => void;
  onDismiss: () => void;
}) {
  return (
    <Dialog title={t('settings_default_account')} icon="AccountBalanceWallet" onDismiss={onDismiss} form actions={<Button variant="text" onClick={onDismiss}>{t('common_cancel')}</Button>}>
      <p className="body-medium on-surface-variant" style={{ margin: '0 0 12px' }}>{t('settings_default_account_hint')}</p>
      {state.status === 'loading' ? (
        <div className="row" style={{ justifyContent: 'center', minHeight: 120 }}>
          <div className="lp-spinner" />
        </div>
      ) : null}
      {state.status === 'error' ? (
        <div className="stack gap-8">
          <span className="body-medium" style={{ color: 'var(--error)' }}>{errorMessage(state.error)}</span>
          <Button variant="text" onClick={onRetry} style={{ alignSelf: 'flex-start' }}>{t('common_retry')}</Button>
        </div>
      ) : null}
      {state.status === 'success' ? (
        <div role="radiogroup" className="stack">
          <RadioRow name="account" selected={selectedId === null} onSelect={() => onSelect(null)}>
            <span className="body-large">{t('settings_default_account_none')}</span>
          </RadioRow>
          {state.data.map((a) => (
            <RadioRow key={a.id} name="account" selected={a.id === selectedId} onSelect={() => onSelect(a.id)}>
              <CircleIcon icon={accountIconOf(a)} size={36} />
              <span className="grow stack">
                <span className="body-large ellipsis">{a.name}</span>
                <MoneyText amount={a.balance} currency={a.currency} className="amount-small" color="var(--on-surface-variant)" />
              </span>
            </RadioRow>
          ))}
          {state.data.length === 0 ? <p className="body-medium on-surface-variant" style={{ margin: '8px 0 0' }}>{t('settings_default_account_empty')}</p> : null}
        </div>
      ) : null}
    </Dialog>
  );
}
