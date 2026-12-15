/*
 * Building blocks of the editor form (Android: ui/editor/EditorFields.kt, AccountPicker.kt and
 * ui/components/AmountCalculator.kt): section cards, the hero amount with the calculator keys, split and foreign
 * amounts, clickable picker fields, the own-account picker sheet, counterparty, tags, budget, date and time.
 */
import { useRef, useState, type FocusEvent, type ReactNode, type RefObject } from 'react';
import type { AccountSuggestion, Currency, Suggestion, TransactionType } from '@/domain/models';
import {
  MAX_AMOUNT_EXPRESSION_LENGTH, amountExpressionPreview, amountInputFilter, evaluateAmount, isAmountExpression,
} from '@/format/amountExpression';
import { NBSP, currencySymbol, formatAmountPlain, formatMaskedMoney } from '@/format/money';
import { formatDate } from '@/format/date';
import { t } from '@/i18n/i18n';
import { addDays, daysBetween, isValidLocalDate, today as todayDate, type LocalDate } from '@/lib/dates';
import { Icon, type IconName } from '@/ui/Icon';
import { Button } from '@/ui/components/Buttons';
import { CircleIcon, InfoBanner } from '@/ui/components/Cards';
import { BottomSheet, Dialog } from '@/ui/components/Dialogs';
import { AutocompleteField, Chip, SearchField, SelectField, TextField, type AutocompleteItem } from '@/ui/components/Fields';
import { containerForType, useHideAmounts, useMoneyString } from '@/ui/components/Money';
import { errorMessage } from '@/ui/components/errors';
import { accountIcon, accountTypeLabel, liabilityTypeLabel, transactionTypeIcon, transactionTypeLabel } from '@/ui/components/labels';
import { accountKindOf, suggestionBalanceLabel, timeText, type AccountField } from './editorLogic';
import type { AccountPickerState, PickerTarget } from './useTransactionEditor';

/** Background of the editor's section cards; fields inside put their floating label on it. */
export const SECTION_BG = 'var(--surface-container-low)';

/** Whether a mouse button or finger is down right now (the focus then moves on mousedown, before the click). */
let pointerHeld = false;
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => (pointerHeld = true), true);
  window.addEventListener('pointerup', () => (pointerHeld = false), true);
  window.addEventListener('pointercancel', () => (pointerHeld = false), true);
}

/** Calls [onLeave] when the focus leaves the wrapped element (not when it moves inside it). */
export function useFocusWithin(onLeave?: () => void) {
  const [focused, setFocused] = useState(false);
  return {
    focused,
    handlers: {
      onFocus: () => setFocused(true),
      onBlur: (e: FocusEvent<HTMLElement>) => {
        const host = e.currentTarget;
        if (host.contains(e.relatedTarget as Node | null)) return;
        const leave = () => {
          if (host.contains(document.activeElement)) return;
          setFocused(false);
          onLeave?.();
        };
        // A press elsewhere took the focus: collapse (the operator keys, error texts) only once that press is over.
        // Otherwise the layout shifts between mousedown and click and the click lands on whatever moved under it.
        if (pointerHeld) window.addEventListener('pointerup', () => window.setTimeout(leave, 0), { once: true, capture: true });
        else leave();
      },
    },
  };
}

/** A rounded card grouping related fields. */
export function EditorSection({ title, trailing, children }: { title?: string; trailing?: ReactNode; children: ReactNode }) {
  return (
    <section className="ed-section">
      {title || trailing ? (
        <div className="ed-section-head">
          <h2>{title}</h2>
          {trailing}
        </div>
      ) : null}
      {children}
    </section>
  );
}

// ---- Amounts ----

/** Decimals the calculator rounds to for [currency]. */
export function calculatorDecimals(currency: Currency | null | undefined): number {
  return currency ? Math.min(12, Math.max(0, currency.decimals)) : 2;
}

