/*
 * "Plánování rozpočtů" (web only): the limits of the coming months in one table beside what the last months cost, with
 * the expected income and what is left of it. The limits are typed or filled for a whole month; nothing is written
 * before the user confirms the list of changes. On a narrow window one month is shown at a time.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { isFireflyError } from '@/domain/errors';
import type { Period } from '@/domain/period';
import { formatMonthYear, monthName } from '@/format/date';
import { t } from '@/i18n/i18n';
import { monthOf } from '@/lib/dates';
import type { Big } from '@/lib/decimal';
import { amountErrorText } from '@/screens/budgets/BudgetLimitDialog';
import { useToday } from '@/screens/dashboard/DashboardCommon';
import { goBackOr, useEditorGuard } from '@/screens/accounts/editorNavigation';
import { Button, IconButton } from '@/ui/components/Buttons';
import { Card, InfoBanner } from '@/ui/components/Cards';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState, SkeletonList } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { useMediaQuery } from '@/ui/useMediaQuery';
import { loadPlan } from './planData';
import {
  WINDOW, cellKey, cellValue, changedElsewhere, fillMonth, limitText, planChanges, planProblem, pruneEdits, withStored, type FillSource, type PlanChange, type PlanEdits, type PlanRow,
} from './planLogic';
import { ConfirmChanges, IncomeCard, PlanList, PlanNotes, PlanTable, averageMonths, capitalize, isUnfinished, monthLabel } from './PlanParts';
import '@/screens/budgets/budgets.css';
import './plan.css';

/** One month at a time below this width (plan.css has the same). */
const NARROW = '(max-width: 839px)';

