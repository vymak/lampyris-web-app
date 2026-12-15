/*
 * Building blocks of the rule editor (Android: ui/rules/RuleEditorComponents.kt): section cards, the trigger/action
 * row, the value input by kind, the picker sheet, the group field and the selectors.
 */
import { useState, type ReactNode } from 'react';
import type { RuleGroup, RuleTriggerMoment } from '@/domain/models';
import { isValidLocalDate, today } from '@/lib/dates';
import { t } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { CircleIcon } from '@/ui/components/Cards';
import { BottomSheet, Dialog, OverflowMenu } from '@/ui/components/Dialogs';
import { AutocompleteField, Chip, SegmentedButtons, SelectField, TextField, type AutocompleteItem } from '@/ui/components/Fields';
import {
  ACTIONS_FOR_PICKER, NO_VALUE_TRIGGER, SINGLE_ID_TRIGGERS, TRANSACTION_TYPE_VALUES, TRIGGERS_FOR_PICKER, actionLabel, actionSpec,
  categoryIcon, categoryLabel, triggerLabel, triggerSpec, type RuleCategory, type RuleValueKind,
} from './ruleCatalog';
import { RULE_MOMENTS, isExpression, momentHint, momentLabel, parseIsoDate, searchKey, transactionTypeValueLabel } from './ruleValues';
import type { RuleItemRow } from './ruleForm';

const FIELD_BG = 'var(--surface-container-high)';
const SECTION_BG = 'var(--surface-container-low)';

/** A rounded card grouping related fields, with an optional heading. */
export function RuleEditorSection({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="rules-section">
      {title ? <h2 className="rules-section-title">{title}</h2> : null}
      {children}
    </section>
  );
}

