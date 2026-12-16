/*
 * The rows of the receipts batch (a thumbnail, what the AI or the user filled in, the state of reading, duplicates
 * and saving) and the dialog that edits one row next to a preview of its receipt.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import type { Account, Suggestion } from '@/domain/models';
import { amountInputFilter } from '@/format/amountExpression';
import { formatDate } from '@/format/date';
import { formatNumber } from '@/format/money';
import { t } from '@/i18n/i18n';
import { dateOf, isValidLocalDate } from '@/lib/dates';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { Badge } from '@/ui/components/Cards';
import { Dialog } from '@/ui/components/Dialogs';
import { AutocompleteField, Chip, SelectField, TextArea, TextField } from '@/ui/components/Fields';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { accountLabel } from '@/screens/import/ImportReview';
import { rowAmount, rowForeignAmount, rowProblems, type ReceiptMatch, type ReceiptRow, type RowProblem, withAccount } from './receiptBatch';
import type { RowFlag } from './useReceiptBatch';

const API_EXPENSE = 'Expense account';

const PROBLEM_KEYS: Record<RowProblem, string> = {
  amount: 'web_receipts_problem_amount',
  description: 'web_receipts_problem_description',
  account: 'web_receipts_problem_account',
  date: 'web_receipts_problem_date',
};

/** The row's title: its description, else the merchant, else the file name. */
export const rowTitle = (row: ReceiptRow) => row.description.trim() || row.merchant.trim() || row.name;

function Thumbnail({ row, preview }: { row: ReceiptRow; preview: string | null }) {
  const [broken, setBroken] = useState(false);
  if (row.kind === 'PDF' || !preview || broken) {
    return (
      <span className="rc-thumb rc-thumb-icon" aria-hidden>
        <Icon icon={row.kind === 'PDF' ? 'PictureAsPdf' : 'Image'} size={28} />
      </span>
    );
  }
  return <img className="rc-thumb" src={preview} alt={t('web_receipts_preview', row.name)} onError={() => setBroken(true)} />;
}

