/*
 * Settings → E-mailové výpisy → the mailbox: a provider preset (Gmail, Seznam, iCloud; Outlook / Microsoft 365 shown
 * as not supported, they need OAuth) or a custom IMAP server with TLS or STARTTLS, the user and the app password
 * (shown on demand), a connection test through the web server, and what happens to processed e-mails (keyword always,
 * optionally read, optionally moved). An empty password field keeps the stored password.
 */
import { useEffect, useState } from 'react';
import { ImapError, accountOf, imapApi, type ImapTestResult } from '@/data/imapClient';
import {
  DEFAULT_MOVE_FOLDER,
  DEFAULT_SINCE_DAYS,
  IMAP_PRESETS,
  PRESET_ORDER,
  getImapSetup,
  loadImapSecrets,
  sameMailbox,
  saveMailbox,
  setImapStatus,
  type ImapPreset,
  type ImapSecurity,
} from '@/data/imapSettings';
import { t } from '@/i18n/i18n';
import { Button, IconButton } from '@/ui/components/Buttons';
import { InfoBanner } from '@/ui/components/Cards';
import { BottomSheet } from '@/ui/components/Dialogs';
import { SegmentedButtons, SelectField, SwitchRow, TextField } from '@/ui/components/Fields';
import { imapErrorText } from '@/screens/import/email/emailTexts';

const BG = 'var(--surface-container-low)';

