/*
 * Reconciliation of an account with a bank statement (web only): the statement's period and balances, the account's
 * transactions to tick off and the difference that is left. Saving marks the ticked ones as reconciled in Firefly III
 * and, when the user wants it, books the rest of the difference as a correction. The result can be kept as a PDF.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import type { Account, TransactionGroup } from '@/domain/models';
import { parsePeriodParam, type Period } from '@/domain/period';
import type { DataSource } from '@/domain/repository';
import { mergePage } from '@/domain/transactions';
import { formatDate } from '@/format/date';
import { formatAmountPlain } from '@/format/money';
import { evaluateAmount } from '@/format/amountExpression';
import { t } from '@/i18n/i18n';
import { addDays, firstOfMonth, isValidLocalDate, today } from '@/lib/dates';
import { Big, ZERO } from '@/lib/decimal';
import { Button, IconButton } from '@/ui/components/Buttons';
import { Badge, Card, InfoBanner } from '@/ui/components/Cards';
import { Dialog } from '@/ui/components/Dialogs';
import { TextField } from '@/ui/components/Fields';
import { MoneyText, useHideAmounts, useMoneyString } from '@/ui/components/Money';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState, SkeletonList } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { correctionDraft, explainingRows, isTicked, listedRange, reconcileReport, reconcileRows, reconcileSums, serverMidnight, unmarkedRows, type ReconcileReport, type ReconcileRow } from './reconcileLogic';
import './reconcile.css';

/** Safety stop (50 splits a page). */
const MAX_PAGES = 100;
/** Behind the field labels: the card. */
const BG = 'var(--surface-container)';

/** Firefly III's balance of the account at the end of [date]. */
async function balanceAt(source: DataSource, accountId: string, date: string): Promise<Big> {
  const series = await source.firefly.accountBalanceHistory(date, date, '1D', [accountId]);
  const points = series.find((s) => s.id === accountId)?.points ?? series[0]?.points ?? [];
  // Never a guess: a wrong opening balance would look like a difference.
  if (points.length === 0) throw new Error(t('web_reconcile_no_balance', formatDate(date)));
  return points[points.length - 1].value;
}

async function transactionsOf(source: DataSource, accountId: string, range: Period): Promise<TransactionGroup[]> {
  let groups: TransactionGroup[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result = await source.firefly.accountTransactions(accountId, page, range.start, range.end);
    groups = mergePage(groups, result.items);
    if (result.items.length === 0 || result.currentPage >= result.totalPages) return groups;
  }
  // A part of the transactions would give a wrong sum.
  throw new Error(t('web_reconcile_too_many'));
}

async function loadStatement(source: DataSource, accountId: string, period: Period) {
  const [before, stored, groups, account] = await Promise.all([
    balanceAt(source, accountId, addDays(period.start, -1)),
    balanceAt(source, accountId, period.end),
    transactionsOf(source, accountId, listedRange(period)),
    source.firefly.account(accountId),
  ]);
  // The server counts it into every balance; the bank does not know it.
  const virtual = account.virtualBalance ?? ZERO;
  return { period, before: before.minus(virtual), stored: stored.minus(virtual), virtual, groups };
}

/** An unfinished reconciliation, kept while the user looks at one of its transactions. */
interface Draft {
  /** The URL it belongs to: another statement from the import starts anew. */
  url: string;
  start: string;
  end: string;
  openingText: string | null;
  closingText: string;
  choices: ReadonlyMap<string, boolean>;
}
const drafts = new WeakMap<DataSource, Map<string, Draft>>();

export default function ReconcileScreen() {
  const { accountId = '' } = useParams();
  const navigate = useNavigate();
  const account = useLoad((s) => s.firefly.account(accountId), [accountId]);
  return (
    <Screen title={t('web_reconcile_title')} subtitle={account.data?.name} onBack={() => navigate(-1)} wide>
      <div style={{ paddingTop: 8, paddingBottom: 24 }}>
        {account.data ? (
          account.data.type === 'ASSET' ? <Reconcile account={account.data} /> : <InfoBanner tone="warning" text={t('web_reconcile_only_asset')} />
        ) : account.state.status === 'error' ? (
          <ErrorState error={account.state.error} onRetry={() => account.reload()} />
        ) : (
          <SkeletonList rows={6} />
        )}
      </div>
    </Screen>
  );
}

