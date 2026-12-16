/*
 * "Synchronizovat z e-mailu" on the import screen (web only). The web server scans the mailbox set up in Settings →
 * E-mailové výpisy (rules per bank) and returns the statement attachments of messages not processed yet; every
 * attachment (ZIPs unpacked) goes through the same parser and plan as an uploaded file, one review per file grouped
 * by e-mail, with per-file errors that never block the other files. After the confirmed import, the e-mails whose
 * rows are all in Firefly III are acknowledged on the mail server (keyword $LampyrisImported, optionally \Seen or a
 * move); failed or partly imported ones stay for the next sync. An e-mail can also be skipped (acknowledged without
 * import) after a confirmation. Each file can be imported alone (e.g. two card payments without the statement).
 *
 * EmailSyncEntry is the button on the import screen: only when the server has the feature on (IMAP_ENABLED), the page
 * is a secure context and a mailbox with rules is set up.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useAi } from '@/app/ai';
import { aiErrorMessage } from '@/data/ai';
import { AiError, isAiReady } from '@/domain/ai';
import { useWebConfig } from '@/app/App';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import type { BulkItemResult } from '@/domain/bulk';
import type { Account, Currency, Suggestion } from '@/domain/models';
import { ImapError, accountOf, imapApi, type ImapMessage, type ImapScanResult } from '@/data/imapClient';
import { emailSyncState, getImapSetup, loadImapSecrets, processedIds, rememberProcessed, setImapStatus, useImapSetup } from '@/data/imapSettings';
import { formatDateTime } from '@/format/date';
import { t } from '@/i18n/i18n';
import { Big, ZERO } from '@/lib/decimal';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { Badge, Card, InfoBanner } from '@/ui/components/Cards';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { useMoneyString } from '@/ui/components/Money';
import { ErrorState } from '@/ui/components/States';
import { AiCategories } from './AiCategories';
import { findAccountByNumber, normalizeAccount } from './accountNumbers';
import { importRows, loadImportContext, periodOf, withOutcome } from './importData';
import { bookedAmount, canImport, isFresh, planImport, rowsToImport, selectAll, withAiChoice, type ImportRow } from './importPlan';
import { FORMAT_LABEL, Review, RowEditDialog, StatementCard, formatPeriodOf, type Filter } from './ImportReview';
import { ackableMessages, batchDuplicates, filesOfMessage, rowId, type AiReader, type EmailFile, type PlannedFile } from './email/emailSync';
import { statementsOfPayments } from './email/aiCardMail';
import { emptyScanText, imapErrorText, fileProblemText } from './email/emailTexts';

export function EmailSyncEntry({ onStart }: { onStart: () => void }) {
  const config = useWebConfig();
  const setup = useImapSetup();
  const navigate = useNavigate();
  const state = emailSyncState(config.imap);
  if (state === 'off') return null;
  if (state === 'insecure') return <InfoBanner tone="info" icon="Lock" text={t('web_imap_sync_insecure')} />;
  const ready = !!setup.mailbox && setup.rules.length > 0;
  return (
    <Card>
      <div className="row gap-12" style={{ flexWrap: 'wrap' }}>
        <Icon icon="Email" style={{ color: 'var(--primary)' }} />
        <span className="grow body-medium" style={{ minWidth: 200 }}>
          {ready ? t('web_imap_setup_supporting') : t('web_imap_sync_hint_setup')}
        </span>
        {ready ? (
          <Button variant="tonal" icon="Sync" onClick={onStart}>
            {t('web_imap_sync')}
          </Button>
        ) : (
          <Button variant="text" icon="Settings" onClick={() => navigate(paths.settings())}>
            {t('web_imap_sync_open_settings')}
          </Button>
        )}
      </div>
    </Card>
  );
}

interface FileState extends EmailFile {
  /** null = not decided yet (accounts loading), '' = none chosen. */
  accountId: string | null;
  matched: boolean;
  rows: ImportRow[] | null;
  plannedFor: string | null;
  budgets: Suggestion[];
  /** Ids of the account's transactions when the rows were planned. */
  known: ReadonlySet<string>;
  contextError: unknown;
  results: Map<string, BulkItemResult>;
  filter: Filter;
}

