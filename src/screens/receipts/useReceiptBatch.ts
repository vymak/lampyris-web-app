/*
 * State of the receipts batch (web only): the rows, the AI reading them two at a time (after the receipt consent),
 * matching with stored withdrawals, and saving the selected rows one by one: the receipt is attached to the matching
 * transaction, or a new one is created with it. The rows live here and are NOT reloaded on data changes (that would lose the user's work).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAi, useAiReady } from '@/app/ai';
import { useData, useLoad } from '@/app/data';
import { aiErrorMessage } from '@/data/ai';
import { getSettings } from '@/data/settings';
import { RECEIPT_JPEG, RECEIPT_PDF } from '@/domain/ai';
import { runBulk, type BulkChange } from '@/domain/bulk';
import { FireflyError, writeOutcomeUnknown } from '@/domain/errors';
import type { AccountSuggestion, TransactionGroup } from '@/domain/models';
import { mergePage } from '@/domain/transactions';
import type { DataSource } from '@/domain/repository';
import { t } from '@/i18n/i18n';
import { today } from '@/lib/dates';
import { useSnackbar } from '@/ui/components/Snackbar';
import { errorMessage } from '@/ui/components/errors';
import { MAX_ATTACHMENT_BYTES, attachmentTargetJournal, formatFileSize } from '@/screens/editor/attachmentLogic';
import { downscaleToJpeg } from '@/screens/editor/receiptImage';
import { RECEIPT_MAX_EDGE, receiptErrorMessage } from '@/screens/editor/receiptLogic';
import { fileIdentity, intakeReceipts, previewBlob, type Rejected } from './fileIntake';
import {
  SCAN_CONCURRENCY, applyScan, batchDuplicates, canSaveRow, defaultAccountId, duplicateRange, findLost, findMatches, isMatchSettled, isRowSelected, missingFields, newRow, rangeCovers,
  rowAttachment, rowDraft, withAccount, type ReceiptMatch, type ReceiptRow,
} from './receiptBatch';

/** Pages of withdrawals loaded for the duplicate check (50 splits each). */
const EXISTING_PAGES = 20;
const API_EXPENSE = 'Expense account';

async function withdrawals(source: DataSource, from: string, to: string): Promise<TransactionGroup[]> {
  let groups: TransactionGroup[] = [];
  for (let page = 1; page <= EXISTING_PAGES; page++) {
    const result = await source.firefly.transactions(page, 'withdrawal', from, to);
    groups = mergePage(groups, result.items);
    if (result.items.length === 0 || result.currentPage >= result.totalPages) break;
  }
  return groups;
}

export type RowFlag = { kind: 'stored'; match: ReceiptMatch } | { kind: 'batch'; of: string };

export interface BatchProgress {
  done: number;
  total: number;
}

/** "a.txt (not an image or PDF), b.pdf (larger than 20 MB)". */
export function rejectedText(rejected: readonly Rejected[]): string {
  return rejected
    .map((r) => {
      switch (r.reason) {
        case 'type':
          return t('web_receipts_reason_type', r.name);
        case 'size':
          return t('web_receipts_reason_size', r.name, formatFileSize(MAX_ATTACHMENT_BYTES));
        case 'empty':
          return t('web_receipts_reason_empty', r.name);
        case 'duplicate':
          return t('web_receipts_reason_duplicate', r.name);
      }
    })
    .join(', ');
}

