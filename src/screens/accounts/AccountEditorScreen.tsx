/*
 * Full-screen editor of an account (Android: ui/accounts/AccountEditorScreen.kt + AccountEditorViewModel.kt): a new
 * one (`/accounts/new?type=ASSET|EXPENSE|REVENUE|LIABILITY`) or an existing one (its family cannot change). The fields
 * depend on the family. Unsaved changes are confirmed before leaving; when editing, the account can be deleted after
 * the destructive confirmation that says what goes with it.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import type { AccountDraft, AccountRole, AccountType, Currency, InterestPeriod, LiabilityDirection, LiabilityType } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import { currencySymbol, parseAmount } from '@/format/money';
import { t, tp } from '@/i18n/i18n';
import { today as todayDate } from '@/lib/dates';
import { Icon } from '@/ui/Icon';
import { Button } from '@/ui/components/Buttons';
import { Card, CircleIcon, InfoBanner } from '@/ui/components/Cards';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { Chip, SegmentedButtons, SelectField, SwitchRow, TextArea, TextField } from '@/ui/components/Fields';
import { Screen } from '@/ui/components/Screen';
import { useMasterDetail } from '@/ui/components/MasterDetail';
import { useSnackbar } from '@/ui/components/Snackbar';
import { ErrorState, Skeleton } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { accountIcon, accountTypeLabel } from '@/ui/components/labels';
import { ObjectGroupField } from '@/screens/groups/ObjectGroupField';
import {
  ACCOUNT_ROLES, type AccountEditorMode, type AccountFieldError, type AccountForm, type AccountFormField, EDITABLE_ACCOUNT_TYPES,
  INTEREST_PERIODS, LIABILITY_DIRECTIONS, LIABILITY_TYPES, MAX_ACCOUNT_NUMBER_LENGTH, MAX_AMOUNT_LENGTH, MAX_BIC_INPUT_LENGTH,
  MAX_GROUP_LENGTH, MAX_IBAN_INPUT_LENGTH, MAX_NAME_LENGTH, MAX_NOTES_LENGTH, draftToForm, formDiffers, formToDraft,
  hasNetWorth, hasOpeningBalance, isAssetForm, isCreditCard, isLiabilityForm, mapAccountServerErrors, newAccountForm,
  parseAccountType, validateAccountForm, visibleAccountErrors,
} from './accountEditorLogic';
import { goBackOr, useEditorGuard } from './editorNavigation';
import './accounts.css';

type Load<T> = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'success'; data: T };

/** What deleting the account takes with it; null parts could not be loaded. */
interface DeleteImpact {
  transactionCount: number | null;
  piggyBanks: string[];
}

const FIELD_BG = 'var(--surface-container)';

const ROLE_KEYS: Record<AccountRole, string> = {
  defaultAsset: 'accounts_role_default',
  sharedAsset: 'accounts_role_shared',
  savingAsset: 'accounts_role_saving',
  ccAsset: 'accounts_role_credit_card',
  cashWalletAsset: 'accounts_role_cash_wallet',
};

const TITLE_KEYS: Partial<Record<AccountType, string>> = {
  EXPENSE: 'accounts_editor_title_new_expense',
  REVENUE: 'accounts_editor_title_new_revenue',
  LIABILITY: 'accounts_editor_title_new_liability',
};
const NAME_PLACEHOLDER_KEYS: Partial<Record<AccountType, string>> = {
  EXPENSE: 'accounts_editor_name_placeholder_expense',
  REVENUE: 'accounts_editor_name_placeholder_revenue',
  LIABILITY: 'accounts_editor_name_placeholder_liability',
};
const TYPE_HINT_KEYS: Partial<Record<AccountType, string>> = {
  EXPENSE: 'accounts_editor_type_hint_expense',
  REVENUE: 'accounts_editor_type_hint_revenue',
  LIABILITY: 'accounts_editor_type_hint_liability',
};

const fieldErrorText = (e: AccountFieldError | undefined): string | null => (e ? (e.kind === 'local' ? t(e.key) : e.message) : null);

