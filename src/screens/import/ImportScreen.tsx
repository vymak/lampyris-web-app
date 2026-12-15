/*
 * Bank statement import (web only; the firefly-import-statement skill of the firefly-iii agent in the browser):
 * drop or pick a KB+ / ČSOB CSV, a camt.053 XML or a GPC statement, choose the target account (preselected by the account
 * number or IBAN in the file), review every row (new, already in Firefly III, transfer to an own account, similar
 * transaction; suggested category, budget and counterparty, editable), and write the selected rows after an explicit
 * confirmation, one by one with progress and a result per row. The file never leaves the browser; only the created
 * transactions are sent to the server.
 *
 * The review state lives here and is NOT reloaded on data changes (useLoad would reset it after every write).
 */
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import type { BulkItemResult } from '@/domain/bulk';
import type { Account, Suggestion } from '@/domain/models';
import { formatDate, formatPeriod } from '@/format/date';
import { t } from '@/i18n/i18n';
import { Big, ZERO } from '@/lib/decimal';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { Badge, Card, InfoBanner } from '@/ui/components/Cards';
import { ConfirmDialog, Dialog } from '@/ui/components/Dialogs';
import { AutocompleteField, SegmentedButtons, SelectField, TextArea, TextField } from '@/ui/components/Fields';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { Screen } from '@/ui/components/Screen';
import { ErrorState } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { maskedAccountNumber } from '@/ui/components/labels';
import { findAccountByNumber, normalizeAccount } from './accountNumbers';
import { loadImportContext, writeImport } from './importData';
import { canImport, planImport, rowsToImport, type ImportRow } from './importPlan';
import { parseStatementFile, type TextEncoding } from './parseStatement';
import { StatementError, type ParsedStatement, type StatementFormat } from './statement';
import './import.css';

interface LoadedFile {
  name: string;
  statement: ParsedStatement;
  encoding: TextEncoding;
}

type Filter = 'all' | 'new' | 'duplicates';

const FORMAT_LABEL: Record<StatementFormat, string> = {
  KB_CSV: 'web_import_format_kb',
  CSOB_CSV: 'web_import_format_csob',
  CAMT053: 'web_import_format_camt',
  GPC: 'web_import_format_gpc',
};

