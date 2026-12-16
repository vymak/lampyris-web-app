/*
 * Settings → E-mailové výpisy → the rules per bank: which e-mails carry statements (sender pattern, optional subject
 * text), in which folder, whether to read card payments from their text, which attachment types to read (ZIP archives are always unpacked), and an optional password
 * for password-protected ZIPs (stored encrypted with the mailbox password; an empty field keeps a saved one).
 */
import { useState } from 'react';
import { useAi, useAiReady } from '@/app/ai';
import { OFFERED_EXTENSIONS, emptyRule, getImapSetup, saveRules, type CardPayments, type ImapRule } from '@/data/imapSettings';
import { t } from '@/i18n/i18n';
import { Button, IconButton } from '@/ui/components/Buttons';
import { InfoBanner } from '@/ui/components/Cards';
import { BottomSheet } from '@/ui/components/Dialogs';
import { Chip, SelectField, TextField } from '@/ui/components/Fields';
import { AiConsentDialog } from './AiConsentDialogs';

const CARD_OPTIONS: { value: CardPayments; label: string }[] = [
  { value: 'off', label: 'web_imap_rule_card_off' },
  { value: 'csob', label: 'web_imap_rule_card_csob' },
  { value: 'ai', label: 'web_imap_rule_card_ai' },
];
const BG = 'var(--surface-container-low)';

interface Draft extends ImapRule {
  /** New ZIP password ('' = keep the saved one). */
  zipPassword: string;
  removeZipPassword: boolean;
}

