/*
 * The parts of the budget planning: the expected income, the table of months (wide), the list of one month (narrow),
 * the notes below them and the confirmation that lists every change.
 */
import { useState, type KeyboardEvent } from 'react';
import { updateSettings, useSettings } from '@/data/settings';
import type { Currency } from '@/domain/models';
import type { Period } from '@/domain/period';
import { isAmountExpression } from '@/format/amountExpression';
import { formatMonthYear, monthName } from '@/format/date';
import { formatNumber } from '@/format/money';
import { t } from '@/i18n/i18n';
import { monthOf, yearOf, type LocalDate } from '@/lib/dates';
import { type Big, ZERO, decimalOrNull, sum } from '@/lib/decimal';
import { amountErrorText } from '@/screens/budgets/BudgetLimitDialog';
import { parseAmountInput } from '@/screens/budgets/budgetLimit';
import { fractionOf } from '@/screens/budgets/budgetModels';
import { BudgetProgressBar } from '@/ui/charts/Progress';
import { Button } from '@/ui/components/Buttons';
import { Card } from '@/ui/components/Cards';
import { Dialog } from '@/ui/components/Dialogs';
import { TextField } from '@/ui/components/Fields';
import { MoneyText, useHideAmounts, useMoneyString } from '@/ui/components/Money';
import type { PlanData } from './planData';
import { cellKey, cellValue, limitText, plannedTotal, type PlanChange, type PlanEdits, type PlanPast, type PlanRow } from './planLogic';

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "leden", in another year than now "leden 2027". */
export function monthLabel(month: Period, today: LocalDate): string {
  return yearOf(month.start) === yearOf(today) ? monthName(monthOf(month.start)) : formatMonthYear(month.start);
}

/** "září – listopad": the months both averages are made of. */
export function averageMonths(data: PlanData): string {
  const whole = data.past.slice(0, -1);
  return `${monthName(monthOf(whole[0].start))} – ${monthName(monthOf(whole[whole.length - 1].start))}`;
}

/** The income the plan counts with: the user's own number, else the average; null without both. */
function useIncome(data: PlanData): { own: Big | null; income: Big | null } {
  const stored = decimalOrNull(useSettings().plannedIncome);
  const own = stored?.gt(0) ? stored : null;
  return { own, income: own ?? data.averageIncome };
}