/** "CZK · Česká koruna", or the code alone when the name is not known. */
const currencyOptionText = (c: Currency) => (c.name.trim() && c.name !== c.code ? `${c.code} · ${c.name}` : c.code);

export default function AccountEditorScreen() {
  const { accountId } = useParams();
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const source = useData();
  const snackbar = useSnackbar();
  const masterDetail = useMasterDetail();
  const mode: AccountEditorMode = accountId ? 'EDIT' : 'NEW';

  const initialForm = useMemo(() => newAccountForm(parseAccountType(params.get('type')), todayDate()), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [load, setLoad] = useState<Load<null>>(mode === 'NEW' ? { status: 'success', data: null } : { status: 'loading' });
  const [baseline, setBaseline] = useState<AccountForm>(initialForm);
  const [original, setOriginal] = useState<AccountDraft | null>(null);
  const [form, setForm] = useState<AccountForm>(initialForm);
  const [primary, setPrimary] = useState<Currency | null>(null);
  const [currencies, setCurrencies] = useState<Load<Currency[]>>({ status: 'loading' });
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [impact, setImpact] = useState<DeleteImpact | null>(null);
  const [serverErrors, setServerErrors] = useState<Map<AccountFormField, string>>(new Map());
  const [touched, setTouched] = useState<Set<AccountFormField>>(new Set());
  const [loadSeq, setLoadSeq] = useState(0);
  const impactLoading = useRef(false);

  // ---- Loading ----
  useEffect(() => {
    let alive = true;
    source.firefly.primaryCurrency().then(
      (c) => alive && setPrimary(c),
      () => undefined, // only a display default
    );
    return () => {
      alive = false;
    };
  }, [source, loadSeq]);

  const loadCurrencies = useCallback(() => {
    setCurrencies({ status: 'loading' });
    source.management.currencies().then(
      (data) => setCurrencies({ status: 'success', data }),
      (error) => setCurrencies({ status: 'error', error }),
    );
  }, [source]);
  useEffect(loadCurrencies, [loadCurrencies]);

  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    setLoad({ status: 'loading' });
    source.management.accountDraft(accountId).then(
      (draft) => {
        if (!alive) return;
        const f = draftToForm(draft, todayDate());
        setOriginal(draft);
        setBaseline(f);
        setForm(f);
        setTouched(new Set());
        setServerErrors(new Map());
        setLoad({ status: 'success', data: null });
      },
      (error) => alive && setLoad({ status: 'error', error }),
    );
    return () => {
      alive = false;
    };
  }, [source, accountId, loadSeq]);

  // ---- Derived ----
  const loaded = load.status === 'success';
  const busy = saving || deleting;
  const currencyList = currencies.status === 'success' ? currencies.data : [];
  const selectedCurrency =
    form.currencyCode === null ? primary : (currencyList.find((c) => c.code === form.currencyCode) ?? (primary?.code === form.currencyCode ? primary : null));
  const fractionDigits = Math.max(2, selectedCurrency?.decimals ?? 2);
  const local = validateAccountForm(form, fractionDigits);
  const errors = visibleAccountErrors(form, local, touched, serverErrors);
  const dirty = loaded && formDiffers(form, baseline, mode);
  // An unchanged existing account is not sent again (every PUT has server-side side effects).
  const canSave = loaded && !busy && (mode === 'NEW' || dirty);
  const errorOf = (field: AccountFormField) => fieldErrorText(errors.get(field));

  const { blocker, allowLeave } = useEditorGuard(dirty, busy);
  const fromDetail = (location.state as { fromDetail?: boolean } | null)?.fromDetail === true;

  const update = (fields: AccountFormField[], change: (f: AccountForm) => AccountForm) => {
    if (!loaded || busy) return;
    setForm(change);
    if (fields.some((f) => serverErrors.has(f))) {
      setServerErrors((prev) => {
        const next = new Map(prev);
        fields.forEach((f) => next.delete(f));
        return next;
      });
    }
  };
  const touch = (field: AccountFormField) => setTouched((prev) => (prev.has(field) ? prev : new Set(prev).add(field)));

  // ---- Save ----
  const save = async () => {
    if (!loaded || busy) return;
    const problems = validateAccountForm(form, fractionDigits);
    if (problems.size > 0) {
      setTouched((prev) => new Set([...prev, ...problems.keys()]));
      snackbar.show(t('accounts_editor_fix_errors'));
      return;
    }
    if (mode === 'EDIT' && !dirty) return;
    const draft = formToDraft(form, original, fractionDigits);
    setSaving(true);
    setServerErrors(new Map());
    try {
      const saved = accountId ? await source.management.updateAccount(accountId, draft) : await source.management.createAccount(draft);
      // Stay in the saving state: the screen closes now and must not allow a second save.
      allowLeave();
      if (mode === 'NEW') void navigate(paths.account(saved.id), { replace: true });
      else goBackOr(navigate, 1, paths.account(saved.id));
    } catch (e) {
      setSaving(false);
      if (e instanceof FireflyError && e.kind === 'validation') {
        const mapped = mapAccountServerErrors(e.fieldErrors, form);
        setServerErrors(mapped.fields);
        if (Object.keys(mapped.unmapped).length > 0) snackbar.show(errorMessage(FireflyError.validation(e.message, mapped.unmapped)));
        else if (mapped.fields.size > 0) snackbar.show(t('accounts_editor_fix_errors'));
        else snackbar.show(errorMessage(e));
      } else {
        snackbar.show(errorMessage(e));
      }
    }
  };

  // ---- Delete ----
  const requestDelete = () => {
    if (!accountId || !loaded || busy) return;
    setShowDelete(true);
    if (impact || impactLoading.current) return;
    impactLoading.current = true;
    const count = source.firefly.accountTransactions(accountId, 1).then((p) => p.total, () => null);
    const piggies = source.firefly.piggyBanks().then(
      (list) => list.filter((p) => p.accounts.some((a) => a.accountId === accountId)).map((p) => p.name),
      () => [] as string[],
    );
    void Promise.all([count, piggies]).then(([transactionCount, piggyBanks]) => {
      impactLoading.current = false;
      setImpact({ transactionCount, piggyBanks });
    });
  };

  const confirmDelete = async () => {
    if (!accountId || busy) return;
    setShowDelete(false);
    setDeleting(true);
    try {
      await source.management.deleteAccount(accountId);
      allowLeave();
      // The account's detail no longer exists: leave it too when the editor was opened from it. Beside the list
      // (desktop) the pane is cleared.
      if (masterDetail?.split) masterDetail.close();
      else goBackOr(navigate, fromDetail ? 2 : 1, paths.accounts());
    } catch (e) {
      setDeleting(false);
      snackbar.show(errorMessage(e));
    }
  };

  const close = () => {
    if (busy) return;
    goBackOr(navigate, 1, accountId ? paths.account(accountId) : paths.accounts());
  };

  const title = mode === 'EDIT' ? t('accounts_editor_title_edit') : t(TITLE_KEYS[form.type] ?? 'accounts_editor_title_new_asset');

  return (
    <Screen
      title={title}
      onClose={close}
      // Ctrl+Enter saves (web only, the same as the Save button).
      onSaveShortcut={canSave ? () => void save() : undefined}
      actions={
        <Button variant="tonal" onClick={() => void save()} disabled={!canSave} busy={saving} aria-label={saving ? t('common_saving') : undefined} style={{ marginRight: 8 }}>
          {t('common_save')}
        </Button>
      }
    >
      {load.status === 'loading' ? (
        <EditorSkeleton />
      ) : load.status === 'error' ? (
        <ErrorState
          error={load.error}
          onRetry={() => {
            setLoadSeq((n) => n + 1);
            if (currencies.status === 'error') loadCurrencies();
          }}
        />
      ) : (
        <div className="lpa-form">
          <FormCard>
            {mode === 'NEW' ? (
              <TypeSelector selected={form.type} disabled={busy} onSelect={(type) => {
                if (busy || !EDITABLE_ACCOUNT_TYPES.includes(type)) return;
                setForm((f) => ({ ...f, type }));
                setServerErrors(new Map());
              }} />
            ) : (
              <TypeHeader form={form} />
            )}
            <Blur onBlur={() => touch('NAME')}>
              <TextField
                label={t('common_name')}
                value={form.name}
                onChange={(v) => update(['NAME'], (f) => ({ ...f, name: v.slice(0, MAX_NAME_LENGTH + 1) }))}
                placeholder={t(NAME_PLACEHOLDER_KEYS[form.type] ?? 'accounts_editor_name_placeholder_asset')}
                leadingIcon="Title"
                error={errorOf('NAME')}
                disabled={busy}
                autoFocus={mode === 'NEW'}
                labelBackground={FIELD_BG}
              />
            </Blur>
          </FormCard>

          {isAssetForm(form) ? (
            <FormCard title={t('accounts_editor_section_account')}>
              <SelectField
                label={t('accounts_editor_role')}
                value={form.role}
                onChange={(v) =>
                  update(['ROLE', 'MONTHLY_PAYMENT_DATE'], (f) => ({
                    ...f,
                    role: v as AccountRole,
                    // A credit card needs a payment date; start with today so the field is never empty by surprise.
                    monthlyPaymentDate: v === 'ccAsset' ? (f.monthlyPaymentDate ?? todayDate()) : f.monthlyPaymentDate,
                  }))
                }
                options={ACCOUNT_ROLES.map((r) => ({ value: r, label: t(ROLE_KEYS[r]) }))}
                leadingIcon={accountIcon('ASSET', form.role)}
                supportingText={t(`${ROLE_KEYS[form.role]}_description`)}
                error={errorOf('ROLE')}
                disabled={busy}
                labelBackground={FIELD_BG}
              />
              {isCreditCard(form) ? (
                <Blur onBlur={() => touch('MONTHLY_PAYMENT_DATE')}>
                  <TextField
                    type="date"
                    label={t('accounts_editor_monthly_payment_date')}
                    value={form.monthlyPaymentDate ?? ''}
                    onChange={(v) => update(['MONTHLY_PAYMENT_DATE'], (f) => ({ ...f, monthlyPaymentDate: v || null }))}
                    supportingText={t('accounts_editor_monthly_payment_date_hint')}
                    error={errorOf('MONTHLY_PAYMENT_DATE')}
                    disabled={busy}
                    labelBackground={FIELD_BG}
                  />
                </Blur>
              ) : null}
              <CurrencyField
                form={form}
                mode={mode}
                primary={primary}
                currencies={currencies}
                selected={selectedCurrency}
                storedCode={original?.currencyCode ?? null}
                error={errorOf('CURRENCY')}
                disabled={busy}
                onChange={(code) => update(['CURRENCY', 'OPENING_BALANCE', 'VIRTUAL_BALANCE'], (f) => ({ ...f, currencyCode: code }))}
                onRetry={loadCurrencies}
              />
            </FormCard>
          ) : isLiabilityForm(form) ? (
            <FormCard title={t('accounts_editor_section_liability')}>
              <Choice
                title={t('accounts_editor_liability_type')}
                error={errorOf('LIABILITY_TYPE')}
                options={LIABILITY_TYPES.map((v) => ({ value: v, label: t(`common_liability_${v}`) }))}
                value={form.liabilityType}
                disabled={busy}
                onChange={(v) => update(['LIABILITY_TYPE'], (f) => ({ ...f, liabilityType: v as LiabilityType }))}
              />
              <Choice
                title={t('accounts_detail_direction')}
                error={errorOf('LIABILITY_DIRECTION')}
                supporting={
                  form.liabilityDirection === 'debit'
                    ? t('accounts_editor_direction_debit_hint')
                    : form.liabilityDirection === 'credit'
                      ? t('accounts_editor_direction_credit_hint')
                      : null
                }
                options={LIABILITY_DIRECTIONS.map((v) => ({ value: v, label: t(v === 'debit' ? 'accounts_direction_debit_long' : 'accounts_editor_direction_credit') }))}
                value={form.liabilityDirection}
                disabled={busy}
                onChange={(v) => update(['LIABILITY_DIRECTION', 'OPENING_BALANCE'], (f) => ({ ...f, liabilityDirection: v as LiabilityDirection }))}
              />
              <CurrencyField
                form={form}
                mode={mode}
                primary={primary}
                currencies={currencies}
                selected={selectedCurrency}
                storedCode={original?.currencyCode ?? null}
                error={errorOf('CURRENCY')}
                disabled={busy}
                onChange={(code) => update(['CURRENCY', 'OPENING_BALANCE', 'VIRTUAL_BALANCE'], (f) => ({ ...f, currencyCode: code }))}
                onRetry={loadCurrencies}
              />
              <Blur onBlur={() => touch('INTEREST')}>
                <TextField
                  label={t('accounts_editor_interest')}
                  value={form.interest}
                  onChange={(v) => update(['INTEREST'], (f) => ({ ...f, interest: v.slice(0, MAX_AMOUNT_LENGTH) }))}
                  placeholder="0"
                  leadingIcon="Percent"
                  suffix="%"
                  inputMode="decimal"
                  className="tnum"
                  error={errorOf('INTEREST')}
                  disabled={busy}
                  labelBackground={FIELD_BG}
                />
              </Blur>
              <Choice
                title={t('accounts_editor_interest_period')}
                error={errorOf('INTEREST_PERIOD')}
                options={INTEREST_PERIODS.map((v) => ({ value: v, label: t(`common_freq_${v}`) }))}
                value={form.interestPeriod}
                disabled={busy}
                onChange={(v) => update(['INTEREST_PERIOD'], (f) => ({ ...f, interestPeriod: v as InterestPeriod }))}
              />
            </FormCard>
          ) : null}

          {hasOpeningBalance(form) ? (
            <BalanceCard
              form={form}
              mode={mode}
              symbol={selectedCurrency ? currencySymbol(selectedCurrency) : (form.currencyCode ?? undefined)}
              storedHasOpeningBalance={!!original?.openingBalance && !original.openingBalance.eq(0)}
              fractionDigits={fractionDigits}
              errorOf={errorOf}
              disabled={busy}
              touch={touch}
              update={update}
            />
          ) : null}

          <FormCard title={t('accounts_editor_section_bank')}>
            <Blur onBlur={() => touch('ACCOUNT_NUMBER')}>
              <TextField
                label={t('accounts_detail_account_number')}
                value={form.accountNumber}
                onChange={(v) => update(['ACCOUNT_NUMBER'], (f) => ({ ...f, accountNumber: v.slice(0, MAX_ACCOUNT_NUMBER_LENGTH + 1) }))}
                placeholder={t('accounts_editor_account_number_placeholder')}
                leadingIcon="Numbers"
                autoComplete="off"
                spellCheck={false}
                className="tnum"
                error={errorOf('ACCOUNT_NUMBER')}
                disabled={busy}
                labelBackground={FIELD_BG}
              />
            </Blur>
            <Blur onBlur={() => touch('IBAN')}>
              <TextField
                label={t('accounts_detail_iban')}
                value={form.iban}
                onChange={(v) => update(['IBAN'], (f) => ({ ...f, iban: v.toUpperCase().slice(0, MAX_IBAN_INPUT_LENGTH) }))}
                placeholder={t('accounts_editor_iban_placeholder')}
                leadingIcon="AccountBalance"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                className="tnum"
                error={errorOf('IBAN')}
                disabled={busy}
                labelBackground={FIELD_BG}
              />
            </Blur>
            <Blur onBlur={() => touch('BIC')}>
              <TextField
                label={t('accounts_editor_bic')}
                value={form.bic}
                onChange={(v) => update(['BIC'], (f) => ({ ...f, bic: v.toUpperCase().slice(0, MAX_BIC_INPUT_LENGTH) }))}
                placeholder={t('accounts_editor_bic_placeholder')}
                leadingIcon="AccountBalance"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                error={errorOf('BIC')}
                disabled={busy}
                labelBackground={FIELD_BG}
              />
            </Blur>
          </FormCard>

          <FormCard title={t('accounts_editor_section_other')}>
            <div className="stack gap-4">
              <ObjectGroupField
                value={form.groupTitle}
                onChange={(v) => update(['GROUP'], (f) => ({ ...f, groupTitle: v.slice(0, MAX_GROUP_LENGTH + 1) }))}
                disabled={busy}
                error={errorOf('GROUP')}
                labelBackground={FIELD_BG}
              />
            </div>
            <TextArea
              label={t('common_notes')}
              value={form.notes}
              onChange={(v) => update(['NOTES'], (f) => ({ ...f, notes: v.slice(0, MAX_NOTES_LENGTH + 1) }))}
              leadingIcon="Notes"
              rows={3}
              error={errorOf('NOTES')}
              disabled={busy}
              labelBackground={FIELD_BG}
            />
            {hasNetWorth(form) ? (
              <SwitchRow
                icon="PieChart"
                title={t('accounts_editor_net_worth')}
                supporting={errorOf('INCLUDE_NET_WORTH') ?? t('accounts_editor_net_worth_hint')}
                checked={form.includeInNetWorth}
                disabled={busy}
                onChange={(v) => update(['INCLUDE_NET_WORTH'], (f) => ({ ...f, includeInNetWorth: v }))}
              />
            ) : null}
            <SwitchRow
              icon="Visibility"
              title={t('common_active')}
              supporting={errorOf('ACTIVE') ?? t('accounts_editor_active_hint')}
              checked={form.active}
              disabled={busy}
              onChange={(v) => update(['ACTIVE'], (f) => ({ ...f, active: v }))}
            />
          </FormCard>

          {mode === 'EDIT' ? (
            <Button variant="outlined" block icon="DeleteOutline" className="lpa-danger-outline" busy={deleting} disabled={busy} onClick={requestDelete}>
              {t(deleting ? 'common_deleting' : 'accounts_editor_delete')}
            </Button>
          ) : null}
        </div>
      )}

      {blocker.state === 'blocked' && !busy ? (
        <ConfirmDialog
          title={t('accounts_editor_discard_title')}
          text={t('accounts_editor_discard_text')}
          confirmLabel={t('accounts_editor_discard_confirm')}
          dismissLabel={t('accounts_editor_keep_editing')}
          destructive
          onConfirm={() => blocker.proceed()}
          onDismiss={() => blocker.reset()}
        />
      ) : null}

      {showDelete ? (
        <DeleteAccountDialog
          name={original?.name ?? form.name}
          type={form.type}
          impact={impact}
          onConfirm={() => void confirmDelete()}
          onDismiss={() => setShowDelete(false)}
        />
      ) : null}
    </Screen>
  );
}