export function ReceiptRowItem(props: {
  row: ReceiptRow;
  preview: string | null;
  flag: RowFlag | null;
  /** The stored transaction the receipt will be attached to (null = a new one). */
  attachTo: ReceiptMatch | null;
  onAsNew: (asNew: boolean) => void;
  selected: boolean;
  selectable: boolean;
  account: Account | null;
  aiReady: boolean;
  /** Saving runs: nothing can be changed. */
  busy: boolean;
  saving: boolean;
  onToggle: (value: boolean) => void;
  onEdit: () => void;
  onRemove: () => void;
  onExtract: () => void;
}) {
  const { row, account, flag } = props;
  const money = useMoneyString();
  const title = rowTitle(row);
  const amount = rowAmount(row);
  const foreign = rowForeignAmount(row);
  const readingNow = row.scan === 'queued' || row.scan === 'reading';
  // With an unanswered creation open, the stored copy is looked for by these very values.
  const locked = props.busy || readingNow || !!row.saved || row.lost !== null;
  const problems = row.saved || readingNow || props.attachTo ? [] : rowProblems(row);
  const match = flag?.kind === 'stored' && !row.saved ? flag.match : null;
  const matchedSplit = match ? (match.group.splits.find((s) => s.journalId === match.journalId) ?? match.group.splits[0]) : null;
  const details = [row.merchant.trim() && row.merchant.trim() !== title ? row.merchant.trim() : null, isValidLocalDate(row.date) ? formatDate(row.date) : null, account?.name ?? null, row.category.trim() || null]
    .filter(Boolean)
    .join(' · ');
  const canExtract = props.aiReady && !row.saved && row.lost === null && (row.scan === 'idle' || row.scan === 'error');
  return (
    <li className={`rc-row${row.saved ? ' saved' : ''}${flag && !row.saved ? ' flagged' : ''}`} aria-busy={readingNow || props.saving || undefined}>
      <span className="rc-sel">
        <input
          type="checkbox"
          className="lp-checkbox"
          aria-label={t('web_receipts_select_row', row.name)}
          checked={props.selected}
          disabled={props.busy || !props.selectable}
          onChange={(e) => props.onToggle(e.target.checked)}
        />
      </span>
      <button type="button" className="rc-thumb-button" onClick={props.onEdit} disabled={locked} aria-label={t('web_receipts_edit_row', row.name)}>
        <Thumbnail row={row} preview={props.preview} />
      </button>
      <div className="rc-main">
        <span className="rc-title">{title}</span>
        {details ? <span className="rc-sub">{details}</span> : null}
        <span className="rc-file">{row.name}</span>
        <div className="rc-badges">
          <RowStatus row={row} flag={flag} attachTo={props.attachTo} aiReady={props.aiReady} saving={props.saving} hasProblems={problems.length > 0} />
        </div>
        {match && matchedSplit ? (
          <>
            <Link className="rc-sub" to={paths.transaction(match.group.id)} target="_blank" rel="noreferrer">
              <Icon icon="OpenInNew" size={14} />{' '}
              {t('web_receipts_match_link', matchedSplit.description, money(matchedSplit.amount, matchedSplit.currency), formatDate(dateOf(matchedSplit.date)), matchedSplit.sourceName ?? '')}
            </Link>
            {matchedSplit.hasAttachments ? <span className="rc-warn">{t('web_receipts_match_has_attachment')}</span> : null}
            <div className="row gap-8" role="group" aria-label={t('web_receipts_match_choice', row.name)} style={{ flexWrap: 'wrap', marginTop: 4 }}>
              <Chip label={t('web_receipts_match_attach')} selected={!row.asNew} disabled={props.busy || readingNow} onClick={() => props.onAsNew(false)} />
              <Chip label={t('web_receipts_match_new')} selected={row.asNew} disabled={props.busy || readingNow} onClick={() => props.onAsNew(true)} />
            </div>
          </>
        ) : null}
        {row.saved ? (
          <Link className="rc-sub" to={paths.transaction(row.saved.groupId)}>
            <Icon icon="OpenInNew" size={14} /> {t('web_receipts_open_transaction')}
          </Link>
        ) : null}
        {row.saved?.fillFailed ? <span className="rc-warn">{t('web_receipts_fill_failed')}</span> : null}
        {row.saved?.attachmentFailed ? <span className="rc-warn">{t('web_receipts_attachment_failed')}</span> : null}
        {row.scan === 'error' && row.scanError ? <span className="rc-error">{row.scanError}</span> : null}
        {row.saveError ? <span className="rc-error">{t('web_receipts_save_failed', row.saveError)}</span> : null}
        {row.foreignCurrency && account && !row.saved && !props.attachTo ? (
          <span className="rc-warn">{t('editor_receipt_currency_mismatch', row.foreignCurrency, account.currency.code)}</span>
        ) : null}
        {!row.saved && row.warnings.length > 0 ? (
          <ul className="rc-warnings">
            {row.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        ) : null}
        {problems.length > 0 && (row.scan === 'done' || row.scan === 'error' || !props.aiReady || row.scan === 'idle') ? (
          <span className="rc-sub">{t('web_receipts_missing', problems.map((p) => t(PROBLEM_KEYS[p])).join(', '))}</span>
        ) : null}
      </div>
      <div className="rc-amount">
        {amount && account ? <MoneyText amount={amount} currency={account.currency} type="WITHDRAWAL" className="body-large" /> : <span className="on-surface-variant">—</span>}
        {foreign && row.foreignCurrency ? <span className="rc-sub">{t('web_receipts_foreign_amount', formatNumber(foreign, 2), row.foreignCurrency)}</span> : null}
      </div>
      <div className="rc-actions">
        {canExtract ? (
          <IconButton icon="AutoAwesome" label={t('web_receipts_extract_row', row.name)} onClick={props.onExtract} disabled={props.busy} />
        ) : null}
        {!row.saved ? <IconButton icon="Edit" label={t('web_receipts_edit_row', row.name)} onClick={props.onEdit} disabled={locked} /> : null}
        <IconButton icon="Close" label={t('web_receipts_remove_row', row.name)} onClick={props.onRemove} disabled={props.busy} />
      </div>
    </li>
  );
}

function RowStatus({ row, flag, attachTo, aiReady, saving, hasProblems }: { row: ReceiptRow; flag: RowFlag | null; attachTo: ReceiptMatch | null; aiReady: boolean; saving: boolean; hasProblems: boolean }) {
  if (row.saved) return <Badge tone="success">{t(row.saved.attached ? 'web_receipts_status_attached' : 'common_saved')}</Badge>;
  return (
    <>
      {saving ? (
        <span className="row gap-8">
          <span className="lp-spinner small" aria-hidden />
          <span className="rc-sub">{t('common_saving')}</span>
        </span>
      ) : row.scan === 'reading' ? (
        <span className="row gap-8" role="status">
          <span className="lp-spinner small" aria-hidden />
          <span className="rc-sub">{t('editor_receipt_reading')}</span>
        </span>
      ) : row.scan === 'queued' ? (
        <Badge>{t('web_receipts_status_waiting')}</Badge>
      ) : row.scan === 'error' ? (
        <Badge tone="error">{t('web_receipts_status_error')}</Badge>
      ) : attachTo ? null : hasProblems ? (
        !aiReady || row.scan === 'idle' ? <Badge>{t('web_receipts_status_manual')}</Badge> : null
      ) : (
        <Badge tone="success">{t('web_receipts_status_ready')}</Badge>
      )}
      {flag?.kind === 'stored' ? (
        <Badge tone={flag.match.sure && attachTo ? 'success' : 'warning'}>
          {t(!attachTo ? 'web_receipts_status_duplicate' : flag.match.sure ? 'web_receipts_status_match' : 'web_receipts_status_maybe')}
        </Badge>
      ) : null}
      {flag?.kind === 'batch' ? <Badge tone="warning">{t('web_receipts_status_batch_duplicate')}</Badge> : null}
    </>
  );
}

/** Edits one row next to its receipt; "Použít" changes the row (nothing is saved to Firefly III here). */
export function ReceiptEditDialog(props: {
  row: ReceiptRow;
  preview: string | null;
  accounts: Account[];
  budgets: Suggestion[];
  onDismiss: () => void;
  onApply: (change: Partial<ReceiptRow>) => void;
}) {
  const source = useData();
  const { row } = props;
  const [date, setDate] = useState(row.date);
  const [amount, setAmount] = useState(row.amount);
  const [foreignAmount, setForeignAmount] = useState(row.foreignAmount);
  const [foreignCurrency, setForeignCurrency] = useState(row.foreignCurrency);
  const [merchant, setMerchant] = useState(row.merchant);
  const [merchantId, setMerchantId] = useState(row.merchantId);
  const [description, setDescription] = useState(row.description);
  const [accountId, setAccountId] = useState(row.accountId);
  // Rows added before the accounts loaded get the default account later: a dialog opened meanwhile takes it over.
  useEffect(() => {
    if (!accountId && row.accountId) chooseAccount(row.accountId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.accountId, accountId]);
  const [category, setCategory] = useState(row.category);
  const [budgetId, setBudgetId] = useState(row.budgetId);
  const [notes, setNotes] = useState(row.notes);
  const account = props.accounts.find((a) => a.id === accountId) ?? null;
  /** Another account may have another currency: the amounts move with it. */
  const chooseAccount = (id: string) => {
    const picked = props.accounts.find((a) => a.id === id);
    setAccountId(id);
    if (!picked) return;
    const moved = withAccount({ accountId, amount, foreignAmount, foreignCurrency, receiptCurrency: row.receiptCurrency }, account?.currency.code ?? null, picked);
    setAmount(moved.amount);
    setForeignAmount(moved.foreignAmount);
    setForeignCurrency(moved.foreignCurrency);
  };
  const background = 'var(--surface-container-high)';
  const [imageBroken, setImageBroken] = useState(false);
  const draft = { ...row, date, amount, foreignAmount, foreignCurrency, merchant, merchantId, description, accountId, category, budgetId, notes };
  const amountMissing = rowAmount(draft) === null;
  return (
    <Dialog
      title={t('web_receipts_edit_title')}
      icon="ReceiptLong"
      form
      onDismiss={props.onDismiss}
      actions={
        <>
          <Button variant="text" onClick={props.onDismiss}>
            {t('common_cancel')}
          </Button>
          <Button
            variant="text"
            onClick={() =>
              props.onApply({
                date,
                amount: amount.trim(),
                foreignAmount: foreignAmount.trim(),
                foreignCurrency,
                merchant: merchant.trim(),
                merchantId: merchant.trim() ? merchantId : null,
                description: description.trim(),
                accountId,
                category: category.trim(),
                budgetId,
                notes,
                saveError: null,
              })
            }
          >
            {t('web_receipts_apply')}
          </Button>
        </>
      }
    >
      <div className="rc-edit">
        <div className="rc-edit-preview">
          {row.kind === 'IMAGE' && props.preview && !imageBroken ? (
            <img src={props.preview} alt={t('web_receipts_preview', row.name)} onError={() => setImageBroken(true)} />
          ) : props.preview ? (
            <a className="rc-edit-file" href={props.preview} target="_blank" rel="noreferrer">
              <Icon icon={row.kind === 'PDF' ? 'PictureAsPdf' : 'Image'} size={32} />
              <span>{t('web_receipts_open_file')}</span>
            </a>
          ) : null}
          <span className="rc-file">{row.name}</span>
        </div>
        <div className="stack gap-16 rc-edit-fields">
          <TextField label={t('common_date')} type="date" value={date} onChange={setDate} leadingIcon="Event" labelBackground={background} />
          <TextField
            label={account ? t('web_receipts_amount_in', account.currency.code) : t('common_amount')}
            value={amount}
            onChange={(v) => setAmount(amountInputFilter(v))}
            inputMode="decimal"
            leadingIcon="Payments"
            suffix={account?.currency.symbol}
            error={amountMissing && amount.trim() !== '' ? t('web_receipts_missing', t('web_receipts_problem_amount')) : null}
            labelBackground={background}
          />
          {foreignCurrency ? (
            <TextField
              label={t('web_receipts_receipt_total', foreignCurrency)}
              value={foreignAmount}
              onChange={(v) => setForeignAmount(amountInputFilter(v))}
              inputMode="decimal"
              leadingIcon="CurrencyExchange"
              suffix={foreignCurrency}
              labelBackground={background}
            />
          ) : null}
          <AutocompleteField
            label={t('editor_payee')}
            value={merchant}
            onChange={(v) => {
              setMerchant(v);
              setMerchantId(null);
            }}
            onSelect={(item) => {
              setMerchant(item.label);
              setMerchantId(item.key);
            }}
            suggestOnFocus={false}
            leadingIcon="Storefront"
            labelBackground={background}
            suggest={async (q) => (await source.firefly.autocompleteAccounts(q, [API_EXPENSE])).map((a) => ({ key: a.id, label: a.name }))}
          />
          <TextField label={t('common_description')} value={description} onChange={setDescription} leadingIcon="ShortText" labelBackground={background} />
          <SelectField
            label={t('editor_from_account')}
            value={accountId}
            onChange={chooseAccount}
            // Without an account the select must not pretend the first one is chosen.
            placeholder={props.accounts.length === 0 ? t('web_receipts_no_accounts') : !accountId ? t('common_select') : undefined}
            options={props.accounts.map((a) => ({ value: a.id, label: accountLabel(a) }))}
            leadingIcon="AccountBalance"
            labelBackground={background}
          />
          <AutocompleteField
            label={t('common_category')}
            value={category}
            onChange={setCategory}
            onSelect={(item) => setCategory(item.label)}
            leadingIcon="Category"
            placeholder={t('editor_category_placeholder')}
            labelBackground={background}
            suggest={async (q) => (await source.firefly.autocompleteCategories(q)).map((c) => ({ key: c.id ?? c.name, label: c.name }))}
          />
          <SelectField
            label={t('common_budget')}
            value={budgetId}
            onChange={setBudgetId}
            placeholder={t('data_no_budget')}
            options={props.budgets.filter((b) => b.id).map((b) => ({ value: b.id!, label: b.name }))}
            leadingIcon="PieChart"
            labelBackground={background}
          />
          <TextArea label={t('common_notes')} value={notes} onChange={setNotes} leadingIcon="Notes" labelBackground={background} rows={3} />
        </div>
      </div>
    </Dialog>
  );
}
