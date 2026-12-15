/*
 * The small editors of the transaction table's cells (web only): a popover under the clicked cell with a combobox for
 * the category or budget, or tag chips with an input. Enter saves, Esc or a click outside cancels. The table applies
 * the change with updateTransactions([id], change), which handles split groups like a bulk edit.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { BulkChange } from '@/domain/bulk';
import type { Suggestion, TransactionGroup } from '@/domain/models';
import { useData } from '@/app/data';
import { Button } from '@/ui/components/Buttons';
import { Icon, type IconName } from '@/ui/Icon';
import { t } from '@/i18n/i18n';
import { matching, mergeTags, parseTagInput } from '../editor/editorLogic';
import { cellValue, tagChanges, type EditableColumn } from './tableLogic';

export interface InlineEditorProps {
  anchor: HTMLElement;
  column: EditableColumn;
  group: TransactionGroup;
  /** The changes to save ([] = nothing changed) and, for a budget, the new budget's name. */
  onSave: (changes: BulkChange[], budgetName?: string | null) => void;
  onCancel: () => void;
}

const TITLES: Record<EditableColumn, string> = { category: 'web_table_edit_category', budget: 'web_table_edit_budget', tags: 'web_table_edit_tags' };

export function InlineEditor(props: InlineEditorProps) {
  const { anchor, column, onCancel } = props;
  const ref = useRef<HTMLDivElement>(null);
  const position = usePopoverPosition(anchor, ref);

  // A click outside (also on another cell) cancels; the anchor's own click toggles it in the table.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target) || anchor.contains(target)) return;
      onCancel();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [anchor, onCancel]);

  return createPortal(
    <div
      ref={ref}
      className="txt-popover"
      role="dialog"
      aria-label={t(TITLES[column])}
      style={position}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      {column === 'tags' ? <TagsEditor {...props} /> : <ChoiceEditor {...props} />}
    </div>,
    document.body,
  );
}

