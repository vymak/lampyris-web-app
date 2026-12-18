/*
 * Form controls in the Material 3 outlined style: TextField, SelectField, AutocompleteField, Switch/SwitchRow,
 * Chip, SegmentedButtons, SearchField.
 */
import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode, type Ref, type TextareaHTMLAttributes } from 'react';
import { Icon, type IconName } from '../Icon';
import { IconButton } from './Buttons';
import { DateField } from './DateField';
import { t } from '@/i18n/i18n';

interface FieldFrameProps {
  label?: string;
  leadingIcon?: IconName;
  trailing?: ReactNode;
  trailingText?: string;
  supportingText?: ReactNode;
  error?: string | null;
  filled: boolean;
  disabled?: boolean;
  className?: string;
  /** Background behind the floating label (the container the field sits on). */
  labelBackground?: string;
  /** The outlined box (a popup such as the date picker's calendar anchors to it). */
  boxRef?: Ref<HTMLDivElement>;
  children: (id: string, describedBy: string | undefined) => ReactNode;
}

export function FieldFrame({ label, leadingIcon, trailing, trailingText, supportingText, error, filled, disabled, className, labelBackground, boxRef, children }: FieldFrameProps) {
  const id = useId();
  const supportId = `${id}-support`;
  const support = error || supportingText;
  const classes = ['lp-field', leadingIcon ? 'has-leading' : '', filled ? 'filled' : '', error ? 'error' : '', disabled ? 'disabled' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <div className={classes} style={labelBackground ? ({ '--field-bg': labelBackground } as React.CSSProperties) : undefined}>
      <div className="lp-field-box" ref={boxRef}>
        {leadingIcon ? (
          <span className="lp-field-leading">
            <Icon icon={leadingIcon} />
          </span>
        ) : null}
        {children(id, support ? supportId : undefined)}
        {label ? (
          <label className="lp-field-label" htmlFor={id}>
            {label}
          </label>
        ) : null}
        {trailingText ? <span className="lp-field-trailing text on-surface-variant">{trailingText}</span> : null}
        {trailing ? <span className="lp-field-trailing">{trailing}</span> : null}
      </div>
      {support ? (
        <div className="lp-field-support" id={supportId} role={error ? 'alert' : undefined}>
          {error || supportingText}
        </div>
      ) : null}
    </div>
  );
}

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'> {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  leadingIcon?: IconName;
  trailing?: ReactNode;
  /** Unit or currency after the value ("Kč"). */
  suffix?: string;
  supportingText?: ReactNode;
  error?: string | null;
  labelBackground?: string;
}

/** A text field; type="date" is the app's own date field with a calendar (DateField), not the browser's. */
export function TextField(props: TextFieldProps) {
  return props.type === 'date' ? <DateField {...props} /> : <PlainTextField {...props} />;
}

