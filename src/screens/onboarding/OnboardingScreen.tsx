/*
 * First screen (Android: ui/onboarding/OnboardingScreen.kt): logo, the connection form (server address, Personal
 * Access Token, advanced custom headers), the token help, and "Try the demo". The token is checked before it is
 * saved. With FIREFLY_URL set on the web server, the address is fixed and not asked for. A public demo (DEMO_ONLY=true)
 * shows the form disabled under a note, with "Try the demo" above it.
 */
import { useState } from 'react';
import { Card } from '@/ui/components/Cards';
import { Button, IconButton } from '@/ui/components/Buttons';
import { TextField } from '@/ui/components/Fields';
import { HttpsHowTo } from '@/ui/components/HttpsHowTo';
import { LanguageFlag } from '@/ui/components/LanguageFlag';
import { InfoBanner } from '@/ui/components/Cards';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { Icon } from '@/ui/Icon';
import { errorMessage, errorTitle } from '@/ui/components/errors';
import { FireflyError } from '@/domain/errors';
import { t, language, setLanguage, LANGUAGES } from '@/i18n/i18n';
import { enableDemo, normalizeServerUrl, saveCredentials, type HttpHeader } from '@/data/settings';
import { testServerConnection } from '@/data/dataSource';
import { canEncrypt } from '@/data/secretBox';
import { useWebConfig } from '@/app/App';
import { type HeaderProblem, MAX_HEADERS, cleanHeaders, headerProblems } from '@/screens/settings/customHeaders';
import { asksBeforeCleartext, cleartextKind } from './cleartext';


const PROBLEM_TEXT: Record<HeaderProblem, () => string> = {
  NAME_MISSING: () => t('onboarding_headers_error_name_missing'),
  NAME_INVALID: () => t('onboarding_headers_error_name_invalid'),
  NAME_RESERVED: () => t('onboarding_headers_error_name_reserved'),
  NAME_DUPLICATE: () => t('onboarding_headers_error_name_duplicate'),
  VALUE_MISSING: () => t('onboarding_headers_error_value_missing'),
  VALUE_INVALID: () => t('onboarding_headers_error_value_invalid'),
  TOO_MANY: () => t('onboarding_headers_error_too_many', MAX_HEADERS),
};

/** The problem text of each row (Settings → custom headers uses the same rules). */
function headerErrors(headers: HttpHeader[]): (string | null)[] {
  const problems = headerProblems(headers);
  return headers.map((_, i) => {
    const p = problems.get(i);
    return p ? PROBLEM_TEXT[p]() : null;
  });
}