/** Fixed position under the anchor (above it near the bottom of the window), kept in place while anything scrolls. */
function usePopoverPosition(anchor: HTMLElement, popover: React.RefObject<HTMLDivElement | null>) {
  const [style, setStyle] = useState<React.CSSProperties>({ visibility: 'hidden' });
  useLayoutEffect(() => {
    const update = () => {
      const rect = anchor.getBoundingClientRect();
      const width = Math.max(280, Math.min(360, rect.width + 80));
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      const height = popover.current?.offsetHeight ?? 0;
      const below = rect.bottom + 4;
      const top = below + height > window.innerHeight - 8 && rect.top - height - 4 > 8 ? rect.top - height - 4 : below;
      setStyle({ position: 'fixed', top, left, width });
    };
    update();
    const observer = new ResizeObserver(update);
    if (popover.current) observer.observe(popover.current);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [anchor, popover]);
  return style;
}

interface Option {
  key: string;
  label: string;
  /** Category name or budget id; null removes it. */
  value: string | null;
  icon?: IconName;
}

/** Category (free text, suggestions) or budget (one of the active budgets). */
function ChoiceEditor({ column, group, onSave, onCancel }: InlineEditorProps) {
  const source = useData();
  const budget = column === 'budget';
  const current = cellValue(group, column);
  const currentText = current.kind === 'one' ? current.text : '';
  const currentId = current.kind === 'one' ? (current.id ?? current.text) : null;
  const [text, setText] = useState(budget ? '' : currentText);
  const [all, setAll] = useState<Suggestion[] | null>(null);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  // Every category or active budget, once (a blank query returns all of them); filtered here while typing.
  useEffect(() => {
    let alive = true;
    (budget ? source.firefly.autocompleteBudgets('') : source.firefly.autocompleteCategories('')).then(
      (items) => alive && setAll(items),
      () => alive && setAll([]),
    );
    return () => {
      alive = false;
    };
  }, [source, budget]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const options = useMemo<Option[]>(() => {
    const typed = text.trim().toLowerCase();
    const found = (all ?? [])
      .filter((s) => !typed || s.name.toLowerCase().includes(typed))
      .slice(0, 30)
      .map((s): Option => ({ key: s.id ?? s.name, label: s.name, value: budget ? s.id : s.name, icon: budget ? 'DonutLarge' : 'Category' }));
    const none: Option = { key: '__none', label: t(budget ? 'common_no_budget' : 'common_no_category'), value: null, icon: 'Block' };
    return typed ? found : [none, ...found];
  }, [all, text, budget]);

  // Typing highlights a budget's first match, so Enter picks it; a category only when the name exists (ignoring
  // case), so Enter on a new name creates that name rather than a longer existing one.
  useEffect(() => {
    const typed = text.trim().toLowerCase();
    if (!typed) setActive(-1);
    else if (budget) setActive(options.length > 0 ? 0 : -1);
    else setActive(options.findIndex((o) => o.label.toLowerCase() === typed));
  }, [text, options, budget]);

  const save = (value: string | null, label: string | null) => {
    if (budget) {
      if ((value ?? null) === (currentId ?? null)) onSave([]);
      else onSave([{ kind: 'budget', budgetId: value }], label);
      return;
    }
    // A typed name takes the spelling of an existing category (the server matches names exactly).
    const name = value === null ? null : (matching(all ?? [], value, (s) => s.name)?.name ?? value.trim()) || null;
    if ((name ?? '') === currentText) onSave([]);
    else onSave([{ kind: 'category', categoryName: name }]);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(options.length - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(-1, a - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const option = active >= 0 ? options[active] : null;
      if (option) save(option.value, option.label);
      else if (!budget) save(text, null);
      else if (!text.trim()) onCancel();
    }
  };

  const typedNew = !budget && text.trim() !== '' && all !== null && !matching(all, text, (s) => s.name);
  return (
    <>
      <label className="txt-popover-field">
        <Icon icon={budget ? 'DonutLarge' : 'Category'} size={20} />
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-label={budget ? t('common_budget') : t('common_category')}
          aria-expanded={options.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          placeholder={budget ? (currentText || t('web_table_budget_search')) : t('common_no_category')}
          autoComplete="off"
        />
      </label>
      {typedNew ? <div className="txt-popover-hint">{t('web_table_new_category')}</div> : null}
      <div className="txt-popover-list" role="listbox" id={listId} aria-label={budget ? t('common_budget') : t('common_category')}>
        {all === null ? <div className="txt-popover-hint" aria-busy="true"><span className="lp-spinner small" /></div> : null}
        {options.map((o, i) => (
          <button
            key={o.key}
            id={`${listId}-${i}`}
            type="button"
            role="option"
            aria-selected={i === active}
            className={`lp-menu-item txt-option${(o.value ?? null) === (budget ? currentId : currentText || null) ? ' current' : ''}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => save(o.value, o.label)}
          >
            {o.icon ? <Icon icon={o.icon} size={18} /> : null}
            <span className="grow ellipsis">{o.label}</span>
            {(o.value ?? null) === (budget ? currentId : currentText || null) ? <Icon icon="Check" size={18} /> : null}
          </button>
        ))}
      </div>
      <Footer hint={t('web_table_edit_hint')} />
    </>
  );
}

/** Tag chips with an input: Enter or a comma adds the typed tag, Enter in the empty field saves. */
function TagsEditor({ group, onSave, onCancel }: InlineEditorProps) {
  const source = useData();
  const current = cellValue(group, 'tags');
  const before = current.kind === 'tags' ? current.tags : [];
  const [tags, setTags] = useState<string[]>(before);
  const [text, setText] = useState('');
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const known = useRef<Suggestion[]>([]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => {
      source.firefly.autocompleteTags(text.trim()).then(
        (items) => {
          if (!alive) return;
          known.current = [...known.current, ...items];
          setSuggestions(items.filter((s) => !tags.some((tag) => tag.toLowerCase() === s.name.toLowerCase())).slice(0, 8));
          setActive(-1);
        },
        () => alive && setSuggestions([]),
      );
    }, 150);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [source, text, tags]);

  const add = (values: string[]) => {
    // A typed tag takes the spelling of an existing one.
    const named = values.map((v) => matching(known.current, v, (s) => s.name)?.name ?? v);
    setTags((list) => mergeTags(list, named));
    setText('');
  };
  const save = (list: string[]) => onSave(tagChanges(before, list));

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && suggestions.length) {
      e.preventDefault();
      setActive((a) => Math.min(suggestions.length - 1, a + 1));
    } else if (e.key === 'ArrowUp' && suggestions.length) {
      e.preventDefault();
      setActive((a) => Math.max(-1, a - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (active >= 0 && suggestions[active]) add([suggestions[active].name]);
      else if (text.trim()) add(parseTagInput(text));
      else save(tags);
    } else if (e.key === 'Backspace' && !text && tags.length) {
      setTags((list) => list.slice(0, -1));
    }
  };

  return (
    <>
      {tags.length ? (
        <div className="lp-chips txt-popover-chips">
          {tags.map((tag) => (
            <button key={tag} type="button" className="lp-chip has-icon txt-tag-chip" onClick={() => setTags((list) => list.filter((x) => x !== tag))} aria-label={t('editor_remove_tag', tag)} title={t('editor_remove_tag', tag)}>
              <span className="ellipsis">{tag}</span>
              <Icon icon="Close" size={16} />
            </button>
          ))}
        </div>
      ) : null}
      <label className="txt-popover-field">
        <Icon icon="Sell" size={20} />
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => {
            const value = e.target.value;
            if (value.includes(',')) add(parseTagInput(value));
            else setText(value);
          }}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-label={t('editor_tags_placeholder')}
          aria-expanded={suggestions.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          placeholder={t('editor_tags_placeholder')}
          autoComplete="off"
          autoCapitalize="none"
        />
      </label>
      <div className="txt-popover-list" role="listbox" id={listId} aria-label={t('common_tags')}>
        {suggestions.map((s, i) => (
          <button key={s.id ?? s.name} id={`${listId}-${i}`} type="button" role="option" aria-selected={i === active} className="lp-menu-item txt-option" onMouseDown={(e) => e.preventDefault()} onClick={() => add([s.name])}>
            <Icon icon="Sell" size={18} />
            <span className="grow ellipsis">{s.name}</span>
          </button>
        ))}
      </div>
      <Footer hint={t('web_table_tags_hint')}>
        <Button variant="text" onClick={onCancel}>
          {t('common_cancel')}
        </Button>
        <Button variant="text" onClick={() => save(text.trim() ? mergeTags(tags, parseTagInput(text)) : tags)}>
          {t('common_save')}
        </Button>
      </Footer>
    </>
  );
}

function Footer({ hint, children }: { hint: string; children?: ReactNode }) {
  return (
    <div className="txt-popover-footer">
      <span className="txt-popover-hint grow">{hint}</span>
      {children}
    </div>
  );
}
