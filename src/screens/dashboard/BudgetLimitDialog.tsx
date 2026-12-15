/*
 * Sheet that sets the amount of a budget for exactly start..end (Android: ui/budgets/BudgetLimitDialog.kt): it
 * creates the budget limit of that period, updates it, or (after a destructive confirmation) removes it, through
 * ManagementRepository.setBudgetLimit. Shows the period, the current limit and the spending, offers quick amounts
 * ("Jako minulý měsíc", "Podle utraceného") and explains how an auto-budget behaves.
 *
 * Like on Android it never closes itself: onSaved after a successful write (changes then reload every screen),
 * onDismiss otherwise; the caller removes it in both.
 */
import { useEffect, useMemo, useState } from 'react';
import { useData } from '@/app/data';
import type { Budget, BudgetLimit, BudgetPeriod, Currency } from '@/domain/models';
import { FireflyError, isAbort } from '@/domain/errors';
import { isWholeMonth, period as makePeriod, periodLabel } from '@/domain/period';
import { amountExpressionPreview, amountInputFilter, isAmountExpression, MAX_AMOUNT_EXPRESSION_LENGTH } from '@/format/amountExpression';
import { formatPeriod } from '@/format/date';
import { currencySymbol, formatAmountPlain } from '@/format/money';
import { language, t, tp } from '@/i18n/i18n';
import type { LocalDate } from '@/lib/dates';
import type { Big } from '@/lib/decimal';
import { Button } from '@/ui/components/Buttons';
import { CircleIcon, InfoBanner } from '@/ui/components/Cards';
import { BottomSheet, ConfirmDialog } from '@/ui/components/Dialogs';
import { Chip, TextField } from '@/ui/components/Fields';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { errorMessage } from '@/ui/components/errors';
import { autoCarriesOver, budgetLimitInfo, hasAutoBudget, parseAmountInput, previousPeriod, type AmountInput } from './budgetLimit';
import { primaryOrNull } from './DashboardCommon';

/** Overlapping limits named in the warning. */
const MAX_LISTED_OTHERS = 3;

const BUDGET_PERIOD_KEYS: Record<BudgetPeriod, string> = {
  daily: 'common_freq_daily',
  weekly: 'common_freq_weekly',
  monthly: 'common_freq_monthly',
  quarterly: 'common_freq_quarterly',
  half_year: 'common_freq_half_year',
  yearly: 'common_freq_yearly',
};

const AUTO_BUDGET_KEYS = { none: 'budgets_auto_none', reset: 'budgets_auto_reset', rollover: 'budgets_auto_rollover', adjusted: 'budgets_auto_adjusted' } as const;

/** Message for an amount that cannot be sent (blank and zero are handled by the callers). */
function amountErrorText(input: AmountInput): string | null {
  switch (input.kind) {
    case 'blank':
      return t('budgets_error_amount_required');
    case 'invalid':
      return t('budgets_error_amount_invalid');
    case 'negative':
    case 'zero':
      return t('budgets_error_amount_positive');
    case 'tooLarge':
      return t('budgets_error_amount_too_large');
    case 'tooManyDecimals':
      return input.maxDecimals === 0 ? t('budgets_error_amount_whole') : tp('budgets_error_amount_decimals', input.maxDecimals);
    case 'valid':
      return null;
  }
}

/** Message for a locally invalid amount; null when fine (or the message would be premature). */
function localAmountError(input: AmountInput, hasLimit: boolean, show: boolean): string | null {
  if (!show) return null;
  if (input.kind === 'blank') return hasLimit ? null : t('budgets_limit_amount_required');
  if (input.kind === 'zero') return hasLimit ? null : t('budgets_error_amount_positive');
  return amountErrorText(input);
}

/** Text of a failed save: the server's validation message as is, else the shared error texts. */
function limitErrorText(error: unknown): string {
  if (error instanceof FireflyError && error.kind === 'validation') {
    const fieldMessage = Object.values(error.fieldErrors).flat().find((m) => m.trim())?.trim();
    if (fieldMessage) return t('common_error_validation_with_message', fieldMessage);
  }
  return errorMessage(error);
}

