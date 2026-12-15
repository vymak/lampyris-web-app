/*
 * Bottom sheet that sets the amount of a budget for exactly start..end (Android: ui/budgets/BudgetLimitDialog.kt):
 * it creates the budget limit of that period, updates it, or (after a destructive confirmation) removes it, through
 * management.setBudgetLimit. Shows the period, the current limit and the spending, offers quick amounts ("Jako minulý
 * měsíc", "Podle utraceného"), has the calculator and explains how an auto-budget behaves.
 *
 * [budget] must be loaded for the same period. Like the Android sheet it never closes itself: it calls [onSaved]
 * after a successful write (every screen then reloads) or [onDismiss], and the caller removes it.
 */
import { useEffect, useState } from 'react';
import type { Budget, BudgetLimit, Currency } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { useData } from '@/app/data';
import { type Period, isWholeMonth, period as makePeriod, periodLabel } from '@/domain/period';
import { isAmountExpression } from '@/format/amountExpression';
import { formatPeriod } from '@/format/date';
import { formatAmountPlain } from '@/format/money';
import { t, tp } from '@/i18n/i18n';
import type { LocalDate } from '@/lib/dates';
import type { Big } from '@/lib/decimal';
import { Icon, type IconName } from '@/ui/Icon';
import { Button } from '@/ui/components/Buttons';
import { CircleIcon, InfoBanner } from '@/ui/components/Cards';
import { BottomSheet, ConfirmDialog } from '@/ui/components/Dialogs';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { errorMessage } from '@/ui/components/errors';
import { AmountField } from '@/screens/piggybanks/AmountField';
import {
  type AmountInput, autoBudgetTypeLabelKey, autoCarriesOver, budgetLimitInfo, budgetPeriodLabelKey, hasAutoBudget,
  parseAmountInput, previousPeriod,
} from './budgetLimit';
import './budgets.css';

/** Overlapping limits named in the warning. */
const MAX_LISTED_OTHERS = 3;

