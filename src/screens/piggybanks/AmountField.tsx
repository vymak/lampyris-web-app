/*
 * An amount field with the calculator (Android: ui/components/AmountCalculator.kt): accepts "120+85,50", shows
 * "= 205,50 Kč" under a calculation and, while focused, the operator keys + − × ÷ =. Used by the piggy bank sheet and
 * editor and the subscription editor.
 */
import { useRef, useState } from 'react';
import type { Currency } from '@/domain/models';
import { MAX_AMOUNT_EXPRESSION_LENGTH, amountExpressionPreview, amountInputFilter, evaluateAmount, isAmountExpression } from '@/format/amountExpression';
import { currencySymbol, formatAmountPlain } from '@/format/money';
import { t } from '@/i18n/i18n';
import type { IconName } from '@/ui/Icon';
import { TextField } from '@/ui/components/Fields';

/** Decimals the calculator rounds to for [currency]. */
export function calculatorDecimals(currency: Currency | null | undefined): number {
  return currency ? Math.min(12, Math.max(0, currency.decimals)) : 2;
}

/** [text] with [insert] put in place of the selection start..end; returns the text and the new caret. */
export function insertAtSelection(text: string, start: number, end: number, insert: string): { text: string; caret: number } {
  const s = Math.max(0, Math.min(Math.min(start, end), text.length));
  const e = Math.max(0, Math.min(Math.max(start, end), text.length));
  return { text: text.slice(0, s) + insert + text.slice(e), caret: s + insert.length };
}

/** The "=" key: a calculation replaced by its result, or null when it cannot be evaluated or would not fit. */
export function evaluatedText(text: string, decimals: number): string | null {
  const result = evaluateAmount(text, decimals);
  if (result === null) return null;
  const plain = formatAmountPlain(result, decimals);
  return plain.length > MAX_AMOUNT_EXPRESSION_LENGTH ? null : plain;
}

const KEYS: { symbol: string; label: string }[] = [
  { symbol: '+', label: 'common_calc_plus' },
  { symbol: '−', label: 'common_calc_minus' },
  { symbol: '×', label: 'common_calc_times' },
  { symbol: '÷', label: 'common_calc_divide' },
];

export interface AmountFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  currency: Currency | null;
  error?: string | null;
  supportingText?: string | null;
  disabled?: boolean;
  leadingIcon?: IconName;
  labelBackground?: string;
  autoFocus?: boolean;
  /** Called on Enter. */
  onSubmit?: () => void;
}

export function AmountField({ label, value, onChange, currency, error, supportingText, disabled, leadingIcon, labelBackground, autoFocus, onSubmit }: AmountFieldProps) {
  const [focused, setFocused] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const decimals = calculatorDecimals(currency);
  const preview = amountExpressionPreview(value, evaluateAmount(value, decimals), currency);
  const canEvaluate = isAmountExpression(value) && evaluateAmount(value, decimals) !== null;

  const input = () => wrapper.current?.querySelector('input') ?? null;
  const setCaret = (caret: number) => {
    requestAnimationFrame(() => {
      const el = input();
      if (el) {
        el.focus();
        el.setSelectionRange(caret, caret);
      }
    });
  };
  const insert = (symbol: string) => {
    const el = input();
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const next = insertAtSelection(value, start, end, symbol);
    onChange(amountInputFilter(next.text));
    setCaret(next.caret);
  };
  const evaluate = () => {
    const next = evaluatedText(value, decimals);
    if (next === null) return;
    onChange(next);
    setCaret(next.length);
  };

  return (
    <div
      ref={wrapper}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!wrapper.current?.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <TextField
        label={label}
        value={value}
        onChange={(v) => onChange(amountInputFilter(v))}
        inputMode="decimal"
        autoComplete="off"
        suffix={currency ? currencySymbol(currency) : undefined}
        error={error}
        supportingText={preview ?? supportingText ?? undefined}
        disabled={disabled}
        leadingIcon={leadingIcon}
        labelBackground={labelBackground}
        autoFocus={autoFocus}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (canEvaluate) evaluate();
            else onSubmit?.();
          }
        }}
      />
      {focused && !disabled ? (
        <div className="row gap-8 mt-8" style={{ justifyContent: 'center' }}>
          {KEYS.map((k) => (
            <button key={k.symbol} type="button" aria-label={t(k.label)} title={t(k.label)} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(k.symbol)} style={keyStyle(true)}>
              {k.symbol}
            </button>
          ))}
          <button type="button" aria-label={t('common_calc_equals')} title={t('common_calc_equals')} disabled={!canEvaluate} onMouseDown={(e) => e.preventDefault()} onClick={evaluate} style={keyStyle(canEvaluate)}>
            =
          </button>
        </div>
      ) : null}
    </div>
  );
}

function keyStyle(enabled: boolean): React.CSSProperties {
  return {
    height: 40,
    minWidth: 52,
    borderRadius: 20,
    border: 0,
    background: 'color-mix(in srgb, var(--on-surface) 10%, transparent)',
    color: 'var(--on-surface)',
    opacity: enabled ? 1 : 0.38,
    fontSize: 22,
    cursor: enabled ? 'pointer' : 'default',
  };
}