const OPERATOR_KEYS: { symbol: string; label: string }[] = [
  { symbol: '+', label: 'common_calc_plus' },
  { symbol: '−', label: 'common_calc_minus' },
  { symbol: '×', label: 'common_calc_times' },
  { symbol: '÷', label: 'common_calc_divide' },
];

/**
 * The operator keys + − × ÷ = shown under a focused amount field: an operator goes in at the caret, "=" replaces a
 * calculation with its result. They do not take the focus from the field.
 */
export function OperatorKeys({ value, onChange, currency, inputRef, className }: { value: string; onChange: (v: string) => void; currency: Currency | null; inputRef: RefObject<HTMLInputElement | null>; className?: string }) {
  const decimals = calculatorDecimals(currency);
  const canEvaluate = isAmountExpression(value) && evaluateAmount(value, decimals) !== null;
  const setCaret = (caret: number) =>
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(caret, caret);
      }
    });
  const insert = (symbol: string) => {
    const el = inputRef.current;
    const start = Math.min(el?.selectionStart ?? value.length, el?.selectionEnd ?? value.length);
    const end = Math.max(el?.selectionStart ?? value.length, el?.selectionEnd ?? value.length);
    const text = amountInputFilter(value.slice(0, start) + symbol + value.slice(end));
    onChange(text);
    setCaret(Math.min(text.length, start + symbol.length));
  };
  const evaluate = () => {
    const result = evaluateAmount(value, decimals);
    if (result === null) return;
    const plain = formatAmountPlain(result, decimals);
    // A result too long for the field would be cut by its input filter into another number.
    if (plain.length > MAX_AMOUNT_EXPRESSION_LENGTH) return;
    onChange(plain);
    setCaret(plain.length);
  };
  return (
    <div className={`ed-keys ${className ?? ''}`}>
      {OPERATOR_KEYS.map((k) => (
        <button key={k.symbol} type="button" className="ed-key" aria-label={t(k.label)} title={t(k.label)} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(k.symbol)}>
          {k.symbol}
        </button>
      ))}
      <button type="button" className="ed-key" aria-label={t('common_calc_equals')} title={t('common_calc_equals')} disabled={!canEvaluate} onMouseDown={(e) => e.preventDefault()} onClick={evaluate}>
        =
      </button>
    </div>
  );
}

/**
 * The big centred amount of a single-split transaction, on a container tinted by the transaction type, with the
 * currency symbol after the number, "= 205,50 Kč" under a calculation and the operator keys while focused.
 */
export function HeroAmountField({ value, onChange, currency, type, error, splitKey, onLeave, disabled }: { value: string; onChange: (v: string) => void; currency: Currency | null; type: TransactionType; error: string | null; splitKey: number; onLeave: () => void; disabled?: boolean }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const { focused, handlers } = useFocusWithin(onLeave);
  const colors = containerForType(type);
  const symbol = currency ? currencySymbol(currency) : '';
  const preview = amountExpressionPreview(value, evaluateAmount(value, calculatorDecimals(currency)), currency);
  return (
    <div className="ed-hero" style={{ background: colors.background, color: colors.color }} {...handlers}>
      {/* No type label here: the type selector right above names it and the colour repeats it. */}
      <div className="ed-hero-row ed-hero-text" onClick={() => inputRef.current?.focus()}>
        <span className="ed-hero-wrap">
          <span className="ed-hero-mirror" aria-hidden>
            {value || '0'}
          </span>
          <input
            ref={inputRef}
            value={value}
            placeholder="0"
            inputMode="decimal"
            autoComplete="off"
            aria-label={t('common_amount')}
            aria-invalid={error ? true : undefined}
            data-amount-key={splitKey}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
          />
        </span>
        {symbol ? <span className={`ed-hero-suffix${value ? '' : ' empty'}`}>{symbol}</span> : null}
      </div>
      {preview && !error ? <div className="ed-hero-preview">{preview}</div> : null}
      {focused && !disabled ? <OperatorKeys value={value} onChange={onChange} currency={currency} inputRef={inputRef} className="mt-16" /> : null}
      {error ? (
        <div className="ed-hero-error" role="alert">
          <Icon icon="ErrorOutline" size={16} />
          {error}
        </div>
      ) : null}
    </div>
  );
}