/** Message for an amount that cannot be sent (blank and zero are handled by the callers). */
export function amountErrorText(input: AmountInput): string | null {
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

/** The message for a locally invalid limit amount; null when fine (or when it would be premature). */
function localAmountError(input: AmountInput, hasLimit: boolean, show: boolean): string | null {
  if (!show) return null;
  if (input.kind === 'blank') return hasLimit ? null : t('budgets_limit_amount_required');
  if (input.kind === 'zero') return hasLimit ? null : t('budgets_error_amount_positive');
  return amountErrorText(input);
}

/** Text of a failed save: the server's validation message as is, other failures the shared texts. */
function limitErrorText(error: unknown): string {
  if (error instanceof FireflyError && error.kind === 'validation') {
    const message = Object.values(error.fieldErrors).flat().find((m) => m.trim())?.trim();
    if (message) return t('common_error_validation_with_message', message);
  }
  return errorMessage(error);
}

export function BudgetLimitDialog({ budget, start, end, onDismiss, onSaved }: { budget: Budget; start: LocalDate; end: LocalDate; onDismiss: () => void; onSaved: () => void }) {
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
    let alive = true;
    source.firefly.primaryCurrency().then(
      (c) => {
        if (!alive) return;
        setPrimary(c);
        setPrimaryLoaded(true);
      },
      // The limit's own currency or the server's primary currency is used instead.
      () => alive && setPrimaryLoaded(true),
    );
    const previous = previousPeriod(start, end);
    if (previous) {
      source.firefly.budgets(previous.start, previous.end).then(
        (list) => {
          if (!alive) return;
          const limits = list.find((b) => b.id === budget.id)?.limits.filter((l) => l.start === previous.start && l.end === previous.end && l.amount.gt(0)) ?? [];
          setPreviousLimits(limits);
        },
        () => undefined, // optional suggestion only
      );
    }
    return () => {
      alive = false;
    };
  }, [source, budget.id, start, end]);

  const info = budgetLimitInfo(budget, start, end, primary);
  const currency = info.currency;
  const decimals = currency?.decimals ?? 2;
  const exact = info.exact;
  const [text, setText] = useState(() => (exact ? formatAmountPlain(exact.amount, exact.currency.decimals) : ''));

  const validPeriod = start < end;
  // Without any limit the currency comes from the primary currency: wait for it (it is cached and quick).
  const ready = primaryLoaded || exact !== null || info.others.length > 0;
  const input = parseAmountInput(text, decimals);
  const periodValue: Period | null = end < start ? null : makePeriod(start, end);
  const label = periodValue ? capitalize(periodLabel(periodValue)) : formatPeriod(start, end);

  const save = async (amount: Big | null, currencyCode: string | null) => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await source.management.setBudgetLimit(budget.id, start, end, amount, currencyCode);
      onSaved();
    } catch (e) {
      setSaving(false);
      setSaveError(e);
    }
  };

  const submit = () => {
    setAttempted(true);
    if (saving || !validPeriod || !ready) return;
    if (input.kind === 'valid') {
      if (exact && exact.amount.eq(input.amount) && exact.currency.code === currency?.code) onDismiss(); // nothing changed
      else void save(input.amount, currency?.code ?? null);
    } else if ((input.kind === 'blank' || input.kind === 'zero') && exact) {
      setConfirmRemove(true);
    }
  };

  const serverFieldError =
    saveError instanceof FireflyError && saveError.kind === 'validation'
      ? (Object.entries(saveError.fieldErrors)
          .filter(([k]) => k === 'amount' || k === 'currency_code' || k === 'currency_id')
          .flatMap(([, v]) => v)
          .find((m) => m.trim()) ?? null)
      : null;
  // A calculation being typed ("5000+") is not an error until the user tries to save it.
  const showLocal = attempted || (text.trim() !== '' && !isAmountExpression(text));
  const fieldError = serverFieldError ?? localAmountError(input, exact !== null, showLocal);
  const previous = previousLimits
    ? (previousLimits.find((l) => l.currency.code === currency?.code) ?? (currency === null ? previousLimits[0] : undefined))?.amount ?? null
    : null;
  const spentCurrency = currency && info.spent.gt(0) ? currency : null;

  const othersText =
    info.others
      .slice(0, MAX_LISTED_OTHERS)
      .map((l) => `${formatPeriod(l.start, l.end)}: ${money(l.amount, l.currency)}`)
      .join('; ') + (info.others.length > MAX_LISTED_OTHERS ? '; …' : '');

  let autoText: string | null = null;
  if (hasAutoBudget(info)) {
    const typeText = lowerFirst(t(autoBudgetTypeLabelKey(info.autoBudget)));
    const periodText = info.autoPeriod ? t(budgetPeriodLabelKey(info.autoPeriod)).toLowerCase() : null;
    const base =
      info.autoAmount && currency && periodText
        ? t('budgets_limit_auto_note', typeText, money(info.autoAmount, currency), periodText)
        : t('budgets_limit_auto_note_short', typeText);
    autoText = autoCarriesOver(info) ? `${base} ${t('budgets_limit_auto_carry')}` : base;
  }

  const setAmount = (value: string) => {
    setText(value);
    if (saveError) setSaveError(null);
  };

  return (
    <>
      <BottomSheet onDismiss={onDismiss} blocking={saving || confirmRemove}>
        <div className="stack">
          <div className="row gap-16">
            <CircleIcon icon="Flag" size={48} background="var(--primary-container)" color="var(--on-primary-container)" />
            <div className="grow stack" style={{ minWidth: 0 }}>
              <h2 className="title-large" style={{ margin: 0 }}>{t('budgets_limit_title')}</h2>
              <span className="body-medium on-surface-variant clamp-2">{t('budgets_limit_subtitle', budget.name, label)}</span>
            </div>
          </div>

          <div className="row gap-12" style={{ marginTop: 20, alignItems: 'stretch' }}>
            <LimitFigure label={t('budgets_limit_current')} amount={exact?.amount ?? null} currency={exact?.currency ?? currency} emptyText={t('budgets_limit_none')} />
            <LimitFigure label={t('common_spent')} amount={info.spent} currency={currency} emptyText={t('budgets_value_missing')} />
          </div>

          {!validPeriod ? <InfoBanner className="mt-16" tone="warning" text={t('budgets_limit_one_day')} /> : null}
          {info.others.length > 0 && currency ? (
            <InfoBanner className="mt-16" tone="warning" icon="Layers" text={t(exact ? 'budgets_limit_overlap' : 'budgets_limit_overlap_new', othersText)} />
          ) : null}
          {autoText ? <InfoBanner className="mt-16" icon="AutoMode" text={autoText} /> : null}

          <div style={{ marginTop: 20 }}>
            <AmountField
              label={t('budgets_limit_amount_label')}
              value={text}
              onChange={setAmount}
              currency={currency}
              error={fieldError}
              supportingText={exact ? t('budgets_limit_amount_hint_remove') : null}
              disabled={saving}
              labelBackground="var(--surface-container-low)"
              autoFocus
              onSubmit={submit}
            />
          </div>

          {previous || spentCurrency || exact ? (
            <div className="lp-chips" style={{ marginTop: 8 }}>
              {previous && currency ? (
                <QuickChip
                  icon="History"
                  label={t(periodValue && isWholeMonth(periodValue) ? 'budgets_limit_like_last_month' : 'budgets_limit_like_last_period', money(previous, currency))}
                  disabled={saving}
                  onClick={() => setAmount(formatAmountPlain(previous, decimals))}
                />
              ) : null}
              {spentCurrency ? (
                <QuickChip
                  icon="ReceiptLong"
                  label={t('budgets_limit_by_spent', money(info.spent, spentCurrency))}
                  disabled={saving}
                  onClick={() => setAmount(formatAmountPlain(info.spent, decimals))}
                />
              ) : null}
              {exact ? <QuickChip icon="Close" label={t('budgets_limit_remove')} danger disabled={saving} onClick={() => setConfirmRemove(true)} /> : null}
            </div>
          ) : null}

          {saveError && !serverFieldError ? <InfoBanner className="mt-16" tone="error" text={limitErrorText(saveError)} /> : null}

          <div className="row gap-12" style={{ marginTop: 24 }}>
            <Button variant="outlined" className="grow" large onClick={onDismiss} disabled={saving}>
              {t('common_cancel')}
            </Button>
            <Button variant="filled" className="grow" large onClick={submit} disabled={!validPeriod || !ready} busy={saving}>
              {t(saving ? 'common_saving' : 'common_save')}
            </Button>
          </div>
        </div>
      </BottomSheet>

      {confirmRemove && exact ? (
        <ConfirmDialog
          title={t('budgets_limit_remove_title')}
          text={t('budgets_limit_remove_text', money(exact.amount, exact.currency), budget.name, label)}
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

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

function QuickChip({ icon, label, onClick, disabled, danger }: { icon: IconName; label: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button type="button" className={`lp-chip has-icon assist${danger ? ' lpb-chip-danger' : ''}`} onClick={onClick} disabled={disabled}>
      <Icon icon={icon} size={18} />
      {label}
    </button>
  );
}

/** Current limit or spending as a small labelled figure on a tonal tile. */
function LimitFigure({ label, amount, currency, emptyText }: { label: string; amount: Big | null; currency: Currency | null; emptyText: string }) {
  return (
    <div className="lpb-figure">
      <div className="label-medium on-surface-variant ellipsis">{label}</div>
      <div className="title-medium" style={{ marginTop: 2 }}>
        {amount && currency ? <MoneyText amount={amount} currency={currency} /> : emptyText}
      </div>
    </div>
  );
}