export default function BudgetPlanScreen() {
  const navigate = useNavigate();
  const source = useData();
  const snackbar = useSnackbar();
  const today = useToday();
  const narrow = useMediaQuery(NARROW);
  // Every stored limit tells the app to reload; while a plan is being saved the table waits for the last one.
  const saving = useRef(false);
  const stop = useRef(false);
  const { state, data, reload, reloadError } = useLoad((s) => loadPlan(s, today), [today], { skipReload: () => saving.current });

  const [edits, setEdits] = useState<PlanEdits>(new Map());
  /** Index of the first shown month and of the one the fill buttons work on; 0 is the current month. */
  const [first, setFirst] = useState(1);
  const [selected, setSelected] = useState(1);
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failures, setFailures] = useState<{ change: PlanChange; error: unknown }[]>([]);
  /** Limits written since the table was loaded: no open changes, also when it cannot be loaded again. */
  const [stored, setStored] = useState<ReadonlyMap<string, Big | null>>(new Map());
  const [typing, setTyping] = useState<string | null>(null);
  /** Why nothing was written at all. */
  const [refused, setRefused] = useState<string | null>(null);

  const months = useMemo(() => data?.months ?? [], [data]);
  const rows = useMemo(() => withStored(data?.rows ?? [], months, stored), [data, months, stored]);
  const changes = useMemo(() => planChanges(rows, months, edits), [rows, months, edits]);
  const problem = useMemo(() => planProblem(rows, months, edits), [rows, months, edits]);
  const busy = progress !== null;
  const dirty = data ? changes.length > 0 || problem !== null : edits.size > 0;
  const { blocker } = useEditorGuard(dirty, busy);
  // The answer to a limit may get lost although it was stored: then the table has it and the change is gone.
  const open = useMemo(() => failures.filter((f) => changes.some((c) => c.key === f.change.key)), [failures, changes]);

  // What has been stored is no change any more.
  const firstMonth = useRef<string | null>(null);
  useEffect(() => {
    if (!data) return;
    setEdits((current) => pruneEdits(data.rows, data.months, current));
    if (!saving.current) setStored((current) => (current.size > 0 ? new Map() : current));
    // A new month has begun: the same months stay on screen.
    const start = data.months[0].start;
    if (firstMonth.current !== null && firstMonth.current !== start) {
      setSelected((i) => Math.max(0, i - 1));
      setFirst((i) => Math.max(0, i - 1));
    }
    firstMonth.current = start;
  }, [data]);

  /** How many limits the last saving wrote if every lost answer was a stored limit. */
  const attempted = useRef(0);
  useEffect(() => {
    if (failures.length === 0 || open.length > 0) return;
    setFailures([]);
    snackbar.show(t('web_plan_saved', attempted.current));
  }, [failures, open, snackbar]);

  const canSave = changes.length > 0 && !problem && !busy;
  const clearResult = () => {
    setFailures([]);
    setRefused(null);
  };
  const edit = (key: string, text: string) => {
    clearResult();
    setEdits((current) => new Map(current).set(key, text));
  };
  /** Leaving a field: the number in its usual form ("120+85" becomes its sum). */
  const commit = (row: PlanRow, month: Period) =>
    setEdits((current) => {
      const value = cellValue(row, month, current);
      const key = cellKey(row.id, month);
      if (value.problem || !current.has(key)) return current;
      const next = new Map(current).set(key, value.amount ? limitText(value.amount, row.currency) : '');
      // More decimals than the usual form has: what was typed stays.
      if (value.amount && !cellValue(row, month, next).amount?.eq(value.amount)) return current;
      return pruneEdits(rows, months, next);
    });
  const discard = () => {
    setEdits(new Map());
    clearResult();
  };

  const fill = (month: Period, from: FillSource) => {
    const filled = fillMonth(rows, months, edits, month, from);
    if (filled.size === 0) {
      snackbar.show(t('web_plan_fill_nothing'));
      return;
    }
    clearResult();
    const next = new Map(edits);
    for (const row of rows) {
      const amount = filled.get(cellKey(row.id, month));
      if (amount) next.set(cellKey(row.id, month), limitText(amount, row.currency));
    }
    setEdits(pruneEdits(rows, months, next));
  };

  const save = async () => {
    setConfirming(false);
    clearResult();
    stop.current = false;
    saving.current = true;
    const failed: { change: PlanChange; error: unknown }[] = [];
    let done = 0;
    let disconnected = false;
    setProgress({ done, total: changes.length });
    try {
      // The table may have been open for long: what was changed elsewhere meanwhile is not overwritten unseen.
      const fresh = await source.firefly.budgets(months[0].start, months[months.length - 1].end);
      if (changedElsewhere(changes, fresh, today).length > 0) throw new Error(t('web_plan_changed'));
    } catch (e) {
      saving.current = false;
      setProgress(null);
      setRefused(isFireflyError(e) ? errorMessage(e) : (e as Error).message);
      reload(true);
      return;
    }
    // One by one: Firefly III has no call for more limits at once.
    for (const [index, change] of changes.entries()) {
      if (stop.current || disconnected) break;
      try {
        await source.management.setBudgetLimit(change.budgetId, change.month.start, change.month.end, change.to, change.currency.code);
        done++;
        setStored((current) => new Map(current).set(change.key, change.to));
        setEdits((current) => {
          const next = new Map(current);
          next.delete(change.key);
          return next;
        });
      } catch (e) {
        disconnected = isFireflyError(e) && (e.kind === 'network' || e.kind === 'unauthorized');
        // Without a connection the rest would fail the same way: it was not saved either and stays typed in.
        for (const lost of disconnected ? changes.slice(index) : [change]) failed.push({ change: lost, error: e });
      }
      setProgress({ done: done + failed.length, total: changes.length });
    }
    saving.current = false;
    setProgress(null);
    attempted.current = done + failed.length;
    setFailures(failed);
    if (done > 0 || failed.length > 0) reload(true);
    if (done === changes.length) snackbar.show(t('web_plan_saved', done));
  };

  const lastFirst = months.length - WINDOW;
  const move = (step: number) => {
    if (narrow) {
      const next = Math.min(months.length - 1, Math.max(0, selected + step));
      setSelected(next);
      setFirst(Math.min(lastFirst, next, Math.max(first, next - WINDOW + 1)));
    } else {
      const next = Math.min(lastFirst, Math.max(0, first + step));
      setFirst(next);
      setSelected(Math.min(next + WINDOW - 1, Math.max(next, selected)));
    }
  };
  const atStart = narrow ? selected === 0 : first === 0;
  const atEnd = narrow ? selected >= months.length - 1 : first >= lastFirst;

  const shown = narrow ? months.slice(selected, selected + 1) : months.slice(first, first + WINDOW);
  const month = months[selected];
  const table = data && { ...data, rows };
  const before = months[selected - 1] ?? data?.past[data.past.length - 2];

  return (
    <Screen title={t('web_plan_title')} onBack={() => goBackOr(navigate, 1, paths.budgets())} wide onSaveShortcut={canSave ? () => setConfirming(true) : undefined}>
      {state.status === 'error' ? (
        <ErrorState error={state.error} onRetry={() => reload()} />
      ) : !data || !table || !month || !before ? (
        <div style={{ paddingTop: 8 }}>
          <SkeletonList rows={7} />
        </div>
      ) : rows.length === 0 ? (
        <EmptyState icon="Savings" title={t('budgets_empty_title')} message={t('budgets_empty_message')} />
      ) : (
        <div className="stack gap-16" style={{ paddingTop: 8 }}>
          {reloadError != null ? (
            <InfoBanner tone="warning" text={t('web_plan_not_reloaded', errorMessage(reloadError))} action={<Button variant="text" onClick={() => reload(true)}>{t('common_retry')}</Button>} />
          ) : null}
          <div className="plan-top">
            <IncomeCard data={data} />
            <Card>
              <div className="stack gap-12">
                <div className="lp-period" style={{ padding: 0 }}>
                  <IconButton icon="ChevronLeft" label={t('web_plan_earlier')} disabled={busy || atStart} onClick={() => move(-1)} />
                  <span className="grow title-medium" style={{ textAlign: 'center' }} aria-live="polite">
                    {shown.length > 1 ? `${capitalize(monthName(monthOf(shown[0].start)))} – ${formatMonthYear(shown[shown.length - 1].start)}` : formatMonthYear(month.start, true)}
                  </span>
                  <IconButton icon="ChevronRight" label={t('web_plan_later')} disabled={busy || atEnd} onClick={() => move(1)} />
                </div>
                <div className="plan-fill" role="group" aria-label={t('web_plan_fill', monthLabel(month, today))}>
                  <span className="body-medium on-surface-variant">{t('web_plan_fill', monthLabel(month, today))}</span>
                  <Button variant="tonal" icon="ContentCopy" disabled={busy} onClick={() => fill(month, 'previous')}>
                    {t('web_plan_fill_previous', monthLabel(before, today))}
                  </Button>
                  <Button variant="tonal" icon="BarChart" disabled={busy} title={t('web_plan_fill_average_hint', averageMonths(data))} onClick={() => fill(month, 'average')}>
                    {t('web_plan_fill_average')}
                  </Button>
                </div>
              </div>
            </Card>
          </div>
          {narrow ? (
            <PlanList data={table} month={month} edits={edits} busy={busy} typing={typing} onTyping={setTyping} onEdit={edit} onCommit={commit} />
          ) : (
            <PlanTable data={table} months={shown} selected={month} edits={edits} today={today} busy={busy} typing={typing} onTyping={setTyping} onEdit={edit} onCommit={commit} onSelect={(m) => setSelected(months.indexOf(m))} />
          )}
          <PlanNotes rows={rows} months={shown} edits={edits} primary={data.primary} />
          {problem && !isUnfinished(cellKey(problem.row.id, problem.month), edits, typing) ? (
            <InfoBanner tone="error" text={`${problem.row.name}, ${formatMonthYear(problem.month.start)}: ${amountErrorText(problem.problem) ?? ''}`} />
          ) : null}
          {refused ? <InfoBanner tone="error" title={t('web_plan_nothing_saved')} text={refused} /> : null}
          {open.length > 0 ? (
            <InfoBanner
              tone="error"
              title={t('web_plan_failed', open.length)}
              text={open.map(({ change, error }) => (
                <div key={change.key}>{`${change.budgetName}, ${formatMonthYear(change.month.start)}: ${errorMessage(error)}`}</div>
              ))}
            />
          ) : null}
          {busy || changes.length > 0 || problem ? (
            <div className="plan-save">
              <span className="body-medium grow" role="status">
                {progress ? t('web_table_bulk_progress', progress.done, progress.total) : t('web_plan_unsaved', changes.length)}
              </span>
              {busy ? (
                <Button
                  variant="text"
                  onClick={() => {
                    stop.current = true;
                  }}
                >
                  {t('web_table_bulk_stop')}
                </Button>
              ) : (
                <Button variant="text" onClick={discard}>{t('budgets_editor_discard_confirm')}</Button>
              )}
              <Button busy={busy} disabled={!canSave} onClick={() => setConfirming(true)}>{t('web_plan_save')}</Button>
            </div>
          ) : null}
        </div>
      )}

      {confirming ? <ConfirmChanges changes={changes} onDismiss={() => setConfirming(false)} onConfirm={() => void save()} /> : null}
      {blocker.state === 'blocked' && !busy ? (
        <ConfirmDialog
          title={t('budgets_editor_discard_title')}
          text={t('web_plan_discard_text')}
          confirmLabel={t('budgets_editor_discard_confirm')}
          dismissLabel={t('budgets_editor_keep_editing')}
          destructive
          onConfirm={() => blocker.proceed()}
          onDismiss={() => blocker.reset()}
        />
      ) : null}
    </Screen>
  );
}