/** Reports when focus leaves the wrapped field (its "required"/"incomplete" errors become visible). */
function Blur({ onBlur, children }: { onBlur: () => void; children: ReactNode }) {
  return <div onBlur={onBlur}>{children}</div>;
}

function FormCard({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <Card padding="none" className="lpa-form-card">
      {title ? <h2 className="lpa-form-title">{title}</h2> : null}
      {children}
    </Card>
  );
}

/** Family of a new account: one chip per family with a short explanation of the selected one. */
function TypeSelector({ selected, disabled, onSelect }: { selected: AccountType; disabled: boolean; onSelect: (type: AccountType) => void }) {
  return (
    <div className="stack gap-4">
      <span className="lpa-choice-title">{t('accounts_editor_type')}</span>
      <div className="lp-chips" style={{ padding: '4px 0' }}>
        {EDITABLE_ACCOUNT_TYPES.map((type) => (
          <Chip key={type} label={accountTypeLabel(type)} selected={type === selected} icon={accountIcon(type)} disabled={disabled} onClick={() => onSelect(type)} />
        ))}
      </div>
      <span className="body-medium on-surface-variant" style={{ padding: '0 4px' }}>{t(TYPE_HINT_KEYS[selected] ?? 'accounts_editor_type_hint_asset')}</span>
    </div>
  );
}