/** The file as the batch logic sees it. A statement the parser skipped is not in the rows: the e-mail is not finished. */
const plannedFile = (f: FileState): PlannedFile => ({
  key: f.key,
  messageKey: f.messageKey,
  accountId: f.accountId || null,
  rows: f.accountId && f.plannedFor === f.accountId ? f.rows : null,
  failed: !!f.error || !!f.contextError || (f.statement?.skippedStatements ?? 0) > 0,
});

type Phase = { kind: 'scanning'; ai?: boolean } | { kind: 'error'; error: unknown } | { kind: 'ready'; scan: ImapScanResult };

function localDateTime(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`;
}

/** Amounts per currency, e.g. "1 200,00 Kč + 10,00 EUR". */
function sumText(rows: { amount: Big; currency: Currency }[], money: (a: Big, c: Currency) => string): string {
  const byCode = new Map<string, { currency: Currency; total: Big }>();
  for (const r of rows) {
    const entry = byCode.get(r.currency.code) ?? { currency: r.currency, total: ZERO };
    byCode.set(r.currency.code, { currency: entry.currency, total: entry.total.plus(r.amount) });
  }
  if (byCode.size === 0) return '0';
  return [...byCode.values()].map((e) => money(e.total, e.currency)).join(' + ');
}

export function EmailSync({ accounts, allAccounts, accountsError, onClose }: { accounts: Account[]; allAccounts: Account[]; accountsError: unknown; onClose: () => void }) {
  const source = useData();
  const ai = useAi();
  const money = useMoneyString();
  const [phase, setPhase] = useState<Phase>({ kind: 'scanning' });
  const [messages, setMessages] = useState<ImapMessage[]>([]);
  const [files, setFiles] = useState<FileState[]>([]);
  const [run, setRun] = useState(0);
  const [editing, setEditing] = useState<{ file: string; row: string } | null>(null);
  /** The import to confirm: one file, or (null) everything selected. */
  const [confirming, setConfirming] = useState<{ file: string | null } | null>(null);
  /** The file the last import was started from; its outcome is shown there (null = at the end). */
  const [importedFile, setImportedFile] = useState<string | null>(null);
  /** Card payments the user chose over the same row of a statement. */
  const [takenOver, setTakenOver] = useState<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [summary, setSummary] = useState<{ ok: number; failed: number } | null>(null);
  const [acked, setAcked] = useState<Set<string>>(new Set());
  const [ackState, setAckState] = useState<{ done: number; local: boolean; kept: number; error: string | null } | null>(null);
  const [acking, setAcking] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [skipping, setSkipping] = useState<string | null>(null);
  const planning = useRef(new Set<string>());

  // Scan (again).
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setPhase({ kind: 'scanning' });
    setMessages([]);
    setFiles([]);
    setSummary(null);
    setAckState(null);
    setAcked(new Set());
    setTakenOver(new Set());
    setImportedFile(null);
    setAiBusy(false);
    planning.current.clear();
    (async () => {
      const setup = getImapSetup();
      if (!setup.mailbox) throw new ImapError('no-password');
      const secrets = await loadImapSecrets();
      const account = accountOf(setup.mailbox, secrets?.password ?? '');
      const scan = await imapApi.scan(account, setup.rules, { processed: processedIds(setup.mailbox), sinceDays: setup.mailbox.sinceDays }, controller.signal);
      setImapStatus({ keywords: scan.keywords });
      const found: FileState[] = [];
      const aiSettings = ai.getSettings();
      // A used up quota or a refused key fails the same way for every e-mail: ask Google once, not twenty times.
      let aiDown: string | null = null;
      const readWithAi: AiReader | undefined =
        isAiReady(aiSettings) && aiSettings.mailConsentGiven
          ? async (text, message) => {
              if (aiDown !== null) throw new Error(aiDown);
              setPhase({ kind: 'scanning', ai: true });
              try {
                return statementsOfPayments(await ai.readMailPayments(text), text, localDateTime(message.date ?? new Date().toISOString()));
              } catch (e) {
                const shown = aiErrorMessage(e);
                if (e instanceof AiError && e.kind !== 'unreadable' && e.kind !== 'blocked') aiDown = shown;
                throw new Error(shown);
              }
            }
          : undefined;
      for (const message of scan.messages) {
        if (cancelled) return;
        const rule = setup.rules.find((r) => r.id === message.ruleId) ?? null;
        for (const f of await filesOfMessage(message, rule, rule ? (secrets?.zipPasswords[rule.id] ?? null) : null, readWithAi)) {
          found.push({ ...f, accountId: null, matched: false, rows: null, plannedFor: null, budgets: [], known: new Set(), contextError: null, results: new Map(), filter: 'all' });
        }
      }
      if (cancelled) return;
      setMessages(scan.messages);
      setFiles(found);
      setPhase({ kind: 'ready', scan });
    })().catch((e) => {
      if (!cancelled && !(e instanceof DOMException && e.name === 'AbortError')) setPhase({ kind: 'error', error: e });
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [run]);

  // The target account of each statement, once the accounts are there (the user may change it).
  useEffect(() => {
    if (accounts.length === 0 || !files.some((f) => f.statement && f.accountId === null)) return;
    setFiles((current) =>
      current.map((f) => {
        if (!f.statement || f.accountId !== null) return f;
        const found = findAccountByNumber(f.statement.accountNumber, accounts) ?? findAccountByNumber(normalizeAccount(f.statement.iban), accounts);
        return { ...f, accountId: found?.id ?? '', matched: !!found };
      }),
    );
  }, [accounts, files]);

  // Plan one file at a time (each loads the account's transactions around its period).
  useEffect(() => {
    if (planning.current.size > 0) return;
    const next = files.find((f) => f.statement && f.accountId && f.plannedFor !== f.accountId);
    if (!next || !next.statement || !next.accountId) return;
    const target = accounts.find((a) => a.id === next.accountId);
    if (!target) return;
    const accountId = next.accountId;
    const token = `${next.key}:${accountId}`;
    planning.current.add(token);
    const statement = next.statement;
    loadImportContext(source, target, allAccounts, ...periodOf(statement)).then(
      (context) => {
        planning.current.delete(token);
        setFiles((current) =>
          current.map((f) =>
            f.key === next.key && f.accountId === accountId
              ? { ...f, rows: planImport(statement.rows, context), budgets: [...context.budgets], known: new Set(context.existing.map((g) => g.id)), plannedFor: accountId, contextError: null, results: new Map() }
              : f,
          ),
        );
      },
      (e) => {
        planning.current.delete(token);
        setFiles((current) => current.map((f) => (f.key === next.key && f.accountId === accountId ? { ...f, plannedFor: accountId, contextError: e } : f)));
      },
    );
    // allAccounts is read once per plan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, accounts, source]);

  const planned: PlannedFile[] = useMemo(() => files.map(plannedFile), [files]);
  const repeats = useMemo(() => batchDuplicates(planned, takenOver), [planned, takenOver]);
  /** Rows of statements not imported yet: a card payment repeating one of them may be chosen instead. */
  const yielding = useMemo(() => new Set(planned.flatMap((p) => (p.rows ?? []).filter((r) => !r.row.cardStamp && !r.duplicate).map((r) => rowId(p.key, r.key)))), [planned]);
  /** The rows as shown: a repeat of an earlier statement's row is not imported again. */
  const rowsOf = (f: FileState): ImportRow[] | null =>
    f.rows?.map((r) => {
      const origin = repeats.get(rowId(f.key, r.key));
      return origin === undefined ? r : { ...r, batchDuplicate: true, canTakeOver: !!r.row.cardStamp && !r.duplicate && yielding.has(origin), selected: false };
    }) ?? null;
  const shownPlan: PlannedFile[] = planned.map((p, i) => ({ ...p, rows: p.rows ? rowsOf(files[i]) : null }));

  const selected = files.flatMap((f) => {
    const account = accounts.find((a) => a.id === f.accountId);
    const rows = f.plannedFor === f.accountId ? rowsOf(f) : null;
    return account && rows ? rowsToImport(rows).map((r) => ({ file: f, account, row: r })) : [];
  });
  const selectedIn = (file: string | null) => (file === null ? selected : selected.filter((s) => s.file.key === file));
  /** With one file the button at the end says the same. */
  const perFile = files.filter((f) => f.statement).length > 1;
  const stillPlanning = files.some((f) => f.statement && f.accountId && f.plannedFor !== f.accountId);
  const open = messages.filter((m) => !acked.has(m.trackingId));
  const ackable = ackableMessages(
    open.map((m) => m.trackingId),
    shownPlan,
    repeats,
  );
  const busy = progress !== null || acking || aiBusy;

  const updateFile = (key: string, change: (f: FileState) => FileState) => setFiles((current) => current.map((f) => (f.key === key ? change(f) : f)));

  async function acknowledge(keys: string[]): Promise<void> {
    const setup = getImapSetup();
    const targets = messages.filter((m) => keys.includes(m.trackingId));
    if (!setup.mailbox || targets.length === 0) return;
    setAcking(true);
    try {
      const secrets = await loadImapSecrets();
      const account = accountOf(setup.mailbox, secrets?.password ?? '');
      const result = await imapApi.ack(account, targets, { markSeen: setup.mailbox.markSeen, moveTo: setup.mailbox.moveTo });
      const ok = targets.filter((m) => result.results.some((r) => r.ok && r.folder === m.folder && r.uid === m.uid));
      if (!result.keywords) rememberProcessed(setup.mailbox, ok.map((m) => m.trackingId));
      setImapStatus({ keywords: result.keywords });
      setAcked((current) => new Set([...current, ...ok.map((m) => m.trackingId)]));
      setAckState({ done: ok.length, local: !result.keywords, kept: messages.length - acked.size - ok.length, error: null });
    } catch (e) {
      setAckState({ done: 0, local: false, kept: 0, error: imapErrorText(e) });
    } finally {
      setAcking(false);
    }
  }

  const runImport = async (only: string | null) => {
    setConfirming(null);
    setImportedFile(only);
    setSummary(null);
    setAckState(null);
    const chosen = selectedIn(only);
    const groups = new Map<string, { file: FileState; account: Account; rows: ImportRow[] }>();
    for (const s of chosen) {
      const g = groups.get(s.file.key) ?? { file: s.file, account: s.account, rows: [] };
      g.rows.push(s.row);
      groups.set(s.file.key, g);
    }
    const total = chosen.length;
    let done = 0;
    let ok = 0;
    setProgress({ done: 0, total });
    const updated = new Map<string, FileState>();
    // What this sync has stored, in any file.
    const stored = new Set(files.flatMap((f) => (f.rows ?? []).flatMap((r) => (r.duplicate ? [r.duplicate.group.id] : []))));
    for (const { file, account, rows } of groups.values()) {
      const before = done;
      const result = await importRows(
        { source, account, ownAccounts: allAccounts, statement: file.statement!, known: new Set([...file.known, ...stored]) },
        rows,
        (finished) => setProgress({ done: before + finished, total }),
      );
      for (const item of result.items) if (item.group) stored.add(item.group.id);
      done += rows.length;
      const byKey = new Map(result.items.map((i) => [i.id, i]));
      ok += result.items.filter((i) => i.status === 'done').length;
      const next: FileState = {
        ...file,
        results: new Map([...file.results, ...byKey]),
        rows: file.rows ? withOutcome(file.rows, result) : null,
      };
      updated.set(file.key, next);
    }
    const nextFiles = files.map((f) => updated.get(f.key) ?? f);
    setFiles(nextFiles);
    setSummary({ ok, failed: total - ok });
    setProgress(null);
    // Acknowledge what is now completely in Firefly III (computed from the new rows, not the old render).
    const nextPlanned: PlannedFile[] = nextFiles.map(plannedFile);
    const nextRepeats = batchDuplicates(nextPlanned, takenOver);
    // An import of one file touches only its own e-mail.
    const message = only === null ? null : files.find((f) => f.key === only)?.messageKey;
    const keys = ackableMessages(open.map((m) => m.trackingId).filter((m) => message === null || m === message), nextPlanned, nextRepeats);
    if (keys.length > 0) await acknowledge(keys);
    else setAckState({ done: 0, local: false, kept: open.length, error: null });
  };

  const emptyReason = phase.kind === 'ready' && messages.length === 0 ? emptyScanText(phase.scan) : null;

  const editingFile = editing ? files.find((f) => f.key === editing.file) : null;
  const editingAccount = editingFile ? accounts.find((a) => a.id === editingFile.accountId) : null;
  const editingRow = editingFile?.rows?.find((r) => r.key === editing?.row);

  const confirmText = (file: string | null) => {
    const chosen = selectedIn(file);
    const names = [...new Set(chosen.map((s) => s.account.name))].join(', ');
    const income = sumText(chosen.filter((s) => s.row.row.amount.gt(0)).map((s) => ({ amount: bookedAmount(s.row) ?? ZERO, currency: s.account.currency })), money);
    const expenses = sumText(chosen.filter((s) => s.row.row.amount.lt(0)).map((s) => ({ amount: bookedAmount(s.row)?.abs() ?? ZERO, currency: s.account.currency })), money);
    return t('web_imap_confirm_text', chosen.length, income, expenses, names);
  };

  const outcome = (
    <>
      {summary ? (
        <InfoBanner
          tone={summary.failed > 0 ? 'error' : 'success'}
          text={[t('web_import_result_ok', summary.ok), summary.failed > 0 ? t('web_import_result_failed', summary.failed) : null].filter(Boolean).join(' ')}
        />
      ) : null}
      {ackState ? (
        <InfoBanner
          tone={ackState.error ? 'error' : 'success'}
          text={
            ackState.error
              ? t('web_imap_ack_failed', ackState.error)
              : [ackState.done > 0 ? t('web_imap_ack_done', ackState.done) : null, ackState.local && ackState.done > 0 ? t('web_imap_ack_local') : null, ackState.kept > 0 ? t('web_imap_ack_kept', ackState.kept) : null]
                  .filter(Boolean)
                  .join(' ')
          }
        />
      ) : null}
    </>
  );

  return (
    <div className="stack gap-16" style={{ paddingTop: 8, paddingBottom: 24 }}>
      <Card>
        <div className="row gap-12" style={{ flexWrap: 'wrap' }}>
          <Icon icon="Email" style={{ color: 'var(--primary)' }} />
          <div className="grow stack" style={{ minWidth: 180 }}>
            <h2 className="title-medium" style={{ margin: 0 }}>{t('web_imap_sync_title')}</h2>
            <span className="body-small on-surface-variant" role="status">
              {phase.kind === 'scanning'
                ? t(phase.ai ? 'web_imap_sync_ai' : 'web_imap_sync_scanning')
                : phase.kind === 'ready'
                  ? messages.length === 0
                    ? t('web_imap_sync_none')
                    : t('web_imap_sync_found', messages.length)
                  : ''}
            </span>
          </div>
          <Button variant="text" icon="Sync" disabled={phase.kind === 'scanning' || busy} onClick={() => setRun((x) => x + 1)}>
            {t('web_imap_sync_again')}
          </Button>
          <IconButton icon="Close" label={t('web_imap_sync_close')} disabled={busy} onClick={onClose} />
        </div>
        {phase.kind === 'scanning' ? <div className="lp-linear-progress mt-16" /> : null}
      </Card>

      {phase.kind === 'error' ? <InfoBanner tone="error" text={imapErrorText(phase.error)} action={<Button variant="text" onClick={() => setRun((x) => x + 1)}>{t('common_retry')}</Button>} /> : null}
      {phase.kind === 'ready'
        ? phase.scan.folderErrors.map((fe) => <InfoBanner key={fe.folder} tone="warning" text={t('web_imap_sync_folder_error', fe.folder, imapErrorText(new ImapError(fe.error)))} />)
        : null}
      {emptyReason ? <InfoBanner tone="info" text={emptyReason} /> : null}
      {phase.kind === 'ready' && phase.scan.more ? <InfoBanner tone="info" text={t('web_imap_sync_more')} /> : null}
      {phase.kind === 'ready' && phase.scan.truncated ? <InfoBanner tone="warning" text={t('web_imap_sync_truncated')} /> : null}
      {accountsError ? <ErrorState error={accountsError} /> : null}

      {phase.kind === 'ready' ? (
        <AiCategories
          key={run}
          rows={files.flatMap((f) => (f.accountId && f.plannedFor === f.accountId ? (rowsOf(f) ?? []).map((row) => ({ id: rowId(f.key, row.key), row })) : []))}
          disabled={busy || stillPlanning}
          busy={aiBusy}
          onBusy={setAiBusy}
          onChoices={(choices) =>
            setFiles((current) =>
              current.map((f) =>
                f.rows?.some((r) => choices.has(rowId(f.key, r.key)))
                  ? { ...f, rows: f.rows.map((r) => (choices.has(rowId(f.key, r.key)) ? withAiChoice(r, choices.get(rowId(f.key, r.key))!) : r)) }
                  : f,
              ),
            )
          }
        />
      ) : null}

      {messages.map((m) => {
        const mine = files.filter((f) => f.messageKey === m.trackingId);
        const done = acked.has(m.trackingId);
        return (
          <section key={m.trackingId} className="lp-card" aria-label={m.subject || m.from || ''} style={{ padding: 16 }}>
            <div className="stack gap-16">
              <div className="row gap-12" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
                <Icon icon="Email" style={{ color: 'var(--on-surface-variant)', marginTop: 2 }} />
                <div className="grow stack" style={{ minWidth: 0 }}>
                  <h3 className="title-small" style={{ margin: 0, overflowWrap: 'anywhere' }}>{m.subject || '—'}</h3>
                  <span className="body-small on-surface-variant" style={{ overflowWrap: 'anywhere' }}>
                    {t('web_imap_message_from', m.from ?? '', m.date ? formatDateTime(localDateTime(m.date)) : '')}
                  </span>
                </div>
                {done ? (
                  <Badge tone="success">{t('web_imap_status_processed')}</Badge>
                ) : (
                  <Button variant="text" disabled={busy} onClick={() => setSkipping(m.trackingId)}>
                    {t('web_imap_skip')}
                  </Button>
                )}
              </div>
              {mine.map((f) => (
                <EmailFileView
                  key={f.key}
                  file={f}
                  rows={rowsOf(f)}
                  accounts={accounts}
                  accountsError={accountsError}
                  busy={busy}
                  onAccount={(id) => updateFile(f.key, (x) => ({ ...x, accountId: id, matched: false, rows: null, plannedFor: null, contextError: null, results: new Map() }))}
                  onRetry={() => updateFile(f.key, (x) => ({ ...x, plannedFor: null, contextError: null }))}
                  onFilter={(filter) => updateFile(f.key, (x) => ({ ...x, filter }))}
                  onToggle={(key, value) => {
                    const id = rowId(f.key, key);
                    const row = rowsOf(f)?.find((r) => r.key === key);
                    if (value ? row?.canTakeOver : takenOver.has(id))
                      setTakenOver((current) => {
                        const next = new Set(current);
                        if (value) next.add(id);
                        else next.delete(id);
                        return next;
                      });
                    updateFile(f.key, (x) => ({ ...x, rows: x.rows?.map((r) => (r.key === key ? { ...r, selected: value } : r)) ?? null }));
                  }}
                  onToggleAll={(value) => {
                    // Cleared, the payments taken over from a statement go back to it.
                    if (!value) setTakenOver((current) => new Set([...current].filter((id) => !f.rows?.some((r) => rowId(f.key, r.key) === id))));
                    updateFile(f.key, (x) => ({ ...x, rows: x.rows ? selectAll(x.rows.map((r) => ({ ...r, batchDuplicate: repeats.has(rowId(x.key, r.key)) })), value).map((r) => ({ ...r, batchDuplicate: undefined })) : null }));
                  }}
                  onEdit={(row) => setEditing({ file: f.key, row })}
                  selectedCount={selectedIn(f.key).length}
                  importing={progress !== null && importedFile === f.key}
                  onImport={perFile && rowsOf(f)?.some((r) => canImport(r) && isFresh(r)) ? () => setConfirming({ file: f.key }) : null}
                  outcome={importedFile === f.key ? outcome : null}
                />
              ))}
            </div>
          </section>
        );
      })}

      {importedFile === null ? outcome : null}

      {phase.kind === 'ready' && open.length > 0 ? (
        <div className="imp-actions">
          {progress ? (
            <div className="grow stack gap-8" role="status">
              <span className="body-medium">{t('web_import_progress', progress.done, progress.total)}</span>
              <div className="lp-progress">
                <div className="lp-progress-bar" style={{ width: `${(100 * progress.done) / Math.max(1, progress.total)}%`, background: 'var(--primary)' }} />
              </div>
            </div>
          ) : selected.length === 0 && !stillPlanning ? (
            <span className="grow body-medium on-surface-variant">{ackable.length > 0 ? t('web_imap_nothing_left') : t('web_import_nothing_selected')}</span>
          ) : (
            <span className="grow" />
          )}
          {selected.length === 0 && ackable.length > 0 && !stillPlanning ? (
            <Button icon="Email" busy={acking} disabled={busy} onClick={() => void acknowledge(ackable)}>
              {t('web_imap_mark_processed', ackable.length)}
            </Button>
          ) : (
            <Button icon="UploadFile" disabled={selected.length === 0 || stillPlanning || busy} busy={(progress !== null && importedFile === null) || acking} onClick={() => setConfirming({ file: null })}>
              {t('web_import_import_button', selected.length)}
            </Button>
          )}
        </div>
      ) : null}

      {editing && editingFile && editingAccount && editingRow ? (
        <RowEditDialog
          row={editingRow}
          account={editingAccount}
          accounts={accounts}
          budgets={editingFile.budgets}
          onDismiss={() => setEditing(null)}
          onApply={(change) => {
            updateFile(editingFile.key, (x) => ({ ...x, rows: x.rows?.map((r) => (r.key === editing.row ? { ...r, ...change } : r)) ?? null }));
            setEditing(null);
          }}
        />
      ) : null}
      {confirming ? (
        <ConfirmDialog title={t('web_import_confirm_title')} icon="UploadFile" text={confirmText(confirming.file)} confirmLabel={t('web_import_confirm')} onConfirm={() => void runImport(confirming.file)} onDismiss={() => setConfirming(null)} />
      ) : null}
      {skipping ? (
        <ConfirmDialog
          title={t('web_imap_skip_title')}
          icon="Email"
          text={t('web_imap_skip_text')}
          confirmLabel={t('web_imap_skip')}
          onConfirm={() => {
            const key = skipping;
            setSkipping(null);
            void acknowledge([key]);
          }}
          onDismiss={() => setSkipping(null)}
        />
      ) : null}
    </div>
  );
}

function EmailFileView(props: {
  file: FileState;
  rows: ImportRow[] | null;
  accounts: Account[];
  accountsError: unknown;
  busy: boolean;
  onAccount: (id: string) => void;
  onRetry: () => void;
  onFilter: (f: Filter) => void;
  onToggle: (key: string, value: boolean) => void;
  onToggleAll: (value: boolean) => void;
  onEdit: (rowKey: string) => void;
  selectedCount: number;
  importing: boolean;
  /** Imports only this file; null when there is nothing to import in it. */
  onImport: (() => void) | null;
  /** The outcome of the import started here. */
  outcome: ReactNode;
}) {
  const { file: f } = props;
  const account = props.accounts.find((a) => a.id === f.accountId) ?? null;
  const planned = !!account && f.plannedFor === f.accountId && props.rows !== null;
  return (
    <div className="stack gap-12" style={{ borderTop: '1px solid var(--outline-variant)', paddingTop: 12 }}>
      <div className="row gap-12">
        <Icon icon="Description" style={{ color: f.error ? 'var(--error)' : 'var(--primary)' }} />
        <div className="grow stack" style={{ minWidth: 0 }}>
          <span className="title-small ellipsis">{f.name}</span>
          <span className="body-small on-surface-variant">
            {[
              f.statement && f.encoding ? t('web_import_file_line', t(FORMAT_LABEL[f.statement.format]), formatPeriodOf(f.statement), f.encoding === 'utf-8' ? 'UTF-8' : 'Windows-1250') : null,
              f.statement && !f.encoding ? formatPeriodOf(f.statement) : null,
              f.archive ? t('web_imap_file_from_zip', f.archive) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
      </div>
      {f.error ? <InfoBanner tone="error" text={fileProblemText(f.error)} /> : null}
      {f.statement?.format === 'AI_CARD_MAIL' ? <InfoBanner tone="info" text={t('web_imap_ai_check')} /> : null}
      {f.statement ? (
        <StatementCard
          bare
          statement={f.statement}
          accounts={props.accounts}
          accountsError={props.accountsError}
          accountId={f.accountId ?? ''}
          matched={f.matched}
          onAccount={props.onAccount}
        />
      ) : null}
      {f.statement && account && !planned && !f.contextError ? (
        <div className="stack gap-8">
          <span className="body-medium">{t('web_import_loading_context')}</span>
          <div className="lp-linear-progress" />
        </div>
      ) : null}
      {f.contextError ? <ErrorState error={f.contextError} onRetry={props.onRetry} /> : null}
      {planned && account && props.rows ? (
        <Review
          bare
          rows={props.rows}
          account={account}
          filter={f.filter}
          onFilter={props.onFilter}
          results={f.results}
          busy={props.busy}
          onToggle={props.onToggle}
          onToggleAll={props.onToggleAll}
          onEdit={props.onEdit}
        />
      ) : null}
      {props.onImport ? (
        <Button variant="tonal" icon="UploadFile" disabled={props.busy || props.selectedCount === 0} busy={props.importing} onClick={props.onImport} style={{ alignSelf: 'flex-end' }}>
          {t('web_imap_import_file', props.selectedCount)}
        </Button>
      ) : null}
      {props.outcome}
    </div>
  );
}