function PlainTextField({ label, value, onChange, leadingIcon, trailing, suffix, supportingText, error, disabled, className, labelBackground, placeholder, onFocus, onBlur, ...rest }: TextFieldProps) {
  const [focused, setFocused] = useState(false);
  const filled = value !== '' || focused || !!placeholder || rest.type === 'time';
  return (
    <FieldFrame label={label} leadingIcon={leadingIcon} trailing={trailing} trailingText={suffix} supportingText={supportingText} error={error} filled={filled} disabled={disabled} className={className} labelBackground={labelBackground}>
      {(id, describedBy) => (
        <input
          id={id}
          value={value}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          placeholder={placeholder}
          {...rest}
          onChange={(e) => onChange(e.target.value)}
          onFocus={(e) => {
            setFocused(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
        />
      )}
    </FieldFrame>
  );
}

export interface TextAreaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value'> {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  leadingIcon?: IconName;
  supportingText?: ReactNode;
  error?: string | null;
  labelBackground?: string;
}

export function TextArea({ label, value, onChange, leadingIcon, supportingText, error, disabled, className, labelBackground, ...rest }: TextAreaProps) {
  const [focused, setFocused] = useState(false);
  return (
    <FieldFrame label={label} leadingIcon={leadingIcon} supportingText={supportingText} error={error} filled={value !== '' || focused || !!rest.placeholder} disabled={disabled} className={`${className ?? ''} textarea`} labelBackground={labelBackground}>
      {(id, describedBy) => (
        <textarea
          id={id}
          value={value}
          disabled={disabled}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={{ paddingTop: 20 }}
          {...rest}
        />
      )}
    </FieldFrame>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectFieldProps {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  leadingIcon?: IconName;
  /** Shown as an empty first option (value ""). */
  placeholder?: string;
  supportingText?: ReactNode;
  error?: string | null;
  disabled?: boolean;
  className?: string;
  labelBackground?: string;
}

export function SelectField({ label, value, onChange, options, leadingIcon, placeholder, supportingText, error, disabled, className, labelBackground }: SelectFieldProps) {
  return (
    <FieldFrame label={label} leadingIcon={leadingIcon} supportingText={supportingText} error={error} filled={value !== '' || !!placeholder} disabled={disabled} className={className} labelBackground={labelBackground}>
      {(id, describedBy) => (
        <>
          <select id={id} value={value} disabled={disabled} aria-describedby={describedBy} onChange={(e) => onChange(e.target.value)}>
            {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
            {options.map((o) => (
              <option key={o.value} value={o.value} disabled={o.disabled}>
                {o.label}
              </option>
            ))}
          </select>
          <span className="lp-field-select-arrow">
            <Icon icon="ArrowDropDown" />
          </span>
        </>
      )}
    </FieldFrame>
  );
}

export interface AutocompleteItem {
  key: string;
  label: string;
  supporting?: string;
  icon?: IconName;
}

export interface AutocompleteFieldProps extends Omit<TextFieldProps, 'onSelect'> {
  /** Suggestions for the current text; called debounced. */
  suggest: (query: string) => Promise<AutocompleteItem[]>;
  onSelect: (item: AutocompleteItem) => void;
  /** Ask for suggestions also with an empty field (on focus). */
  suggestOnFocus?: boolean;
}

/** A text field with a suggestion popup (accounts, categories, tags, descriptions). Free text stays allowed. */
export function AutocompleteField({ suggest, onSelect, suggestOnFocus = true, value, onChange, ...rest }: AutocompleteFieldProps) {
  const [items, setItems] = useState<AutocompleteItem[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const seq = useRef(0);
  const wrapper = useRef<HTMLDivElement>(null);
  const focused = useRef(false);

  const load = (query: string) => {
    const n = ++seq.current;
    window.setTimeout(async () => {
      if (n !== seq.current) return;
      try {
        const result = await suggest(query);
        if (n === seq.current && focused.current) {
          setItems(result.slice(0, 30));
          setOpen(result.length > 0);
          setActive(-1);
        }
      } catch {
        if (n === seq.current) setOpen(false);
      }
    }, 180);
  };

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (wrapper.current && !wrapper.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const choose = (item: AutocompleteItem) => {
    onSelect(item);
    setOpen(false);
    seq.current++;
  };

  return (
    <div ref={wrapper} style={{ position: 'relative' }}>
      <TextField
        {...rest}
        value={value}
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        onChange={(v) => {
          onChange(v);
          load(v);
        }}
        onFocus={() => {
          focused.current = true;
          if (suggestOnFocus || value) load(value);
        }}
        onBlur={() => {
          focused.current = false;
        }}
        onKeyDown={(e) => {
          if (!open) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(items.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === 'Enter' && active >= 0) {
            e.preventDefault();
            choose(items[active]);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
      />
      {open ? (
        <div className="lp-popup" role="listbox">
          {items.map((item, i) => (
            <button
              type="button"
              key={item.key}
              role="option"
              aria-selected={i === active}
              className="lp-menu-item"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(item)}
            >
              {item.icon ? <Icon icon={item.icon} size={20} style={{ color: 'var(--on-surface-variant)' }} /> : null}
              <span className="grow stack">
                <span className="ellipsis">{item.label}</span>
                {item.supporting ? <span className="lp-menu-item-supporting ellipsis">{item.supporting}</span> : null}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <span className="lp-switch">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.checked)} />
      <span className="lp-switch-track" />
      <span className="lp-switch-thumb" />
    </span>
  );
}

/** A settings row: icon, title, supporting text and a switch; the whole row toggles. */
export function SwitchRow({ icon, title, supporting, checked, onChange, disabled }: { icon?: IconName; title: string; supporting?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="lp-list-item plain" style={{ cursor: disabled ? 'default' : 'pointer' }}>
      {icon ? <Icon icon={icon} style={{ color: 'var(--on-surface-variant)' }} /> : null}
      <span className="lp-list-item-text">
        <span className="lp-list-item-headline" style={{ whiteSpace: 'normal' }}>{title}</span>
        {supporting ? <span className="lp-list-item-supporting" style={{ whiteSpace: 'normal' }}>{supporting}</span> : null}
      </span>
      <Switch checked={checked} onChange={onChange} disabled={disabled} label={title} />
    </label>
  );
}

export function Chip({ label, selected, onClick, icon, disabled, assist }: { label: string; selected?: boolean; onClick?: () => void; icon?: IconName; disabled?: boolean; assist?: boolean }) {
  const showIcon = selected && assist !== true ? 'Check' : icon;
  return (
    <button
      type="button"
      className={`lp-chip${showIcon ? ' has-icon' : ''}${assist ? ' assist' : ''}`}
      aria-pressed={assist ? undefined : !!selected}
      onClick={onClick}
      disabled={disabled}
    >
      {showIcon ? <Icon icon={showIcon} size={18} /> : null}
      {label}
    </button>
  );
}

export interface Segment<T extends string> {
  value: T;
  label: string;
  icon?: IconName;
  className?: string;
}

export function SegmentedButtons<T extends string>({ segments, value, onChange, ariaLabel }: { segments: Segment<T>[]; value: T; onChange: (v: T) => void; ariaLabel?: string }) {
  return (
    <div className="lp-segmented" role="group" aria-label={ariaLabel}>
      {segments.map((s) => (
        <button key={s.value} type="button" className={`lp-segment ${s.className ?? ''}`} aria-pressed={s.value === value} onClick={() => onChange(s.value)}>
          {s.icon ? <Icon icon={s.icon} size={20} /> : null}
          <span className="ellipsis">{s.label}</span>
        </button>
      ))}
    </div>
  );
}

export function SearchField({ value, onChange, placeholder, autoFocus, onSubmit }: { value: string; onChange: (v: string) => void; placeholder: string; autoFocus?: boolean; onSubmit?: () => void }) {
  return (
    <div className="lp-search">
      <Icon icon="Search" />
      <input
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        autoFocus={autoFocus}
        // The "/" shortcut focuses the search of the list on screen (not inside a dialog).
        data-list-search=""
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onSubmit?.();
        }}
      />
      {value ? <IconButton icon="Close" label={t('common_clear')} onClick={() => onChange('')} /> : null}
    </div>
  );
}