export default function OnboardingScreen() {
  const config = useWebConfig();
  const fixed = config.fixedServer;
  const demoOnly = config.demoOnly;
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [remember, setRemember] = useState(true);
  const [headersOpen, setHeadersOpen] = useState(false);
  const [headers, setHeaders] = useState<HttpHeader[]>([]);
  const [helpOpen, setHelpOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [touched, setTouched] = useState(false);
  const [confirmCleartext, setConfirmCleartext] = useState(false);

  const normalized = fixed ?? normalizeServerUrl(url);
  const urlError = !fixed && touched && url.trim() && !normalized ? t('onboarding_url_invalid') : null;
  const urlSupport = !fixed && normalized && normalized !== url.trim() ? t('onboarding_url_normalized', normalized) : null;
  const hErrors = headerErrors(headers);
  const canConnect = !demoOnly && !!normalized && token.trim().length > 0 && !connecting && hErrors.every((e) => e === null);
  const cleartext = cleartextKind(normalized);
  // http:// outside a local network: the banner is easy to miss, so connecting asks once more (as on Android).
  const publicCleartext = asksBeforeCleartext(fixed, normalized);

  const connect = async () => {
    setTouched(true);
    if (!normalized || !token.trim()) return;
    setConnecting(true);
    setError(null);
    const credentials = { baseUrl: normalized, token: token.trim(), headers: cleanHeaders(headers) };
    try {
      await testServerConnection(credentials, config);
      await saveCredentials(credentials, remember);
    } catch (e) {
      setError(e);
      setConnecting(false);
    }
  };

  const paste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text) setToken(text);
      else setError(new Error(t('onboarding_clipboard_empty')));
    } catch {
      // Clipboard permission denied: the user can paste with the keyboard.
    }
  };

  const tokenPage = normalized ? `${normalized}/profile/oauth` : null;

  // DEMO_ENABLED=false on the server hides the demo (an installation only for real data).
  const demoBlock = config.demo ? (
    <>
      {demoOnly ? null : (
        <div className="row gap-12" style={{ color: 'var(--on-surface-variant)' }}>
          <hr className="lp-divider grow" />
          <span className="body-medium">{t('onboarding_or')}</span>
          <hr className="lp-divider grow" />
        </div>
      )}
      <div className="stack gap-8" style={{ alignItems: 'center' }}>
        <Button variant={demoOnly ? 'filled' : 'tonal'} large block icon="PlayCircle" onClick={() => enableDemo()} disabled={connecting}>
          {t('onboarding_demo')}
        </Button>
        <span className="body-small on-surface-variant center">{t('onboarding_demo_supporting')}</span>
      </div>
    </>
  ) : null;

  return (
    <div style={{ minHeight: '100dvh', display: 'flex', justifyContent: 'center', padding: '32px 16px 48px' }}>
      <div className="stack gap-16" style={{ width: '100%', maxWidth: 520 }}>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          {/* The language as small flags, each named in its own language. */}
          <div className="lp-flag-switch" role="radiogroup" aria-label={t('settings_language')}>
            {LANGUAGES.map((l) => (
              <button
                key={l.tag}
                type="button"
                role="radio"
                aria-checked={language() === l.tag}
                aria-label={l.endonym}
                title={l.endonym}
                lang={l.tag}
                className="lp-flag-btn"
                onClick={() => language() !== l.tag && setLanguage(l.tag)}
              >
                <LanguageFlag lang={l.tag} size={28} />
              </button>
            ))}
          </div>
        </div>

        <div className="stack gap-8" style={{ alignItems: 'center', textAlign: 'center', padding: '8px 0 16px' }}>
          <img src="/icon-512.png" alt="" width={112} height={112} style={{ borderRadius: 28, boxShadow: '0 0 48px rgba(0, 212, 178, 0.25)' }} />
          <h1 className="headline-medium" style={{ margin: '12px 0 0' }}>{t('app_name')}</h1>
          <p className="body-large on-surface-variant" style={{ margin: 0 }}>{t('onboarding_tagline')}</p>
        </div>

        {demoOnly ? demoBlock : null}

        <Card padding="large" xl>
          <form
            className="stack gap-16"
            onSubmit={(e) => {
              e.preventDefault();
              if (demoOnly) return;
              if (canConnect && publicCleartext) setConfirmCleartext(true);
              else void connect();
            }}
          >
            <div>
              <h2 className="title-large" style={{ margin: 0 }}>{t('onboarding_form_title')}</h2>
              <p className="body-medium on-surface-variant" style={{ margin: '4px 0 0' }}>{t('onboarding_form_subtitle')}</p>
            </div>

            {demoOnly ? (
              <InfoBanner
                tone="info"
                icon="PlayCircle"
                title={t('web_onboarding_demo_only_title')}
                text={t('web_onboarding_demo_only_text')}
                action={
                  <a className="lp-btn text" href="https://www.lampyris.app" target="_blank" rel="noopener">
                    <Icon icon="OpenInNew" size={18} />
                    {t('web_onboarding_demo_only_link')}
                  </a>
                }
              />
            ) : null}

            {/* A public demo keeps the form visible but disabled: a disabled fieldset disables every control in it. */}
            <fieldset className="lp-fieldset stack gap-16" disabled={demoOnly} aria-disabled={demoOnly || undefined}>
              {fixed ? (
                <InfoBanner icon="Dns" text={t('web_onboarding_server_fixed', fixed)} />
              ) : (
                <TextField
                  label={t('onboarding_url_label')}
                  placeholder={t('onboarding_url_placeholder')}
                  value={url}
                  onChange={setUrl}
                  onBlur={() => setTouched(true)}
                  leadingIcon="Dns"
                  inputMode="url"
                  autoComplete="url"
                  autoCapitalize="off"
                  spellCheck={false}
                  error={urlError}
                  supportingText={urlSupport ?? t('web_onboarding_server_hint')}
                  labelBackground="var(--surface-container)"
                />
              )}

              {cleartext === 'local' ? (
                <InfoBanner tone="info" icon="WifiLock" title={t('onboarding_cleartext_local_title')} text={t('onboarding_cleartext_local_text')} />
              ) : cleartext === 'public' ? (
                <InfoBanner tone="warning" title={t('onboarding_cleartext_public_title')} text={t('common_warning_cleartext')} />
              ) : null}

              {!canEncrypt() ? <InfoBanner tone="warning" icon="LockOpen" title={t('web_insecure_storage_title')} text={t('web_insecure_storage_text')} action={<HttpsHowTo />} /> : null}

              <TextField
                label={t('onboarding_token_label')}
                value={token}
                onChange={setToken}
                type={showToken ? 'text' : 'password'}
                leadingIcon="Key"
                autoComplete="off"
                spellCheck={false}
                error={touched && !token.trim() ? t('onboarding_token_required') : null}
                supportingText={canEncrypt() ? t('onboarding_token_supporting') : t('web_onboarding_token_unencrypted')}
                labelBackground="var(--surface-container)"
                trailing={
                  <>
                    <IconButton icon="ContentPaste" label={t('onboarding_paste_description')} onClick={() => void paste()} />
                    <IconButton icon={showToken ? 'VisibilityOff' : 'Visibility'} label={showToken ? t('onboarding_token_hide') : t('onboarding_token_show')} onClick={() => setShowToken((s) => !s)} />
                  </>
                }
              />

              <label className="row gap-12" style={{ cursor: 'pointer' }}>
                <input type="checkbox" className="lp-checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                <span className="stack">
                  <span className="body-large">{t('web_onboarding_remember')}</span>
                  {!remember ? <span className="body-small on-surface-variant">{t('web_onboarding_remember_hint')}</span> : null}
                </span>
              </label>

              <button type="button" className="lp-btn text" style={{ alignSelf: 'flex-start', paddingLeft: 0 }} onClick={() => setHelpOpen((o) => !o)} aria-expanded={helpOpen}>
                <Icon icon="HelpOutline" size={18} />
                {t('onboarding_help_title')}
              </button>
              {helpOpen ? (
                <div className="lp-card high flat" style={{ padding: 16 }}>
                  <ol className="stack gap-8 body-medium" style={{ margin: 0, paddingLeft: 20 }}>
                    <li>{t('onboarding_help_step1')}</li>
                    <li>{t('onboarding_help_step2')}</li>
                    <li>{t('onboarding_help_step3')}</li>
                    <li>{t('onboarding_help_step4')}</li>
                  </ol>
                  {tokenPage ? (
                    <a className="lp-btn text mt-8" href={tokenPage} target="_blank" rel="noreferrer noopener" style={{ paddingLeft: 0 }}>
                      <Icon icon="OpenInNew" size={18} />
                      {t('onboarding_help_open_page')}
                    </a>
                  ) : null}
                </div>
              ) : null}

              <div>
                <button type="button" className="row gap-8 lp-btn text" style={{ paddingLeft: 0 }} onClick={() => setHeadersOpen((o) => !o)} aria-expanded={headersOpen}>
                  <Icon icon="Tune" size={18} />
                  {t('onboarding_headers_title')}
                  <Icon icon={headersOpen ? 'ExpandLess' : 'ExpandMore'} size={18} />
                </button>
                {headersOpen ? (
                  <div className="stack gap-12 mt-8">
                    <p className="body-medium on-surface-variant" style={{ margin: 0 }}>{t('onboarding_headers_text')}</p>
                    {headers.map((h, i) => (
                      <div key={i} className="row gap-8 align-start">
                        <div className="grow stack gap-8">
                          <TextField label={t('onboarding_headers_name')} value={h.name} onChange={(v) => setHeaders(headers.map((x, j) => (j === i ? { ...x, name: v } : x)))} labelBackground="var(--surface-container)" error={hErrors[i] && !h.value ? null : hErrors[i]} />
                          <TextField label={t('onboarding_headers_value')} type="password" value={h.value} onChange={(v) => setHeaders(headers.map((x, j) => (j === i ? { ...x, value: v } : x)))} labelBackground="var(--surface-container)" />
                        </div>
                        <IconButton icon="DeleteOutline" label={t('onboarding_headers_remove')} onClick={() => setHeaders(headers.filter((_, j) => j !== i))} />
                      </div>
                    ))}
                    {headers.length < MAX_HEADERS ? (
                      <Button variant="outlined" icon="Add" onClick={() => setHeaders([...headers, { name: '', value: '' }])} style={{ alignSelf: 'flex-start' }}>
                        {t('onboarding_headers_add')}
                      </Button>
                    ) : (
                      <span className="body-small on-surface-variant">{t('onboarding_headers_error_too_many', MAX_HEADERS)}</span>
                    )}
                  </div>
                ) : null}
              </div>

              {error ? (
                <InfoBanner
                  tone="error"
                  icon="ErrorOutline"
                  title={error instanceof FireflyError ? errorTitle(error) : undefined}
                  text={
                    <span style={{ whiteSpace: 'pre-line' }}>
                      {error instanceof FireflyError ? errorMessage(error) : (error as Error).message}
                      {error instanceof FireflyError && error.kind === 'notFireflyApi' ? `\n\n${t('onboarding_error_not_firefly_hint')}\n${t('onboarding_error_headers_hint')}` : ''}
                      {error instanceof FireflyError && error.kind === 'unauthorized' ? '' : ''}
                    </span>
                  }
                />
              ) : null}

              <Button type="submit" large block disabled={!canConnect} busy={connecting} icon={connecting ? undefined : 'Login'}>
                {connecting ? t('onboarding_connecting') : t('onboarding_connect')}
              </Button>
            </fieldset>
          </form>
        </Card>

        {demoOnly ? null : demoBlock}

        <p className="body-small on-surface-variant center" style={{ marginTop: 16 }}>{t('about_unofficial_text')}</p>
      </div>
      {confirmCleartext ? (
        <ConfirmDialog
          title={t('onboarding_cleartext_confirm_title')}
          text={t('onboarding_cleartext_confirm_text')}
          confirmLabel={t('perm_local_network_connect_anyway')}
          icon="Warning"
          onConfirm={() => {
            setConfirmCleartext(false);
            void connect();
          }}
          onDismiss={() => setConfirmCleartext(false)}
        />
      ) : null}
    </div>
  );
}
