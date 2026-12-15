/*
 * Form building blocks of the recurrence editor (Android: ui/recurrences/RecurrenceEditorFields.kt): section cards,
 * the hero amount, picker fields, chips, tags and the searchable picker sheet.
 */
import type { KeyboardEvent, ReactNode } from 'react';
import type { Currency, TransactionType } from '@/domain/models';
import { amountExpressionPreview, evaluateAmount } from '@/format/amountExpression';
import { currencySymbol, formatMaskedMoney } from '@/format/money';
import { t } from '@/i18n/i18n';
import { Icon, type IconName } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { CircleIcon } from '@/ui/components/Cards';
import { BottomSheet } from '@/ui/components/Dialogs';
import { Chip, TextField } from '@/ui/components/Fields';
import { useHideAmounts } from '@/ui/components/Money';
import { errorMessage } from '@/ui/components/errors';
import { accountIcon, accountTypeLabel, liabilityTypeLabel, transactionTypeIcon, transactionTypeLabel } from '@/ui/components/labels';
import { typeClass } from './RecurrenceComponents';
import { accountTypeOfKind, type AccountChoice, type PickerTarget } from './recurrenceForm';
import { accountDisplayName, weekdayChipLabel } from './recurrenceTexts';

export const CARD_BG = 'var(--surface-container-low)';

/** A rounded card grouping related fields. */
export function EditorCard({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="recur-editor-card">
      {title ? <h2 className="recur-editor-card-title">{title}</h2> : null}
      {children}
    </section>
  );
}

/** Supporting or error text under a custom field. */
export function FieldSupport({ text, error }: { text?: string | null; error?: string | null }) {
  const shown = error ?? text;
  if (!shown) return null;
  return (
    <span className={`recur-field-support${error ? ' error' : ''}`} role={error ? 'alert' : undefined}>
      {shown}
    </span>
  );
}

/**
 * The big centred amount on a container tinted by the transaction type, with the type name above it and the currency
 * symbol after the number. Calculations ("120+85,50") show their result below.
 */
export function AmountHero({
  value,
  onChange,
  currency,
  type,
  error,
  enabled,
}: {
  value: string;
  onChange: (text: string) => void;
  currency: Currency | null;
  type: TransactionType;
  error: string | null;
  enabled: boolean;
}) {
  const preview = amountExpressionPreview(value, evaluateAmount(value, Math.max(currency?.decimals ?? 2, 2)), currency);
  return (
    <section className={`recur-amount ${typeClass(type)}`}>
      <div className="row" style={{ gap: 6 }}>
        <Icon icon={transactionTypeIcon(type)} size={18} />
        <span className="label-large">{transactionTypeLabel(type)}</span>
      </div>
      <div className="recur-amount-row" style={{ marginTop: 8 }}>
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={!enabled}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          aria-label={t('common_amount')}
          aria-invalid={error ? true : undefined}
        />
        {currency ? <span className="recur-amount-symbol">{currencySymbol(currency)}</span> : null}
      </div>
      {preview && !error ? (
        <span className="title-medium" style={{ marginTop: 4, opacity: 0.8 }}>
          {preview}
        </span>
      ) : null}
      {error ? (
        <div className="recur-amount-error" role="alert">
          <Icon icon="ErrorOutline" size={16} />
          <span>{error}</span>
        </div>
      ) : null}
    </section>
  );
}

/** A read-only field that opens a picker when clicked; looks like the other outlined fields. */
export function PickerField({
  value,
  label,
  onClick,
  leadingIcon,
  placeholder,
  supportingText,
  error,
  enabled,
}: {
  value: string;
  label: string;
  onClick: () => void;
  leadingIcon?: IconName;
  placeholder?: string;
  supportingText?: string | null;
  error?: string | null;
  enabled: boolean;
}) {
  const open = () => {
    if (enabled) onClick();
  };
  return (
    <TextField
      readOnly
      onChange={() => undefined}
      value={value}
      label={label}
      placeholder={placeholder}
      leadingIcon={leadingIcon}
      trailing={<Icon icon="ArrowDropDown" style={{ color: 'var(--on-surface-variant)' }} />}
      supportingText={supportingText ?? undefined}
      error={error}
      disabled={!enabled}
      labelBackground={CARD_BG}
      aria-haspopup="dialog"
      style={{ cursor: enabled ? 'pointer' : 'default' }}
      onClick={open}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      }}
    />
  );
}

