/*
 * Full-screen editor of a budget (Android: ui/budgets/BudgetEditorScreen.kt + BudgetEditorViewModel.kt): name,
 * active, notes and the auto-budget (type, amount, period, currency). Unsaved changes are confirmed before leaving;
 * deleting (existing budgets only) is confirmed with a destructive dialog that says the budget's limits go too.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import type { AutoBudgetType, BudgetPeriod, Currency } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import { currencySymbol } from '@/format/money';
import { t } from '@/i18n/i18n';
import { Button } from '@/ui/components/Buttons';
import { Card, InfoBanner } from '@/ui/components/Cards';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { Chip, SelectField, SwitchRow, TextArea, TextField } from '@/ui/components/Fields';
import { Screen } from '@/ui/components/Screen';
import { useMasterDetail } from '@/ui/components/MasterDetail';
import { useSnackbar } from '@/ui/components/Snackbar';
import { ErrorState, Skeleton } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { goBackOr, useEditorGuard } from '@/screens/accounts/editorNavigation';
import { amountErrorText } from './BudgetLimitDialog';
import { AUTO_BUDGET_TYPES, BUDGET_PERIODS, autoBudgetTypeLabelKey, budgetPeriodLabelKey } from './budgetLimit';
import {
  type BudgetField, type BudgetFieldError, type BudgetForm, EMPTY_BUDGET_FORM, MAX_BUDGET_NAME, MAX_BUDGET_NOTES, acceptAutoAmountInput,
  autoBudgetHint, autoBudgetHintKey, budgetCurrencyOptions, budgetDraftToForm, budgetFormToDraft, mapBudgetServerErrors,
  sameBudgetForm, validateBudgetForm,
} from './budgetEditorLogic';
import './budgets.css';

type Load = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'success' };

const FIELD_BG = 'var(--surface-container)';

function fieldErrorText(error: BudgetFieldError | undefined): string | null {
  if (!error) return null;
  switch (error.kind) {
    case 'local':
      return t(error.key);
    case 'amount':
      return amountErrorText(error.input);
    case 'server':
      return error.message;
  }
}

/** "CZK – Česká koruna (hlavní měna)". */
function currencyOptionText(currency: Currency, primary: Currency | null): string {
  const base = currency.name.trim() && currency.name !== currency.code ? `${currency.code} – ${currency.name}` : currency.code;
  return primary && primary.code === currency.code ? t('budgets_editor_auto_currency_primary', base) : base;
}