/** Read-only family of an existing account. */
function TypeHeader({ form }: { form: AccountForm }) {
  const liability = isLiabilityForm(form);
  return (
    <div className="row gap-16">
      <CircleIcon
        icon={accountIcon(form.type, isAssetForm(form) ? form.role : null, form.liabilityType)}
        size={48}
        background={liability ? 'var(--tertiary-container)' : 'var(--secondary-container)'}
        color={liability ? 'var(--on-tertiary-container)' : 'var(--on-secondary-container)'}
      />
      <div className="grow stack">
        <span className="title-medium">{accountTypeLabel(form.type)}</span>
        <span className="body-medium on-surface-variant">{t('accounts_editor_type_locked')}</span>
      </div>
      <Icon icon="Lock" size={20} style={{ color: 'var(--on-surface-variant)' }} />
    </div>
  );
}

/** A segmented single choice with a title, an optional hint and an error. */
function Choice({
  title,
  options,
  value,
  onChange,
  supporting,
  error,
  disabled,
}: {
  title: string;
  options: { value: string; label: string }[];
  value: string | null;
  onChange: (value: string) => void;
  supporting?: string | null;
  error?: string | null;
  disabled?: boolean;
}) {
  return (
    <div className="stack gap-4" style={disabled ? { opacity: 0.6, pointerEvents: 'none' } : undefined}>
      <span className={`lpa-choice-title${error ? ' error' : ''}`}>{title}</span>
      <SegmentedButtons segments={options} value={value ?? ''} onChange={onChange} ariaLabel={title} />
      {error || supporting ? <span className={`lpa-helper${error ? ' error' : ''}`}>{error ?? supporting}</span> : null}
    </div>
  );
}