function fileErrorText(e: unknown): string {
  if (e instanceof StatementError) {
    switch (e.code) {
      case 'unknownFormat':
        return t('web_import_error_unknown');
      case 'noRows':
        return t('web_import_error_empty');
      case 'malformed':
        return t('web_import_error_malformed', e.message);
    }
  }
  return t('web_import_error_read');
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

  const [filter, setFilter] = useState<Filter>('all');
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [results, setResults] = useState<Map<string, BulkItemResult>>(new Map());
  const [summary, setSummary] = useState<{ ok: number; failed: number } | null>(null);
  const [balance, setBalance] = useState<Big | null>(null);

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
    setContextError(null);
    const start = statement.start ?? statement.rows[0].date;
    const end = statement.end ?? statement.rows[statement.rows.length - 1].date;
    loadImportContext(source, target, accountsLoad.data ?? accounts, start, end).then(
      (context) => {
        if (n !== seq.current) return;
        setBudgets([...context.budgets]);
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
    if (!rows || !account || selected.length === 0) return;
    setConfirming(false);
    setProgress({ done: 0, total: selected.length });
    const result = await writeImport(source, selected, account, (done, total) => setProgress({ done, total }));
    const byKey = new Map(result.items.map((i) => [i.id, i]));
    setResults((current) => new Map([...current, ...byKey]));
    setRows((current) =>
      current?.map((r) => {
        const item = byKey.get(r.key);
        return item?.status === 'done' && item.group ? { ...r, duplicate: { group: item.group, reason: 'imported' }, selected: false } : r;
      }) ?? null,
    );
    const ok = result.items.filter((i) => i.status === 'done').length;
    setSummary({ ok, failed: result.items.length - ok });
    setProgress(null);
    if (file?.statement.closingBalance != null) {
      try {
        setBalance((await source.firefly.account(account.id)).balance);
      } catch {
        setBalance(null);
      }
    }
  };

  return (
    <Screen title={t('web_import_title')} onBack={() => navigate(-1)} wide>
      <div className="stack gap-16" style={{ paddingTop: 8, paddingBottom: 24 }}>
        <FileCard file={file} reading={reading} error={fileError} onFile={openFile} onReset={() => setFile(null)} />
        {file ? (
          <StatementCard
            file={file}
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
          <Review
            rows={rows}
            account={account}
            filter={filter}
            onFilter={setFilter}
            results={results}
            busy={progress !== null}
            onToggle={(key, value) => update(key, { selected: value })}
            onToggleAll={(value) => setRows((current) => current?.map((r) => (r.duplicate ? r : { ...r, selected: value })) ?? null)}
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
        {balance && account && file?.statement.closingBalance ? <BalanceCheck balance={balance} closing={file.statement.closingBalance} account={account} /> : null}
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
            <Button icon="UploadFile" disabled={selected.length === 0} busy={progress !== null} onClick={() => setConfirming(true)}>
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

function formatPeriodOf(s: ParsedStatement): string {
  return s.start && s.end ? formatPeriod(s.start, s.end) : '';
}

function accountLabel(a: Account): string {
  const masked = maskedAccountNumber(a);
  return masked ? `${a.name} · ${masked}` : a.name;
}

function StatementCard(props: {
  file: LoadedFile;
  accounts: Account[];
  accountsError: unknown;
  accountId: string;
  matched: boolean;
  onAccount: (id: string) => void;
}) {
  const { statement } = props.file;
  const account = props.accounts.find((a) => a.id === props.accountId);
  const named = statement.iban ?? statement.accountNumber;
  return (
    <Card>
      <div className="stack gap-12">
        <div className="imp-facts body-medium">
          <span>{named ? t('web_import_statement_account', named) : t('web_import_statement_no_account')}</span>
          {statement.start && statement.end ? <span>{t('web_import_period', formatPeriod(statement.start, statement.end))}</span> : null}
          <span>{t('web_import_rows_count', statement.rows.length)}</span>
          {statement.skippedPending > 0 ? <span>{t('web_import_skipped_pending', statement.skippedPending)}</span> : null}
          {statement.skippedStatements > 0 ? <span>{t('web_import_skipped_statements', statement.skippedStatements)}</span> : null}
        </div>
        {props.accountsError ? (
          <ErrorState error={props.accountsError} />
        ) : (
          <SelectField
            label={t('web_import_target_account')}
            value={props.accountId}
            onChange={props.onAccount}
            placeholder={t('web_import_target_placeholder')}
            options={props.accounts.map((a) => ({ value: a.id, label: accountLabel(a) }))}
            leadingIcon="AccountBalance"
            supportingText={props.matched ? t('web_import_account_matched') : undefined}
          />
        )}
        {!props.accountId && props.accounts.length > 0 ? <InfoBanner tone="warning" text={t('web_import_account_not_matched')} /> : null}
        {account && statement.currency && account.currency.code !== statement.currency ? (
          <InfoBanner tone="warning" text={t('web_import_currency_mismatch', statement.currency, account.currency.code)} />
        ) : null}
      </div>
    </Card>
  );
}

function Review(props: {
  rows: ImportRow[];
  account: Account;
  filter: Filter;
  onFilter: (f: Filter) => void;
  results: Map<string, BulkItemResult>;
  busy: boolean;
  onToggle: (key: string, value: boolean) => void;
  onToggleAll: (value: boolean) => void;
  onEdit: (key: string) => void;
}) {
  const { rows } = props;
  const fresh = rows.filter((r) => !r.duplicate);
  const counts = {
    fresh: fresh.length,
    duplicates: rows.length - fresh.length,
    transfers: fresh.filter((r) => r.type === 'TRANSFER').length,
    check: fresh.filter((r) => r.nearMatch).length,
  };
  const visible = rows.filter((r) => (props.filter === 'all' ? true : props.filter === 'new' ? !r.duplicate : !!r.duplicate));
  const allSelected = fresh.length > 0 && fresh.every((r) => r.selected);
  return (
    <Card padding="none">
      <div className="stack gap-12" style={{ padding: 16 }}>
        <div className="imp-counts">
          <Badge tone="success">{t('web_import_count_new', counts.fresh)}</Badge>
          <Badge>{t('web_import_count_duplicates', counts.duplicates)}</Badge>
          <Badge>{t('web_import_count_transfers', counts.transfers)}</Badge>
          {counts.check > 0 ? <Badge tone="warning">{t('web_import_count_check', counts.check)}</Badge> : null}
        </div>
        <SegmentedButtons<Filter>
          ariaLabel={t('web_import_filter_label')}
          value={props.filter}
          onChange={props.onFilter}
          segments={[
            { value: 'all', label: t('web_import_filter_all') },
            { value: 'new', label: t('web_import_filter_new') },
            { value: 'duplicates', label: t('web_import_filter_duplicates') },
          ]}
        />
      </div>
      <div style={{ padding: '0 8px 8px' }}>
        <table className="imp-table">
          <thead>
            <tr>
              <th className="imp-sel">
                <input
                  type="checkbox"
                  className="lp-checkbox"
                  aria-label={t('web_import_select_all')}
                  title={t('web_import_select_all')}
                  checked={allSelected}
                  disabled={props.busy || fresh.length === 0}
                  onChange={(e) => props.onToggleAll(e.target.checked)}
                />
              </th>
              <th>{t('common_date')}</th>
              <th>{t('web_import_col_description')}</th>
              <th>
                {t('common_category')} / {t('common_budget')}
              </th>
              <th className="imp-amount">{t('common_amount')}</th>
              <th className="imp-edit" />
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <ReviewRow key={r.key} row={r} account={props.account} result={props.results.get(r.key) ?? null} busy={props.busy} onToggle={props.onToggle} onEdit={props.onEdit} />
            ))}
          </tbody>
        </table>
        {visible.length === 0 ? <p className="body-medium on-surface-variant" style={{ padding: 16, margin: 0 }}>{t('web_import_no_rows_in_filter')}</p> : null}
      </div>
    </Card>
  );
}

function ReviewRow({ row: r, account, result, busy, onToggle, onEdit }: { row: ImportRow; account: Account; result: BulkItemResult | null; busy: boolean; onToggle: (key: string, value: boolean) => void; onEdit: (key: string) => void }) {
  const money = useMoneyString();
  const importable = canImport(r);
  const counterparty =
    r.type === 'TRANSFER' && r.transferAccount
      ? t(r.row.amount.lt(0) ? 'web_import_status_transfer_out' : 'web_import_status_transfer_in', r.transferAccount.name)
      : r.counterparty !== r.description
        ? r.counterparty
        : null;
  return (
    <tr className={r.duplicate && !r.selected ? 'dim' : undefined}>
      <td className="imp-sel">
        <input
          type="checkbox"
          className="lp-checkbox"
          aria-label={t('web_import_select_row', r.description)}
          checked={r.selected && importable}
          disabled={busy || !importable}
          onChange={(e) => onToggle(r.key, e.target.checked)}
        />
      </td>
      <td className="imp-date">{formatDate(r.row.date)}</td>
      <td className="imp-desc-cell">
        <div className="imp-desc">
          <span className="imp-desc-title">{r.description}</span>
          {counterparty ? <span className="imp-sub">{counterparty}</span> : null}
          <div className="imp-badges">
            <StatusBadges row={r} result={result} />
          </div>
          {r.duplicate && r.duplicate.reason !== 'imported' ? (
            <Link className="imp-sub" to={paths.transaction(r.duplicate.group.id)} target="_blank" rel="noreferrer">
              <Icon icon="OpenInNew" size={14} /> {t('web_import_open_match', r.duplicate.group.splits[0].description)}
            </Link>
          ) : null}
          {r.nearMatch && !r.duplicate ? (
            <Link className="imp-sub" to={paths.transaction(r.nearMatch.id)} target="_blank" rel="noreferrer">
              <Icon icon="OpenInNew" size={14} />{' '}
              {t('web_import_status_near', r.nearMatch.splits[0].description, money(r.nearMatch.splits[0].amount, r.nearMatch.splits[0].currency))}
            </Link>
          ) : null}
          {result?.status === 'failed' && result.error ? <span className="imp-error">{t('web_import_status_failed', errorMessage(result.error))}</span> : null}
        </div>
      </td>
      <td className="imp-cat">
        {r.type === 'TRANSFER' ? null : (
          <div className="imp-desc">
            <span>{r.categoryName || t('data_no_category')}</span>
            {r.type === 'WITHDRAWAL' ? <span className="imp-sub">{r.budgetName ?? t('data_no_budget')}</span> : null}
            {r.suggestedBy ? <span className="imp-sub">{t(r.suggestedBy === 'rule' ? 'web_import_suggested_rule' : 'web_import_suggested_history')}</span> : null}
          </div>
        )}
      </td>
      <td className="imp-amount">
        <MoneyText amount={r.row.amount} currency={account.currency} colorBySign showPlusSign />
      </td>
      <td className="imp-edit">
        {importable ? <IconButton icon="Edit" label={t('web_import_edit_row', r.description)} disabled={busy} onClick={() => onEdit(r.key)} /> : null}
      </td>
    </tr>
  );
}

function StatusBadges({ row: r, result }: { row: ImportRow; result: BulkItemResult | null }) {
  if (r.duplicate?.reason === 'imported' || result?.status === 'done') return <Badge tone="success">{t('web_import_status_imported')}</Badge>;
  return (
    <>
      {r.duplicate ? (
        <Badge>{t(r.duplicate.reason === 'externalId' ? 'web_import_status_duplicate_id' : 'web_import_status_duplicate_amount')}</Badge>
      ) : (
        <Badge tone="success">{t('web_import_status_new')}</Badge>
      )}
      {r.type === 'TRANSFER' ? (
        <Badge>
          <Icon icon="SwapHoriz" size={12} /> {t('common_type_transfer')}
        </Badge>
      ) : null}
      {result?.status === 'failed' ? <Badge tone="error">{t('common_error_generic')}</Badge> : null}
    </>
  );
}

function BalanceCheck({ balance, closing, account }: { balance: Big; closing: Big; account: Account }) {
  const money = useMoneyString();
  const difference = balance.minus(closing);
  return (
    <InfoBanner
      tone={difference.eq(ZERO) ? 'success' : 'warning'}
      text={`${t('web_import_balance', money(balance, account.currency), money(closing, account.currency))} ${
        difference.eq(ZERO) ? t('web_import_balance_match') : t('web_import_balance_mismatch', money(difference.abs(), account.currency))
      }`}
    />
  );
}

function ConfirmImport({ rows, account, onConfirm, onDismiss }: { rows: ImportRow[]; account: Account; onConfirm: () => void; onDismiss: () => void }) {
  const money = useMoneyString();
  const income = rows.filter((r) => r.row.amount.gt(0)).reduce((s, r) => s.plus(r.row.amount), ZERO);
  const expenses = rows.filter((r) => r.row.amount.lt(0)).reduce((s, r) => s.plus(r.row.amount.abs()), ZERO);
  return (
    <ConfirmDialog
      title={t('web_import_confirm_title')}
      icon="UploadFile"
      text={t('web_import_confirm_text', account.name, rows.length, money(income, account.currency), money(expenses, account.currency))}
      confirmLabel={t('web_import_confirm')}
      onConfirm={onConfirm}
      onDismiss={onDismiss}
    />
  );
}

function RowEditDialog(props: { row: ImportRow; account: Account; accounts: Account[]; budgets: Suggestion[]; onDismiss: () => void; onApply: (change: Partial<ImportRow>) => void }) {
  const source = useData();
  const { row: r } = props;
  const [transferId, setTransferId] = useState(r.transferAccount?.id ?? '');
  const [description, setDescription] = useState(r.description);
  const [counterparty, setCounterparty] = useState(r.counterparty);
  const [category, setCategory] = useState(r.categoryName);
  const [budgetId, setBudgetId] = useState(r.budgetId);
  const [notes, setNotes] = useState(r.notes);
  const transferAccount = props.accounts.find((a) => a.id === transferId) ?? null;
  const type: ImportRow['type'] = transferAccount ? 'TRANSFER' : r.row.amount.lt(0) ? 'WITHDRAWAL' : 'DEPOSIT';
  const bank = [r.row.counterpartyName, r.row.counterpartyAccount, r.row.operation, r.row.externalId].filter(Boolean).join(' · ');
  const background = 'var(--surface-container-high)';
  return (
    <Dialog
      title={t('web_import_edit_title')}
      icon="Edit"
      form
      onDismiss={props.onDismiss}
      actions={
        <>
          <Button variant="text" onClick={props.onDismiss}>
            {t('common_cancel')}
          </Button>
          <Button
            variant="text"
            disabled={description.trim() === ''}
            onClick={() =>
              props.onApply({
                type,
                transferAccount,
                description: description.trim(),
                counterparty: counterparty.trim(),
                categoryName: type === 'TRANSFER' ? '' : category.trim(),
                budgetId: type === 'WITHDRAWAL' ? budgetId : '',
                budgetName: props.budgets.find((b) => b.id === budgetId)?.name ?? null,
                notes,
                suggestedBy: null,
              })
            }
          >
            {t('web_import_apply')}
          </Button>
        </>
      }
    >
      <div className="stack gap-16">
        <div className="row gap-8 body-medium">
          <span>{formatDate(r.row.date)}</span>
          <MoneyText amount={r.row.amount} currency={props.account.currency} colorBySign showPlusSign />
        </div>
        {bank ? <span className="body-small on-surface-variant">{t('web_import_bank_details', bank)}</span> : null}
        <SelectField
          label={t('web_import_field_transfer')}
          value={transferId}
          onChange={setTransferId}
          placeholder={t('web_import_not_transfer')}
          options={props.accounts.filter((a) => a.id !== props.account.id).map((a) => ({ value: a.id, label: accountLabel(a) }))}
          labelBackground={background}
        />
        <TextField label={t('common_description')} value={description} onChange={setDescription} labelBackground={background} />
        {type !== 'TRANSFER' ? (
          <>
            <AutocompleteField
              label={t(type === 'WITHDRAWAL' ? 'editor_payee' : 'editor_payer')}
              value={counterparty}
              onChange={setCounterparty}
              onSelect={(item) => setCounterparty(item.label)}
              suggestOnFocus={false}
              labelBackground={background}
              suggest={async (q) =>
                (await source.firefly.autocompleteAccounts(q, [type === 'WITHDRAWAL' ? 'Expense account' : 'Revenue account'])).map((a) => ({ key: a.id, label: a.name }))
              }
            />
            <AutocompleteField
              label={t('common_category')}
              value={category}
              onChange={setCategory}
              onSelect={(item) => setCategory(item.label)}
              labelBackground={background}
              suggest={async (q) => (await source.firefly.autocompleteCategories(q)).map((c) => ({ key: c.id ?? c.name, label: c.name }))}
            />
          </>
        ) : null}
        {type === 'WITHDRAWAL' ? (
          <SelectField
            label={t('common_budget')}
            value={budgetId}
            onChange={setBudgetId}
            placeholder={t('data_no_budget')}
            options={props.budgets.filter((b) => b.id).map((b) => ({ value: b.id!, label: b.name }))}
            labelBackground={background}
          />
        ) : null}
        <TextArea label={t('common_notes')} value={notes} onChange={setNotes} labelBackground={background} rows={3} />
      </div>
    </Dialog>
  );
}

