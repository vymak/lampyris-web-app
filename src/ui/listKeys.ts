/*
 * ↑/↓ between the rows of a list or table (web only): the focus moves to the previous or next row's main button,
 * Enter then opens it (the button's own behaviour). Attach rowArrowKeys to the list's container as onKeyDown.
 */
import type { KeyboardEvent } from 'react';
import { isTypingTarget, moveIndex } from './hotkeys';

/** A row: a table row of the transaction table or a list item button. */
export const ROW_SELECTOR = 'tr.txt-row, .lp-list > .lp-list-item';

/** The main button of a row of the other lists (accounts, budgets, rules …), marked with data-row. */
export const LIST_ROW_SELECTOR = '[data-row]';

/** The element of [row] that takes the focus: the row itself when it is a button, else its "open" button. */
function focusTarget(row: Element): HTMLElement | null {
  if (row.matches('button, a[href], [tabindex]')) return (row as HTMLElement).matches(':disabled') ? null : (row as HTMLElement);
  return row.querySelector<HTMLElement>('.txt-open, button, a[href]');
}

/** The rows of [container] in document order. */
export function rowsOf(container: Element, selector = ROW_SELECTOR): Element[] {
  return [...container.querySelectorAll(selector)];
}

/** Focuses the first row of [container]; false when it has none. */
export function focusFirstRow(container: Element | null, selector = ROW_SELECTOR): boolean {
  const first = container ? rowsOf(container, selector)[0] : undefined;
  const target = first ? focusTarget(first) : null;
  target?.focus();
  return !!target;
}

/** onKeyDown of a list container: ↑/↓ move the focus between rows (not while typing or inside a popup). */
export function rowArrowKeys(e: KeyboardEvent<HTMLElement>, selector = ROW_SELECTOR): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented) return;
  const target = e.target as HTMLElement;
  if (isTypingTarget(target) || target.closest('[role="dialog"], [role="listbox"], [role="menu"]')) return;
  const rows = rowsOf(e.currentTarget, selector);
  const current = rows.findIndex((row) => row === target || row.contains(target));
  if (current < 0) return;
  const next = moveIndex(current, e.key === 'ArrowDown' ? 1 : -1, rows.length);
  const el = focusTarget(rows[next]);
  if (!el) return;
  e.preventDefault();
  el.focus();
  el.scrollIntoView?.({ block: 'nearest' });
}