function CurrencyField({
  form,
  mode,
  primary,
  currencies,
  selected,
  storedCode,
  error,
  disabled,
  onChange,
  onRetry,
}: {
  form: AccountForm;
  mode: AccountEditorMode;
  primary: Currency | null;
  currencies: Load<Currency[]>;
  selected: Currency | null;
  storedCode: string | null;
  error: string | null;
  disabled: boolean;
  onChange: (code: string) => void;
  onRetry: () => void;
}) {
  const list = currencies.status === 'success' ? currencies.data : [];
  const options = list.map((c) => ({ value: c.code, label: currencyOptionText(c) }));
  if (form.currencyCode && !list.some((c) => c.code === form.currencyCode)) {
    options.unshift({ value: form.currencyCode, label: selected ? currencyOptionText(selected) : form.currencyCode });
  }
  // A new account starts in the primary currency without naming it in the request.
  const placeholder =
    form.currencyCode === null
      ? selected
        ? t('accounts_editor_currency_default', selected.code)
        : t('accounts_editor_currency_primary')
      : undefined;
  const changed = mode === 'EDIT' && storedCode !== null && form.currencyCode !== storedCode;
  return (
    <div className="stack gap-8">
      <SelectField
        label={t('common_currency')}
        value={form.currencyCode ?? ''}
        placeholder={placeholder}
        onChange={(v) => {
          if (v) onChange(v);
        }}
        options={options.length > 0 || !primary ? options : [{ value: primary.code, label: currencyOptionText(primary) }]}
        leadingIcon="CurrencyExchange"
        supportingText={currencies.status === 'loading' ? t('common_loading') : undefined}
        error={error ?? (currencies.status === 'error' ? t('accounts_editor_currencies_error') : null)}
        disabled={disabled}
        labelBackground={FIELD_BG}
      />
      {currencies.status === 'error' ? (
        <div>
          <Button variant="text" icon="Refresh" onClick={onRetry}>
            {t('common_retry')}
          </Button>
        </div>
      ) : null}
      {changed ? <InfoBanner tone="warning" text={t('accounts_editor_currency_changed')} /> : null}
    </div>
  );
}

