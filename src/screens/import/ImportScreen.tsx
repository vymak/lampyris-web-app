/*
 * Bank statement import (web only; the firefly-import-statement skill of the firefly-iii agent in the browser):
 * drop or pick a KB+ / ČSOB CSV, a camt.053 XML or a GPC statement, choose the target account (preselected by the account
 * number or IBAN in the file), review every row (new, already in Firefly III, transfer to an own account, similar
 * transaction; suggested category, budget and counterparty, editable), and write the selected rows after an explicit
 * confirmation, one by one with progress and a result per row. The file never leaves the browser; only the created
 * transactions are sent to the server.
 *
 * The review state lives here and is NOT reloaded on data changes (useLoad would reset it after every write).
 *
 * "Synchronizovat z e-mailu" (EmailSync.tsx) replaces the file flow with the statements found in the mailbox.
 */
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import type { BulkItemResult } from '@/domain/bulk';
import type { Suggestion } from '@/domain/models';
import { t } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { Card, InfoBanner } from '@/ui/components/Cards';
import { Screen } from '@/ui/components/Screen';
import { ErrorState } from '@/ui/components/States';
import { findAccountByNumber, normalizeAccount } from './accountNumbers';
import { importRows, loadImportContext, periodOf, withOutcome } from './importData';
import { planImport, rowsToImport, selectAll, withAiChoice, type ImportRow } from './importPlan';
import { parseStatementFile, type TextEncoding } from './parseStatement';
import type { ParsedStatement } from './statement';
import { AiCategories } from './AiCategories';
import { BalanceCheck, ConfirmImport, FORMAT_LABEL, Review, RowEditDialog, StatementCard, fileErrorText, formatPeriodOf, type Filter } from './ImportReview';
import { EmailSync, EmailSyncEntry } from './EmailSync';
import './import.css';

interface LoadedFile {
  name: string;
  statement: ParsedStatement;
  encoding: TextEncoding;
}

