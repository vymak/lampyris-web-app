/*
 * The app's own date field (web only), in place of the browser's <input type="date">, whose look and keyboard differ
 * between browsers. TextField renders it for type="date", so every form gets it with the same props.
 *
 * The date is typed in the UI language's format ("18. 12. 2026" / "Dec 18, 2026", ISO also works) or picked from a
 * calendar in the Material 3 style (the Android DatePicker): a non-modal popup below the field with month arrows, a
 * year list, Today, and the keyboard of an ARIA date grid. The value stays an ISO LocalDate string ('' = no date).
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { language, t } from '@/i18n/i18n';
import { formatDate, formatDateLongWithWeekday, formatMonthYear, weekdayName, weekdayNameShort } from '@/format/date';
import { type LocalDate, isValidLocalDate, parts, today, yearMonthOf, localDate, lengthOfMonth } from '@/lib/dates';
import { IconButton } from './Buttons';
import { FieldFrame, type TextFieldProps } from './Fields';
import { clampDate, inRange, isFinishedDate, monthGrid, moveFocus, parseTypedDate, weekdayOrder, yearRange } from './dateFieldLogic';

const english = () => language() === 'en';

export function DateField({ label, value, onChange, leadingIcon, supportingText, error, disabled, className, labelBackground, min, max, onFocus, onBlur, id: _id, type: _type, trailing: _trailing, suffix: _suffix, placeholder: _placeholder, ...rest }: TextFieldProps) {
  /** The text being typed; null shows the value in the app's format. */
  const [draft, setDraft] = useState<string | null>(null);
  /** A typed text that was no date when the field was left: the field shows the value again and says so. */
  const [rejected, setRejected] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const minDate = typeof min === 'string' ? min : null;
  const maxDate = typeof max === 'string' ? max : null;
  const shown = draft ?? (isValidLocalDate(value) ? formatDate(value) : value);
  const read = (text: string) => parseTypedDate(text, english(), parts(today()).year);
  const ownError = rejected
    ? isValidLocalDate(value)
      ? t('web_date_rejected_kept', rejected, formatDate(value))
      : t('web_date_rejected', rejected, formatDate(today()))
    : null;

  // What the form holds is always what the field shows once it is left: a date reaches the form while typing only
  // when it is finished (a four-digit year), the rest when the field is left; text that is no date is not kept.
  const typed = (text: string) => {
    setDraft(text);
    setRejected(null);
    if (text.trim() === '') {
      onChange('');
      return;
    }
    const date = read(text);
    if (date && isFinishedDate(text) && date !== value) onChange(date);
  };

  const commit = () => {
    if (draft == null) return;
    setDraft(null);
    if (draft.trim() === '') return;
    const date = read(draft);
    if (date) {
      if (date !== value) onChange(date);
    } else {
      setRejected(draft.trim());
    }
  };

  const pick = (date: LocalDate) => {
    setDraft(null);
    setRejected(null);
    onChange(date);
    setOpen(false);
    inputRef.current?.focus();
  };

  return (
    <FieldFrame
      label={label}
      leadingIcon={leadingIcon}
      supportingText={supportingText}
      error={error ?? ownError}
      filled
      disabled={disabled}
      className={`${className ?? ''} lp-date-field`}
      labelBackground={labelBackground}
      boxRef={boxRef}
      trailing={
        <IconButton
          icon="CalendarMonth"
          label={t('web_date_choose')}
          tone="on-surface"
          disabled={disabled}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        />
      }
    >
      {(id, describedBy) => (
        <>
          <input
            id={id}
            ref={inputRef}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            value={shown}
            disabled={disabled}
            placeholder={t('web_date_format')}
            aria-invalid={error || ownError ? true : undefined}
            aria-describedby={describedBy}
            {...rest}
            onChange={(e) => typed(e.target.value)}
            onKeyDown={(e) => {
              // Enter reads a typed date first; a second Enter submits the form (else it would go with the old value).
              if (e.key === 'Enter' && draft != null) {
                e.preventDefault();
                commit();
                return;
              }
              rest.onKeyDown?.(e);
              // Alt+↓ opens the calendar, as on a native date or select field.
              if (e.altKey && e.key === 'ArrowDown') {
                e.preventDefault();
                setOpen(true);
              }
            }}
            onFocus={onFocus}
            onBlur={(e) => {
              commit();
              onBlur?.(e);
            }}
          />
          {open ? (
            <CalendarPopup
              anchor={boxRef.current}
              label={label ?? t('web_date_choose')}
              value={isValidLocalDate(value) ? value : null}
              min={minDate}
              max={maxDate}
              onPick={pick}
              onClose={(refocus) => {
                setOpen(false);
                if (refocus) inputRef.current?.focus();
              }}
            />
          ) : null}
        </>
      )}
    </FieldFrame>
  );
}

const POPUP_WIDTH = 328;

function popupPosition(anchor: HTMLElement | null, height: number): CSSProperties {
  if (!anchor) return { top: 80, left: 16 };
  const r = anchor.getBoundingClientRect();
  const width = Math.min(POPUP_WIDTH, window.innerWidth - 16);
  const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
  const below = r.bottom + 4;
  const top = below + height > window.innerHeight - 8 && r.top - 4 - height > 8 ? r.top - 4 - height : below;
  return { top: Math.max(8, top), left, width };
}

interface CalendarPopupProps {
  anchor: HTMLElement | null;
  label: string;
  value: LocalDate | null;
  min: string | null;
  max: string | null;
  onPick: (date: LocalDate) => void;
  onClose: (refocus: boolean) => void;
}