export function EmailMailboxSheet({ onDismiss }: { onDismiss: () => void }) {
  const stored = getImapSetup().mailbox;
  const [preset, setPreset] = useState<ImapPreset>(stored?.preset ?? 'gmail');
  const [host, setHost] = useState(stored?.host ?? IMAP_PRESETS.gmail.host);
  const [port, setPort] = useState(String(stored?.port ?? 993));
  const [security, setSecurity] = useState<ImapSecurity>(stored?.security ?? 'tls');
  const [user, setUser] = useState(stored?.user ?? '');
  const [password, setPassword] = useState('');
  const [passwordStored, setPasswordStored] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [markSeen, setMarkSeen] = useState(stored?.markSeen ?? false);
  const [move, setMove] = useState(!!stored?.moveTo);
  const [moveTo, setMoveTo] = useState(stored?.moveTo ?? DEFAULT_MOVE_FOLDER);
  const [sinceDays, setSinceDays] = useState(String(stored?.sinceDays ?? DEFAULT_SINCE_DAYS));
  const [submitted, setSubmitted] = useState(false);
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState<{ result: ImapTestResult; host: string; user: string } | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void loadImapSecrets().then((s) => alive && setPasswordStored(!!s?.password));
    return () => {
      alive = false;
    };
  }, []);

  const info = IMAP_PRESETS[preset];
  const portNumber = Number(port);
  const days = Number(sinceDays);
  // Never sent to another server or for another user than it was stored for.
  const hasStoredPassword = passwordStored && sameMailbox(stored, { host: host.trim().toLowerCase(), port: portNumber, user: user.trim() });
  const errors = {
    host: host.trim() === '' ? t('web_imap_error_host_required') : null,
    port: !Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535 ? t('web_imap_error_port') : null,
    user: user.trim() === '' ? t('web_imap_error_user_required') : null,
    password: password === '' && !hasStoredPassword ? t('web_imap_error_password_required') : null,
    since: !Number.isInteger(days) || days < 1 || days > 3650 ? t('web_imap_error_since') : null,
    moveTo: move && moveTo.trim() === '' ? t('web_imap_error_folder_required') : null,
  };
  const valid = Object.values(errors).every((e) => e === null);
  const shown = (e: string | null) => (submitted ? e : null);

  const choosePreset = (next: ImapPreset) => {
    setPreset(next);
    setTested(null);
    setTestError(null);
    if (next !== 'custom') {
      setHost(IMAP_PRESETS[next].host);
      setPort(String(IMAP_PRESETS[next].port));
      setSecurity(IMAP_PRESETS[next].security);
    }
  };

  const mailbox = () => ({
    preset,
    host: host.trim().toLowerCase(),
    port: portNumber,
    security,
    user: user.trim(),
    markSeen,
    moveTo: move ? moveTo.trim() : null,
    sinceDays: days,
  });

  const passwordToUse = async () => password || (hasStoredPassword ? (await loadImapSecrets())?.password : '') || '';

  const test = async () => {
    setSubmitted(true);
    if (errors.host || errors.port || errors.user || errors.password) return;
    setTesting(true);
    setTestError(null);
    setTested(null);
    try {
      const m = mailbox();
      const result = await imapApi.test(accountOf(m, await passwordToUse()));
      setTested({ result, host: m.host, user: m.user });
    } catch (e) {
      setTestError(imapErrorText(e instanceof ImapError ? e : new ImapError('imap-error')));
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSubmitted(true);
    if (!valid || !info.supported) return;
    setSaving(true);
    setSaveError(null);
    try {
      const m = mailbox();
      await saveMailbox(m, password === '' ? null : password);
      if (tested && tested.host === m.host && tested.user === m.user) {
        setImapStatus({ keywords: tested.result.keywords, folders: tested.result.folders.map((f) => f.path) });
      }
      onDismiss();
    } catch {
      setSaveError(t('web_settings_ai_error_storage'));
      setSaving(false);
    }
  };

  const busy = testing || saving;
  return (
    <BottomSheet title={t('web_imap_mailbox_title')} onDismiss={onDismiss} blocking={busy}>
      <div className="stack gap-16">
        <SelectField
          label={t('web_imap_provider')}
          value={preset}
          onChange={(v) => choosePreset(v as ImapPreset)}
          options={PRESET_ORDER.map((p) => ({ value: p, label: t(`web_imap_preset_${p}`) }))}
          leadingIcon="Email"
          labelBackground={BG}
          disabled={busy}
        />
        <InfoBanner tone={info.supported ? 'info' : 'warning'} text={t(`web_imap_hint_${preset}`)} />
        {info.supported ? (
          <>
            {preset === 'custom' ? (
              <>
                <TextField label={t('web_imap_host')} value={host} onChange={setHost} error={shown(errors.host)} placeholder="imap.example.com" autoComplete="off" autoCapitalize="none" spellCheck={false} labelBackground={BG} disabled={busy} />
                <div className="row gap-12" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
                  <div style={{ width: 120 }}>
                    <TextField label={t('web_imap_port')} value={port} onChange={setPort} inputMode="numeric" error={shown(errors.port)} labelBackground={BG} disabled={busy} />
                  </div>
                  <div className="grow stack gap-4">
                    <span className="label-medium on-surface-variant">{t('web_imap_security')}</span>
                    <SegmentedButtons<ImapSecurity>
                      ariaLabel={t('web_imap_security')}
                      value={security}
                      onChange={(v) => {
                        setSecurity(v);
                        if (v === 'starttls' && port === '993') setPort('143');
                        if (v === 'tls' && port === '143') setPort('993');
                      }}
                      segments={[
                        { value: 'tls', label: t('web_imap_security_tls') },
                        { value: 'starttls', label: t('web_imap_security_starttls') },
                      ]}
                    />
                  </div>
                </div>
              </>
            ) : null}
            <TextField label={t('web_imap_user')} value={user} onChange={setUser} error={shown(errors.user)} autoComplete="off" autoCapitalize="none" spellCheck={false} inputMode="email" labelBackground={BG} disabled={busy} />
            <TextField
              label={t('web_imap_password')}
              value={password}
              onChange={setPassword}
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              autoCapitalize="none"
              spellCheck={false}
              error={shown(errors.password)}
              supportingText={hasStoredPassword ? t('web_imap_password_keep') : t('web_imap_password_note')}
              labelBackground={BG}
              disabled={busy}
              trailing={<IconButton icon={showPassword ? 'VisibilityOff' : 'Visibility'} label={t(showPassword ? 'web_imap_password_hide' : 'web_imap_password_show')} onClick={() => setShowPassword((v) => !v)} />}
            />
            <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
              <Button variant="tonal" icon="Sync" busy={testing} disabled={busy} onClick={() => void test()}>
                {t('web_imap_test')}
              </Button>
            </div>
            {tested ? (
              <InfoBanner
                tone="success"
                text={`${t('web_imap_test_ok', tested.result.folders.length)} ${t(tested.result.keywords ? 'web_imap_keywords_on' : 'web_imap_keywords_off')}`}
              />
            ) : null}
            {testError ? <InfoBanner tone="error" text={testError} /> : null}
            <div className="stack" style={{ margin: '0 -16px' }}>
              <SwitchRow title={t('web_imap_mark_seen')} checked={markSeen} onChange={setMarkSeen} disabled={busy} />
              <SwitchRow title={t('web_imap_move')} checked={move} onChange={setMove} disabled={busy} />
            </div>
            {move ? <TextField label={t('web_imap_move_folder')} value={moveTo} onChange={setMoveTo} error={shown(errors.moveTo)} spellCheck={false} labelBackground={BG} disabled={busy} /> : null}
            <TextField label={t('web_imap_since')} value={sinceDays} onChange={setSinceDays} inputMode="numeric" error={shown(errors.since)} labelBackground={BG} disabled={busy} />
          </>
        ) : null}
        {saveError ? <InfoBanner tone="error" text={saveError} /> : null}
        <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
          <Button variant="text" onClick={onDismiss} disabled={busy}>
            {t('common_cancel')}
          </Button>
          <Button variant="filled" onClick={() => void save()} disabled={busy || !info.supported} busy={saving}>
            {t('web_imap_save')}
          </Button>
        </div>
      </div>
    </BottomSheet>
  );
}