export function EmailRulesSheet({ onDismiss }: { onDismiss: () => void }) {
  const setup = getImapSetup();
  const ai = useAi();
  const aiReady = useAiReady();
  const [askConsent, setAskConsent] = useState(false);
  const [rules, setRules] = useState<Draft[]>(() =>
    (setup.rules.length > 0 ? setup.rules : [emptyRule()]).map((r) => ({ ...r, zipPassword: '', removeZipPassword: false })),
  );
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = (id: string, patch: Partial<Draft>) => setRules((list) => list.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const problems = (r: Draft) => ({
    from: r.from.trim() === '' ? t('web_imap_rule_error_from') : null,
    types: r.extensions.length === 0 && r.cardPayments === 'off' ? t('web_imap_rule_error_types') : null,
    folder: r.folder.trim() === '' ? t('web_imap_error_folder_required') : null,
  });
  const valid = rules.every((r) => Object.values(problems(r)).every((p) => p === null));

  const save = async (consented = false) => {
    setSubmitted(true);
    if (!valid) return;
    if (!consented && rules.some((r) => r.cardPayments === 'ai') && !ai.getSettings().mailConsentGiven) {
      setAskConsent(true);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (consented) await ai.setMailConsent(true);
      const passwords: Record<string, string> = {};
      for (const r of rules) {
        if (r.zipPassword) passwords[r.id] = r.zipPassword;
        else if (r.removeZipPassword) passwords[r.id] = '';
      }
      await saveRules(
        rules.map(({ zipPassword: _z, removeZipPassword: _r, ...rule }) => ({ ...rule, from: rule.from.trim(), subject: rule.subject.trim(), folder: rule.folder.trim() })),
        passwords,
      );
      onDismiss();
    } catch {
      setError(t('web_settings_ai_error_storage'));
      setSaving(false);
    }
  };

  return (
    <BottomSheet title={t('web_imap_rules_title')} onDismiss={onDismiss} blocking={saving}>
      <div className="stack gap-16">
        <p className="body-small on-surface-variant" style={{ margin: 0 }}>{t('web_imap_rules_intro')}</p>
        {rules.map((r, index) => {
          const p = problems(r);
          const folders = setup.folders.includes(r.folder) || r.folder === '' ? setup.folders : [r.folder, ...setup.folders];
          return (
            <fieldset key={r.id} className="stack gap-12" style={{ border: '1px solid var(--outline-variant)', borderRadius: 'var(--shape-md)', padding: 12, margin: 0 }}>
              <legend className="label-large" style={{ padding: '0 4px' }}>{t('web_imap_rule_label', index + 1)}</legend>
              <div className="row gap-4" style={{ alignItems: 'flex-start' }}>
                <div className="grow">
                  <TextField
                    label={t('web_imap_rule_from')}
                    value={r.from}
                    onChange={(v) => change(r.id, { from: v })}
                    placeholder="*@csob.cz"
                    supportingText={t('web_imap_rule_from_hint')}
                    error={submitted ? p.from : null}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    labelBackground={BG}
                    disabled={saving}
                  />
                </div>
                <IconButton icon="DeleteOutline" label={t('web_imap_rule_remove', index + 1)} disabled={saving} onClick={() => setRules((list) => list.filter((x) => x.id !== r.id))} />
              </div>
              <TextField label={t('web_imap_rule_subject')} value={r.subject} onChange={(v) => change(r.id, { subject: v })} labelBackground={BG} disabled={saving} />
              {setup.folders.length > 0 ? (
                <SelectField
                  label={t('web_imap_rule_folder')}
                  value={r.folder}
                  onChange={(v) => change(r.id, { folder: v })}
                  options={folders.map((f) => ({ value: f, label: f }))}
                  leadingIcon="FolderOpen"
                  labelBackground={BG}
                  disabled={saving}
                />
              ) : (
                <TextField label={t('web_imap_rule_folder')} value={r.folder} onChange={(v) => change(r.id, { folder: v })} error={submitted ? p.folder : null} leadingIcon="FolderOpen" spellCheck={false} labelBackground={BG} disabled={saving} />
              )}
              <div className="stack gap-8">
                <span className="label-medium on-surface-variant" id={`types-${r.id}`}>{t('web_imap_rule_types')}</span>
                <div className="row gap-8" role="group" aria-labelledby={`types-${r.id}`} style={{ flexWrap: 'wrap' }}>
                  {OFFERED_EXTENSIONS.map((ext) => (
                    <Chip
                      key={ext}
                      label={ext.toUpperCase()}
                      selected={r.extensions.includes(ext)}
                      disabled={saving}
                      onClick={() => change(r.id, { extensions: r.extensions.includes(ext) ? r.extensions.filter((x) => x !== ext) : [...r.extensions, ext] })}
                    />
                  ))}
                </div>
                {submitted && p.types ? <span className="body-small" style={{ color: 'var(--error)' }}>{p.types}</span> : null}
              </div>
              <SelectField
                label={t('web_imap_rule_card')}
                value={r.cardPayments}
                onChange={(v) => change(r.id, { cardPayments: v as CardPayments })}
                options={CARD_OPTIONS.map((o) => ({ value: o.value, label: t(o.label) }))}
                leadingIcon="CreditCard"
                supportingText={r.cardPayments === 'off' ? undefined : t(r.cardPayments === 'csob' ? 'web_imap_rule_card_csob_hint' : 'web_imap_rule_card_ai_hint')}
                labelBackground={BG}
                disabled={saving}
              />
              {r.cardPayments === 'ai' && !aiReady ? <InfoBanner tone="warning" text={t('web_imap_ai_not_ready')} /> : null}
              <TextField
                label={t('web_imap_rule_zip_password')}
                value={r.zipPassword}
                onChange={(v) => change(r.id, { zipPassword: v, removeZipPassword: false })}
                type="password"
                autoComplete="new-password"
                supportingText={r.hasZipPassword && !r.removeZipPassword ? t('web_imap_rule_zip_password_saved') : undefined}
                leadingIcon="Key"
                labelBackground={BG}
                disabled={saving}
              />
              {r.hasZipPassword && !r.removeZipPassword && !r.zipPassword ? (
                <Button variant="text" icon="Close" disabled={saving} onClick={() => change(r.id, { removeZipPassword: true })} style={{ alignSelf: 'flex-start' }}>
                  {t('web_imap_rule_zip_password_remove')}
                </Button>
              ) : null}
            </fieldset>
          );
        })}
        <Button variant="text" icon="Add" disabled={saving} onClick={() => setRules((list) => [...list, { ...emptyRule(), zipPassword: '', removeZipPassword: false }])} style={{ alignSelf: 'flex-start' }}>
          {t('web_imap_rule_add')}
        </Button>
        {askConsent ? (
          <AiConsentDialog
            kind="mail"
            onAgree={() => {
              setAskConsent(false);
              void save(true);
            }}
            onDismiss={() => setAskConsent(false)}
          />
        ) : null}
        {error ? <InfoBanner tone="error" text={error} /> : null}
        <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
          <Button variant="text" onClick={onDismiss} disabled={saving}>
            {t('common_cancel')}
          </Button>
          <Button variant="filled" onClick={() => void save()} disabled={saving} busy={saving}>
            {t('web_imap_save')}
          </Button>
        </div>
      </div>
    </BottomSheet>
  );
}