/** An account field: icon of the account type and its name; opens the account picker. */
export function AccountField({ label, account, onClick, error, enabled }: { label: string; account: AccountChoice | null; onClick: () => void; error: string | null; enabled: boolean }) {
  const icon: IconName = account ? accountIcon(accountTypeOfKind(account.kind), null, account.liabilityType) : 'AccountBalanceWallet';
  return (
    <PickerField
      value={account ? accountDisplayName(account.name) : ''}
      label={label}
      onClick={onClick}
      leadingIcon={icon}
      placeholder={t('recur_pick_account')}
      error={error}
      enabled={enabled}
    />
  );
}

/** Seven filter chips "Po" .. "Ne" for a day of the week (ISO 1..7). */
export function WeekdayChips({ selected, onSelect, enabled }: { selected: number; onSelect: (day: number) => void; enabled: boolean }) {
  return (
    <div className="lp-chips" role="group">
      {[1, 2, 3, 4, 5, 6, 7].map((day) => (
        <Chip key={day} label={weekdayChipLabel(day)} selected={day === selected} disabled={!enabled} onClick={() => onSelect(day)} />
      ))}
    </div>
  );
}

/** Filter chips for small numbers (e.g. week of the month "1." .. "5."). */
export function NumberChips({ values, selected, label, onSelect, enabled }: { values: number[]; selected: number; label: (n: number) => string; onSelect: (n: number) => void; enabled: boolean }) {
  return (
    <div className="lp-chips" role="group">
      {values.map((v) => (
        <Chip key={v} label={label(v)} selected={v === selected} disabled={!enabled} onClick={() => onSelect(v)} />
      ))}
    </div>
  );
}

