/*
 * The transactions as a table on desktop (web only, ≥ 1100 px; narrower the Android list stays). Columns date,
 * description, counterparty, category, budget, tags and amount, with day separators and day totals while the rows
 * are in date order. Sorting reorders the LOADED rows only (the server pages newest first), and says so.
 *
 * - A row opens its detail in the pane beside the table (MasterDetail); the open row is highlighted.
 * - Category, budget and tags edit in place (InlineEditors) through updateTransactions([id], change), shown at once
 *   and rolled back with a snackbar when the server refuses. Cells of split groups whose splits differ open the detail.
 * - Checkboxes (shift-click for a range, the header box for every loaded row) select rows for the bulk actions
 *   (BulkActions); Esc clears the selection.
 * - Columns the width cannot hold are left out (tableLogic.visibleColumns), e.g. while a detail is open.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import type { BulkChange } from '@/domain/bulk';
import { FireflyError } from '@/domain/errors';
import type { TransactionGroup } from '@/domain/models';
import { counterpartyText, displayTitle, isSplit, totalAmount } from '@/domain/transactions';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import { useMasterDetail } from '@/ui/components/MasterDetail';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { SplitBadge } from '@/ui/components/Cards';
import { TransactionTypeIcon } from '@/ui/components/TransactionList';
import { useSnackbar } from '@/ui/components/Snackbar';
import { Button } from '@/ui/components/Buttons';
import { errorMessage } from '@/ui/components/errors';
import { Icon } from '@/ui/Icon';
import { formatDate, formatDateShort, formatDayHeader } from '@/format/date';
import { dateOf, today, yearOf } from '@/lib/dates';
import { language, t } from '@/i18n/i18n';
import { groupByDay, type TransactionDay } from './transactionsList';
import {
  applyChangeLocally, cellAction, cellValue, groupsByDay, nextSort, selectedInOrder, selectionState, selectRange,
  sortGroups, toggleSelected, visibleColumns, type ColumnKey, type EditableColumn, type SortKey, type SortState,
} from './tableLogic';
import { InlineEditor } from './InlineEditors';
import { BulkBar, BulkDialog, type BulkKind } from './BulkActions';
import './table.css';

export interface TransactionTableProps {
  /** The loaded groups in the server's order. */
  items: TransactionGroup[];
  /** More pages exist (sorting then covers only the loaded rows). */
  hasMore: boolean;
  /**
   * Loading every page for a sort over all transactions (the Firefly III API cannot sort them): the pages loaded and
   * in all, whether it runs, and its start and stop. Without it the note only says what is sorted.
   */
  allPages?: { page: number; totalPages: number; loading: boolean; failed: boolean; load: () => void; stop: () => void };
  /** Changes with the filters: the selection is cleared. */
  filterKey: string;
  /** The row whose detail is open beside the table. */
  current: string | null;
  /** Where the sticky header sits (below the top bar and the filters). */
  stickyTop: string;
  /** Shown instead of the table when nothing is loaded (e.g. after a bulk delete), keeping its dialogs open. */
  empty?: ReactNode;
}

/** An inline edit shown before the server confirms it. */
interface Override {
  group: TransactionGroup;
  /** The loaded group it replaces; a newer load of the row ends the override. */
  base: TransactionGroup;
  pending: boolean;
}

const COLUMN_LABEL: Record<ColumnKey, string> = {
  select: '',
  date: 'common_date',
  description: 'common_description',
  counterparty: 'web_table_col_counterparty',
  category: 'common_category',
  budget: 'common_budget',
  tags: 'common_tags',
  amount: 'common_amount',
};
/**
 * The most pages loaded to sort over all transactions (the API's page is 50 groups or fewer): a sort is meant for a
 * filtered list, not the whole history.
 */
export const MAX_SORT_PAGES = 40;

const SORTABLE: Partial<Record<ColumnKey, SortKey>> = { date: 'date', description: 'description', amount: 'amount' };