function Reconcile({ account }: { account: Account }) {
  const source = useData();
  const navigate = useNavigate();
  const snackbar = useSnackbar();
  const money = useMoneyString();
  const hidden = useHideAmounts();
  const [search] = useSearchParams();
  const [initial] = useState(() => {
    const closing = search.get('closing');
    return {
      period: parsePeriodParam(search.get('period')) ?? { start: firstOfMonth(today()), end: today() },
      closing: closing && /^-?\d+(\.\d+)?$/.test(closing) ? formatAmountPlain(new Big(closing), account.currency.decimals) : '',
    };
  });
  const [draft] = useState(() => {
    const kept = drafts.get(source)?.get(account.id);
    return kept?.url === search.toString() ? kept : undefined;
  });
  useEffect(() => void drafts.get(source)?.delete(account.id), [source, account.id]);
  const [start, setStart] = useState(draft?.start ?? initial.period.start);
  const [end, setEnd] = useState(draft?.end ?? initial.period.end);
  const [closingText, setClosingText] = useState(draft?.closingText ?? initial.closing);
  /** null = Firefly III's balance before the period. */
  const [openingText, setOpeningText] = useState<string | null>(draft?.openingText ?? null);
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(draft?.choices ?? new Map());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The last action stored something: a list that cannot be read again then shows the state before it. */
  const [written, setWritten] = useState(false);
  /** [error] is about the correction, which may have been stored all the same when only the answer got lost. */
  const [notCorrected, setNotCorrected] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const stop = useRef<AbortController | null>(null);

  const validPeriod = isValidLocalDate(start) && isValidLocalDate(end) && start <= end;
  const load = useLoad(
    async (s) => (validPeriod ? loadStatement(s, account.id, { start, end }) : null),
    [account.id, start, end],
  );
  const data = load.data;
  const rows = useMemo(() => (data ? reconcileRows(data.groups, account, data.period) : []), [data, account]);

  const opening = openingText === null ? (data?.before ?? null) : evaluateAmount(openingText, account.currency.decimals);
  const closing = evaluateAmount(closingText, account.currency.decimals);
  const sums = data && opening && closing ? reconcileSums(rows, choices, opening, closing, data.before) : null;
  const unmarked = unmarkedRows(rows, choices);
  const hints = sums ? explainingRows(rows, choices, sums) : [];
  /** Everything on the statement is marked; a difference may be left. */
  const finished = sums !== null && unmarked.length === 0 && rows.some((r) => isTicked(r, choices));
  /** Something was stored that the list does not show: what it says about the difference no longer holds. */
  const stale = written && load.reloadError != null && !busy;
  const changed = () => {
    setError(null);
    setWritten(false);
    setNotCorrected(false);
  };
  const changePeriod = () => {
    changed();
    // The ticks belong to the statement they were made for.
    setChoices(new Map());
  };

  const tick = (row: ReconcileRow, value: boolean) => {
    changed();
    setChoices((current) => new Map(current).set(row.journalId, value));
  };
  const tickAll = (value: boolean) => {
    changed();
    setChoices(value ? new Map() : new Map(rows.map((r) => [r.journalId, false])));
  };

  /** Sets or takes off the marks of [rows]; returns what went wrong. */
  const mark = async (rows: readonly ReconcileRow[], reconciled: boolean): Promise<string | null> => {
    const ids = [...new Set(rows.map((r) => r.groupId))];
    const controller = new AbortController();
    stop.current = controller;
    if (ids.length > 1) setProgress({ done: 0, total: ids.length });
    try {
      const result = await source.firefly.updateTransactions(ids, { kind: 'reconcile', journalIds: rows.map((r) => r.journalId), reconciled }, {
        signal: controller.signal,
        stopWhenDisconnected: true,
        onProgress: (done, total) => total > 1 && setProgress({ done, total }),
      });
      if (result.items.some((i) => i.status === 'done')) setWritten(true);
      const open = result.items.filter((i) => i.status !== 'done' && i.status !== 'unchanged');
      if (open.length === 0) return null;
      // Counted like everywhere on the screen: a split transaction can have several rows.
      const openIds = new Set(open.map((i) => i.id));
      const left = rows.filter((r) => openIds.has(r.groupId)).length;
      const cause = open.find((i) => i.error)?.error;
      return !cause && controller.signal.aborted ? t('web_reconcile_stopped', left) : t('web_reconcile_failed', left, cause ? errorMessage(cause) : '');
    } finally {
      stop.current = null;
      setProgress(null);
    }
  };

  const save = async (correct: boolean) => {
    if (!data || !opening || !closing || !sums) return;
    setConfirming(false);
    setBusy(true);
    changed();
    try {
      // Read again: a transaction changed elsewhere, or a list that could not reload after the last save, would book a
      // wrong (or a second) correction.
      const fresh = await loadStatement(source, account.id, data.period);
      const freshRows = reconcileRows(fresh.groups, account, fresh.period);
      const now = reconcileSums(freshRows, choices, opening, closing, fresh.before);
      const toMark = unmarkedRows(freshRows, choices);
      const ids = (list: readonly ReconcileRow[]) => list.map((r) => r.journalId).sort().join();
      // Changes that cancel out leave the difference as it is, but the user has not seen them.
      if (!now.difference.eq(sums.difference) || ids(toMark) !== ids(unmarked)) {
        setError(t('web_reconcile_changed'));
        load.reload(true);
        return;
      }
      // Asked before anything is written: without the account the correction is another kind of transaction.
      const correction = correct && !now.difference.eq(0) ? correctionDraft(account, now.difference, serverMidnight(fresh.groups, data.period.end), t('web_reconcile_correction_text', formatDate(data.period.start), formatDate(data.period.end)), await source.firefly.reconciliationAccountId(account), t('web_reconcile_correction_party')) : null;
      if (toMark.length > 0) {
        const problem = await mark(toMark, true);
        if (problem) {
          setError(problem);
          return;
        }
      }
      if (correction) {
        try {
          await source.firefly.createTransaction(correction);
          setWritten(true);
        } catch (e) {
          setError(t('web_reconcile_not_corrected', errorMessage(e)));
          setNotCorrected(true);
        }
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const undo = async (row: ReconcileRow) => {
    changed();
    setBusy(true);
    try {
      const problem = await mark([row], false);
      if (problem) setError(problem);
      // Taken off because it is not on the statement: it must not be marked again by the next save.
      else setChoices((current) => new Map(current).set(row.journalId, false));
    } finally {
      setBusy(false);
    }
  };

  const open = (row: ReconcileRow) => {
    const mine = drafts.get(source) ?? new Map<string, Draft>();
    drafts.set(source, mine.set(account.id, { url: search.toString(), start, end, openingText, closingText, choices }));
    navigate(paths.transaction(row.groupId));
  };

  const savePdf = async (r: ReconcileReport) => {
    try {
      const [{ reconcileFileName, reconcilePdf }, { loadPdfAssets }, { downloadBlob }] = await Promise.all([import('./reconcilePdf'), import('@/lib/pdf/assets'), import('@/lib/pdf/pdfDocument')]);
      downloadBlob(reconcilePdf(await loadPdfAssets(), r), reconcileFileName(r));
    } catch (e) {
      console.error(e);
      snackbar.show(t('web_pdf_failed'));
    }
  };

  const amountError = (text: string | null, value: Big | null) => (text !== null && text.trim() !== '' && !value ? t('web_reconcile_amount_invalid') : null);
  const groups: [ReconcileRow['place'], string][] = [['after', t('web_reconcile_after')], ['in', t('web_reconcile_in')], ['before', t('web_reconcile_before')]];

  return (
    <div className="stack gap-16">
      <Card>
        <div className="stack gap-16">
          <span className="body-medium on-surface-variant">{t('web_reconcile_intro')}</span>
          <div className={`rcn-inputs${hidden ? ' masked' : ''}`}>
            <TextField labelBackground={BG} label={t('web_reconcile_start')} type="date" value={start} disabled={busy} onChange={(v) => { changePeriod(); setStart(v); setOpeningText(null); }} />
            <TextField labelBackground={BG} label={t('web_reconcile_end')} type="date" value={end} disabled={busy} onChange={(v) => { changePeriod(); setEnd(v); }} error={validPeriod ? null : t('web_reconcile_period_invalid')} />
            <TextField
              labelBackground={BG}
              label={t('web_reconcile_opening')}
              value={openingText ?? (data ? formatAmountPlain(data.before, account.currency.decimals) : '')}
              disabled={busy}
              onChange={(v) => { changed(); setOpeningText(v); }}
              // Not "decimal": that keypad of an iPhone has no minus, and a credit card's balance is negative.
              inputMode="text"
              suffix={account.currency.symbol}
              error={amountError(openingText, opening)}
              supportingText={data && opening && !opening.eq(data.before) ? t('web_reconcile_stored', money(data.before, account.currency)) : undefined}
            />
            <TextField
              labelBackground={BG}
              label={t('web_reconcile_closing')}
              value={closingText}
              disabled={busy}
              onChange={(v) => { changed(); setClosingText(v); }}
              // Not "decimal": that keypad of an iPhone has no minus, and a credit card's balance is negative.
              inputMode="text"
              suffix={account.currency.symbol}
              error={amountError(closingText, closing)}
              supportingText={data ? t('web_reconcile_stored', money(data.stored, account.currency)) : undefined}
            />
          </div>
          {data && !data.virtual.eq(0) ? <span className="body-small on-surface-variant">{t('web_reconcile_virtual', money(data.virtual, account.currency))}</span> : null}
        </div>
      </Card>

      {load.state.status === 'error' ? (
        <ErrorState error={load.state.error} onRetry={() => load.reload()} />
      ) : !data ? (
        validPeriod ? <SkeletonList rows={6} /> : null
      ) : (
        <>
          <div className="rcn-sums" role="status">
            <Sum label={t('web_reconcile_computed')}>
              {opening ? <MoneyText amount={reconcileSums(rows, choices, opening, ZERO, ZERO).computed} currency={account.currency} /> : '–'}
            </Sum>
            <Sum label={t('web_reconcile_closing')}>{closing ? <MoneyText amount={closing} currency={account.currency} /> : '–'}</Sum>
            <Sum label={t('web_reconcile_difference')}>
              {sums ? <MoneyText amount={sums.difference} currency={account.currency} showPlusSign color={sums.difference.eq(0) ? 'var(--income)' : 'var(--expense)'} /> : '–'}
            </Sum>
            <span className="grow" />
            <Button icon="Verified" busy={busy} disabled={busy || stale || !sums || (unmarked.length === 0 && sums.difference.eq(0))} onClick={() => setConfirming(true)}>
              {finished && !sums.difference.eq(0) ? t('web_reconcile_correct_action') : t('web_reconcile_save', unmarked.length)}
            </Button>
          </div>

          {progress ? (
            <div className="row gap-12" role="status">
              <span className="body-medium grow">{t('web_table_bulk_progress', progress.done, progress.total)}</span>
              <Button variant="text" onClick={() => stop.current?.abort()}>{t('web_table_bulk_stop')}</Button>
            </div>
          ) : null}
          {error && !(notCorrected && sums?.difference.eq(0)) ? <InfoBanner tone="error" text={error} /> : null}
          {load.reloadError != null && !busy ? (
            <InfoBanner
              tone="warning"
              text={t(written ? 'web_reconcile_saved_not_reloaded' : 'web_reconcile_not_reloaded', errorMessage(load.reloadError))}
              action={<Button variant="text" onClick={() => load.reload(true)}>{t('common_retry')}</Button>}
            />
          ) : null}
          {sums && !stale && !sums.gap.eq(0) ? <InfoBanner tone="warning" text={t('web_reconcile_gap', money(sums.gap, account.currency, true))} /> : null}
          {stale ? null : finished && sums && opening && closing ? (
            <InfoBanner
              tone={sums.difference.eq(0) && sums.gap.eq(0) ? 'success' : 'warning'}
              text={sums.difference.eq(0) ? t(sums.gap.eq(0) ? 'web_reconcile_done' : 'web_reconcile_done_gap', formatDate(data.period.end)) : t('web_reconcile_done_difference', money(sums.difference, account.currency, true))}
              action={
                <Button variant="text" icon="PictureAsPdf" disabled={busy} onClick={() => void savePdf(reconcileReport(account, data.period, opening, closing, rows, choices, sums))}>
                  {t('web_reconcile_pdf')}
                </Button>
              }
            />
          ) : !closing ? (
            <InfoBanner tone="info" text={t('web_reconcile_enter_closing')} />
          ) : sums?.difference.eq(0) ? (
            <InfoBanner tone={sums.gap.eq(0) ? 'success' : 'info'} text={t(sums.gap.eq(0) ? 'web_reconcile_fits' : 'web_reconcile_fits_gap')} />
          ) : null}
          {sums && !stale && !sums.difference.eq(0) ? (
            <InfoBanner
              tone="warning"
              text={
                hints.length > 0
                  ? t(isTicked(hints[0], choices) ? 'web_reconcile_hint_untick' : 'web_reconcile_hint_tick', hints[0].description, formatDate(hints[0].date))
                  : t(sums.difference.gt(0) ? 'web_reconcile_hint_more' : 'web_reconcile_hint_less', money(sums.difference.abs(), account.currency))
              }
              action={hints.length > 0 ? <Button variant="text" onClick={() => tick(hints[0], !isTicked(hints[0], choices))}>{t(isTicked(hints[0], choices) ? 'web_reconcile_untick' : 'web_reconcile_tick')}</Button> : undefined}
            />
          ) : null}

          {rows.length === 0 ? (
            <EmptyState icon="ReceiptLong" title={t('common_empty_transactions')} />
          ) : (
            <>
              <div className="rcn-actions">
                <Button variant="text" disabled={busy} onClick={() => tickAll(true)}>{t('web_reconcile_tick_all')}</Button>
                <Button variant="text" disabled={busy || !rows.some((r) => isTicked(r, choices))} onClick={() => tickAll(false)}>{t('web_reconcile_untick_all')}</Button>
              </div>
              {groups.map(([place, title]) => {
                const mine = rows.filter((r) => r.place === place);
                if (mine.length === 0) return null;
                return (
                  <section key={place} aria-label={title}>
                    <h2 className="title-small" style={{ margin: '0 0 8px' }}>{title}</h2>
                    <Card padding="none">
                      <ul className="rcn-list">
                        {mine.map((row) => (
                          <Row key={row.journalId} row={row} account={account} ticked={isTicked(row, choices)} busy={busy} onTick={(v) => tick(row, v)} onUndo={() => void undo(row)} onOpen={() => open(row)} />
                        ))}
                      </ul>
                    </Card>
                  </section>
                );
              })}
            </>
          )}
        </>
      )}

      {confirming && sums && closing ? <ConfirmDialog account={account} count={unmarked.length} difference={sums.difference} onDismiss={() => setConfirming(false)} onConfirm={(correct) => void save(correct)} /> : null}
    </div>
  );
}

function Sum({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rcn-sum">
      <span className="label-medium on-surface-variant">{label}</span>
      <span className="title-medium">{children}</span>
    </div>
  );
}

function Row({ row, account, ticked, busy, onTick, onUndo, onOpen }: { row: ReconcileRow; account: Account; ticked: boolean; busy: boolean; onTick: (value: boolean) => void; onUndo: () => void; onOpen: () => void }) {
  return (
    <li className={`rcn-row${ticked ? '' : ' unticked'}`} onClick={busy ? undefined : () => onTick(!ticked)}>
      <span className="rcn-check">
        <input
          type="checkbox"
          className="lp-checkbox"
          aria-label={t('web_reconcile_row', row.description, formatDate(row.date))}
          checked={ticked}
          disabled={busy}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => onTick(e.target.checked)}
        />
      </span>
      <span className="rcn-date body-small on-surface-variant">{formatDate(row.date)}</span>
      <span className="rcn-main">
        <span className="body-large ellipsis">{row.description}</span>
        {row.party && row.party !== row.description ? <span className="body-small on-surface-variant ellipsis">{row.party}</span> : null}
        {row.reconciled ? <span><Badge tone="success">{t('common_reconciled')}</Badge></span> : null}
      </span>
      <MoneyText amount={row.amount} currency={account.currency} colorBySign showPlusSign className="rcn-amount" />
      <span className="rcn-end" onClick={(e) => e.stopPropagation()}>
        {row.reconciled ? <IconButton icon="Undo" label={t('web_reconcile_undo', row.description)} disabled={busy} onClick={onUndo} /> : null}
        <IconButton icon="ChevronRight" label={t('web_reconcile_open_row', row.description)} disabled={busy} onClick={onOpen} />
      </span>
    </li>
  );
}

/** What will be written; a difference is booked only when the user asks for it. */
function ConfirmDialog({ account, count, difference, onDismiss, onConfirm }: { account: Account; count: number; difference: Big; onDismiss: () => void; onConfirm: (correct: boolean) => void }) {
  const money = useMoneyString();
  const own = useLoad((s) => s.firefly.reconciliationAccountId(account), [account.id], { skipReload: () => true });
  // With everything marked already, the correction is the only thing left to do here.
  const [correct, setCorrect] = useState(count === 0);
  const differs = !difference.eq(0);
  const choices: [boolean, string, string][] = [
    [false, t('web_reconcile_leave'), t('web_reconcile_leave_text')],
    [
      true,
      t('web_reconcile_correct', money(difference, account.currency, true)),
      own.state.status === 'loading' ? t('common_loading') : t(own.data ? 'web_reconcile_correct_own' : difference.gt(0) ? 'web_reconcile_correct_deposit' : 'web_reconcile_correct_withdrawal'),
    ],
  ];
  return (
    <Dialog
      title={t('web_reconcile_confirm_title')}
      icon="Verified"
      onDismiss={onDismiss}
      actions={
        <>
          <Button variant="text" onClick={onDismiss}>{t('common_cancel')}</Button>
          <Button variant="text" disabled={(count === 0 && !correct) || (correct && own.state.status !== 'success')} onClick={() => onConfirm(correct)}>{t('web_reconcile_confirm')}</Button>
        </>
      }
    >
      <div className="stack gap-16">
        {count > 0 ? <span>{t('web_reconcile_confirm_text', count)}</span> : null}
        {differs ? (
          <div role="radiogroup" aria-label={t('web_reconcile_difference')} className="stack gap-12">
            {choices.map(([value, title, text]) => (
              <label key={String(value)} className="row gap-12" style={{ cursor: 'pointer', alignItems: 'flex-start' }}>
                <input type="radio" className="lp-radio" style={{ flexShrink: 0 }} name="correction" checked={correct === value} onChange={() => setCorrect(value)} />
                <span className="stack">
                  <span className="body-large on-surface">{title}</span>
                  <span className="body-small on-surface-variant">{text}</span>
                </span>
              </label>
            ))}
            {correct && own.state.status === 'error' ? <InfoBanner tone="error" text={errorMessage(own.state.error)} /> : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