/** "Kdy spouštět": store, update or manual only, with an explanation of each. */
export function MomentSelector({ selected, onSelect, enabled, error }: { selected: RuleTriggerMoment; onSelect: (m: RuleTriggerMoment) => void; enabled: boolean; error: string | null }) {
  return (
    <div role="radiogroup" aria-label={t('rules_section_when')}>
      {RULE_MOMENTS.map((moment) => (
        <label key={moment} className={`rules-radio-row${enabled ? '' : ' disabled'}`}>
          <input type="radio" className="lp-radio" name="rule-moment" checked={moment === selected} disabled={!enabled} onChange={() => onSelect(moment)} />
          <span className="grow stack">
            <span className="body-large">{momentLabel(moment)}</span>
            <span className="body-small on-surface-variant">{momentHint(moment)}</span>
          </span>
        </label>
      ))}
      {error ? (
        <div className="body-small" style={{ color: 'var(--error)', padding: '4px 0 0 16px' }} role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}

/** "Musí platit": all conditions (strict) or any condition. */
export function StrictSelector({ strict, onChange, enabled }: { strict: boolean; onChange: (strict: boolean) => void; enabled: boolean }) {
  return (
    <div className="stack gap-8" style={enabled ? undefined : { opacity: 0.6, pointerEvents: 'none' }}>
      <span className="rules-label">{t('rules_section_match')}</span>
      <SegmentedButtons
        ariaLabel={t('rules_section_match')}
        value={strict ? 'all' : 'any'}
        onChange={(v) => onChange(v === 'all')}
        segments={[
          { value: 'all', label: t('rules_strict_all') },
          { value: 'any', label: t('rules_strict_any') },
        ]}
      />
    </div>
  );
}

const NEW_GROUP = '__new_group__';

/** Group dropdown with "Nová skupina…" at the end. */
export function RuleGroupField({
  groups,
  selectedId,
  onSelect,
  onNewGroup,
  enabled,
  error,
}: {
  groups: RuleGroup[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNewGroup: () => void;
  enabled: boolean;
  error: string | null;
}) {
  const selected = groups.find((g) => g.id === selectedId);
  return (
    <SelectField
      label={t('rules_field_group')}
      value={selected ? selected.id : ''}
      placeholder={selected ? undefined : t('rules_field_group_none')}
      onChange={(v) => {
        if (v === NEW_GROUP) onNewGroup();
        else if (v) onSelect(v);
      }}
      options={[
        ...groups.map((g) => ({ value: g.id, label: g.active ? g.title : t('rules_group_title_inactive', g.title) })),
        { value: NEW_GROUP, label: t('rules_group_create_item') },
      ]}
      leadingIcon="FolderOpen"
      error={error}
      supportingText={selected && !selected.active ? t('rules_group_inactive_hint') : undefined}
      disabled={!enabled}
      labelBackground={SECTION_BG}
    />
  );
}

/** A suggestion of a value field: [value] is inserted, [label] is shown. */
export interface RuleSuggestion {
  value: string;
  label: string;
}

/** Suggestions for a value kind and query (account types for ACCOUNT values). */
export type SuggestFn = (kind: RuleValueKind, query: string, accountTypes: string[]) => Promise<RuleSuggestion[]>;

export const SUGGESTION_KINDS = new Set<RuleValueKind>(['ACCOUNT', 'CATEGORY', 'BUDGET', 'TAG', 'SUBSCRIPTION', 'PIGGY_BANK', 'CURRENCY']);
const MAX_SUGGESTIONS = 8;

function valueLabel(kind: RuleValueKind): string {
  switch (kind) {
    case 'AMOUNT': return t('common_amount');
    case 'DATE': return t('common_date');
    case 'ACCOUNT': return t('common_account');
    case 'CATEGORY': return t('common_category');
    case 'BUDGET': return t('common_budget');
    case 'CURRENCY': return t('common_currency');
    case 'TAG': return t('rules_value_label_tag');
    case 'SUBSCRIPTION': return t('rules_value_label_subscription');
    case 'PIGGY_BANK': return t('rules_value_label_piggy_bank');
    case 'ID': return t('rules_value_label_id');
    case 'TRANSACTION_TYPE': return t('rules_value_label_transaction_type');
    default: return t('rules_value_label_text');
  }
}

function valueHint(kind: RuleValueKind, isTrigger: boolean, optional: boolean, type: string): string | null {
  if (optional) return t('rules_value_hint_optional_account');
  if (kind === 'DATE') return t(isTrigger ? 'rules_value_hint_trigger_date' : 'rules_value_hint_date');
  if (kind === 'AMOUNT') return t('rules_value_hint_amount');
  if (kind === 'ID') return t(SINGLE_ID_TRIGGERS.has(type) ? 'rules_value_hint_id' : 'rules_value_hint_id_list');
  if (kind === 'CURRENCY') return t('rules_value_hint_currency');
  if (!isTrigger && (kind === 'BUDGET' || kind === 'SUBSCRIPTION' || kind === 'PIGGY_BANK')) return t('rules_value_hint_must_exist');
  if (!isTrigger && (kind === 'CATEGORY' || kind === 'TAG')) return t('rules_value_hint_created_if_missing');
  return null;
}

/** What the row needs to render its value input. */
interface RowSpec {
  known: boolean;
  label: string;
  category: RuleCategory | null;
  kind: RuleValueKind | null;
  optional: boolean;
  destructive: boolean;
  accountTypes: string[];
}

function rowSpec(row: RuleItemRow, isTrigger: boolean): RowSpec {
  if (isTrigger) {
    const spec = triggerSpec(row.type);
    return { known: !!spec, label: triggerLabel(row.type), category: spec?.category ?? null, kind: spec?.kind ?? null, optional: false, destructive: false, accountTypes: [] };
  }
  const spec = actionSpec(row.type);
  return {
    known: !!spec,
    label: actionLabel(row.type),
    category: spec?.category ?? null,
    kind: spec?.kind ?? null,
    optional: spec?.valueOptional ?? false,
    destructive: spec?.destructive ?? false,
    accountTypes: spec?.accountTypes ?? [],
  };
}

function ErrorLine({ text, icon = 'ErrorOutline' }: { text: string; icon?: 'ErrorOutline' | 'DeleteForever' }) {
  return (
    <div className="rules-line" role={icon === 'ErrorOutline' ? 'alert' : undefined}>
      <Icon icon={icon} size={16} />
      <span>{text}</span>
    </div>
  );
}

export interface RuleRowActions {
  onChangeType: () => void;
  onValueChange: (value: string) => void;
  onProhibitedChange: (prohibited: boolean) => void;
  onActiveChange: (active: boolean) => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
}

/**
 * One condition ([isTrigger]) or action: its type (click to change), the value input by kind, the negation chip for
 * conditions and a menu (change type, move, switch off/on, remove). Unknown types show their raw key and value, which
 * are kept unchanged.
 */
export function RuleItemCard({
  row,
  isTrigger,
  index,
  count,
  error,
  enabled,
  autoFocus,
  suggest,
  actions,
}: {
  row: RuleItemRow;
  isTrigger: boolean;
  index: number;
  count: number;
  error: string | null;
  enabled: boolean;
  autoFocus: boolean;
  suggest: SuggestFn;
  actions: RuleRowActions;
}) {
  const spec = rowSpec(row, isTrigger);
  const icon = spec.destructive ? 'DeleteForever' : spec.category ? categoryIcon(spec.category) : 'HelpOutline';
  const hasUnknownValue = row.value !== '' && !(isTrigger && row.value === NO_VALUE_TRIGGER);
  return (
    <div className="rules-item">
      <div className="rules-item-head">
        <button type="button" className={`rules-item-type${row.active ? '' : ' inactive'}`} disabled={!enabled} onClick={actions.onChangeType} title={t('rules_row_change_type')}>
          <CircleIcon
            icon={icon}
            size={36}
            background={spec.destructive ? 'var(--error-container)' : 'var(--secondary-container)'}
            color={spec.destructive ? 'var(--on-error-container)' : 'var(--on-secondary-container)'}
          />
          <span className="grow stack">
            <span className={`rules-item-label${spec.known ? '' : ' unknown'}`}>{spec.label}</span>
            {!row.active ? <span className="rules-item-off">{t('rules_row_disabled')}</span> : null}
          </span>
        </button>
        {enabled ? (
          <OverflowMenu
            label={t('rules_row_menu', spec.label)}
            items={[
              { label: t('rules_row_change_type'), icon: 'SwapHoriz', onClick: actions.onChangeType },
              { label: t('rules_move_up'), icon: 'KeyboardArrowUp', onClick: () => actions.onMove(-1), disabled: index === 0 },
              { label: t('rules_move_down'), icon: 'KeyboardArrowDown', onClick: () => actions.onMove(1), disabled: index >= count - 1 },
              row.active
                ? { label: t('rules_row_disable'), icon: 'PauseCircle', onClick: () => actions.onActiveChange(false) }
                : { label: t('rules_row_enable'), icon: 'PlayCircle', onClick: () => actions.onActiveChange(true) },
              { label: t('rules_row_remove'), icon: 'DeleteOutline', onClick: actions.onRemove, danger: true },
            ]}
          />
        ) : (
          <IconButton icon="MoreVert" label={t('rules_row_menu', spec.label)} tone="on-surface" disabled />
        )}
      </div>
      <div className="rules-item-body">
        {!spec.known ? (
          <>
            <div className="stack gap-4">
              {hasUnknownValue ? <span className="body-medium">{t('rules_unknown_value', row.value)}</span> : null}
              <span className="body-small on-surface-variant">{t('rules_unknown_key')}</span>
            </div>
            {error ? <ErrorLine text={error} /> : null}
          </>
        ) : spec.kind && spec.kind !== 'NONE' ? (
          <RuleValueInput
            row={row}
            kind={spec.kind}
            isTrigger={isTrigger}
            optional={spec.optional}
            accountTypes={spec.accountTypes}
            error={error}
            enabled={enabled}
            autoFocus={autoFocus}
            suggest={suggest}
            onChange={actions.onValueChange}
          />
        ) : error ? (
          <ErrorLine text={error} />
        ) : null}
        {!isTrigger && spec.destructive ? <ErrorLine text={t('rules_delete_action_warning')} icon="DeleteForever" /> : null}
        {isTrigger ? <Chip label={t('rules_row_prohibited')} selected={row.prohibited} disabled={!enabled} onClick={() => actions.onProhibitedChange(!row.prohibited)} /> : null}
      </div>
    </div>
  );
}

/** The value input of a row, chosen by kind: text with suggestions, decimal text, date with a picker, type menu. */
function RuleValueInput({
  row,
  kind,
  isTrigger,
  optional,
  accountTypes,
  error,
  enabled,
  autoFocus,
  suggest,
  onChange,
}: {
  row: RuleItemRow;
  kind: RuleValueKind;
  isTrigger: boolean;
  optional: boolean;
  accountTypes: string[];
  error: string | null;
  enabled: boolean;
  autoFocus: boolean;
  suggest: SuggestFn;
  onChange: (value: string) => void;
}) {
  const [datePicker, setDatePicker] = useState(false);
  const label = optional ? t('rules_value_label_optional', valueLabel(kind)) : valueLabel(kind);

  if (kind === 'TRANSACTION_TYPE') {
    const current = row.value.trim().toLowerCase();
    const options = TRANSACTION_TYPE_VALUES.map((v) => ({ value: v, label: transactionTypeValueLabel(v) }));
    if (current && !TRANSACTION_TYPE_VALUES.includes(current)) options.push({ value: current, label: row.value });
    return (
      <SelectField
        label={valueLabel('TRANSACTION_TYPE')}
        value={current}
        placeholder={current ? undefined : t('rules_value_pick_type')}
        options={options}
        onChange={onChange}
        error={error}
        disabled={!enabled}
        labelBackground={FIELD_BG}
      />
    );
  }

  const hint = valueHint(kind, isTrigger, optional, row.type);
  const common = {
    label,
    value: row.value,
    onChange,
    error,
    supportingText: hint ?? undefined,
    disabled: !enabled,
    autoFocus,
    labelBackground: FIELD_BG,
    maxLength: 300,
  };

  if (SUGGESTION_KINDS.has(kind)) {
    const types = accountTypes.length > 0 ? accountTypes : undefined;
    const load = async (query: string): Promise<AutocompleteItem[]> => {
      if (!isTrigger && isExpression(query.trim())) return [];
      const items = await suggest(kind, query.trim(), types ?? []);
      const seen = new Set<string>();
      return items
        .filter((s) => s.value !== query.trim() && (seen.has(s.value) ? false : (seen.add(s.value), true)))
        .slice(0, MAX_SUGGESTIONS)
        .map((s) => ({ key: s.value, label: s.label }));
    };
    return (
      <AutocompleteField
        {...common}
        suggest={load}
        onSelect={(item) => onChange(item.key)}
        autoCapitalize={kind === 'CURRENCY' ? 'characters' : 'sentences'}
      />
    );
  }

  return (
    <>
      <TextField
        {...common}
        inputMode={kind === 'AMOUNT' ? 'decimal' : kind === 'ID' ? 'numeric' : undefined}
        autoCapitalize={kind === 'DATE' || kind === 'AMOUNT' || kind === 'ID' ? 'off' : 'sentences'}
        trailing={
          kind === 'DATE' ? (
            <IconButton icon="CalendarMonth" label={t('rules_pick_date')} onClick={() => setDatePicker(true)} disabled={!enabled} />
          ) : row.value && enabled ? (
            <IconButton icon="Close" label={t('common_clear')} onClick={() => onChange('')} />
          ) : undefined
        }
      />
      {datePicker ? (
        <SingleDateDialog
          title={t('rules_pick_date')}
          initial={parseIsoDate(row.value) ?? today()}
          onDismiss={() => setDatePicker(false)}
          onConfirm={(date) => {
            setDatePicker(false);
            onChange(date);
          }}
        />
      ) : null}
    </>
  );
}

/** A dialog with one date field (Android: SingleDatePickerDialog). */
export function SingleDateDialog({ title, initial, onDismiss, onConfirm }: { title: string; initial: string; onDismiss: () => void; onConfirm: (date: string) => void }) {
  const [date, setDate] = useState(initial);
  const valid = isValidLocalDate(date);
  return (
    <Dialog
      title={title}
      onDismiss={onDismiss}
      narrow
      form
      actions={
        <>
          <Button variant="text" onClick={onDismiss}>
            {t('common_cancel')}
          </Button>
          <Button variant="text" disabled={!valid} onClick={() => onConfirm(date)}>
            {t('common_ok')}
          </Button>
        </>
      }
    >
      <div style={{ paddingTop: 8 }}>
        <TextField type="date" label={t('common_date')} value={date} onChange={setDate} labelBackground="var(--surface-container-high)" />
      </div>
    </Dialog>
  );
}

/** "Přidat podmínku" / "Přidat akci" under a list. */
export function AddRowButton({ label, onClick, enabled }: { label: string; onClick: () => void; enabled: boolean }) {
  return (
    <Button variant="outlined" icon="Add" block onClick={onClick} disabled={!enabled}>
      {label}
    </Button>
  );
}

interface PickerItem {
  key: string;
  label: string;
  category: RuleCategory;
  hasValue: boolean;
  destructive: boolean;
}

/** Bottom sheet with every condition ([forTriggers]) or action type, grouped by category, with a search field. */
export function RulePickerSheet({ forTriggers, currentType, onPick, onDismiss }: { forTriggers: boolean; currentType: string | null; onPick: (type: string) => void; onDismiss: () => void }) {
  const [query, setQuery] = useState('');
  const all: PickerItem[] = forTriggers
    ? TRIGGERS_FOR_PICKER.map((s) => ({ key: s.key, label: triggerLabel(s.key), category: s.category, hasValue: s.kind !== 'NONE', destructive: false }))
    : ACTIONS_FOR_PICKER.map((s) => ({ key: s.key, label: actionLabel(s.key), category: s.category, hasValue: s.kind !== 'NONE', destructive: s.destructive }));
  const key = searchKey(query.trim());
  const filtered = key ? all.filter((i) => searchKey(i.label).includes(key) || i.key.includes(key)) : all;
  const grouped: { category: RuleCategory; items: PickerItem[] }[] = [];
  for (const item of filtered) {
    const last = grouped.find((g) => g.category === item.category);
    if (last) last.items.push(item);
    else grouped.push({ category: item.category, items: [item] });
  }
  return (
    <BottomSheet title={t(forTriggers ? 'rules_picker_title_trigger' : 'rules_picker_title_action')} onDismiss={onDismiss}>
      <div className="lp-search" style={{ flex: 'none' }}>
        <Icon icon="Search" />
        <input type="search" value={query} placeholder={t('rules_picker_search')} aria-label={t('rules_picker_search')} autoFocus onChange={(e) => setQuery(e.target.value)} />
        {query ? <IconButton icon="Close" label={t('common_clear')} onClick={() => setQuery('')} /> : null}
      </div>
      {grouped.length === 0 ? (
        <div className="rules-picker-empty">
          <Icon icon="SearchOff" />
          <span className="body-large">{t('rules_picker_empty')}</span>
        </div>
      ) : (
        <div className="rules-picker-list">
          {grouped.map((g) => (
            <div key={g.category} role="group" aria-label={categoryLabel(g.category)}>
              <h3 className="rules-picker-header">
                <Icon icon={categoryIcon(g.category)} size={18} />
                {categoryLabel(g.category)}
              </h3>
              {g.items.map((item) => (
                <button key={item.key} type="button" className={`rules-picker-item${item.destructive ? ' danger' : ''}`} onClick={() => onPick(item.key)}>
                  <span className="grow stack">
                    <span className="body-large">{item.label}</span>
                    {!item.hasValue ? <span className="body-medium on-surface-variant">{t('rules_picker_no_value')}</span> : null}
                  </span>
                  {item.key === currentType ? <Icon icon="Check" size={22} label={t('rules_picker_current')} style={{ color: 'var(--primary)' }} /> : null}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </BottomSheet>
  );
}