/** Tag input: Enter or a comma adds the typed tag, suggestions are chips, a chosen tag is removed by clicking it. */
export function TagsInput({
  tags,
  input,
  suggestions,
  onInputChange,
  onCommit,
  onPick,
  onRemove,
  error,
  enabled,
}: {
  tags: string[];
  input: string;
  suggestions: string[];
  onInputChange: (text: string) => void;
  onCommit: () => void;
  onPick: (tag: string) => void;
  onRemove: (tag: string) => void;
  error: string | null;
  enabled: boolean;
}) {
  return (
    <div className="stack gap-8">
      <TextField
        label={t('common_tags')}
        placeholder={t('recur_tags_placeholder')}
        leadingIcon="Sell"
        value={input}
        onChange={onInputChange}
        error={error}
        supportingText={input.trim() ? t('recur_tags_hint') : undefined}
        disabled={!enabled}
        autoCapitalize="none"
        labelBackground={CARD_BG}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onCommit();
          }
        }}
      />
      {suggestions.length > 0 ? (
        <div className="lp-chips">
          {suggestions.map((s) => (
            <Chip key={s} label={s} icon="Sell" assist disabled={!enabled} onClick={() => onPick(s)} />
          ))}
        </div>
      ) : null}
      {tags.length > 0 ? (
        <div className="lp-chips">
          {tags.map((tag) => (
            <button key={tag} type="button" className="lp-chip" disabled={!enabled} onClick={() => onRemove(tag)} aria-label={t('recur_remove_tag', tag)} style={{ paddingRight: 8 }}>
              {tag}
              <Icon icon="Close" size={18} />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** One row of the picker sheet. */
export interface PickerOption {
  id: string;
  name: string;
  /** Accounts only. */
  account: AccountChoice | null;
  /** Secondary text (account balance). */
  detail: string | null;
}

export interface PickerState {
  target: PickerTarget;
  query: string;
  results: { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'success'; options: PickerOption[] };
  searching: boolean;
}

/**
 * Bottom sheet with a search field and matching existing accounts, categories or budgets. [noneLabel] adds a first row
 * that clears the value ("Bez kategorie"); [emptyHint] explains an empty result.
 */
export function RecurrencePickerSheet({
  picker,
  title,
  selectedId,
  noneLabel,
  emptyHint,
  onQueryChange,
  onPick,
  onRetry,
  onDismiss,
}: {
  picker: PickerState;
  title: string;
  selectedId: string | null;
  noneLabel: string | null;
  emptyHint: string | null;
  onQueryChange: (query: string) => void;
  onPick: (option: PickerOption | null) => void;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const hidden = useHideAmounts();
  const results = picker.results;
  const showNone = noneLabel !== null && !picker.query.trim();
  let body: ReactNode;
  if (results.status === 'loading') {
    body = (
      <div className="lp-state" style={{ minHeight: 240 }}>
        <span className="lp-spinner" aria-label={t('common_loading')} />
      </div>
    );
  } else if (results.status === 'error') {
    body = (
      <div className="recur-picker-empty">
        <span className="body-medium">{errorMessage(results.error)}</span>
        <Button variant="tonal" onClick={onRetry}>
          {t('common_retry')}
        </Button>
      </div>
    );
  } else if (results.options.length === 0 && !showNone) {
    body = (
      <div className="recur-picker-empty">
        <Icon icon="SearchOff" />
        <span className="body-large">{t('common_empty_search')}</span>
        {emptyHint ? <span className="body-medium">{emptyHint}</span> : null}
      </div>
    );
  } else {
    body = (
      <div className="recur-picker-list" role="listbox" aria-label={title}>
        {showNone ? <PickerRow name={noneLabel ?? ''} supporting={null} icon="Block" selected={selectedId === null} onClick={() => onPick(null)} /> : null}
        {results.options.map((o) => {
          const account = o.account;
          let supporting: string | null = null;
          let icon: IconName | null = null;
          if (account) {
            const type = accountTypeOfKind(account.kind);
            const typeText = account.kind === 'LIABILITY' ? (liabilityTypeLabel(account.liabilityType) ?? accountTypeLabel(type)) : accountTypeLabel(type);
            const balance = o.detail ? (hidden ? formatMaskedMoney(account.currency) : o.detail) : null;
            supporting = [typeText, balance].filter(Boolean).join(' · ');
            icon = accountIcon(type, null, account.liabilityType);
          }
          return <PickerRow key={o.id} name={account ? accountDisplayName(o.name) : o.name} supporting={supporting} icon={icon} selected={o.id === selectedId} onClick={() => onPick(o)} />;
        })}
      </div>
    );
  }
  return (
    <BottomSheet title={title} onDismiss={onDismiss}>
      <div className="lp-search" style={{ flex: 'none' }}>
        <Icon icon="Search" />
        <input type="search" value={picker.query} placeholder={t('common_search')} aria-label={t('common_search')} autoFocus onChange={(e) => onQueryChange(e.target.value)} />
        {picker.query ? <IconButton icon="Close" label={t('common_clear')} onClick={() => onQueryChange('')} /> : null}
      </div>
      <div style={{ height: 4, margin: '0 16px' }}>{picker.searching ? <div className="lp-linear-progress" /> : null}</div>
      {body}
    </BottomSheet>
  );
}

function PickerRow({ name, supporting, icon, selected, onClick }: { name: string; supporting: string | null; icon: IconName | null; selected: boolean; onClick: () => void }) {
  return (
    <button type="button" role="option" aria-selected={selected} className="recur-picker-item" onClick={onClick}>
      {icon ? <CircleIcon icon={icon} /> : null}
      <span className="grow stack" style={{ minWidth: 0 }}>
        <span className="body-large ellipsis">{name}</span>
        {supporting ? <span className="body-medium on-surface-variant ellipsis">{supporting}</span> : null}
      </span>
      {selected ? <Icon icon="Check" label={t('recur_selected')} style={{ color: 'var(--primary)' }} /> : null}
    </button>
  );
}