/** An outlined amount field with the calculator (amounts of splits, the foreign amount). */
export function CalculatorAmountField({ label, value, onChange, currency, suffixCurrency, error, splitKey, onLeave, disabled }: { label: string; value: string; onChange: (v: string) => void; currency: Currency | null; suffixCurrency?: Currency | null; error: string | null; splitKey?: number; onLeave?: () => void; disabled?: boolean }) {
  const wrapper = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const { focused, handlers } = useFocusWithin(onLeave);
  const preview = amountExpressionPreview(value, evaluateAmount(value, calculatorDecimals(currency)), currency);
  const suffix = suffixCurrency === undefined ? currency : suffixCurrency;
  return (
    <div
      ref={(el) => {
        wrapper.current = el;
        inputRef.current = el?.querySelector('input') ?? null;
      }}
      {...handlers}
    >
      <TextField
        label={label}
        value={value}
        onChange={onChange}
        placeholder={focused ? '0' : undefined}
        inputMode="decimal"
        autoComplete="off"
        suffix={suffix ? currencySymbol(suffix) : undefined}
        error={error}
        supportingText={preview ?? undefined}
        labelBackground={SECTION_BG}
        disabled={disabled}
        data-amount-key={splitKey}
        style={{ fontSize: 22, fontWeight: 600, fontFeatureSettings: 'var(--tnum)' }}
      />
      {focused && !disabled ? <OperatorKeys value={value} onChange={onChange} currency={currency} inputRef={inputRef} className="ed-key-host mt-8" /> : null}
    </div>
  );
}

/** Running total of a split transaction, on the same type-tinted container as the single amount. */
export function TotalHero({ total, type, count }: { total: ReactNode; type: TransactionType; count: string }) {
  const colors = containerForType(type);
  return (
    <div className="ed-hero" style={{ background: colors.background, color: colors.color }}>
      <div className="ed-hero-label">
        <Icon icon={transactionTypeIcon(type)} size={18} />
        {t('editor_total_of_type', transactionTypeLabel(type))}
      </div>
      {total}
      <div className="ed-hero-count">{count}</div>
    </div>
  );
}

/**
 * "Cizí měna": an expandable foreign amount + currency code. For a transfer between accounts in different currencies
 * it is always open and the currency is fixed to the destination account's.
 */
