/*
 * About the app (Android: ui/settings/AboutScreen.kt): brand, version, description with a link to the project
 * website, the "unofficial client" note with a link to Firefly III, the author with e-mail, Ko-fi and Buy Me a
 * Coffee links, privacy (the policy on the website, then how the web app handles data) and the open-source libraries
 * of the web app.
 */
import { useNavigate } from 'react-router';
import { useWebConfig } from '@/app/App';
import { t } from '@/i18n/i18n';
import { Screen } from '@/ui/components/Screen';
import { CircleIcon } from '@/ui/components/Cards';
import { Icon } from '@/ui/Icon';
import { SettingsItem, SettingsSection } from './SettingsComponents';

const FIREFLY_WEBSITE = 'https://www.firefly-iii.org';
const AUTHOR_NAME = 'Libor Vymětalík';
const AUTHOR_EMAIL = 'info@vymak.cz';
const KOFI_URL = 'https://ko-fi.com/vymak';
const BUY_ME_A_COFFEE_URL = 'https://buymeacoffee.com/vymetalikl5';

/** Open-source libraries of the web app: display name, purpose and licence (text keys). */
const LIBRARIES: { name: string; purpose: string; license: string }[] = [
  { name: 'web_about_lib_react_name', purpose: 'web_about_lib_react_text', license: 'web_about_license_mit' },
  { name: 'web_about_lib_router_name', purpose: 'web_about_lib_router_text', license: 'web_about_license_mit' },
  { name: 'web_about_lib_big_name', purpose: 'web_about_lib_big_text', license: 'web_about_license_mit' },
  { name: 'web_about_lib_roboto_name', purpose: 'web_about_lib_roboto_text', license: 'web_about_license_ofl' },
  { name: 'about_lib_icons_name', purpose: 'about_lib_icons_text', license: 'about_license_apache' },
  { name: 'web_about_lib_vite_name', purpose: 'web_about_lib_vite_text', license: 'web_about_license_mit' },
  { name: 'web_about_lib_imapflow_name', purpose: 'web_about_lib_imapflow_text', license: 'web_about_license_mit' },
];

const linkColors = { titleColor: 'var(--primary)', iconBackground: 'var(--primary-container)', iconColor: 'var(--on-primary-container)' };

export default function AboutScreen() {
  const navigate = useNavigate();
  const { version } = useWebConfig();
  return (
    <Screen title={t('about_title')} onBack={() => navigate(-1)}>
      <div className="stack gap-24" style={{ paddingTop: 8 }}>
        <AboutHero version={version} />
        <UnofficialCard />

        <SettingsSection title={t('about_section_author')}>
          <SettingsItem title={AUTHOR_NAME} icon="Person" />
          <SettingsItem title={AUTHOR_EMAIL} icon="Email" href={`mailto:${AUTHOR_EMAIL}`} actionLabel={t('about_author_email_action')} {...linkColors} />
          <SettingsItem
            title={t('about_support_kofi_title')}
            icon="VolunteerActivism"
            supporting={t('about_support_kofi_link')}
            href={KOFI_URL}
            actionLabel={t('about_support_kofi_action')}
            {...linkColors}
          />
          <SettingsItem
            title={t('about_support_bmc_title')}
            icon="LocalCafe"
            supporting={t('about_support_bmc_link')}
            href={BUY_ME_A_COFFEE_URL}
            actionLabel={t('about_support_bmc_action')}
            {...linkColors}
          />
        </SettingsSection>

        <SettingsSection title={t('about_section_privacy')}>
          <SettingsItem
            title={t('about_privacy_policy_title')}
            icon="PrivacyTip"
            supporting={t('about_privacy_policy_link')}
            href={t('about_privacy_policy_url')}
            actionLabel={t('about_privacy_policy_action')}
            {...linkColors}
          />
          <SettingsItem title={t('about_privacy_server_title')} icon="Dns" supporting={t('web_about_privacy_server_text')} />
          <SettingsItem title={t('about_privacy_token_title')} icon="EnhancedEncryption" supporting={t('web_about_privacy_token_text')} />
          <SettingsItem title={t('about_privacy_ai_title')} icon="AutoAwesome" supporting={t('web_about_privacy_ai_text')} />
          <SettingsItem title={t('web_about_privacy_imap_title')} icon="Email" supporting={t('web_about_privacy_imap_text')} />
          <SettingsItem title={t('web_about_privacy_settings_title')} icon="Tune" supporting={t('web_about_privacy_settings_text')} />
        </SettingsSection>

        <SettingsSection title={t('about_section_libraries')}>
          {LIBRARIES.map((lib) => (
            <SettingsItem
              key={lib.name}
              title={t(lib.name)}
              icon="Code"
              supporting={`${t(lib.purpose)} · ${t(lib.license)}`}
              iconBackground="var(--surface-container-highest)"
              iconColor="var(--on-surface-variant)"
            />
          ))}
        </SettingsSection>
      </div>
    </Screen>
  );
}

function AboutHero({ version }: { version: string }) {
  return (
    <div className="stack" style={{ alignItems: 'center', textAlign: 'center' }}>
      {/* Decorative: the app name follows as text. */}
      <img src="/icon-512.png" alt="" width={112} height={112} style={{ borderRadius: 28, boxShadow: '0 0 48px rgba(0, 212, 178, 0.25)' }} />
      <h2 style={{ margin: '16px 0 0', fontSize: 28, lineHeight: '36px', fontWeight: 600 }}>{t('app_name')}</h2>
      <span className="title-medium on-surface-variant">{t('about_subtitle')}</span>
      <span
        className="label-large"
        style={{ marginTop: 12, padding: '6px 12px', borderRadius: 'var(--shape-full)', background: 'var(--secondary-container)', color: 'var(--on-secondary-container)' }}
      >
        {t('about_version', version)}
      </span>
      <p className="body-large on-surface-variant" style={{ margin: '16px 0 0', maxWidth: 480, padding: '0 8px' }}>
        {t('about_description')}
      </p>
      <a className="lp-btn text has-icon mt-8" href={t('about_website_url')} target="_blank" rel="noreferrer noopener" aria-label={`${t('about_website_link')} – ${t('about_open_website')}`}>
        <Icon icon="Language" size={18} />
        {t('about_website_link')}
        <Icon icon="OpenInNew" size={18} />
      </a>
    </div>
  );
}

function UnofficialCard() {
  return (
    <div className="lp-card flat" style={{ padding: '20px 20px 8px' }}>
      <div className="row gap-16">
        <CircleIcon icon="Info" size={40} background="var(--tertiary-container)" color="var(--on-tertiary-container)" />
        <h2 className="title-medium" style={{ margin: 0 }}>{t('about_unofficial_title')}</h2>
      </div>
      <p className="body-medium on-surface-variant" style={{ margin: '12px 0 4px' }}>{t('about_unofficial_text')}</p>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <a className="lp-btn text has-icon" href={FIREFLY_WEBSITE} target="_blank" rel="noreferrer noopener" aria-label={`${t('about_firefly_link')} – ${t('about_open_firefly_web')}`}>
          {t('about_firefly_link')}
          <Icon icon="OpenInNew" size={18} />
        </a>
      </div>
    </div>
  );
}