export function BudgetLimitDialog({ budget, start, end, onDismiss, onSaved }: {
  budget: Budget;
  start: LocalDate;
  end: LocalDate;
  onDismiss: () => void;
  onSaved: () => void;
}) {
  const source = useData();
  const money = useMoneyString();
  const [primary, setPrimary] = useState<Currency | null>(null);
  const [primaryLoaded, setPrimaryLoaded] = useState(false);
  const [previousLimits, setPreviousLimits] = useState<BudgetLimit[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [attempted, setAttempted] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  useEffect(() => {
    let active = true;
    void primaryOrNull(source).then(
      (p) => {
        if (!active) return;
        setPrimary(p);
        setPrimaryLoaded(true);
      },
      () => active && setPrimaryLoaded(true),
    );
    const previous = previousPeriod(start, end);
    if (previous) {
      source.firefly.budgets(previous.start, previous.end).then(
        (budgets) => {
          if (!active) return;
          const limits = budgets.find((b) => b.id === budget.id)?.limits.filter((l) => l.start === previous.start && l.end === previous.end && l.amount.gt(0)) ?? [];
          setPreviousLimits(limits);
        },
        (e) => {
          if (!isAbort(e)) console.warn(e); // optional suggestion only
        },
      );
    }
    return () => {
      active = false;
    };
  }, [source, budget.id, start, end]);

  const info = useMemo(() => budgetLimitInfo(budget, start, end, primary), [budget, start, end, primary]);
  const currency = info.currency;
  const decimals = currency?.decimals ?? 2;
  const exact = info.exact;
  const [text, setText] = useState(() => (exact ? formatAmountPlain(exact.amount, exact.currency.decimals) : ''));

  const validPeriod = start < end;
  // Without any limit the currency comes from the primary currency: wait for it.
  const ready = primaryLoaded || exact !== null || info.others.length > 0;
  const input = parseAmountInput(text, decimals);
  const periodValid = end < start ? null : makePeriod(start, end);
  const periodText = periodValid ? periodLabel(periodValid) : formatPeriod(start, end);

  const save = async (amount: Big | null, currencyCode: string | null | undefined) => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await source.management.setBudgetLimit(budget.id, start, end, amount, currencyCode ?? null);
      onSaved();
    } catch (e) {
      setSaveError(e);
      setSaving(false);
    }
  };

  const submit = () => {
    setAttempted(true);
    if (saving || !validPeriod || !ready) return;
    if (input.kind === 'valid') {
      if (exact && exact.amount.eq(input.amount) && exact.currency.code === currency?.code) onDismiss(); // nothing changed
      else void save(input.amount, currency?.code);
    } else if ((input.kind === 'blank' || input.kind === 'zero') && exact) {
      setConfirmRemove(true);
    }
  };

  const serverFieldError =
    saveError instanceof FireflyError && saveError.kind === 'validation'
      ? Object.entries(saveError.fieldErrors)
          .filter(([k]) => k === 'amount' || k === 'currency_code' || k === 'currency_id')
          .flatMap(([, v]) => v)
          .find((m) => m.trim()) ?? null
      : null;
  // A calculation being typed ("5000+") is not an error until the user tries to save it.
  const showLocal = attempted || (text.trim() !== '' && !isAmountExpression(text));
  const fieldError = serverFieldError ?? localAmountError(input, exact !== null, showLocal);
  const preview = amountExpressionPreview(text, input.kind === 'valid' ? input.amount : null, currency);
  const previous =
    previousLimits?.find((l) => l.currency.code === currency?.code)?.amount ?? (currency === null ? previousLimits?.[0]?.amount : undefined) ?? null;
  const spentCurrency = info.spent.gt(0) ? currency : null;

  let autoText: string | null = null;
  if (hasAutoBudget(info)) {
    const lower = (s: string) => s.toLocaleLowerCase(language());
    const periodWord = info.autoPeriod ? lower(t(BUDGET_PERIOD_KEYS[info.autoPeriod])) : null;
    const typeLabel = t(AUTO_BUDGET_KEYS[info.autoBudget]);
    const typeText = typeLabel.charAt(0).toLocaleLowerCase(language()) + typeLabel.slice(1);
    const base =
      info.autoAmount && currency && periodWord
        ? t('budgets_limit_auto_note', typeText, money(info.autoAmount, currency), periodWord)
        : t('budgets_limit_auto_note_short', typeText);
    autoText = autoCarriesOver(info) ? `${base} ${t('budgets_limit_auto_carry')}` : base;
  }

  const othersText =
    info.others.length > 0 && currency
      ? info.others
          .slice(0, MAX_LISTED_OTHERS)
          .map((l) => `${formatPeriod(l.start, l.end)}: ${money(l.amount, l.currency)}`)
          .join('; ') + (info.others.length > MAX_LISTED_OTHERS ? '; …' : '')
      : null;

  return (
    <>
      <BottomSheet onDismiss={() => !saving && onDismiss()} blocking={saving} title={undefined}>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="row gap-16">
            <CircleIcon icon="Flag" size={48} background="var(--primary-container)" color="var(--on-primary-container)" />
            <div className="grow stack" style={{ minWidth: 0 }}>
              <h2 className="title-large" style={{ margin: 0 }}>{t('budgets_limit_title')}</h2>
              <span className="body-medium on-surface-variant clamp-2">{t('budgets_limit_subtitle', budget.name, periodText)}</span>
            </div>
          </div>

          <div className="grid-2" style={{ marginTop: 20 }}>
            <LimitFigure label={t('budgets_limit_current')} amount={exact?.amount ?? null} currency={exact?.currency ?? currency} emptyText={t('budgets_limit_none')} />
            <LimitFigure label={t('common_spent')} amount={info.spent} currency={currency} emptyText={t('budgets_value_missing')} />
          </div>

          {!validPeriod ? <InfoBanner className="mt-16" tone="warning" text={t('budgets_limit_one_day')} /> : null}
          {othersText ? (
            <InfoBanner className="mt-16" tone="warning" icon="Layers" text={t(exact === null ? 'budgets_limit_overlap_new' : 'budgets_limit_overlap', othersText)} />
          ) : null}
          {autoText ? <InfoBanner className="mt-16" icon="AutoMode" text={autoText} /> : null}

          <div style={{ marginTop: 20 }}>
            <TextField
              label={t('budgets_limit_amount_label')}
              value={text}
              onChange={(value) => {
                if (value.length <= MAX_AMOUNT_EXPRESSION_LENGTH && value === amountInputFilter(value)) {
                  setText(value);
                  setSaveError(null);
                }
              }}
              suffix={currency ? currencySymbol(currency) : undefined}
              inputMode="decimal"
              autoComplete="off"
              disabled={saving}
              error={fieldError}
              supportingText={preview ?? (exact ? t('budgets_limit_amount_hint_remove') : undefined)}
              labelBackground="var(--surface-container-low)"
              className="dash-limit-field"
            />
          </div>

          {previous !== null || spentCurrency || exact ? (
            <div className="lp-chips" style={{ marginTop: 4 }}>
              {previous !== null && currency ? (
                <Chip
                  assist
                  icon="History"
                  disabled={saving}
                  label={t(periodValid && isWholeMonth(periodValid) ? 'budgets_limit_like_last_month' : 'budgets_limit_like_last_period', money(previous, currency))}
                  onClick={() => setText(formatAmountPlain(previous, decimals))}
                />
              ) : null}
              {spentCurrency ? (
                <Chip
                  assist
                  icon="ReceiptLong"
                  disabled={saving}
                  label={t('budgets_limit_by_spent', money(info.spent, spentCurrency))}
                  onClick={() => setText(formatAmountPlain(info.spent, decimals))}
                />
              ) : null}
              {exact ? (
                <span className="dash-chip-danger">
                  <Chip assist icon="Close" disabled={saving} label={t('budgets_limit_remove')} onClick={() => setConfirmRemove(true)} />
                </span>
              ) : null}
            </div>
          ) : null}

          {saveError && !serverFieldError ? <InfoBanner className="mt-16" tone="error" text={limitErrorText(saveError)} /> : null}

          <div className="grid-2" style={{ marginTop: 24 }}>
            <Button variant="outlined" large onClick={onDismiss} disabled={saving}>
              {t('common_cancel')}
            </Button>
            <Button type="submit" large busy={saving} disabled={!validPeriod || !ready}>
              {saving ? t('common_saving') : t('common_save')}
            </Button>
          </div>
        </form>
      </BottomSheet>
      {confirmRemove && exact ? (
        <ConfirmDialog
          title={t('budgets_limit_remove_title')}
          text={t('budgets_limit_remove_text', money(exact.amount, exact.currency), budget.name, periodText)}
          confirmLabel={t('budgets_limit_remove')}
          dismissLabel={t('budgets_limit_keep')}
          destructive
          onConfirm={() => {
            setConfirmRemove(false);
            void save(null, exact.currency.code);
          }}
          onDismiss={() => setConfirmRemove(false)}
        />
      ) : null}
    </>
  );
}

/** Current limit or spending as a small labelled figure on a tonal tile. */
function LimitFigure({ label, amount, currency, emptyText }: { label: string; amount: Big | null; currency: Currency | null; emptyText: string }) {
  return (
    <div className="dash-limit-figure">
      <div className="label-medium on-surface-variant ellipsis">{label}</div>
      <div className="title-medium" style={{ marginTop: 2 }}>
        {amount !== null && currency ? <MoneyText amount={amount} currency={currency} /> : emptyText}
      </div>
    </div>
  );
}