export function TransactionTable({ items, hasMore, filterKey, current, stickyTop, empty, allPages }: TransactionTableProps) {
  const navigate = useNavigate();
  const source = useData();
  const snackbar = useSnackbar();
  const md = useMasterDetail();
  const [sort, setSort] = useState<SortState | null>(null);
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  const [overrides, setOverrides] = useState<Map<string, Override>>(() => new Map());
  const [editing, setEditing] = useState<{ id: string; column: EditableColumn; anchor: HTMLElement } | null>(null);
  const [bulk, setBulk] = useState<{ kind: BulkKind; groups: TransactionGroup[] } | null>(null);

  // The width decides the columns (a detail beside the table makes it narrower).
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setWidth(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const columns = useMemo(() => visibleColumns(width || 1200), [width]);

  // New filters: nothing selected.
  useEffect(() => {
    setSelection(new Set());
    anchor.current = null;
  }, [filterKey]);

  // Overrides end once the row was loaded again after the write (or the row is gone).
  useEffect(() => {
    const loaded = new Set(items);
    setOverrides((prev) => {
      let next: Map<string, Override> | null = null;
      for (const [id, o] of prev) {
        if (!o.pending && !loaded.has(o.base)) {
          next ??= new Map(prev);
          next.delete(id);
        }
      }
      return next ?? prev;
    });
  }, [items]);

  const shown = useMemo(
    () =>
      items.map((g) => {
        const o = overrides.get(g.id);
        return o && (o.pending || o.base === g) ? o.group : g;
      }),
    [items, overrides],
  );
  const rows = useMemo(() => sortGroups(shown, sort, language()), [shown, sort]);
  const orderedIds = useMemo(() => rows.map((g) => g.id), [rows]);
  const sections: (TransactionDay | { date: null; groups: TransactionGroup[] })[] = useMemo(
    () => (groupsByDay(sort) ? groupByDay(rows) : [{ date: null, groups: rows }]),
    [rows, sort],
  );
  const selectedIds = selectedInOrder(selection, orderedIds);
  const headerState = selectionState(selection, orderedIds);

  // Esc clears the selection (not while a dialog or a cell editor has it).
  const hasSelection = selectedIds.length > 0;
  useEffect(() => {
    if (!hasSelection || bulk || editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      setSelection(new Set());
      anchor.current = null;
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [hasSelection, bulk, editing]);

  const open = (id: string) => void navigate(paths.transaction(id));

  const check = (id: string, shift: boolean) => {
    const checked = !selection.has(id);
    setSelection((sel) => (shift && anchor.current ? selectRange(sel, orderedIds, anchor.current, id, checked) : toggleSelected(sel, id)));
    anchor.current = id;
  };
  const checkAll = () => {
    setSelection(headerState === 'all' ? new Set() : new Set(orderedIds));
    anchor.current = null;
  };

  const closeEditor = (refocus: boolean) => {
    if (refocus) editing?.anchor.focus();
    setEditing(null);
  };

  const saveInline = async (group: TransactionGroup, changes: BulkChange[], budgetName?: string | null) => {
    closeEditor(true);
    if (changes.length === 0) return;
    const id = group.id;
    const base = items.find((g) => g.id === id) ?? group;
    const patched = changes.reduce((g, c) => applyChangeLocally(g, c, budgetName), group);
    setOverrides((m) => new Map(m).set(id, { group: patched, base, pending: true }));
    try {
      for (const change of changes) {
        const item = (await source.firefly.updateTransactions([id], change)).items[0];
        if (item?.status === 'failed') throw item.error ?? new FireflyError('server', 'failed', 0);
        if (item?.status === 'skipped' && item.reason === 'alreadyDeleted') throw new Error(t('web_table_inline_gone'));
        if (!item || item.status === 'cancelled') throw new FireflyError('server', 'cancelled', 0);
      }
      setOverrides((m) => {
        const o = m.get(id);
        return o ? new Map(m).set(id, { ...o, pending: false }) : m;
      });
    } catch (e) {
      setOverrides((m) => {
        const next = new Map(m);
        next.delete(id);
        return next;
      });
      snackbar.show(t('web_table_inline_failed', errorMessage(e)));
    }
  };

  const onBulkFinished = (keep: string[], done: string[]) => {
    setSelection(new Set(keep));
    anchor.current = null;
    if (bulk?.kind === 'delete' && current && done.includes(current)) md?.close();
  };

  const editingGroup = editing ? rows.find((g) => g.id === editing.id) : null;

  return (
    <div ref={wrapRef} className="txt-wrap">
      {items.length === 0 ? empty : null}
      {sort && items.length > 0 ? (
        <div className="txt-sortnote">
          <Icon icon="Info" size={18} />
          <span className="grow" aria-live="polite">
            {allPages?.loading
              ? t('web_table_sort_loading', allPages.page, Math.min(allPages.totalPages, MAX_SORT_PAGES))
              : !hasMore
                ? t('web_table_sorted_note_all', rows.length)
                : allPages && allPages.page >= MAX_SORT_PAGES
                  ? t('web_table_sorted_note_capped', rows.length)
                  : t('web_table_sorted_note', rows.length)}
          </span>
          {allPages?.loading ? (
            <Button variant="text" onClick={allPages.stop}>
              {t('web_table_bulk_stop')}
            </Button>
          ) : hasMore && allPages && allPages.page < MAX_SORT_PAGES ? (
            <Button variant="text" icon={allPages.failed ? 'Refresh' : 'SwapVert'} onClick={allPages.load}>
              {t(allPages.failed ? 'web_table_sort_all_retry' : 'web_table_sort_all')}
            </Button>
          ) : null}
          <Button variant="text" onClick={() => setSort(null)}>
            {t('web_table_sort_reset')}
          </Button>
        </div>
      ) : null}
      <table hidden={items.length === 0} className="txt-table" aria-label={t('common_transactions')} style={{ '--txt-sticky-top': stickyTop } as React.CSSProperties}>
        <colgroup>
          {columns.map((c) => (
            <col key={c} className={`txt-col-${c}`} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((c) =>
              c === 'select' ? (
                <th key={c} className="txt-select" scope="col">
                  <HeaderCheckbox state={headerState} onChange={checkAll} />
                </th>
              ) : (
                <HeaderCell key={c} column={c} sort={sort} onSort={(key) => setSort((s) => nextSort(s, key))} />
              ),
            )}
          </tr>
        </thead>
        {sections.map((section) => (
          <tbody key={section.date ?? 'all'}>
            {section.date !== null ? <DayRow day={section as TransactionDay} span={columns.length} /> : null}
            {section.groups.map((group) => (
              <Row
                key={group.id}
                group={group}
                columns={columns}
                checked={selection.has(group.id)}
                current={group.id === current}
                showYear={!groupsByDay(sort)}
                pending={overrides.get(group.id)?.pending ?? false}
                onCheck={(shift) => check(group.id, shift)}
                onOpen={() => open(group.id)}
                onEdit={(column, el) => setEditing((e) => (e && e.id === group.id && e.column === column ? null : { id: group.id, column, anchor: el }))}
              />
            ))}
          </tbody>
        ))}
      </table>

      {selectedIds.length > 0 ? (
        <BulkBar
          count={selectedIds.length}
          onClear={() => {
            setSelection(new Set());
            anchor.current = null;
          }}
          onAction={(kind) => setBulk({ kind, groups: rows.filter((g) => selection.has(g.id)) })}
        />
      ) : null}

      {editing && editingGroup ? (
        <InlineEditor
          anchor={editing.anchor}
          column={editing.column}
          group={editingGroup}
          onSave={(changes, budgetName) => void saveInline(editingGroup, changes, budgetName)}
          onCancel={() => closeEditor(true)}
        />
      ) : null}

      {bulk ? <BulkDialog kind={bulk.kind} groups={bulk.groups} onFinished={onBulkFinished} onDismiss={() => setBulk(null)} /> : null}
    </div>
  );
}

function HeaderCheckbox({ state, onChange }: { state: 'none' | 'some' | 'all'; onChange: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return <input ref={ref} type="checkbox" className="lp-checkbox" checked={state === 'all'} onChange={onChange} aria-label={t('web_table_select_all')} title={t('web_table_select_all')} />;
}

function HeaderCell({ column, sort, onSort }: { column: ColumnKey; sort: SortState | null; onSort: (key: SortKey) => void }) {
  const key = SORTABLE[column];
  const label = t(COLUMN_LABEL[column]);
  const className = `txt-${column}`;
  if (!key) {
    return (
      <th scope="col" className={className}>
        {label}
      </th>
    );
  }
  // The server's order is newest first: the date column is sorted then too.
  const dir = sort?.key === key ? sort.dir : !sort && key === 'date' ? 'desc' : null;
  return (
    <th scope="col" className={className} aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none'}>
      <button type="button" className={`txt-sort${dir ? ' active' : ''}`} onClick={() => onSort(key)}>
        <span>{label}</span>
        <Icon icon={dir === 'asc' ? 'ArrowUpward' : dir === 'desc' ? 'ArrowDownward' : 'SwapVert'} size={16} />
      </button>
    </th>
  );
}

/** "Dnes … Bilance dne: -1 895,90 Kč": the day and its net sum, one amount per currency. */
function DayRow({ day, span }: { day: TransactionDay; span: number }) {
  const money = useMoneyString();
  const description = t('tx_day_net', day.net.map((m) => money(m.amount, m.currency, true)).join(', '));
  return (
    <tr className="txt-day">
      <td colSpan={span}>
        <div className="txt-day-inner">
          <h2 className="txt-day-title">{formatDayHeader(day.date, today())}</h2>
          {day.net.length > 0 ? (
            <span className="txt-day-net">
              <span className="sr-only">{description}</span>
              <span aria-hidden className="row" style={{ gap: 8 }}>
                {day.net.map((m) => (
                  <MoneyText key={m.currency.code} amount={m.amount} currency={m.currency} colorBySign showPlusSign className="amount-small" />
                ))}
              </span>
            </span>
          ) : null}
        </div>
      </td>
    </tr>
  );
}

interface RowProps {
  group: TransactionGroup;
  columns: ColumnKey[];
  checked: boolean;
  current: boolean;
  /** Dates with the year when they are not grouped under day separators (other years only). */
  showYear: boolean;
  pending: boolean;
  onCheck: (shift: boolean) => void;
  onOpen: () => void;
  onEdit: (column: EditableColumn, anchor: HTMLElement) => void;
}

function Row({ group, columns, checked, current, showYear, pending, onCheck, onOpen, onEdit }: RowProps) {
  const first = group.splits[0];
  const title = displayTitle(group);
  const date = dateOf(first.date);
  const foreign = first.foreignAmount && first.foreignCurrency && !first.foreignAmount.eq(0) ? first : null;
  const onRowClick = (e: MouseEvent<HTMLTableRowElement>) => {
    if ((e.target as HTMLElement).closest('button, input, a, label, [role="dialog"], .txt-select')) return;
    onOpen();
  };
  const cell = (c: ColumnKey) => {
    switch (c) {
      case 'select':
        return (
          <td
            key={c}
            className="txt-select"
            onMouseDown={(e) => e.shiftKey && e.preventDefault()}
            onClick={(e) => {
              if ((e.target as HTMLElement).tagName !== 'INPUT') onCheck(e.shiftKey);
            }}
          >
            <input
              type="checkbox"
              className="lp-checkbox"
              checked={checked}
              onChange={() => undefined}
              onClick={(e) => {
                e.stopPropagation();
                onCheck(e.shiftKey);
              }}
              aria-label={t('web_table_select_row', title)}
            />
          </td>
        );
      case 'date':
        return (
          <td key={c} className="txt-date tnum">
            {showYear && yearOf(date) !== yearOf(today()) ? formatDate(date) : formatDateShort(date)}
          </td>
        );
      case 'description':
        return (
          <td key={c} className="txt-description">
            <button type="button" className="txt-open" onClick={onOpen} aria-label={`${title}, ${t('common_open_detail')}`} aria-current={current ? 'true' : undefined}>
              <TransactionTypeIcon type={first.type} size={28} />
              <span className="txt-open-title">{title}</span>
              {isSplit(group) ? <SplitBadge count={group.splits.length} /> : null}
            </button>
          </td>
        );
      case 'counterparty': {
        const text = counterpartyText(first) ?? '';
        return (
          <td key={c} className="txt-counterparty" title={text}>
            <span className="ellipsis">{text}</span>
          </td>
        );
      }
      case 'category':
      case 'budget':
      case 'tags':
        return (
          <td key={c} className={`txt-${c} txt-edit-cell`}>
            <EditableCell group={group} column={c} onEdit={onEdit} onOpen={onOpen} />
          </td>
        );
      case 'amount':
        return (
          <td key={c} className="txt-amount">
            <MoneyText amount={totalAmount(group)} currency={first.currency} type={first.type} className="amount-small txt-amount-main" />
            {foreign && !isSplit(group) ? <MoneyText amount={foreign.foreignAmount!} currency={foreign.foreignCurrency!} className="body-small" color="var(--on-surface-variant)" /> : null}
          </td>
        );
    }
  };
  return (
    <tr className={`txt-row${checked ? ' checked' : ''}${current ? ' current' : ''}${pending ? ' pending' : ''}`} onClick={onRowClick}>
      {columns.map(cell)}
    </tr>
  );
}

const MANY_LABEL: Record<EditableColumn, string> = { category: 'common_multiple_categories', budget: 'web_table_multiple_budgets', tags: 'web_table_multiple_tags' };
const EDIT_TITLE: Record<EditableColumn, string> = { category: 'web_table_edit_category', budget: 'web_table_edit_budget', tags: 'web_table_edit_tags' };
const NONE_LABEL: Record<EditableColumn, string> = { category: 'common_no_category', budget: 'common_no_budget', tags: 'web_table_no_tags' };

function EditableCell({ group, column, onEdit, onOpen }: { group: TransactionGroup; column: EditableColumn; onEdit: RowProps['onEdit']; onOpen: () => void }) {
  const value = cellValue(group, column);
  const action = cellAction(group, column);
  const label = t(COLUMN_LABEL[column]);
  if (value.kind === 'na') {
    return (
      <span className="txt-cell-na" aria-label={t('web_table_cell_budget_na', label)} title={t('web_table_cell_budget_na', label)}>
        –
      </span>
    );
  }
  let text: string;
  let content;
  if (value.kind === 'many') {
    text = t(MANY_LABEL[column]);
    content = <span className="txt-cell-many ellipsis">{text}</span>;
  } else if (value.kind === 'one') {
    text = value.text;
    content = <span className="ellipsis">{text}</span>;
  } else if (value.kind === 'tags' && value.tags.length > 0) {
    text = value.tags.join(', ');
    content = (
      <span className="txt-taglist">
        {value.tags.map((tag) => (
          <span key={tag} className="txt-tag">
            {tag}
          </span>
        ))}
      </span>
    );
  } else {
    text = t(NONE_LABEL[column]);
    content = <span className="txt-cell-none">–</span>;
  }
  // The name is the value ("Kategorie: Potraviny"); the title, also its description, says what a click does.
  const aria = action === 'edit' ? t('web_table_cell_edit', label, text) : t('web_table_cell_open', label, text);
  return (
    <button
      type="button"
      className={`txt-cell-btn${action === 'detail' ? ' opens-detail' : ''}`}
      aria-label={aria}
      title={action === 'edit' ? `${text} · ${t(EDIT_TITLE[column])}` : aria}
      aria-haspopup={action === 'edit' ? 'dialog' : undefined}
      onClick={(e) => (action === 'edit' ? onEdit(column, e.currentTarget) : onOpen())}
    >
      {content}
      <Icon icon={action === 'edit' ? 'Edit' : 'OpenInNew'} size={16} className="txt-cell-icon" />
    </button>
  );
}
