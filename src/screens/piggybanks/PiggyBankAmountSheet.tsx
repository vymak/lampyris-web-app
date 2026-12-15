/*
 * Bottom sheet to add money to or withdraw it from a piggy bank (Android: ui/piggybanks/PiggyBankAmountSheet.kt).
 * Shows an account picker when the piggy bank has more than one linked account, validates the amount locally and
 * shows the server's validation message on failure. While the request runs the sheet cannot be closed.
 */
import { useState } from 'react';
import type { PiggyBank } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import type { Big } from '@/lib/decimal';
import { isAmountExpression } from '@/format/amountExpression';
import { formatAmountPlain } from '@/format/money';
import { t, tp } from '@/i18n/i18n';
import { Button } from '@/ui/components/Buttons';
import { CircleIcon, InfoBanner } from '@/ui/components/Cards';
import { BottomSheet } from '@/ui/components/Dialogs';
import { Chip } from '@/ui/components/Fields';
import { useMoneyString } from '@/ui/components/Money';
import { errorMessage } from '@/ui/components/errors';
import { AmountField } from './AmountField';
import { type AmountValidation, type PiggyAmountMode, defaultAccountId, leftToSave, quickFillAmount, validateAmount } from './piggyBanks';

/**
 * Text for a failed change: a validation error's own message (from the server or the repository's checks), else
 * the shared error texts.
 */
export function changeErrorText(error: unknown): string {
  if (error instanceof FireflyError && error.kind === 'validation') {
    const field = Object.values(error.fieldErrors).flat().find((m) => m.trim());
    if (field) return field.trim();
    if (error.message.trim()) return error.message.trim();
  }
  return errorMessage(error);
}

export function PiggyBankAmountSheet({
  piggyBank,
  mode,
  saving,
  error,
  onDismiss,
  onSubmit,
  onInputChange,
}: {
  piggyBank: PiggyBank;
  mode: PiggyAmountMode;
  saving: boolean;
  error: unknown;
  onDismiss: () => void;
  onSubmit: (accountId: string, amount: Big) => void;
  onInputChange: () => void;
}) {
  const money = useMoneyString();
  const currency = piggyBank.currency;
  const accounts = piggyBank.accounts;
  const [selectedId, setSelectedId] = useState(() => defaultAccountId(piggyBank, mode));
  const [text, setText] = useState('');
  const [attempted, setAttempted] = useState(false);
  const account = accounts.find((a) => a.accountId === selectedId) ?? accounts[0] ?? null;
  const validation = validateAmount(text, mode, piggyBank, account);
  // A calculation being typed ("100+") is not an error until the user tries to save it.
  const showError = attempted || (text.trim() !== '' && !isAmountExpression(text));
  const errorText = showError ? validationMessage(validation, (v) => money(v, currency)) : null;
  const adding = mode === 'add';

  const hint = adding
    ? (() => {
        const left = leftToSave(piggyBank);
        return left ? t('piggy_left_to_save', money(left, currency)) : null;
      })()
    : account
      ? t('piggy_sheet_hint_saved', money(account.currentAmount, currency))
      : null;

  const submit = () => {
    setAttempted(true);
    if (!saving && validation.kind === 'valid' && account) onSubmit(account.accountId, validation.amount);
  };

  const quickFill = quickFillAmount(mode, piggyBank, account);

  return (
    <BottomSheet onDismiss={onDismiss} blocking={saving}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="row" style={{ gap: 16 }}>
          <CircleIcon
            icon={adding ? 'Add' : 'Remove'}
            size={48}
            background={adding ? 'var(--primary-container)' : 'var(--secondary-container)'}
            color={adding ? 'var(--on-primary-container)' : 'var(--on-secondary-container)'}
          />
          <div className="grow" style={{ minWidth: 0 }}>
            <h2 className="title-large" style={{ margin: 0 }}>{t(adding ? 'piggy_sheet_add_title' : 'piggy_sheet_withdraw_title')}</h2>
            <div className="body-medium on-surface-variant ellipsis">{piggyBank.name}</div>
          </div>
        </div>

        {accounts.length > 1 ? (
          <div style={{ marginTop: 20 }}>
            <div className="label-large on-surface-variant" style={{ marginBottom: 4 }}>{t('common_account')}</div>
            <div role="radiogroup" aria-label={t('common_account')} className="stack" style={{ gap: 2 }}>
              {accounts.map((option) => {
                const selected = option.accountId === account?.accountId;
                return (
                  <label
                    key={option.accountId}
                    className="row"
                    style={{
                      gap: 12,
                      minHeight: 56,
                      padding: '6px 8px',
                      borderRadius: 'var(--shape-md)',
                      cursor: saving ? 'default' : 'pointer',
                      background: selected ? 'var(--secondary-container)' : 'transparent',
                      color: selected ? 'var(--on-secondary-container)' : 'var(--on-surface)',
                    }}
                  >
                    <input
                      type="radio"
                      className="lp-radio"
                      name="piggy-account"
                      checked={selected}
                      disabled={saving}
                      onChange={() => {
                        setSelectedId(option.accountId);
                        onInputChange();
                      }}
                    />
                    <span className="grow stack" style={{ minWidth: 0 }}>
                      <span className="body-large ellipsis">{option.accountName}</span>
                      <span className="body-small" style={{ color: selected ? 'inherit' : 'var(--on-surface-variant)' }}>
                        {t('piggy_sheet_saved_on_account', money(option.currentAmount, currency))}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        ) : null}

        <div style={{ marginTop: 20 }}>
          <AmountField
            label={t('common_amount')}
            value={text}
            onChange={(v) => {
              setText(v);
              onInputChange();
            }}
            currency={currency}
            error={errorText}
            supportingText={hint}
            disabled={saving}
            autoFocus
            labelBackground="var(--surface-container-low)"
            onSubmit={submit}
          />
        </div>

        {quickFill ? (
          <div style={{ marginTop: 8 }}>
            <Chip
              assist
              icon={adding ? 'Flag' : 'SelectAll'}
              disabled={saving}
              label={t(adding ? 'piggy_sheet_fill_left' : 'piggy_sheet_fill_all', money(quickFill, currency))}
              onClick={() => {
                setText(formatAmountPlain(quickFill, currency.decimals));
                onInputChange();
              }}
            />
          </div>
        ) : null}

        {adding ? <p className="body-small on-surface-variant" style={{ margin: '8px 0 0' }}>{t('piggy_sheet_add_note')}</p> : null}

        {error ? <InfoBanner className="mt-16" tone="error" text={changeErrorText(error)} /> : null}

        <Button type="submit" block large busy={saving} icon={adding ? 'Add' : 'Remove'} className="mt-24">
          {saving ? t('common_saving') : t(adding ? 'common_add' : 'piggy_withdraw')}
        </Button>
      </form>
    </BottomSheet>
  );
}

function validationMessage(validation: AmountValidation, money: (v: Big) => string): string | null {
  switch (validation.kind) {
    case 'empty':
    case 'invalid':
      return t('piggy_error_invalid');
    case 'notPositive':
      return t('piggy_error_positive');
    case 'tooManyDecimals':
      return validation.maxDecimals === 0 ? t('piggy_error_whole') : tp('piggy_error_decimals', validation.maxDecimals);
    case 'overTarget':
      return t('piggy_error_over_target', money(validation.max));
    case 'overSaved':
      return t('piggy_error_over_saved', money(validation.max));
    case 'valid':
      return null;
  }
}
