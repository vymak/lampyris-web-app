/*
 * The review parts of the statement import, shared by a single uploaded file (ImportScreen) and the e-mail sync
 * (EmailSync): the statement facts with the target account, the table of rows with their status, the row editor, the
 * confirmation and the closing balance check.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import type { BulkItemResult } from '@/domain/bulk';
import type { Account, Currency, Suggestion } from '@/domain/models';
import { formatDate, formatPeriod } from '@/format/date';
import { formatAmountPlain, parseAmount } from '@/format/money';
import { t } from '@/i18n/i18n';
import { Big, ZERO } from '@/lib/decimal';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { Badge, Card, InfoBanner } from '@/ui/components/Cards';
import { ConfirmDialog, Dialog } from '@/ui/components/Dialogs';
import { AutocompleteField, SegmentedButtons, SelectField, TextArea, TextField } from '@/ui/components/Fields';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { ErrorState } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { maskedAccountNumber } from '@/ui/components/labels';
import { bookedAmount, canEdit, canImport, isFresh, isPlain, missingCurrency, type ImportRow } from './importPlan';
import { StatementError, type ParsedStatement, type StatementFormat } from './statement';

export type Filter = 'all' | 'new' | 'duplicates';

export const FORMAT_LABEL: Record<StatementFormat, string> = {
  KB_CSV: 'web_import_format_kb',
  CSOB_CSV: 'web_import_format_csob',
  CAMT053: 'web_import_format_camt',
  GPC: 'web_import_format_gpc',
  CSOB_CARD_MAIL: 'web_import_format_csob_card',
  AI_CARD_MAIL: 'web_import_format_ai_card',
};

export function fileErrorText(e: unknown): string {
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

export function formatPeriodOf(s: ParsedStatement): string {
  return s.start && s.end ? formatPeriod(s.start, s.end) : '';
}

export function accountLabel(a: Account): string {
  const masked = maskedAccountNumber(a);
  return masked ? `${a.name} · ${masked}` : a.name;
}

/** The currency of a row's amount: not always the account's. */
const currencyOf = (r: ImportRow, account: Account): Currency =>
  r.row.currency === account.currency.code ? account.currency : { id: '', code: r.row.currency, symbol: r.row.currency, decimals: 2, name: r.row.currency };

export function StatementCard(props: {
  statement: ParsedStatement;
  accounts: Account[];
  accountsError: unknown;
  accountId: string;
  matched: boolean;
  onAccount: (id: string) => void;
  /** Rendered without its own card (inside another one). */
  bare?: boolean;
}) {
  const { statement } = props;
  const account = props.accounts.find((a) => a.id === props.accountId);
  const named = statement.iban ?? statement.accountNumber;
  const content = (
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
          labelBackground={props.bare ? 'var(--surface-container-low)' : undefined}
        />
      )}
      {!props.accountId && props.accounts.length > 0 ? <InfoBanner tone="warning" text={t('web_import_account_not_matched')} /> : null}
      {account && statement.currency && account.currency.code !== statement.currency ? (
        <InfoBanner tone="warning" text={t('web_import_currency_mismatch', statement.currency, account.currency.code)} />
      ) : null}
    </div>
  );
  return props.bare ? content : <Card>{content}</Card>;
}

export function Review(props: {
  rows: ImportRow[];
  account: Account;
  filter: Filter;
  onFilter: (f: Filter) => void;
  results: Map<string, BulkItemResult>;
  busy: boolean;
  onToggle: (key: string, value: boolean) => void;
  onToggleAll: (value: boolean) => void;
  onEdit: (key: string) => void;
  /** Rendered without its own card (inside another one). */
  bare?: boolean;
}) {
  const { rows } = props;
  const fresh = rows.filter(isFresh);
  const counts = {
    fresh: fresh.length,
    duplicates: rows.length - fresh.length,
    transfers: fresh.filter((r) => r.type === 'TRANSFER').length,
    check: fresh.filter((r) => r.nearMatch).length,
  };
  const visible = rows.filter((r) => (props.filter === 'all' ? true : props.filter === 'new' ? isFresh(r) : !isFresh(r)));
  const selectable = fresh.filter(isPlain);
  const allSelected = selectable.length > 0 && selectable.every((r) => r.selected);
  const body = (
    <>
      <div className="stack gap-12" style={{ padding: props.bare ? '0 0 12px' : 16 }}>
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
      <div style={{ padding: props.bare ? 0 : '0 8px 8px' }}>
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
                  disabled={props.busy || selectable.length === 0}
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
    </>
  );
  return props.bare ? <div>{body}</div> : <Card padding="none">{body}</Card>;
}