export default function BudgetEditorScreen() {
  const { budgetId } = useParams();
  const isNew = !budgetId;
  const navigate = useNavigate();
  const location = useLocation();
  const source = useData();
  const snackbar = useSnackbar();
  const masterDetail = useMasterDetail();

  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [form, setForm] = useState<BudgetForm>(EMPTY_BUDGET_FORM);
  const [original, setOriginal] = useState<BudgetForm>(EMPTY_BUDGET_FORM);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [primary, setPrimary] = useState<Currency | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [serverErrors, setServerErrors] = useState<Map<BudgetField, string>>(new Map());
  const [showDelete, setShowDelete] = useState(false);
  const [loadSeq, setLoadSeq] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoad({ status: 'loading' });
    const optional = <T,>(p: Promise<T>) => p.catch(() => null);
    Promise.all([
      budgetId ? source.management.budgetDraft(budgetId) : Promise.resolve(null),
      optional(source.firefly.primaryCurrency()),
      optional(source.management.currencies()),
    ]).then(
      ([draft, primaryCurrency, list]) => {
        if (!alive) return;
        const all = list ?? [];
        const code = draft?.autoBudgetCurrencyCode;
        const decimals = (all.find((c) => c.code === code) ?? primaryCurrency)?.decimals ?? 2;
        const f = draft ? budgetDraftToForm(draft, decimals) : EMPTY_BUDGET_FORM;
        setForm(f);
        setOriginal(f);
        setPrimary(primaryCurrency);
        setCurrencies(all);
        setLoad({ status: 'success' });
      },
      (error) => alive && setLoad({ status: 'error', error }),
    );
    return () => {
      alive = false;
    };
  }, [source, budgetId, loadSeq]);

  const loaded = load.status === 'success';
  const busy = saving || deleting;
  const dirty = loaded && !sameBudgetForm(form, original);
  const autoCurrency = (form.autoCurrencyCode ? currencies.find((c) => c.code === form.autoCurrencyCode) : null) ?? primary;
  const decimals = autoCurrency?.decimals ?? 2;
  const local = validateBudgetForm(form, decimals, attempted);
  const errorOf = (field: BudgetField) => serverErrors.get(field) ?? fieldErrorText(local.get(field));
  const hint = loaded ? autoBudgetHint(isNew, form, original, decimals) : null;

  const { blocker, allowLeave } = useEditorGuard(dirty, busy);
  const fromDetail = (location.state as { fromDetail?: boolean } | null)?.fromDetail === true;

  const edit = (field: BudgetField | null, change: (f: BudgetForm) => BudgetForm) => {
    if (busy || !loaded) return;
    setForm(change);
    if (field && serverErrors.has(field)) {
      setServerErrors((prev) => {
        const next = new Map(prev);
        next.delete(field);
        return next;
      });
    }
  };

  const save = async () => {
    if (!loaded || busy) return;
    const errors = validateBudgetForm(form, decimals, true);
    setAttempted(true);
    if (errors.size > 0) {
      snackbar.show(t('budgets_editor_fix_errors'));
      return;
    }
    const draft = budgetFormToDraft(form, isNew, original, decimals);
    setSaving(true);
    setServerErrors(new Map());
    try {
      const saved = budgetId ? await source.management.updateBudget(budgetId, draft) : await source.management.createBudget(draft);
      // Stay in the saving state: the screen closes now and must not allow a second save.
      allowLeave();
      if (isNew) void navigate(paths.budget(saved.id), { replace: true });
      else goBackOr(navigate, 1, paths.budget(saved.id));
    } catch (e) {
      setSaving(false);
      if (e instanceof FireflyError && e.kind === 'validation') {
        const { mapped, unmapped } = mapBudgetServerErrors(e.fieldErrors);
        setServerErrors(mapped);
        if (Object.keys(unmapped).length > 0) snackbar.show(errorMessage(FireflyError.validation(e.message, unmapped)));
        else if (mapped.size > 0) snackbar.show(t('budgets_editor_fix_errors'));
        else snackbar.show(errorMessage(e));
      } else {
        snackbar.show(errorMessage(e));
      }
    }
  };

  const remove = async () => {
    if (!budgetId || busy) return;
    setDeleting(true);
    try {
      await source.management.deleteBudget(budgetId);
      allowLeave();
      // The budget's detail no longer exists: leave it too when the editor was opened from it. Beside the list
      // (desktop) the pane is cleared.
      if (masterDetail?.split) masterDetail.close();
      else goBackOr(navigate, fromDetail ? 2 : 1, paths.budgets());
    } catch (e) {
      setDeleting(false);
      snackbar.show(errorMessage(e));
    }
  };

  const close = () => {
    if (busy) return;
    goBackOr(navigate, 1, budgetId ? paths.budget(budgetId) : paths.budgets());
  };

  const nameError = errorOf('NAME');
  const nameSupport = nameError ?? (form.name.length > MAX_BUDGET_NAME - 20 ? `${form.name.trim().length} / ${MAX_BUDGET_NAME}` : null);
  const currencyOptions = budgetCurrencyOptions(primary, currencies, form.autoCurrencyCode);

  return (
    <Screen
      title={t(isNew ? 'budgets_editor_title_new' : 'budgets_editor_title_edit')}
      onClose={close}
      // Ctrl+Enter saves (web only, the same as the Save button).
      onSaveShortcut={loaded && !busy ? () => void save() : undefined}
      actions={
        <Button variant="tonal" onClick={() => void save()} disabled={!loaded || busy} busy={saving} aria-label={saving ? t('common_saving') : undefined} style={{ marginRight: 8 }}>
          {t('common_save')}
        </Button>
      }
    >
      {load.status === 'loading' ? (
        <div className="lpb-form" aria-busy="true" aria-label={t('common_loading')}>
          <Skeleton height={260} radius={16} />
          <Skeleton height={320} radius={16} />
        </div>
      ) : load.status === 'error' ? (
        <ErrorState error={load.error} onRetry={() => setLoadSeq((n) => n + 1)} />
      ) : (
        <div className="lpb-form">
          <FormSection title={t('budgets_editor_section_basic')}>
            <TextField
              label={t('common_name')}
              value={form.name}
              onChange={(v) => edit('NAME', (f) => ({ ...f, name: v.replace(/\n/g, ' ') }))}
              error={nameError}
              supportingText={nameError ? undefined : (nameSupport ?? undefined)}
              disabled={busy}
              autoFocus={isNew}
              labelBackground={FIELD_BG}
            />
            <SwitchRow
              title={t('common_active')}
              supporting={t('budgets_editor_active_description')}
              checked={form.active}
              disabled={busy}
              onChange={(v) => edit(null, (f) => ({ ...f, active: v }))}
            />
            <TextArea
              label={t('common_notes')}
              value={form.notes}
              onChange={(v) => edit('NOTES', (f) => ({ ...f, notes: v.slice(0, MAX_BUDGET_NOTES) }))}
              placeholder={t('common_optional')}
              rows={2}
              error={errorOf('NOTES')}
              supportingText={t('budgets_editor_notes_description')}
              disabled={busy}
              labelBackground={FIELD_BG}
            />
          </FormSection>

          <FormSection title={t('budgets_editor_section_auto')}>
            <div className="stack gap-4" role="radiogroup" aria-label={t('budgets_editor_section_auto')}>
              {AUTO_BUDGET_TYPES.map((type) => (
                <AutoTypeOption key={type} type={type} selected={form.autoType === type} disabled={busy} onSelect={() => edit('AUTO_AMOUNT', (f) => ({ ...f, autoType: type }))} />
              ))}
            </div>
            {form.autoType !== 'none' ? (
              <div className="stack gap-12" style={{ paddingTop: 4 }}>
                <TextField
                  label={t('budgets_editor_auto_amount')}
                  value={form.autoAmount}
                  onChange={(v) => {
                    if (acceptAutoAmountInput(v)) edit('AUTO_AMOUNT', (f) => ({ ...f, autoAmount: v }));
                  }}
                  placeholder="0"
                  suffix={autoCurrency ? currencySymbol(autoCurrency) : undefined}
                  inputMode="decimal"
                  className="tnum"
                  error={errorOf('AUTO_AMOUNT')}
                  disabled={busy}
                  labelBackground={FIELD_BG}
                />
                <PeriodChips selected={form.autoPeriod} disabled={busy} error={serverErrors.get('AUTO_PERIOD') ?? null} onSelect={(p) => edit('AUTO_PERIOD', (f) => ({ ...f, autoPeriod: p }))} />
                <SelectField
                  label={t('common_currency')}
                  value={autoCurrency?.code ?? ''}
                  placeholder={autoCurrency ? undefined : ''}
                  onChange={(code) => {
                    if (!code) return;
                    // Picking the primary currency while none is set keeps "none" (= the primary currency).
                    edit('AUTO_CURRENCY', (f) => ({ ...f, autoCurrencyCode: primary && code === primary.code && f.autoCurrencyCode === null ? null : code }));
                  }}
                  options={currencyOptions.map((c) => ({ value: c.code, label: currencyOptionText(c, primary) }))}
                  error={serverErrors.get('AUTO_CURRENCY') ?? null}
                  disabled={busy || currencyOptions.length === 0}
                  labelBackground={FIELD_BG}
                />
                <p className="body-small on-surface-variant" style={{ margin: 0 }}>{t('budgets_editor_auto_cron_note')}</p>
              </div>
            ) : null}
            {hint ? <InfoBanner icon="Info" text={t(autoBudgetHintKey(hint))} /> : null}
          </FormSection>

          {!isNew ? (
            <Button variant="outlined" block icon="DeleteOutline" className="lpb-danger-outline" busy={deleting} disabled={busy} onClick={() => setShowDelete(true)}>
              {t(deleting ? 'common_deleting' : 'budgets_editor_delete')}
            </Button>
          ) : null}
        </div>
      )}

      {blocker.state === 'blocked' && !busy ? (
        <ConfirmDialog
          title={t('budgets_editor_discard_title')}
          text={t('budgets_editor_discard_text')}
          confirmLabel={t('budgets_editor_discard_confirm')}
          dismissLabel={t('budgets_editor_keep_editing')}
          destructive
          onConfirm={() => blocker.proceed()}
          onDismiss={() => blocker.reset()}
        />
      ) : null}

      {showDelete ? (
        <ConfirmDialog
          title={t('budgets_editor_delete_title')}
          text={t('budgets_editor_delete_text', (original.name.trim() || form.name).trim())}
          confirmLabel={t('common_delete')}
          destructive
          icon="DeleteOutline"
          onConfirm={() => {
            setShowDelete(false);
            void remove();
          }}
          onDismiss={() => setShowDelete(false)}
        />
      ) : null}
    </Screen>
  );
}