function BalanceCard({
  form,
  mode,
  symbol,
  storedHasOpeningBalance,
  fractionDigits,
  errorOf,
  disabled,
  touch,
  update,
}: {
  form: AccountForm;
  mode: AccountEditorMode;
  symbol: string | undefined;
  storedHasOpeningBalance: boolean;
  fractionDigits: number;
  errorOf: (field: AccountFormField) => string | null;
  disabled: boolean;
  touch: (field: AccountFormField) => void;
  update: (fields: AccountFormField[], change: (f: AccountForm) => AccountForm) => void;
}) {
  const liability = isLiabilityForm(form);
  const amountError = errorOf('OPENING_BALANCE');
  const parsed = parseAmount(form.openingBalance, fractionDigits);
  const removesStored = mode === 'EDIT' && storedHasOpeningBalance && amountError === null && (parsed === null || parsed.eq(0));
  return (
    <FormCard title={t(liability ? 'accounts_editor_section_liability_amount' : 'accounts_editor_section_balance')}>
      <Blur onBlur={() => touch('OPENING_BALANCE')}>
        <TextField
          label={t(liability ? 'accounts_editor_liability_amount' : 'accounts_editor_opening_balance')}
          value={form.openingBalance}
          onChange={(v) => update(['OPENING_BALANCE', 'OPENING_BALANCE_DATE'], (f) => ({ ...f, openingBalance: v.slice(0, MAX_AMOUNT_LENGTH) }))}
          placeholder="0"
          leadingIcon="AccountBalance"
          suffix={symbol}
          inputMode="decimal"
          className="tnum"
          error={amountError}
          supportingText={t(liability ? 'accounts_editor_liability_amount_hint' : 'accounts_editor_opening_balance_hint')}
          disabled={disabled}
          labelBackground={FIELD_BG}
        />
      </Blur>
      {removesStored ? <InfoBanner tone="warning" text={t('accounts_editor_opening_balance_removed')} /> : null}
      <TextField
        type="date"
        label={t(liability ? 'accounts_editor_liability_date' : 'accounts_editor_opening_balance_date')}
        value={form.openingBalanceDate}
        onChange={(v) => {
          if (v) update(['OPENING_BALANCE_DATE', 'OPENING_BALANCE'], (f) => ({ ...f, openingBalanceDate: v }));
        }}
        error={errorOf('OPENING_BALANCE_DATE')}
        disabled={disabled}
        labelBackground={FIELD_BG}
      />
      {isAssetForm(form) ? (
        <Blur onBlur={() => touch('VIRTUAL_BALANCE')}>
          <TextField
            label={t('accounts_editor_virtual_balance')}
            value={form.virtualBalance}
            onChange={(v) => update(['VIRTUAL_BALANCE'], (f) => ({ ...f, virtualBalance: v.slice(0, MAX_AMOUNT_LENGTH) }))}
            leadingIcon="AccountBalance"
            suffix={symbol}
            inputMode="decimal"
            className="tnum"
            error={errorOf('VIRTUAL_BALANCE')}
            supportingText={t('accounts_editor_virtual_balance_hint')}
            disabled={disabled}
            labelBackground={FIELD_BG}
          />
        </Blur>
      ) : null}
    </FormCard>
  );
}