function ReviewRow({ row: r, account, result, busy, onToggle, onEdit }: { row: ImportRow; account: Account; result: BulkItemResult | null; busy: boolean; onToggle: (key: string, value: boolean) => void; onEdit: (key: string) => void }) {
  const money = useMoneyString();
  const importable = canImport(r);
  const selectable = importable || !!r.canTakeOver;
  const missing = canEdit(r) && r.enteredAmount === null ? missingCurrency(r) : null;
  const counterparty =
    r.type === 'TRANSFER' && r.transferAccount
      ? t(r.row.amount.lt(0) ? 'web_import_status_transfer_out' : 'web_import_status_transfer_in', r.transferAccount.name)
      : r.counterparty !== r.description
        ? r.counterparty
        : null;
  return (
    <tr className={(r.duplicate || r.batchDuplicate) && !r.selected ? 'dim' : undefined}>
      <td className="imp-sel">
        <input
          type="checkbox"
          className="lp-checkbox"
          aria-label={t('web_import_select_row', r.description)}
          checked={r.selected && importable}
          disabled={busy || !selectable}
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
          {r.nearMatch && isFresh(r) ? (
            <Link className="imp-sub" to={paths.transaction(r.nearMatch.id)} target="_blank" rel="noreferrer">
              <Icon icon="OpenInNew" size={14} />{' '}
              {t('web_import_status_near', r.nearMatch.splits[0].description, money(r.nearMatch.splits[0].amount, r.nearMatch.splits[0].currency))}
            </Link>
          ) : null}
          {missing ? <span className="imp-sub">{t('web_import_missing_amount', missing)}</span> : null}
          {result?.status === 'failed' && result.error ? <span className="imp-error">{t('web_import_status_failed', errorMessage(result.error))}</span> : null}
        </div>
      </td>
      <td className="imp-cat">
        {r.type === 'TRANSFER' ? null : (
          <div className="imp-desc">
            <span>{r.categoryName || t('data_no_category')}</span>
            {r.type === 'WITHDRAWAL' ? <span className="imp-sub">{r.budgetName ?? t('data_no_budget')}</span> : null}
            {r.suggestedBy ? <span className="imp-sub">{t(`web_import_suggested_${r.suggestedBy}`)}</span> : null}
          </div>
        )}
      </td>
      <td className="imp-amount">
        <MoneyText amount={r.row.amount} currency={currencyOf(r, account)} colorBySign showPlusSign />
      </td>
      <td className="imp-edit">
        {canEdit(r) ? <IconButton icon="Edit" label={t('web_import_edit_row', r.description)} disabled={busy} onClick={() => onEdit(r.key)} /> : null}
      </td>
    </tr>
  );
}

function StatusBadges({ row: r, result }: { row: ImportRow; result: BulkItemResult | null }) {
  if (r.duplicate?.reason === 'imported' || result?.status === 'done') return <Badge tone="success">{t('web_import_status_imported')}</Badge>;
  if (r.batchDuplicate && !r.duplicate) return <Badge>{t('web_imap_status_batch')}</Badge>;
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

export function BalanceCheck({ balance, closing, account, onReconcile }: { balance: Big; closing: Big; account: Account; onReconcile: () => void }) {
  const money = useMoneyString();
  const difference = balance.minus(closing);
  return (
    <InfoBanner
      tone={difference.eq(ZERO) ? 'success' : 'warning'}
      action={
        <Button variant="text" icon="Verified" onClick={onReconcile}>
          {t('web_reconcile_action')}
        </Button>
      }
      text={`${t('web_import_balance', money(balance, account.currency), money(closing, account.currency))} ${
        difference.eq(ZERO) ? t('web_import_balance_match') : t('web_import_balance_mismatch', money(difference.abs(), account.currency))
      }`}
    />
  );
}

export function ConfirmImport({ rows, account, onConfirm, onDismiss }: { rows: ImportRow[]; account: Account; onConfirm: () => void; onDismiss: () => void }) {
  const money = useMoneyString();
  const income = rows.filter((r) => r.row.amount.gt(0)).reduce((s, r) => s.plus(bookedAmount(r) ?? ZERO), ZERO);
  const expenses = rows.filter((r) => r.row.amount.lt(0)).reduce((s, r) => s.plus(bookedAmount(r)?.abs() ?? ZERO), ZERO);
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

export function RowEditDialog(props: { row: ImportRow; account: Account; accounts: Account[]; budgets: Suggestion[]; onDismiss: () => void; onApply: (change: Partial<ImportRow>) => void }) {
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
  const missing = missingCurrency({ ...r, type, transferAccount });
  // An amount typed for another currency (another transfer account) does not count.
  const [entered, setEntered] = useState({ currency: missingCurrency(r), text: r.enteredAmount ? formatAmountPlain(r.enteredAmount, 2) : '' });
  const enteredText = entered.currency === missing ? entered.text : '';
  const parsed = missing ? parseAmount(enteredText.trim(), 12) : null;
  const enteredAmount = parsed?.gt(0) ? parsed : null;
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
            disabled={description.trim() === '' || (enteredText.trim() !== '' && enteredAmount === null)}
            onClick={() =>
              props.onApply({
                type,
                transferAccount,
                enteredAmount,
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
          <MoneyText amount={r.row.amount} currency={currencyOf(r, props.account)} colorBySign showPlusSign />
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
        {missing ? (
          <TextField
            label={t('web_import_field_amount_in', missing)}
            value={enteredText}
            onChange={(text) => setEntered({ currency: missing, text })}
            inputMode="decimal"
            suffix={missing}
            labelBackground={background}
          />
        ) : null}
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