/** A rounded card grouping related fields, with a heading. */
function FormSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card padding="none" className="lpb-form-card">
      <h2 className="lpb-form-title">{title}</h2>
      {children}
    </Card>
  );
}

const AUTO_DESCRIPTION_KEYS: Record<AutoBudgetType, string> = {
  none: 'budgets_auto_none_description',
  reset: 'budgets_auto_reset_description',
  rollover: 'budgets_auto_rollover_description',
  adjusted: 'budgets_auto_adjusted_description',
};

function AutoTypeOption({ type, selected, disabled, onSelect }: { type: AutoBudgetType; selected: boolean; disabled: boolean; onSelect: () => void }) {
  return (
    <label className={`lpb-radio-row${selected ? ' selected' : ''}`} style={disabled ? { opacity: 0.6, cursor: 'default' } : undefined}>
      <input type="radio" name="auto-budget-type" checked={selected} disabled={disabled} onChange={onSelect} />
      <span className="grow stack" style={{ minWidth: 0 }}>
        <span className="body-large">{t(autoBudgetTypeLabelKey(type))}</span>
        <span className="lpb-radio-desc">{t(AUTO_DESCRIPTION_KEYS[type])}</span>
      </span>
    </label>
  );
}

function PeriodChips({ selected, disabled, error, onSelect }: { selected: BudgetPeriod; disabled: boolean; error: string | null; onSelect: (p: BudgetPeriod) => void }) {
  return (
    <div className="stack gap-4">
      <span className="label-large" style={{ color: error ? 'var(--error)' : 'var(--on-surface-variant)' }}>{t('common_period')}</span>
      <div className="lp-chips">
        {BUDGET_PERIODS.map((p) => (
          <Chip key={p} label={t(budgetPeriodLabelKey(p))} selected={p === selected} disabled={disabled} onClick={() => onSelect(p)} />
        ))}
      </div>
      {error ? <span className="body-small" style={{ color: 'var(--error)' }}>{error}</span> : null}
    </div>
  );
}