/** The destructive confirmation: what exactly is lost, with the transaction count and linked piggy banks once known. */
function DeleteAccountDialog({ name, type, impact, onConfirm, onDismiss }: { name: string; type: AccountType; impact: DeleteImpact | null; onConfirm: () => void; onDismiss: () => void }) {
  const count = impact?.transactionCount != null ? tp('accounts_editor_delete_count', impact.transactionCount) : null;
  const transfers = type === 'ASSET' || type === 'LIABILITY' ? t('accounts_editor_delete_transfers') : null;
  const piggyBanks = impact && impact.piggyBanks.length > 0 ? t('accounts_editor_delete_piggy', impact.piggyBanks.join(', ')) : null;
  const middle = [count, transfers].filter(Boolean).join(' ');
  const text = [t('accounts_editor_delete_text'), middle || null, piggyBanks, t('accounts_editor_delete_hint')].filter(Boolean).join('\n\n');
  return (
    <ConfirmDialog
      title={t('accounts_editor_delete_title', name)}
      text={text}
      confirmLabel={t('accounts_editor_delete')}
      onConfirm={onConfirm}
      onDismiss={onDismiss}
      destructive
      icon="DeleteForever"
    />
  );
}

function EditorSkeleton() {
  return (
    <div className="lpa-form" aria-busy="true" aria-label={t('common_loading')}>
      {[160, 220, 180, 240].map((h, i) => (
        <Skeleton key={i} height={h} radius={16} />
      ))}
    </div>
  );
}