export function useReceiptBatch() {
  const source = useData();
  const ai = useAi();
  const aiReady = useAiReady();
  const snackbar = useSnackbar();

  const accountsLoad = useLoad((s) => s.firefly.accounts('asset'), []);
  const accounts = useMemo(() => (accountsLoad.data ?? []).filter((a) => a.active), [accountsLoad.data]);
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  const budgetsLoad = useLoad((s) => s.firefly.autocompleteBudgets(''), []);

  const [rows, setRowsState] = useState<ReceiptRow[]>([]);
  const rowsRef = useRef<ReceiptRow[]>([]);
  const setRows = useCallback((transform: (rows: ReceiptRow[]) => ReceiptRow[]) => {
    const next = transform(rowsRef.current);
    if (next === rowsRef.current) return;
    rowsRef.current = next;
    setRowsState(next);
  }, []);
  const update = useCallback(
    (key: string, change: Partial<ReceiptRow> | ((row: ReceiptRow) => ReceiptRow)) =>
      setRows((current) => current.map((r) => (r.key === key ? (typeof change === 'function' ? change(r) : { ...r, ...change }) : r))),
    [setRows],
  );
  const rowOf = (key: string) => rowsRef.current.find((r) => r.key === key) ?? null;

  /** Preview URLs per row (released when the row goes or the screen closes). */
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const previewsRef = useRef<Record<string, string>>({});
  const setPreview = (key: string, url: string | null) => {
    const old = previewsRef.current[key];
    if (old) URL.revokeObjectURL(old);
    const next = { ...previewsRef.current };
    if (url) next[key] = url;
    else delete next[key];
    previewsRef.current = next;
    setPreviews(next);
  };
  const unmounted = useRef(false);
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      for (const url of Object.values(previewsRef.current)) URL.revokeObjectURL(url);
      previewsRef.current = {};
      queue.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Intake ----

  const counter = useRef(0);
  const identities = useRef(new Set<string>());
  /** Rows the receipt consent was asked for (the dialog is open). */
  const [consentFor, setConsentFor] = useState<string[] | null>(null);

  /** The downscaled photo of an image row (once; also its preview). Throws when the image cannot be read. */
  const jpegJobs = useRef(new Map<string, Promise<Blob>>());
  const prepareJpeg = useCallback(
    (key: string): Promise<Blob> => {
      const known = jpegJobs.current.get(key);
      if (known) return known;
      const row = rowOf(key);
      if (!row) return Promise.reject(new Error('gone'));
      const job = downscaleToJpeg(row.file, RECEIPT_MAX_EDGE).then((jpeg) => {
        if (!unmounted.current && rowOf(key)) {
          update(key, { jpeg });
          setPreview(key, URL.createObjectURL(jpeg));
        }
        return jpeg;
      });
      job.catch(() => jpegJobs.current.delete(key));
      jpegJobs.current.set(key, job);
      return job;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [update],
  );

  /**
   * Adds receipt files; [notes] (a shared text) goes into each row's notes. Returns the new rows' keys. [read] false
   * leaves the reading with the AI to the user's tap: for files that did not come from an action on this page.
   */
  const addFiles = (files: readonly File[], notes = '', read = true): string[] => {
    const { accepted, rejected } = intakeReceipts(files, identities.current);
    if (rejected.length > 0) snackbar.show(t('web_receipts_rejected', rejectedText(rejected)), { durationMs: 8000 });
    if (accepted.length === 0) return [];
    const account = defaultAccountId(accountsRef.current, getSettings().defaultAccountId);
    const date = today();
    const added = accepted.map(({ file, kind }) => {
      identities.current.add(fileIdentity(file));
      return newRow(`r${++counter.current}`, file, file.name, kind, date, account, notes.trim());
    });
    setRows((current) => [...current, ...added]);
    for (const row of added) {
      if (row.kind === 'IMAGE') {
        // The original first (most browsers show it at once), the downscaled photo once it is ready.
        setPreview(row.key, URL.createObjectURL(previewBlob(row.file, row.name, row.kind)));
        prepareJpeg(row.key).catch(() => undefined);
      } else {
        setPreview(row.key, URL.createObjectURL(previewBlob(row.file, row.name, row.kind)));
      }
    }
    const keys = added.map((r) => r.key);
    if (aiReady && read) requestScan(keys);
    return keys;
  };

  // New rows wait for the accounts: once loaded, the rows without an account get the default one.
  useEffect(() => {
    if (accounts.length === 0) return;
    const id = defaultAccountId(accounts, getSettings().defaultAccountId);
    const account = accounts.find((a) => a.id === id);
    // One read meanwhile had no account currency to compare with.
    if (account) setRows((current) => (current.some((r) => !r.accountId && !r.saved) ? current.map((r) => (!r.accountId && !r.saved ? withAccount(r, null, account) : r)) : current));
  }, [accounts, setRows]);

  const removeRow = (key: string) => {
    const row = rowOf(key);
    if (!row || savingKey === key) return;
    queue.current = queue.current.filter((k) => k !== key);
    identities.current.delete(fileIdentity(row.file as File));
    jpegJobs.current.delete(key);
    setPreview(key, null);
    setRows((current) => current.filter((r) => r.key !== key));
  };

  const clearSaved = () => {
    for (const row of rowsRef.current.filter((r) => r.saved)) {
      identities.current.delete(fileIdentity(row.file as File));
      jpegJobs.current.delete(row.key);
      setPreview(row.key, null);
    }
    setRows((current) => current.filter((r) => !r.saved));
  };

  // ---- AI ----

  const queue = useRef<string[]>([]);
  const active = useRef(0);
  const [reading, setReading] = useState(0);

  const categoryCache = useRef<Promise<string[]> | null>(null);
  const categoryNames = () => {
    categoryCache.current ??= source.firefly
      .autocompleteCategories('')
      .then((list) => [...new Set(list.map((c) => c.name.trim()).filter((n) => n.length > 0))])
      .catch(() => {
        categoryCache.current = null;
        return [];
      });
    return categoryCache.current;
  };

  /** An existing expense account named exactly like the merchant (ignoring case), or null. */
  const merchantMatch = async (merchant: string | null): Promise<AccountSuggestion | null> => {
    const name = merchant?.trim();
    if (!name) return null;
    try {
      const found = await source.firefly.autocompleteAccounts(name, [API_EXPENSE]);
      return found.find((a) => a.name.trim() === name) ?? found.find((a) => a.name.trim().toLowerCase() === name.toLowerCase()) ?? null;
    } catch {
      return null;
    }
  };

  const scanRow = async (key: string) => {
    update(key, { scan: 'reading', scanError: null });
    try {
      const row = rowOf(key);
      if (!row) return;
      const document = row.kind === 'IMAGE' ? (row.jpeg ?? (await prepareJpeg(key))) : row.file;
      const mime = row.kind === 'IMAGE' ? RECEIPT_JPEG : RECEIPT_PDF;
      const account = accountsRef.current.find((a) => a.id === row.accountId) ?? null;
      const scan = await ai.scanReceipt(document, await categoryNames(), account?.currency.code ?? null, mime);
      const match = await merchantMatch(scan.merchant);
      if (unmounted.current) return;
      // The account may have been changed meanwhile: the currency check uses the current one.
      update(key, (r) => {
        const current = accountsRef.current.find((a) => a.id === r.accountId) ?? account;
        return r.scan === 'reading' ? applyScan(r, scan, match, current?.currency.code ?? null, current?.currency.decimals ?? 2) : r;
      });
    } catch (e) {
      if (!unmounted.current) update(key, { scan: 'error', scanError: receiptErrorMessage(e, aiErrorMessage) });
    }
  };

  const pump = () => {
    while (active.current < SCAN_CONCURRENCY && queue.current.length > 0) {
      const key = queue.current.shift()!;
      if (rowOf(key)?.scan !== 'queued') continue;
      active.current++;
      setReading(active.current);
      void scanRow(key).finally(() => {
        active.current--;
        if (unmounted.current) return;
        setReading(active.current);
        pump();
      });
    }
  };

  const startScan = (keys: string[]) => {
    const wanted = new Set(keys.filter((k) => {
      const row = rowOf(k);
      return row !== null && row.saved === null && (row.scan === 'idle' || row.scan === 'error');
    }));
    if (wanted.size === 0) return;
    setRows((current) => current.map((r) => (wanted.has(r.key) ? { ...r, scan: 'queued', scanError: null } : r)));
    queue.current.push(...wanted);
    pump();
  };

  /** Reads [keys] with the AI: right away with the receipt consent, else after the consent dialog. */
  const requestScan = (keys: string[]) => {
    if (keys.length === 0) return;
    if (ai.getSettings().consentGiven) startScan(keys);
    else setConsentFor((current) => [...(current ?? []), ...keys]);
  };

  const onConsentAgree = () => {
    const keys = consentFor ?? [];
    setConsentFor(null);
    // Not stored (blocked storage): the dialog comes again next time.
    void ai.setConsent(true).catch(() => undefined).then(() => startScan(keys));
  };
  const onConsentDismiss = () => setConsentFor(null);

  /** Stops reading: queued rows go back to waiting; the ones at the AI finish. */
  const stopScan = () => {
    const stopped = new Set(queue.current);
    queue.current = [];
    setRows((current) => current.map((r) => (stopped.has(r.key) && r.scan === 'queued' ? { ...r, scan: 'idle' } : r)));
  };

  // ---- Duplicates ----

  const [existing, setExisting] = useState<{ from: string; to: string; run: number; groups: TransactionGroup[] } | null>(null);
  const [existingRun, setExistingRun] = useState(0);
  /** The check (range and run) that failed. */
  const [checkFailed, setCheckFailed] = useState<string | null>(null);
  const needed = duplicateRange(rows);
  const neededKey = needed ? `${needed.from}|${needed.to}` : '';
  const checkKey = `${neededKey}|${existingRun}`;
  const checked = !needed || (rangeCovers(existing, needed) && existing?.run === existingRun);
  const checkError = !checked && checkFailed === checkKey;
  /** The stored transactions are on their way: saving now could create one that already exists. */
  const checking = !checked && !checkError;
  const existingSeq = useRef(0);
  useEffect(() => {
    if (!needed) return;
    if (checked) return;
    const n = ++existingSeq.current;
    const timer = window.setTimeout(() => {
      void (async () => {
        let groups: TransactionGroup[];
        try {
          groups = await withdrawals(source, needed.from, needed.to);
        } catch {
          // Without the stored transactions only duplicates inside the batch are found: the screen says so.
          if (n === existingSeq.current && !unmounted.current) setCheckFailed(checkKey);
          return;
        }
        if (n === existingSeq.current && !unmounted.current) setExisting({ from: needed.from, to: needed.to, run: existingRun, groups });
      })();
    }, 300);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [neededKey, existingRun, source]);

  /** Groups saved from this batch never flag the rows. */
  const savedIds = useMemo(() => new Set(rows.flatMap((r) => (r.saved ? [r.saved.groupId] : []))), [rows]);
  const flags = useMemo(() => {
    const out = new Map<string, RowFlag>();
    const inBatch = batchDuplicates(rows.filter((r) => r.saved === null));
    const matches = existing ? findMatches(rows, existing.groups, savedIds, (r) => accounts.find((a) => a.id === r.accountId)?.currency.code ?? null) : new Map<string, ReceiptMatch>();
    for (const row of rows) {
      if (row.saved) continue;
      const match = matches.get(row.key);
      if (match) out.set(row.key, { kind: 'stored', match });
      else if (inBatch.has(row.key)) out.set(row.key, { kind: 'batch', of: inBatch.get(row.key)! });
    }
    return out;
  }, [rows, existing, savedIds, accounts]);

  /** The stored transaction the receipt will be attached to; null = a new transaction. */
  const attachTo = (row: ReceiptRow): ReceiptMatch | null => {
    const flag = flags.get(row.key);
    return flag?.kind === 'stored' && !row.asNew ? flag.match : null;
  };
  /** It may be a second copy of something (a transaction with an attachment may have this very receipt already). */
  const isFlagged = (row: ReceiptRow) => attachTo(row)?.group.splits.some((s) => s.hasAttachments) ?? flags.has(row.key);
  const isSelected = (row: ReceiptRow) => {
    const match = attachTo(row);
    // A tick from before the match was known, or "select all", does not decide about an uncertain one.
    if (match && !isMatchSettled(row, match)) return false;
    return isRowSelected(row, isFlagged(row), match !== null);
  };
  const isSelectable = (row: ReceiptRow) => canSaveRow(row, attachTo(row) !== null);
  const selected = rows.filter(isSelected);

  // ---- Saving ----

  const [progress, setProgress] = useState<BatchProgress | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [summary, setSummary] = useState<{ ok: number; attached: number; failed: number } | null>(null);
  const abort = useRef<AbortController | null>(null);

  /** Fills the category and budget the stored transaction lacks (read again: it may have changed); false = failed. */
  const fillMissing = async (row: ReceiptRow, groupId: string): Promise<boolean> => {
    if (!row.category.trim() && !row.budgetId) return true;
    try {
      const missing = missingFields(row, await source.firefly.transaction(groupId));
      const changes: BulkChange[] = [];
      if (missing.categoryName) changes.push({ kind: 'category', categoryName: missing.categoryName });
      if (missing.budgetId) changes.push({ kind: 'budget', budgetId: missing.budgetId });
      for (const change of changes) {
        const result = await source.firefly.updateTransactions([groupId], change);
        if (result.items.some((i) => i.status === 'failed')) return false;
      }
      return true;
    } catch {
      return false;
    }
  };

  const usedIds = () => new Set(rowsRef.current.flatMap((r) => (r.saved ? [r.saved.groupId] : [])));

  const save = async () => {
    if (progress || checking) return;
    const chosen = rowsRef.current.filter(isSelected);
    const keys = chosen.map((r) => r.key);
    if (keys.length === 0) return;
    // Where each receipt goes is settled now, as confirmed: saving changes the flags.
    const targets = new Map(chosen.map((r) => [r.key, attachTo(r)]));
    const controller = new AbortController();
    abort.current = controller;
    setSummary(null);
    setProgress({ done: 0, total: keys.length });
    const result = await runBulk(
      keys,
      async (key) => {
        const row = rowOf(key);
        if (!row) return { status: 'skipped' };
        setSavingKey(key);
        update(key, { saveError: null });
        // A photo is attached downscaled, like the editor's receipt; one that cannot be decoded as it is.
        let attachRow = row;
        if (row.kind === 'IMAGE' && !row.jpeg) {
          try {
            attachRow = { ...row, jpeg: await prepareJpeg(key) };
          } catch {
            attachRow = row;
          }
        }
        const match = targets.get(key) ?? null;
        if (match) {
          const { file, name } = rowAttachment(attachRow);
          await source.attachments.upload(match.journalId, file, name);
          // The receipt is there: from now on the row is saved, whatever happens to the empty fields.
          const fillFailed = !(await fillMissing(row, match.group.id));
          update(key, { saved: { groupId: match.group.id, attachmentFailed: false, attached: true, fillFailed }, selected: false, saveError: null });
          return { status: 'done', group: match.group };
        }
        // An earlier creation without an answer may have been stored long after it was given up.
        const lost = row.lost ? findLost(row, await withdrawals(source, row.date, row.date), usedIds()) : null;
        let group: TransactionGroup;
        try {
          group = lost ?? (await source.firefly.createTransaction(rowDraft(row)));
        } catch (e) {
          if (e instanceof FireflyError && writeOutcomeUnknown(e)) update(key, { lost: row.lost ?? new Set([...(existing?.groups ?? []).map((g) => g.id), ...usedIds()]) });
          else update(key, { lost: null });
          throw e;
        }
        let attachmentFailed = false;
        try {
          const journal = attachmentTargetJournal(group, null);
          if (!journal) throw new Error('no split');
          const { file, name } = rowAttachment(attachRow);
          await source.attachments.upload(journal, file, name);
        } catch {
          attachmentFailed = true;
        }
        update(key, { saved: { groupId: group.id, attachmentFailed }, selected: false, saveError: null, lost: null });
        return { status: 'done', group };
      },
      { concurrency: 1, signal: controller.signal, onProgress: (done, total) => setProgress({ done, total }) },
    );
    abort.current = null;
    if (unmounted.current) return;
    setSavingKey(null);
    let ok = 0;
    let failed = 0;
    for (const item of result.items) {
      if (item.status === 'done') ok++;
      else if (item.status === 'failed') {
        failed++;
        update(item.id, { saveError: item.error ? errorMessage(item.error) : t('common_error_generic'), selected: true });
      }
    }
    const attached = result.items.filter((i) => i.status === 'done' && targets.get(i.id)).length;
    setSummary({ ok: ok - attached, attached, failed });
    setProgress(null);
    // The new transactions are stored now: check the remaining rows against them too.
    setExistingRun((x) => x + 1);
  };

  const stopSave = () => abort.current?.abort();

  // ---- Row edits ----

  const setSelected = (key: string, value: boolean) => {
    const row = rowOf(key);
    const match = row && value ? attachTo(row) : null;
    update(key, { selected: value, ...(match ? { confirmedGroup: match.group.id } : {}) });
  };
  /** Rows "select all" can select: an uncertain match or a possible second copy waits for the user's decision. */
  const isSettled = (row: ReceiptRow) => {
    const match = attachTo(row);
    return isSelectable(row) && !isFlagged(row) && (!match || isMatchSettled(row, match));
  };
  /** The user's choice between the matching transaction and a new one; choosing also selects the row. */
  const setAsNew = (key: string, asNew: boolean) => {
    const flag = flags.get(key);
    update(key, { asNew, selected: true, confirmedGroup: !asNew && flag?.kind === 'stored' ? flag.match.group.id : null });
  };
  const setAllSelected = (value: boolean) =>
    setRows((current) => current.map((r) => (r.saved === null && (!value || isSettled(r)) ? { ...r, selected: value } : r)));

  return {
    source,
    aiReady,
    accounts,
    accountsLoad,
    budgets: budgetsLoad.data ?? [],
    rows,
    previews,
    flags,
    selected,
    isSelected,
    isSelectable,
    isSettled,
    attachTo,
    setAsNew,
    checking,
    checkError,
    recheck: () => setExistingRun((x) => x + 1),
    reading,
    queued: rows.filter((r) => r.scan === 'queued').length,
    consentFor,
    progress,
    savingKey,
    summary,
    addFiles,
    removeRow,
    clearSaved,
    update,
    requestScan,
    onConsentAgree,
    onConsentDismiss,
    stopScan,
    save,
    stopSave,
    setSelected,
    setAllSelected,
  };
}

export type ReceiptBatch = ReturnType<typeof useReceiptBatch>;