export default function ImportScreen() {
  const navigate = useNavigate();
  const source = useData();
  const accountsLoad = useLoad((s) => s.firefly.accounts('asset'), []);
  const accounts = useMemo(() => (accountsLoad.data ?? []).filter((a) => a.active), [accountsLoad.data]);

  const [file, setFile] = useState<LoadedFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [matched, setMatched] = useState(false);

  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [budgets, setBudgets] = useState<Suggestion[]>([]);
  const [contextError, setContextError] = useState<unknown>(null);
  const [contextRun, setContextRun] = useState(0);
  const seq = useRef(0);
  /** Ids of the account's transactions when the rows were planned. */
  const known = useRef<ReadonlySet<string>>(new Set());

  const [filter, setFilter] = useState<Filter>('all');
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [results, setResults] = useState<Map<string, BulkItemResult>>(new Map());
  const [summary, setSummary] = useState<{ ok: number; failed: number } | null>(null);
  const [balance, setBalance] = useState<Big | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [emailMode, setEmailMode] = useState(false);
  // ?email=1 (the quick search's "Synchronizovat z e-mailu", src/screens/palette) starts the e-mail sync right away.
  const [search, setSearch] = useSearchParams();
  useEffect(() => {
    if (search.get('email') !== '1') return;
    setEmailMode(true);
    setSearch({}, { replace: true });
  }, [search, setSearch]);

  const account = accounts.find((a) => a.id === accountId) ?? null;

  const openFile = async (picked: File) => {
    setReading(true);
    setFileError(null);
    try {
      const { statement, encoding } = parseStatementFile(new Uint8Array(await picked.arrayBuffer()));
      setFile({ name: picked.name, statement, encoding });
      setRows(null);
      setResults(new Map());
      setSummary(null);
      setBalance(null);
      setFilter('all');
    } catch (e) {
      setFile(null);
      setFileError(fileErrorText(e));
    } finally {
      setReading(false);
    }
  };

  // Preselect the account named in the file (number or IBAN), once per file: an account reload after the import
  // must not undo the user's own choice.
  const accountsReady = accounts.length > 0;
  useEffect(() => {
    if (!file || !accountsReady) return;
    const found =
      findAccountByNumber(file.statement.accountNumber, accounts) ?? findAccountByNumber(normalizeAccount(file.statement.iban), accounts);
    setAccountId(found?.id ?? '');
    setMatched(!!found);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, accountsReady]);

  // Plan the rows for the chosen account (only when the file or the account changes, never after our own writes).
  useEffect(() => {
    const statement = file?.statement;
    const target = accounts.find((a) => a.id === accountId);
    if (!statement || !target) {
      setRows(null);
      return;
    }
    const n = ++seq.current;
    setRows(null);
    // A question to the AI about the previous rows is abandoned with them.
    setAiBusy(false);
    setContextError(null);
    loadImportContext(source, target, accountsLoad.data ?? accounts, ...periodOf(statement)).then(
      (context) => {
        if (n !== seq.current) return;
        setBudgets([...context.budgets]);
        known.current = new Set(context.existing.map((g) => g.id));
        setRows(planImport(statement.rows, context));
        setResults(new Map());
        setSummary(null);
        setBalance(null);
      },
      (e) => {
        if (n === seq.current) setContextError(e);
      },
    );
    // accountsLoad.data is read once per plan; a reload of the accounts after a write must not re-plan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, accountId, source, contextRun]);

  const update = (key: string, change: Partial<ImportRow>) => setRows((current) => current?.map((r) => (r.key === key ? { ...r, ...change } : r)) ?? null);

  const selected = rows ? rowsToImport(rows) : [];
  const runImport = async () => {
    if (!rows || !account || !file || selected.length === 0) return;
    setConfirming(false);
    setProgress({ done: 0, total: selected.length });
    const stored = rows.flatMap((r) => (r.duplicate ? [r.duplicate.group.id] : []));
    const result = await importRows(
      { source, account, ownAccounts: accountsLoad.data ?? accounts, statement: file.statement, known: new Set([...known.current, ...stored]) },
      selected,
      (done, total) => setProgress({ done, total }),
    );
    const byKey = new Map(result.items.map((i) => [i.id, i]));
    setResults((current) => new Map([...current, ...byKey]));
    setRows((current) => (current ? withOutcome(current, result) : null));
    const ok = result.items.filter((i) => i.status === 'done').length;
    setSummary({ ok, failed: result.items.length - ok });
    setProgress(null);
    if (file?.statement.closingBalance != null) {
      try {
        const stored = await source.firefly.account(account.id);
        // No statement has the virtual balance, which the server counts in.
        setBalance(stored.balance.minus(stored.virtualBalance ?? 0));
      } catch {
        setBalance(null);
      }
    }
  };

  if (emailMode) {
    return (
      <Screen title={t('web_import_title')} onBack={() => navigate(-1)} wide>
        <EmailSync accounts={accounts} allAccounts={accountsLoad.data ?? accounts} accountsError={accountsLoad.state.status === 'error' ? accountsLoad.state.error : null} onClose={() => setEmailMode(false)} />
      </Screen>
    );
  }

  return (
    <Screen title={t('web_import_title')} onBack={() => navigate(-1)} wide>
      <div className="stack gap-16" style={{ paddingTop: 8, paddingBottom: 24 }}>
        <FileCard file={file} reading={reading} error={fileError} onFile={openFile} onReset={() => setFile(null)} />
        {!file ? <EmailSyncEntry onStart={() => setEmailMode(true)} /> : null}
        {file ? (
          <StatementCard
            statement={file.statement}
            accounts={accounts}
            accountsError={accountsLoad.state.status === 'error' ? accountsLoad.state.error : null}
            accountId={accountId}
            matched={matched}
            onAccount={(id) => {
              setAccountId(id);
              setMatched(false);
            }}
          />
        ) : null}
        {file && account && !rows && !contextError ? (
          <Card>
            <div className="stack gap-8">
              <span className="body-medium">{t('web_import_loading_context')}</span>
              <div className="lp-linear-progress" />
            </div>
          </Card>
        ) : null}
        {contextError ? <ErrorState error={contextError} onRetry={() => setContextRun((x) => x + 1)} /> : null}
        {file && account && rows ? (
          <AiCategories
            key={`${file.name}|${accountId}|${contextRun}`}
            rows={rows.map((row) => ({ id: row.key, row }))}
            disabled={progress !== null}
            busy={aiBusy}
            onBusy={setAiBusy}
            onChoices={(choices) => setRows((current) => current?.map((r) => (choices.has(r.key) ? withAiChoice(r, choices.get(r.key)!) : r)) ?? null)}
          />
        ) : null}
        {file && account && rows ? (
          <Review
            rows={rows}
            account={account}
            filter={filter}
            onFilter={setFilter}
            results={results}
            busy={progress !== null || aiBusy}
            onToggle={(key, value) => update(key, { selected: value })}
            onToggleAll={(value) => setRows((current) => (current ? selectAll(current, value) : null))}
            onEdit={setEditing}
          />
        ) : null}
        {summary ? (
          <InfoBanner
            tone={summary.failed > 0 ? 'error' : 'success'}
            text={[t('web_import_result_ok', summary.ok), summary.failed > 0 ? t('web_import_result_failed', summary.failed) : null].filter(Boolean).join(' ')}
            action={
              account ? (
                <Button variant="text" icon="AccountBalance" onClick={() => navigate(paths.account(account.id))}>
                  {t('web_import_show_account')}
                </Button>
              ) : undefined
            }
          />
        ) : null}
        {balance && account && file?.statement.closingBalance && (file.statement.currency ?? account.currency.code) === account.currency.code ? (
          <BalanceCheck
            balance={balance}
            closing={file.statement.closingBalance}
            account={account}
            onReconcile={() => {
              const [start, end] = periodOf(file.statement);
              navigate(paths.reconcile(account.id, { period: { start, end }, closing: file.statement.closingBalance!.toFixed() }));
            }}
          />
        ) : null}
        {file && account && rows ? (
          <div className="imp-actions">
            {progress ? (
              <div className="grow stack gap-8" role="status">
                <span className="body-medium">{t('web_import_progress', progress.done, progress.total)}</span>
                <div className="lp-progress">
                  <div className="lp-progress-bar" style={{ width: `${(100 * progress.done) / Math.max(1, progress.total)}%`, background: 'var(--primary)' }} />
                </div>
              </div>
            ) : selected.length === 0 ? (
              <span className="grow body-medium on-surface-variant">{t('web_import_nothing_selected')}</span>
            ) : null}
            <Button icon="UploadFile" disabled={selected.length === 0 || aiBusy} busy={progress !== null} onClick={() => setConfirming(true)}>
              {t('web_import_import_button', selected.length)}
            </Button>
          </div>
        ) : null}
      </div>

      {editing && rows && account ? (
        <RowEditDialog
          row={rows.find((r) => r.key === editing)!}
          account={account}
          accounts={accounts}
          budgets={budgets}
          onDismiss={() => setEditing(null)}
          onApply={(change) => {
            update(editing, change);
            setEditing(null);
          }}
        />
      ) : null}
      {confirming && account ? <ConfirmImport rows={selected} account={account} onConfirm={runImport} onDismiss={() => setConfirming(false)} /> : null}
    </Screen>
  );
}

function FileCard({ file, reading, error, onFile, onReset }: { file: LoadedFile | null; reading: boolean; error: string | null; onFile: (f: File) => void; onReset: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const picked = e.dataTransfer.files[0];
    if (picked) onFile(picked);
  };
  const picker = (
    <input
      ref={input}
      type="file"
      className="imp-file-input"
      aria-label={t('web_import_file_input')}
      accept=".csv,.xml,.gpc,.txt,text/csv,application/xml,text/xml,text/plain"
      onChange={(e) => {
        const picked = e.target.files?.[0];
        e.target.value = '';
        if (picked) onFile(picked);
      }}
    />
  );
  if (file) {
    return (
      <Card>
        <div className="row gap-12">
          <Icon icon="Description" style={{ color: 'var(--primary)' }} />
          <div className="grow stack" style={{ minWidth: 0 }}>
            <span className="title-small ellipsis">{file.name}</span>
            <span className="body-small on-surface-variant">
              {t('web_import_file_line', t(FORMAT_LABEL[file.statement.format]), formatPeriodOf(file.statement), file.encoding === 'utf-8' ? 'UTF-8' : 'Windows-1250')}
            </span>
          </div>
          {picker}
          <Button variant="text" icon="Refresh" onClick={() => input.current?.click()}>
            {t('web_import_change_file')}
          </Button>
          <IconButton icon="Close" label={t('common_close')} onClick={onReset} />
        </div>
      </Card>
    );
  }
  return (
    <Card>
      <div className="stack gap-16">
        <p className="body-medium" style={{ margin: 0 }}>
          {t('web_import_intro')}
        </p>
        <div
          className={`imp-drop${over ? ' over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
        >
          <Icon icon="UploadFile" size={40} style={{ color: 'var(--primary)' }} />
          <span className="title-medium">{t('web_import_drop')}</span>
          <span className="body-small on-surface-variant">{t('web_import_drop_or')}</span>
          {picker}
          <Button variant="tonal" busy={reading} onClick={() => input.current?.click()}>
            {t('web_import_pick')}
          </Button>
        </div>
        <span className="body-small on-surface-variant">{t('web_import_formats')}</span>
        {reading ? <span className="body-medium">{t('web_import_reading')}</span> : null}
        {error ? <InfoBanner tone="error" text={error} /> : null}
      </div>
    </Card>
  );
}