export function IncomeCard({ data }: { data: PlanData }) {
  const hidden = useHideAmounts();
  const money = useMoneyString();
  const { primary, averageIncome: average } = data;
  const { own, income } = useIncome(data);
  /** Only while typing; otherwise the field shows what the plan counts with. */
  const [text, setText] = useState<string | null>(null);
  const input = text === null ? null : parseAmountInput(text, primary.decimals);
  // The text is only kept while typing, when an unfinished calculation is no error yet.
  const error = input && input.kind !== 'valid' && input.kind !== 'blank' && !isAmountExpression(text ?? '') ? amountErrorText(input) : null;
  return (
    <Card>
      <div className={`stack gap-4${hidden ? ' plan-masked' : ''}`}>
        <TextField
          labelBackground="var(--surface-container)"
          label={t('web_plan_income')}
          value={text ?? (income ? limitText(income, primary) : '')}
          suffix={primary.symbol}
          inputMode="decimal"
          autoComplete="off"
          error={error}
          supportingText={average ? t('web_plan_income_average', averageMonths(data), money(average, primary)) : t('web_plan_income_unknown')}
          onChange={(v) => {
            setText(v);
            const typed = parseAmountInput(v, primary.decimals);
            if (typed.kind === 'valid') updateSettings({ plannedIncome: typed.amount.toString() });
            else if (typed.kind === 'blank') updateSettings({ plannedIncome: null });
          }}
          onBlur={() => setText(null)}
        />
        {own && average && !own.eq(average) ? (
          <div>
            <Button variant="text" icon="Undo" onClick={() => updateSettings({ plannedIncome: null })}>{t('web_plan_income_use_average')}</Button>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

/** A table amount: whole units, the currency is in the caption (or beside the name when it is not the primary one). */
function AmountWhole({ amount, currency }: { amount: Big; currency: Currency }) {
  const hidden = useHideAmounts();
  return hidden ? <MoneyText amount={amount} currency={currency} /> : <span className="tnum">{formatNumber(amount, 0)}</span>;
}

interface Editing {
  edits: PlanEdits;
  busy: boolean;
  onEdit: (key: string, text: string) => void;
  onCommit: (row: PlanRow, month: Period) => void;
  /** Key of the cell being typed in. */
  typing: string | null;
  onTyping: (key: string | null) => void;
}

/** A calculation still being typed ("120+") is no error yet, like in every amount field. */
export const isUnfinished = (key: string, edits: PlanEdits, typing: string | null) => key === typing && isAmountExpression(edits.get(key) ?? '');

/** Enter and the arrows go to the same month of the next or previous budget. */
function moveInColumn(e: KeyboardEvent<HTMLInputElement>) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' || e.key === 'Enter' ? 1 : 0;
  if (!step) return;
  e.preventDefault();
  const column = [...document.querySelectorAll<HTMLInputElement>(`input[data-plan-month="${e.currentTarget.dataset.planMonth}"]`)];
  const next = column[column.indexOf(e.currentTarget) + step];
  if (next) {
    next.focus();
    next.select();
  } else if (e.key === 'Enter') e.currentTarget.blur();
}

function LimitCell({ row, month, edits, busy, onEdit, onCommit, typing, onTyping }: Editing & { row: PlanRow; month: Period }) {
  const hidden = useHideAmounts();
  const cell = row.cells.get(month.start);
  if (!cell) return null;
  if (cell.kind === 'covered') {
    return (
      <span className="plan-covered">
        <AmountWhole amount={cell.amount} currency={row.currency} /> *
      </span>
    );
  }
  const key = cellKey(row.id, month);
  const value = cellValue(row, month, edits);
  return (
    <input
      className={`plan-input${value.changed ? ' changed' : ''}`}
      data-plan-month={month.start}
      value={edits.get(key) ?? (cell.amount ? limitText(cell.amount, row.currency) : '')}
      placeholder={cell.auto ? t('web_plan_auto', hidden ? '•••' : limitText(cell.auto, row.currency)) : t('web_plan_no_limit')}
      aria-label={t('web_plan_limit_of', row.name, formatMonthYear(month.start), row.currency.code)}
      aria-invalid={value.problem && !isUnfinished(key, edits, typing) ? true : undefined}
      disabled={busy}
      inputMode="decimal"
      autoComplete="off"
      onChange={(e) => onEdit(key, e.target.value)}
      onFocus={() => onTyping(key)}
      onBlur={() => {
        onTyping(null);
        onCommit(row, month);
      }}
      onKeyDown={moveInColumn}
    />
  );
}

function PastCell({ past, currency }: { past: PlanPast; currency: Currency }) {
  return (
    <>
      <div className="plan-past">
        <AmountWhole amount={past.spent} currency={currency} />
        {past.limit ? (
          <span className="on-surface-variant">
            {' / '}
            <AmountWhole amount={past.limit} currency={currency} />
          </span>
        ) : null}
      </div>
      {past.limit ? <BudgetProgressBar fraction={fractionOf(past.spent, past.limit)} height={4} label={t('common_spent')} /> : null}
    </>
  );
}

/** The current month's spending under its limit. */
function SpentSoFar({ row }: { row: PlanRow }) {
  const money = useMoneyString();
  return <div className="body-small on-surface-variant plan-spent">{t('web_plan_spent_so_far', money(row.past[row.past.length - 1].spent, row.currency))}</div>;
}

export function PlanTable({ data, months, selected, today, onSelect, ...editing }: Editing & {
  data: PlanData;
  months: Period[];
  selected: Period;
  today: LocalDate;
  onSelect: (month: Period) => void;
}) {
  const hidden = useHideAmounts();
  const { income } = useIncome(data);
  const { primary, rows } = data;
  const { edits } = editing;
  const past = data.past.map((month, index) => ({ month, index })).filter((p) => p.month.end < months[0].start);
  const inPrimary = rows.filter((r) => r.currency.code === primary.code);
  // The oldest months make way on a smaller window (plan.css).
  const pastClass = (i: number) => `plan-past-col left-${past.length - i}`;
  return (
    <div className="plan-scroll">
      <table className={`plan-table${hidden ? ' plan-masked' : ''}`}>
        <caption className="body-small">{t('web_plan_caption', primary.symbol || primary.code)}</caption>
        <thead>
          <tr>
            <th scope="col">{t('common_budget')}</th>
            {past.map((p, i) => (
              <th key={p.month.start} scope="col" className={pastClass(i)}>
                {capitalize(monthLabel(p.month, today))}
                {p.month.end >= today ? <span className="plan-running">{t('web_plan_running')}</span> : null}
              </th>
            ))}
            {months.map((m) => (
              <th key={m.start} scope="col" className="plan-month-col">
                <button type="button" className="plan-month" aria-pressed={m.start === selected.start} aria-label={t('web_plan_select_month', formatMonthYear(m.start))} onClick={() => onSelect(m)}>
                  {capitalize(monthLabel(m, today))}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">
                <span className="plan-name" title={row.name}>
                  {row.name}
                  {row.currency.code !== primary.code ? ` (${row.currency.symbol || row.currency.code})` : ''}
                </span>
              </th>
              {past.map((p, i) => (
                <td key={p.month.start} className={pastClass(i)}>
                  <PastCell past={row.past[p.index]} currency={row.currency} />
                </td>
              ))}
              {months.map((m) => (
                <td key={m.start}>
                  <LimitCell row={row} month={m} {...editing} />
                  {m.start <= today ? <SpentSoFar row={row} /> : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">{t('common_total')}</th>
            {past.map((p, i) => (
              <td key={p.month.start} className={pastClass(i)}>
                <AmountWhole amount={sum(inPrimary.map((r) => r.past[p.index].spent))} currency={primary} />
                <span className="on-surface-variant">
                  {' / '}
                  <AmountWhole amount={sum(inPrimary.map((r) => r.past[p.index].limit ?? ZERO))} currency={primary} />
                </span>
              </td>
            ))}
            {months.map((m) => (
              <td key={m.start}>
                <AmountWhole amount={plannedTotal(rows, m, edits, primary)} currency={primary} />
              </td>
            ))}
          </tr>
          {income ? (
            <tr className="plan-left">
              <th scope="row">{t('web_plan_left')}</th>
              {past.map((p, i) => (
                <td key={p.month.start} className={pastClass(i)} />
              ))}
              {months.map((m) => {
                const left = income.minus(plannedTotal(rows, m, edits, primary));
                return (
                  <td key={m.start} style={{ color: left.lt(0) ? 'var(--expense)' : 'var(--income)' }}>
                    <AmountWhole amount={left} currency={primary} />
                  </td>
                );
              })}
            </tr>
          ) : null}
        </tfoot>
      </table>
    </div>
  );
}

/** The narrow window: the budgets of one month with their fields and what they cost before. */
export function PlanList({ data, month, ...editing }: Editing & { data: PlanData; month: Period }) {
  const hidden = useHideAmounts();
  const money = useMoneyString();
  const { income } = useIncome(data);
  const { primary, rows, past } = data;
  const total = plannedTotal(rows, month, editing.edits, primary);
  const running = month.start === past[past.length - 1].start;
  return (
    <Card padding="none">
      <ul className={`plan-list${hidden ? ' plan-masked' : ''}`}>
        {rows.map((row) => {
          const last = row.past[row.past.length - 2];
          return (
            <li key={row.id} className="plan-item">
              <span className="stack" style={{ minWidth: 0 }}>
                <span className="body-large ellipsis">{row.name}</span>
                <span className="body-small on-surface-variant">{t('web_plan_month_cost', capitalize(monthName(monthOf(last.month.start))), money(last.spent, row.currency))}</span>
                {row.average ? <span className="body-small on-surface-variant">{t('web_plan_average', money(row.average, row.currency))}</span> : null}
                {running ? <SpentSoFar row={row} /> : null}
              </span>
              <LimitCell row={row} month={month} {...editing} />
            </li>
          );
        })}
        <li className="plan-item total">
          <span>{t('common_total')}</span>
          <MoneyText amount={total} currency={primary} />
        </li>
        {income ? (
          <li className="plan-item total">
            <span>{t('web_plan_left')}</span>
            <MoneyText amount={income.minus(total)} currency={primary} color={income.lt(total) ? 'var(--expense)' : 'var(--income)'} />
          </li>
        ) : null}
      </ul>
    </Card>
  );
}

/** Explains the marks that are on the screen. */
export function PlanNotes({ rows, months, edits, primary }: { rows: PlanRow[]; months: Period[]; edits: PlanEdits; primary: Currency }) {
  const cells = rows.flatMap((row) => months.map((month) => ({ row, month, cell: row.cells.get(month.start) })));
  const notes: string[] = [];
  if (cells.some(({ row, month, cell }) => cell?.kind === 'limit' && cell.auto && !cellValue(row, month, edits).amount)) notes.push(t('web_plan_note_auto'));
  if (cells.some(({ cell }) => cell?.kind === 'covered')) notes.push(t('web_plan_note_covered'));
  if (rows.some((r) => r.carriesOver && months.some((m) => cellValue(r, m, edits).changed))) notes.push(t('web_plan_note_carries'));
  if (rows.some((r) => r.currency.code !== primary.code || r.otherCurrencies)) notes.push(t('web_plan_note_currencies'));
  if (notes.length === 0) return null;
  return (
    <div className="stack gap-4 body-small on-surface-variant">
      {notes.map((note) => (
        <span key={note}>{note}</span>
      ))}
    </div>
  );
}

export function ConfirmChanges({ changes, onDismiss, onConfirm }: { changes: PlanChange[]; onDismiss: () => void; onConfirm: () => void }) {
  const money = useMoneyString();
  const months = [...new Set(changes.map((c) => c.month.start))];
  const text = (amount: Big | null, currency: Currency, auto: Big | null = null) =>
    amount ? money(amount, currency) : auto ? t('web_plan_auto', money(auto, currency)) : t('web_plan_no_limit');
  return (
    <Dialog
      title={t('web_plan_confirm_title')}
      form
      onDismiss={onDismiss}
      actions={
        <>
          <Button variant="text" onClick={onDismiss} data-skip-focus>{t('common_cancel')}</Button>
          <Button onClick={onConfirm}>{t('web_plan_confirm', changes.length)}</Button>
        </>
      }
    >
      <div className="stack gap-16">
        {months.map((start) => (
          <section key={start} aria-label={formatMonthYear(start)}>
            <h3 className="title-small c-primary" style={{ margin: '0 0 4px' }}>{formatMonthYear(start, true)}</h3>
            <ul className="plan-changes">
              {changes
                .filter((c) => c.month.start === start)
                .map((c) => (
                  <li key={c.key}>
                    <span className="ellipsis">{c.budgetName}</span>
                    <span className="tnum">
                      <span className="on-surface-variant">{text(c.from, c.currency)} → </span>
                      {text(c.to, c.currency, c.auto)}
                    </span>
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