function CalendarPopup({ anchor, label, value, min, max, onPick, onClose }: CalendarPopupProps) {
  const ref = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLTableElement>(null);
  const yearsRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const sundayFirst = english();
  const now = today();
  const [focus, setFocus] = useState<LocalDate>(() => clampDate(value ?? now, min, max));
  const [showYears, setShowYears] = useState(false);
  const [style, setStyle] = useState<CSSProperties>(() => popupPosition(anchor, 360));
  const moved = useRef(false);

  // Below the field (above it when there is no room), following it while the page or a pane scrolls.
  useLayoutEffect(() => {
    const place = () => setStyle(popupPosition(anchor, ref.current?.offsetHeight ?? 360));
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchor, showYears]);

  // Esc closes the calendar only (not the dialog or pane around the field); a click outside closes it too.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target) || anchor?.contains(target)) return;
      onClose(false);
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDown, true);
    };
  }, [anchor, onClose]);

  // The focused day takes the keyboard focus (on opening too, so the arrows work at once).
  useEffect(() => {
    if (showYears) {
      yearsRef.current?.querySelector<HTMLElement>('[aria-current="true"], [aria-selected="true"]')?.scrollIntoView({ block: 'center' });
      yearsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
      return;
    }
    gridRef.current?.querySelector<HTMLElement>(`[data-date="${focus}"]`)?.focus({ preventScroll: moved.current });
    moved.current = true;
  }, [focus, showYears]);

  const month = yearMonthOf(focus);
  const { year: focusYear, month: focusMonth } = parts(focus);
  const shiftMonth = (delta: number) => {
    const total = focusYear * 12 + (focusMonth - 1) + delta;
    const y = Math.floor(total / 12);
    const m = (total % 12) + 1;
    setFocus(clampDate(localDate(y, m, Math.min(parts(focus).day, lengthOfMonth(y, m))), min, max));
  };
  const prevDisabled = !!min && isValidLocalDate(min) && yearMonthOf(min) >= month;
  const nextDisabled = !!max && isValidLocalDate(max) && yearMonthOf(max) <= month;

  const onGridKey = (e: KeyboardEvent<HTMLTableElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (inRange(focus, min, max)) onPick(focus);
      return;
    }
    const next = moveFocus(focus, e.key, e.shiftKey, sundayFirst);
    if (!next) return;
    e.preventDefault();
    setFocus(clampDate(next, min, max));
  };

  return createPortal(
    <div ref={ref} className="lp-datepicker" role="dialog" aria-modal="false" aria-label={label} style={style}>
      <div className="lp-datepicker-head">
        <button
          type="button"
          className="lp-datepicker-title"
          aria-expanded={showYears}
          aria-label={t('web_date_choose_year', formatMonthYear(month, true))}
          onClick={() => setShowYears((s) => !s)}
        >
          <span id={titleId} aria-live="polite">{formatMonthYear(month, true)}</span>
          <span className={`lp-datepicker-caret${showYears ? ' up' : ''}`} aria-hidden>▾</span>
        </button>
        {!showYears ? (
          <span className="row">
            <IconButton icon="ChevronLeft" label={t('web_date_prev_month')} tone="on-surface" disabled={prevDisabled} onClick={() => shiftMonth(-1)} />
            <IconButton icon="ChevronRight" label={t('web_date_next_month')} tone="on-surface" disabled={nextDisabled} onClick={() => shiftMonth(1)} />
          </span>
        ) : null}
      </div>

      {showYears ? (
        <div ref={yearsRef} className="lp-datepicker-years" role="listbox" aria-label={t('web_date_year')}>
          {yearRange(parts(now).year, min, max).map((y) => (
            <button
              key={y}
              type="button"
              role="option"
              className="lp-datepicker-year"
              aria-selected={y === focusYear}
              aria-current={y === parts(now).year ? 'true' : undefined}
              onClick={() => {
                const d = parts(focus);
                setFocus(clampDate(localDate(y, d.month, Math.min(d.day, lengthOfMonth(y, d.month))), min, max));
                setShowYears(false);
              }}
            >
              {y}
            </button>
          ))}
        </div>
      ) : (
        <table ref={gridRef} className="lp-datepicker-grid" role="grid" aria-labelledby={titleId} onKeyDown={onGridKey}>
          <thead>
            <tr>
              {weekdayOrder(sundayFirst).map((d) => (
                <th key={d} scope="col" abbr={weekdayName(d)}>
                  {weekdayNameShort(d).slice(0, 2)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {monthGrid(focus, sundayFirst).map((week, i) => (
              <tr key={i}>
                {week.map((day, j) =>
                  day ? (
                    <td key={day} role="gridcell" aria-selected={day === value}>
                      <button
                        type="button"
                        data-date={day}
                        tabIndex={day === focus ? 0 : -1}
                        className={`lp-datepicker-day${day === value ? ' selected' : ''}${day === now ? ' today' : ''}`}
                        aria-label={formatDateLongWithWeekday(day)}
                        aria-current={day === now ? 'date' : undefined}
                        disabled={!inRange(day, min, max)}
                        onClick={() => onPick(day)}
                      >
                        {parts(day).day}
                      </button>
                    </td>
                  ) : (
                    <td key={`e${j}`} />
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="lp-datepicker-actions">
        <button type="button" className="lp-btn text" disabled={!inRange(now, min, max)} onClick={() => onPick(now)}>
          {t('common_today')}
        </button>
        <button type="button" className="lp-btn text" onClick={() => onClose(true)}>
          {t('common_cancel')}
        </button>
      </div>
    </div>,
    document.body,
  );
}