export function ForeignAmountSection(props: {
  amount: string;
  currencyCode: string;
  onAmountChange: (v: string) => void;
  onCurrencyChange: (v: string) => void;
  onAmountLeave: () => void;
  required: boolean;
  lockedCurrency: Currency | null;
  amountError: string | null;
  currencyError: string | null;
  disabled?: boolean;
}) {
  const { amount, currencyCode, required, lockedCurrency, amountError, currencyError } = props;
  const [userExpanded, setUserExpanded] = useState(amount.trim() !== '');
  const expanded = required || userExpanded || amountError !== null || currencyError !== null;
  const title = t('editor_foreign_currency');
  const summary = !expanded && amount.trim() ? `${amount} ${currencyCode}`.trim() : null;
  return (
    <div className="stack gap-8">
      {!required ? (
        <button type="button" className="ed-expander" aria-expanded={expanded} onClick={() => setUserExpanded(!expanded)}>
          <Icon icon="CurrencyExchange" />
          <span className="grow">{summary ? `${title} · ${summary}` : title}</span>
          <Icon icon={expanded ? 'ExpandLess' : 'ExpandMore'} label={t(expanded ? 'common_collapse' : 'common_expand')} />
        </button>
      ) : null}
      {expanded ? (
        <div className="stack gap-8">
          {required && lockedCurrency ? <InfoBanner text={t('editor_foreign_transfer_hint', lockedCurrency.code)} icon="CurrencyExchange" /> : null}
          <div className="ed-foreign-row">
            <CalculatorAmountField
              label={t('common_foreign_amount')}
              value={amount}
              onChange={props.onAmountChange}
              currency={lockedCurrency}
              error={amountError}
              onLeave={props.onAmountLeave}
              disabled={props.disabled}
            />
            {lockedCurrency === null ? (
              <div className="ed-foreign-code">
                <TextField
                  label={t('common_currency')}
                  value={currencyCode}
                  onChange={props.onCurrencyChange}
                  placeholder="EUR"
                  autoComplete="off"
                  autoCapitalize="characters"
                  error={currencyError}
                  labelBackground={SECTION_BG}
                  disabled={props.disabled}
                />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ---- Clickable fields and accounts ----

/** A read-only field that opens a picker or dialog when clicked (accounts, date, time); one button for screen readers. */
export function ClickableField({ label, value, onClick, leadingIcon, trailingIcon = 'ArrowDropDown', supportingText, error, disabled }: { label: string; value: string; onClick: () => void; leadingIcon?: IconName; trailingIcon?: IconName | null; supportingText?: string | null; error?: string | null; disabled?: boolean }) {
  const bottom = error ?? supportingText ?? null;
  const classes = ['lp-field', leadingIcon ? 'has-leading' : '', value ? 'filled' : '', error ? 'error' : '', disabled ? 'disabled' : ''].filter(Boolean).join(' ');
  return (
    <div className={classes} style={{ '--field-bg': SECTION_BG } as React.CSSProperties}>
      <button type="button" className="lp-field-box ed-click" onClick={onClick} disabled={disabled} aria-label={[label, value, bottom].filter(Boolean).join(', ')}>
        {leadingIcon ? (
          <span className="lp-field-leading">
            <Icon icon={leadingIcon} />
          </span>
        ) : null}
        <span className="ed-click-value">{value || NBSP}</span>
        <span className="lp-field-label">{label}</span>
        {trailingIcon && !disabled ? (
          <span className="lp-field-trailing" style={{ paddingRight: 12 }}>
            <Icon icon={trailingIcon} />
          </span>
        ) : null}
      </button>
      {bottom ? (
        <div className="lp-field-support" aria-hidden>
          {bottom}
        </div>
      ) : null}
    </div>
  );
}

/** Field showing the chosen own account (icon, name, balance); clicking it opens the picker sheet. */
export function AccountPickerField({ label, account, onClick, error, enabled = true }: { label: string; account: AccountField; onClick: () => void; error: string | null; enabled?: boolean }) {
  const hidden = useHideAmounts();
  const money = useMoneyString();
  const kind = accountKindOf(account.type);
  const blank = account.id === null && !account.text.trim();
  const icon: IconName = blank ? 'AccountBalanceWallet' : accountIcon(kind.type, null, kind.liabilityType);
  let balance: string | null = null;
  if (account.balance !== null && account.currency !== null) balance = money(account.balance, account.currency);
  else if (account.balanceLabel !== null) balance = hidden ? formatMaskedMoney(account.currency) : account.balanceLabel;
  return (
    <ClickableField
      label={label}
      value={account.text}
      onClick={onClick}
      leadingIcon={icon}
      supportingText={balance ? t('editor_account_balance', balance) : null}
      error={error}
      disabled={!enabled}
    />
  );
}

/** Bottom sheet with a search field and the matching own accounts (asset accounts and liabilities). */
export function AccountPickerSheet({ picker, title, selectedId, onQueryChange, onPick, onRetry, onDismiss }: { picker: AccountPickerState; title: string; selectedId: string | null; onQueryChange: (q: string) => void; onPick: (target: PickerTarget, account: AccountSuggestion) => void; onRetry: () => void; onDismiss: () => void }) {
  const hidden = useHideAmounts();
  const results = picker.results;
  return (
    <BottomSheet title={title} onDismiss={onDismiss}>
      <SearchField value={picker.query} onChange={onQueryChange} placeholder={t('editor_search_account')} autoFocus />
      <div className="ed-picker-progress">{picker.searching ? <div className="lp-linear-progress" /> : null}</div>
      {results.status === 'loading' ? (
        <div className="lp-state" style={{ minHeight: 240 }}>
          <div className="lp-spinner" />
        </div>
      ) : results.status === 'error' ? (
        <div className="stack gap-16" style={{ alignItems: 'center', padding: 24, textAlign: 'center' }}>
          <div className="body-medium">{errorMessage(results.error)}</div>
          <Button variant="tonal" onClick={onRetry}>
            {t('common_retry')}
          </Button>
        </div>
      ) : results.data.length === 0 ? (
        <div className="ed-picker-empty">
          <Icon icon="SearchOff" />
          <div className="body-large">{t('editor_no_accounts')}</div>
        </div>
      ) : (
        <div className="ed-picker-list" role="listbox" aria-label={title}>
          {results.data.map((account) => {
            const kind = accountKindOf(account.type);
            const liability = kind.type === 'LIABILITY';
            const typeLabel = liability ? (liabilityTypeLabel(kind.liabilityType) ?? accountTypeLabel(kind.type)) : accountTypeLabel(kind.type);
            const label = suggestionBalanceLabel(account);
            const balance = label ? (hidden ? formatMaskedMoney(account.currency) : label) : null;
            const selected = account.id === selectedId;
            return (
              <button key={account.id} type="button" role="option" aria-selected={selected} className="ed-picker-row" onClick={() => onPick(picker.target, account)}>
                <CircleIcon
                  icon={accountIcon(kind.type, null, kind.liabilityType)}
                  background={liability ? 'var(--tertiary-container)' : 'var(--secondary-container)'}
                  color={liability ? 'var(--on-tertiary-container)' : 'var(--on-secondary-container)'}
                />
                <span className="lp-list-item-text">
                  <span className="lp-list-item-headline">{account.name}</span>
                  <span className="lp-list-item-supporting">{[typeLabel, balance].filter(Boolean).join(' · ')}</span>
                </span>
                {selected ? <Icon icon="CheckCircle" style={{ color: 'var(--primary)' }} label={t('editor_selected')} /> : null}
              </button>
            );
          })}
        </div>
      )}
    </BottomSheet>
  );
}

// ---- Text fields with suggestions ----

export interface SuggestFieldProps {
  label: string;
  value: string;
  onChange: (v: string) => void;
  suggest: (query: string) => Promise<AutocompleteItem[]>;
  onPick: (item: AutocompleteItem) => void;
  onLeave?: () => void;
  leadingIcon: IconName;
  placeholder?: string;
  error?: string | null;
  supportingText?: string | null;
  disabled?: boolean;
  autoCapitalize?: string;
  /** Enter without a picked suggestion. */
  onEnter?: () => void;
}

/**
 * An outlined field with an autocomplete popup; free text stays allowed. The placeholder shows only while focused, so
 * the empty field shows its label like the Android one.
 */
export function SuggestField({ label, value, onChange, suggest, onPick, onLeave, leadingIcon, placeholder, error, supportingText, disabled, autoCapitalize, onEnter }: SuggestFieldProps) {
  const { focused, handlers } = useFocusWithin(onLeave);
  return (
    <div
      {...handlers}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.defaultPrevented && onEnter) {
          e.preventDefault();
          onEnter();
        }
      }}
    >
      <AutocompleteField
        label={label}
        value={value}
        onChange={onChange}
        suggest={suggest}
        onSelect={onPick}
        leadingIcon={leadingIcon}
        placeholder={focused ? placeholder : undefined}
        error={error}
        supportingText={supportingText ?? undefined}
        labelBackground={SECTION_BG}
        disabled={disabled}
        autoCapitalize={autoCapitalize ?? 'sentences'}
      />
    </div>
  );
}

/**
 * "Komu" (withdrawal: expense account) or "Od koho" (deposit: revenue account) with autocomplete. Free text is
 * allowed: the server uses an existing account of that exact name or creates a new one.
 */
export function CounterpartyField({ type, field, ...rest }: { type: TransactionType; field: AccountField } & Omit<SuggestFieldProps, 'label' | 'value' | 'leadingIcon' | 'placeholder' | 'supportingText'>) {
  const deposit = type === 'DEPOSIT';
  return (
    <SuggestField
      {...rest}
      label={t(deposit ? 'editor_payer' : 'editor_payee')}
      value={field.text}
      leadingIcon={deposit ? 'Work' : 'Storefront'}
      placeholder={t(deposit ? 'editor_payer_placeholder' : 'editor_payee_placeholder')}
      supportingText={field.id === null && field.text.trim() ? t('editor_counterparty_new') : null}
    />
  );
}

/** Tag input with autocomplete; Enter or a comma adds the typed tag, clicking a chip removes it. */
export function TagsField({ tags, input, onInputChange, onCommit, onRemove, suggest, onPick, onLeave, error, disabled }: { tags: string[]; input: string; onInputChange: (v: string) => void; onCommit: () => void; onRemove: (tag: string) => void; suggest: (q: string) => Promise<AutocompleteItem[]>; onPick: (item: AutocompleteItem) => void; onLeave: () => void; error: string | null; disabled?: boolean }) {
  return (
    <div className="stack gap-8">
      <SuggestField
        label={t('common_tags')}
        value={input}
        onChange={onInputChange}
        suggest={suggest}
        onPick={onPick}
        onLeave={onLeave}
        leadingIcon="Sell"
        placeholder={t('editor_tags_placeholder')}
        error={error}
        supportingText={input.trim() ? t('editor_tags_hint') : null}
        disabled={disabled}
        autoCapitalize="none"
        onEnter={() => {
          if (input.trim()) onCommit();
        }}
      />
      {tags.length ? (
        <div className="lp-chips">
          {tags.map((tag) => (
            <button key={tag} type="button" className="lp-chip has-icon ed-tag-chip" onClick={() => onRemove(tag)} disabled={disabled} aria-label={t('editor_remove_tag', tag)} title={t('editor_remove_tag', tag)}>
              <Icon icon="Sell" size={18} />
              <span className="ed-chip-label">{tag}</span>
              <Icon icon="Close" size={18} />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Dropdown of active budgets plus "Bez rozpočtu" (withdrawals only). */
export function BudgetField({ budgetId, budgetName, budgets, onSelect, onOpen, error, disabled }: { budgetId: string | null; budgetName: string | null; budgets: Suggestion[]; onSelect: (b: Suggestion | null) => void; onOpen: () => void; error: string | null; disabled?: boolean }) {
  const active = budgets.filter((b): b is Suggestion & { id: string } => b.id !== null);
  // A budget that is no longer active stays selectable while it is the current value.
  const options = budgetId !== null && !active.some((b) => b.id === budgetId) ? [{ id: budgetId, name: budgetName ?? budgetId }, ...active] : active;
  return (
    <div onFocus={onOpen} onMouseDown={onOpen}>
      <SelectField
        label={t('common_budget')}
        value={budgetId ?? ''}
        onChange={(v) => onSelect(v ? (options.find((o) => o.id === v) ?? null) : null)}
        options={options.map((o) => ({ value: o.id, label: o.name }))}
        placeholder={t('common_no_budget')}
        leadingIcon="DonutLarge"
        error={error}
        labelBackground={SECTION_BG}
        disabled={disabled}
      />
    </div>
  );
}

/** The subscription link of a withdrawal; clicking it unlinks. */
export function SubscriptionChip({ name, onUnlink, disabled }: { name: string; onUnlink: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="lp-chip has-icon ed-subscription-chip" onClick={onUnlink} disabled={disabled} aria-label={`${t('editor_subscription_linked', name)}, ${t('editor_unlink_subscription')}`}>
      <Icon icon="EventRepeat" size={18} />
      <span className="ed-chip-label">{t('editor_subscription_linked', name)}</span>
      <Icon icon="Close" size={18} />
    </button>
  );
}

// ---- Date and time ----

/** Date and optional time, each opening a dialog, with quick "Dnes" / "Včera" chips. */
export function DateTimeFields({ date, time, onDateChange, onTimeChange, error, disabled }: { date: LocalDate; time: string | null; onDateChange: (d: LocalDate) => void; onTimeChange: (t: string | null) => void; error: string | null; disabled?: boolean }) {
  const [dateOpen, setDateOpen] = useState(false);
  const [timeOpen, setTimeOpen] = useState(false);
  const today = todayDate();
  const yesterday = addDays(today, -1);
  const diff = daysBetween(today, date);
  const dateText = diff === 0 ? t('common_today') : diff === -1 ? t('common_yesterday') : diff === 1 ? t('common_tomorrow') : formatDate(date);
  return (
    <div className="stack gap-8">
      <div className="ed-datetime">
        <ClickableField label={t('common_date')} value={dateText} onClick={() => setDateOpen(true)} leadingIcon="CalendarMonth" trailingIcon={null} error={error} disabled={disabled} />
        <ClickableField label={t('common_time')} value={time ?? t('editor_no_time')} onClick={() => setTimeOpen(true)} leadingIcon="Schedule" trailingIcon={null} disabled={disabled} />
      </div>
      <div className="lp-chips">
        <Chip label={t('common_today')} selected={date === today} onClick={() => onDateChange(today)} disabled={disabled} />
        <Chip label={t('common_yesterday')} selected={date === yesterday} onClick={() => onDateChange(yesterday)} disabled={disabled} />
      </div>
      {dateOpen ? (
        <DatePickerDialog
          initial={date}
          onDismiss={() => setDateOpen(false)}
          onConfirm={(d) => {
            setDateOpen(false);
            onDateChange(d);
          }}
        />
      ) : null}
      {timeOpen ? (
        <TimePickerDialog
          initial={time}
          onDismiss={() => setTimeOpen(false)}
          onConfirm={(value) => {
            setTimeOpen(false);
            onTimeChange(value);
          }}
        />
      ) : null}
    </div>
  );
}

function DatePickerDialog({ initial, onDismiss, onConfirm }: { initial: LocalDate; onDismiss: () => void; onConfirm: (d: LocalDate) => void }) {
  const [value, setValue] = useState(initial);
  const valid = isValidLocalDate(value);
  return (
    <Dialog
      title={t('common_date_picker_title')}
      onDismiss={onDismiss}
      narrow
      form
      actions={
        <>
          <Button variant="text" onClick={onDismiss}>
            {t('common_cancel')}
          </Button>
          <Button variant="text" disabled={!valid} onClick={() => onConfirm(value)}>
            {t('common_ok')}
          </Button>
        </>
      }
    >
      <div style={{ paddingTop: 8 }}>
        <TextField type="date" label={t('common_date')} value={value} onChange={setValue} labelBackground="var(--surface-container-high)" />
      </div>
    </Dialog>
  );
}

/** 24-hour time in a dialog, with "Bez času" to remove the time. */
function TimePickerDialog({ initial, onDismiss, onConfirm }: { initial: string | null; onDismiss: () => void; onConfirm: (time: string | null) => void }) {
  const now = new Date();
  const [value, setValue] = useState(initial ?? timeText(now.getHours(), now.getMinutes()));
  const valid = /^\d{2}:\d{2}$/.test(value);
  return (
    <Dialog
      title={t('editor_pick_time')}
      onDismiss={onDismiss}
      narrow
      form
      actions={
        <>
          {initial !== null ? (
            <Button variant="text" onClick={() => onConfirm(null)}>
              {t('editor_no_time')}
            </Button>
          ) : null}
          <Button variant="text" onClick={onDismiss}>
            {t('common_cancel')}
          </Button>
          <Button variant="text" disabled={!valid} onClick={() => onConfirm(value.slice(0, 5))}>
            {t('common_ok')}
          </Button>
        </>
      }
    >
      <div style={{ paddingTop: 8 }}>
        <TextField type="time" step={60} label={t('common_time')} value={value} onChange={setValue} labelBackground="var(--surface-container-high)" />
      </div>
    </Dialog>
  );
}
