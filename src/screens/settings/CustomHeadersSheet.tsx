/*
 * Settings → Custom headers (Android: ui/settings/CustomHeadersSheet.kt + ui/components/CustomHeadersEditor): loads
 * the stored headers and, on "Test and save", tests the connection with the stored server and token and the new
 * headers before it stores them (a wrong header would lock the app out). The typed values live only in this sheet.
 *
 * Saving reloads the page: the data source of the running app was created with the old headers.
 */
import { useEffect, useState } from 'react';
import { useWebConfig } from '@/app/App';
import { type HttpHeader, isRemembered, loadCredentials, saveCredentials } from '@/data/settings';
import { testServerConnection } from '@/data/dataSource';
import { t } from '@/i18n/i18n';
import { BottomSheet } from '@/ui/components/Dialogs';
import { Button, IconButton } from '@/ui/components/Buttons';
import { TextField } from '@/ui/components/Fields';
import { errorMessage } from '@/ui/components/errors';
import { type HeaderProblem, MAX_HEADERS, MAX_NAME_LENGTH, MAX_VALUE_LENGTH, cleanHeaders, headerProblems } from './customHeaders';

const PROBLEM_TEXT: Record<HeaderProblem, () => string> = {
  NAME_MISSING: () => t('onboarding_headers_error_name_missing'),
  NAME_INVALID: () => t('onboarding_headers_error_name_invalid'),
  NAME_RESERVED: () => t('onboarding_headers_error_name_reserved'),
  NAME_DUPLICATE: () => t('onboarding_headers_error_name_duplicate'),
  VALUE_MISSING: () => t('onboarding_headers_error_value_missing'),
  VALUE_INVALID: () => t('onboarding_headers_error_value_invalid'),
  TOO_MANY: () => t('onboarding_headers_error_too_many', MAX_HEADERS),
};

export function CustomHeadersSheet({ onDismiss }: { onDismiss: () => void }) {
  const config = useWebConfig();
  const [headers, setHeaders] = useState<HttpHeader[] | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // Rows have no ids: a removal bumps the generation, so revealed values are hidden again instead of revealing the
  // secret that moved into a revealed row's place.
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    let alive = true;
    loadCredentials().then(
      (c) => alive && setHeaders(c?.headers.length ? c.headers.map((h) => ({ ...h })) : [{ name: '', value: '' }]),
      () => alive && setHeaders([{ name: '', value: '' }]),
    );
    return () => {
      alive = false;
    };
  }, []);

  const problems = headers ? headerProblems(headers) : new Map<number, HeaderProblem>();
  const change = (index: number, header: HttpHeader) => {
    setHeaders((rows) => rows && rows.map((r, i) => (i === index ? header : r)));
    setError(null);
  };

  const save = async () => {
    if (!headers || saving) return;
    setSubmitted(true);
    if (headerProblems(headers).size > 0) return;
    setSaving(true);
    setError(null);
    try {
      const credentials = await loadCredentials();
      if (!credentials) throw new Error('Not connected to a server');
      const next = { ...credentials, headers: cleanHeaders(headers) };
      await testServerConnection(next, config);
      await saveCredentials(next, isRemembered());
      window.location.reload();
    } catch (e) {
      setError(e);
      setSaving(false);
    }
  };

  return (
    <BottomSheet title={t('settings_headers_title')} onDismiss={onDismiss} blocking={saving}>
      <div className="stack gap-12">
        {headers ? (
          <>
            <p className="body-small on-surface-variant" style={{ margin: 0 }}>{t('onboarding_headers_text')}</p>
            {headers.map((header, index) => (
              <HeaderRow
                key={`${generation}-${index}`}
                header={header}
                error={submitted ? (problems.has(index) ? PROBLEM_TEXT[problems.get(index)!]() : null) : null}
                enabled={!saving}
                onChange={(h) => change(index, h)}
                onRemove={() => {
                  setHeaders((rows) => rows && rows.filter((_, i) => i !== index));
                  setGeneration((g) => g + 1);
                  setError(null);
                }}
              />
            ))}
            {headers.length < MAX_HEADERS ? (
              <Button variant="text" icon="Add" disabled={saving} onClick={() => setHeaders((rows) => rows && [...rows, { name: '', value: '' }])} style={{ alignSelf: 'flex-start' }}>
                {t('onboarding_headers_add')}
              </Button>
            ) : null}
          </>
        ) : (
          <div className="row" style={{ justifyContent: 'center', minHeight: 96 }}>
            <div className="lp-spinner" />
          </div>
        )}
        {error ? (
          <p className="body-medium" role="alert" style={{ margin: 0, color: 'var(--error)', whiteSpace: 'pre-line' }}>
            {errorMessage(error)}
          </p>
        ) : null}
        <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
          <Button variant="text" onClick={onDismiss} disabled={saving}>{t('common_cancel')}</Button>
          <Button variant="filled" onClick={() => void save()} disabled={!headers || saving} busy={saving}>
            {t('settings_headers_save')}
          </Button>
        </div>
      </div>
    </BottomSheet>
  );
}

function HeaderRow({ header, error, enabled, onChange, onRemove }: { header: HttpHeader; error: string | null; enabled: boolean; onChange: (h: HttpHeader) => void; onRemove: () => void }) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="stack gap-8">
      <div className="row gap-4">
        <div className="grow">
          <TextField
            label={t('onboarding_headers_name')}
            value={header.name}
            placeholder="CF-Access-Client-Id"
            onChange={(v) => onChange({ ...header, name: v.slice(0, MAX_NAME_LENGTH) })}
            disabled={!enabled}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            labelBackground="var(--surface-container-low)"
          />
        </div>
        <IconButton icon="Close" label={t('onboarding_headers_remove')} onClick={onRemove} disabled={!enabled} />
      </div>
      <div style={{ paddingRight: 52 }}>
        <TextField
          label={t('onboarding_headers_value')}
          value={header.value}
          type={visible ? 'text' : 'password'}
          onChange={(v) => onChange({ ...header, value: v.slice(0, MAX_VALUE_LENGTH) })}
          disabled={!enabled}
          error={error}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          labelBackground="var(--surface-container-low)"
          trailing={
            <IconButton
              icon={visible ? 'VisibilityOff' : 'Visibility'}
              label={t(visible ? 'onboarding_headers_value_hide' : 'onboarding_headers_value_show')}
              onClick={() => setVisible((v) => !v)}
            />
          }
        />
      </div>
    </div>
  );
}
