/*
 * State holder of the transaction editor (Android: TransactionEditorViewModel): loads the transaction to edit or
 * duplicate (or preselects the account of a new one), keeps the form, answers autocomplete, runs the account picker,
 * applies templates and saves through firefly.createTransaction / updateTransaction, then uploads the picked files to
 * the first split.
 *
 * AI (the user's own Google AI Studio key, see domain/ai): a receipt photo is downscaled (receiptImage.ts), read by
 * ai.scanReceipt and applied to the first split (withReceipt); the file is kept as a pending attachment with its own
 * switch. "Vytěžit" reads a picked attachment (or an existing one opened from the transaction detail) the same way
 * without touching the attachments. "Zadat větou" sends the typed or dictated sentence with the names of the user's
 * accounts, categories and budgets to ai.parseTransaction and applies the answer (withParsedSentence). Every fill can
 * be undone ("Vrátit"). The screen asks for the consents before it calls these actions.
 *
 * The form is not reloaded on source.changes (that would discard the user's input); only the budget list is.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Account, AccountListType, AccountSuggestion, Currency, Suggestion, TransactionGroup } from '@/domain/models';
import { FireflyError, isAbort, isFireflyError, writeOutcomeUnknown } from '@/domain/errors';
import { RECEIPT_JPEG, RECEIPT_PDF, type ParsedTransaction, type ReceiptScan } from '@/domain/ai';
import { useAi } from '@/app/ai';
import { useData } from '@/app/data';
import { aiErrorMessage } from '@/data/ai';
import { getSettings } from '@/data/settings';
import { errorMessage } from '@/ui/components/errors';
import { amountInputFilter } from '@/format/amountExpression';
import { t } from '@/i18n/i18n';
import { today } from '@/lib/dates';
import type { AutocompleteItem } from '@/ui/components/Fields';
import type { IconName } from '@/ui/Icon';
import { getTemplate, type TransactionTemplate } from '@/screens/templates/templateStore';
import {
  API_OWN_ACCOUNT_TYPES, API_TYPE_EXPENSE, API_TYPE_REVENUE, MAX_CURRENCY_CODE_LENGTH, MAX_SPLITS, MAX_SUGGESTIONS, TYPE_CHANGE_CLEARED,
  accountFieldOf, accountFieldOfItem, accountFieldOfSuggestion, fieldKey, formDateTime, formTimeOf, groupToEditorForm, initialTypeOf, isFormDirty,
  isFullyEditable, isSplitForm, mapServerErrors, mergeTags, newEditorForm, nowTime, parseFieldKey, toDraft, transferDestinationTypes,
  updateSplit, validateForm, withAccountText, withAddedSplit, withCommittedTagInput, withCommittedTags, withEarlierTransaction,
  withExistingNames, withPickedAccount, withPreselectedAccount, withSwappedAccounts, withTagInput, withType, withoutSplit,
  type AccountField, type EditorField, type EditorForm, type EditorMode, type FieldKey, type SplitForm, type SuggestionItem,
} from './editorLogic';
import { resolveTemplate, templateFilledFields, withTemplate } from './templateLogic';
import {
  MAX_ATTACHMENT_BYTES, attachmentTargetJournal, formatFileSize, isAllowedAttachmentMime, uploadAttachments, type PendingAttachment,
} from './attachmentLogic';
import {
  RECEIPT_MAX_EDGE, receiptAttachmentName, receiptCounterparty, receiptCounterpartyType, receiptErrorMessage, receiptFilledFields,
  receiptResultOf, scannableKind, withReceipt, type ReceiptResult, type ScannableKind,
} from './receiptLogic';
import { downscaleToJpeg } from './receiptImage';
import type { StoredAttachmentRef } from './extractRequest';
import {
  MAX_SENTENCE_TAGS, cleanSentence, isSentenceTooLong, matchSentenceTags, ownSentenceAccounts, parsedTransactionType, sentenceErrorMessage,
  sentenceFilledFields, sentenceParseContext, sentenceResultOf, withParsedSentence, type SentenceTags,
} from './sentenceLogic';

export type PickerTarget = 'ASSET' | 'DESTINATION';

export type PickerResults = { status: 'loading' } | { status: 'success'; data: AccountSuggestion[] } | { status: 'error'; error: unknown };

export interface AccountPickerState {
  target: PickerTarget;
  query: string;
  results: PickerResults;
  /** A new search runs while older results are still shown. */
  searching: boolean;
}

export interface EditorState {
  mode: EditorMode;
  load: 'loading' | 'success' | 'error';
  loadError: unknown;
  form: EditorForm;
  /** Fallback currency when the own account's currency is not known yet. */
  primaryCurrency: Currency | null;
  /** Active budgets for the budget dropdown. */
  budgets: Suggestion[];
  applyingTemplate: boolean;
  picker: AccountPickerState | null;
  saving: boolean;
  /** Errors the server reported for fields; removed when the field changes. */
  serverErrors: Map<FieldKey, string>;
  /** Fields the user left (or a save was attempted): their "required" errors become visible. */
  touched: Set<FieldKey>;
  /** Split whose amount field should take focus; consumed by the screen. */
  focusRequest: number | null;
  pendingAttachments: PendingAttachment[];
  /** Attachments the edited transaction already has; null = unknown. */
  existingAttachments: number | null;
  /** The edited transaction is reconciled with a bank statement. */
  reconciled: boolean;
  upload: { current: number; total: number } | null;
  uploadFailure: { transactionId: string; failed: number; total: number } | null;
  // ---- AI ----
  /** A receipt (or an attachment, "Vytěžit") is being prepared or read by the AI. */
  scanningReceipt: boolean;
  /** The pending attachment being read ("Vytěžit"), or null. */
  scanningAttachmentId: number | null;
  /** Shown after a successful scan or sentence fill until undone or dismissed. */
  receiptResult: ReceiptResult | null;
  /** The "Zadat větou" text, typed or dictated; it is sent only when the user clicks "Vyplnit". */
  sentence: string;
  /** A sentence is being read by the AI. */
  parsingSentence: boolean;
  /** Whether the scanned receipt is uploaded as well ("Přiložit fotku účtenky"). */
  attachReceipt: boolean;
  // ---- Derived ----
  dirty: boolean;
  /** Visible error text per field. */
  errors: Map<FieldKey, string>;
  canSave: boolean;
}

export const assetCurrencyOf = (s: EditorState): Currency | null => s.form.asset.currency ?? s.primaryCurrency;

/** An AI fill (receipt, attachment or sentence) is running: only one at a time, and no save meanwhile. */
export const isAiBusy = (s: EditorState) => s.scanningReceipt || s.parsingSentence;

/** "Vyplnit" can be clicked: some text, not too long, and no save, scan or other fill running. */
export const canFillFromSentence = (s: EditorState) =>
  s.load === 'success' && !s.saving && !isAiBusy(s) && isFullyEditable(s.form) && s.sentence.trim() !== '' && !isSentenceTooLong(s.sentence);



export interface EditorParams {
  transactionId: string | null;
  initialType: string | null;
  initialAccountId: string | null;
  duplicateOf: string | null;
  templateId: string | null;
}

export interface EditorEvents {
  saved: (transactionId: string) => void;
  /** A message for the snackbar; [long] = important (shown longer). */
  message: (text: string, long?: boolean) => void;
  failure: (error: unknown) => void;
  /** The form was filled from a template; undo restores the form before it. */
  templateApplied: (name: string, missing: boolean) => void;
}

export type SuggestionKind = 'DESCRIPTION' | 'COUNTERPARTY' | 'CATEGORY' | 'TAG';

const KIND_ICONS: Record<SuggestionKind, IconName> = { DESCRIPTION: 'History', COUNTERPARTY: 'Storefront', CATEGORY: 'Category', TAG: 'Sell' };

const PICKER_DEBOUNCE_MS = 300;
const PREFILL_WAIT_MS = 5000;

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

const withTimeout = (promise: Promise<unknown>, ms: number) => Promise.race([promise, new Promise((r) => setTimeout(r, ms))]);

function filterMap<K, V>(map: Map<K, V>, keep: (k: K) => boolean): Map<K, V> {
  const out = new Map<K, V>();
  for (const [k, v] of map) if (keep(k)) out.set(k, v);
  return out;
}

export function useTransactionEditor(params: EditorParams, events: EditorEvents) {
  const source = useData();
  const repo = source.firefly;
  const ai = useAi();
  const eventsRef = useRef(events);
  eventsRef.current = events;

  const mode: EditorMode = params.transactionId !== null ? 'EDIT' : params.duplicateOf !== null ? 'DUPLICATE' : 'NEW';
  const typeWasRequested = !!params.initialType?.trim();

  const keyCounter = useRef(0);
  const nextKey = () => ++keyCounter.current;
  /** The form as loaded or initialised; the form differs from it = unsaved changes. */
  const baseline = useRef<EditorForm | null>(null);
  /** Stored date of the edited transaction, sent back unchanged unless the user changes date or time. */
  const originalDateTime = useRef<string | null>(null);
  /** Existing counterparties, categories and tags seen in autocomplete answers (see withExistingNames). */
  const knownCounterparties = useRef(new Map<string, SuggestionItem>());
  const knownCategories = useRef(new Set<string>());
  const knownTags = useRef(new Set<string>());
  /** The form right before the last template was applied, for undo. */
  const beforeTemplate = useRef<EditorForm | null>(null);
  const accountSettled = useRef(deferred());
  const primarySettled = useRef(deferred());
  const attachmentCounter = useRef(0);
  const pickerTimer = useRef<number | undefined>(undefined);
  const pickerSeq = useRef(0);
  const loadSeq = useRef(0);
  const unmounted = useRef(false);
  /** Suggestion items of the last autocomplete answers by their popup key. */
  const suggestionItems = useRef(new Map<string, SuggestionItem>());

  const derive = useCallback((s: EditorState): EditorState => {
    const currency = assetCurrencyOf(s);
    const local = validateForm(s.form, currency);
    const errors = new Map<FieldKey, string>();
    for (const [key, error] of local) if (error.eager || s.touched.has(key)) errors.set(key, t(error.text));
    for (const [key, message] of s.serverErrors) errors.set(key, message);
    const loaded = s.load === 'success';
    const formDirty = loaded && isFormDirty(s.mode, s.form, baseline.current);
    return {
      ...s,
      dirty: formDirty || (loaded && s.pendingAttachments.length > 0),
      errors,
      // While a receipt or a sentence is read, saving would race with the fill.
      canSave: loaded && !s.saving && local.size === 0 && !isAiBusy(s),
    };
  }, []);

  const stateRef = useRef<EditorState>(null as unknown as EditorState);
  const [state, setReactState] = useState<EditorState>(() => {
    const form = newEditorForm(initialTypeOf(params.initialType), today(), nowTime(), nextKey());
    const isNew = mode === 'NEW';
    if (isNew) baseline.current = form;
    const initial = derive({
      mode,
      load: isNew ? 'success' : 'loading',
      loadError: null,
      form,
      primaryCurrency: null,
      budgets: [],
      applyingTemplate: false,
      picker: null,
      saving: false,
      serverErrors: new Map(),
      touched: new Set(),
      focusRequest: isNew ? form.splits[0].key : null,
      pendingAttachments: [],
      existingAttachments: null,
      reconciled: false,
      upload: null,
      uploadFailure: null,
      scanningReceipt: false,
      scanningAttachmentId: null,
      receiptResult: null,
      sentence: '',
      parsingSentence: false,
      attachReceipt: true,
      dirty: false,
      errors: new Map(),
      canSave: false,
    });
    stateRef.current = initial;
    return initial;
  });

  const setState = useCallback(
    (transform: (s: EditorState) => EditorState) => {
      if (unmounted.current) return;
      const next = derive(transform(stateRef.current));
      if (next === stateRef.current) return;
      stateRef.current = next;
      setReactState(next);
    },
    [derive],
  );

  /** Changes the form and forgets server errors of [cleared] fields (they were edited). */
  const updateForm = useCallback(
    (cleared: FieldKey[], transform: (f: EditorForm) => EditorForm) => {
      setState((s) => {
        if (s.load !== 'success' || s.saving) return s;
        const serverErrors = cleared.length ? filterMap(s.serverErrors, (k) => !cleared.includes(k)) : s.serverErrors;
        return { ...s, form: transform(s.form), serverErrors };
      });
    },
    [setState],
  );

  const updateSplitForm = useCallback(
    (splitKey: number, cleared: FieldKey[], transform: (s: SplitForm) => SplitForm) => updateForm(cleared, (f) => updateSplit(f, splitKey, transform)),
    [updateForm],
  );

  // ---- Loading ----

  const loadBudgets = useCallback(async () => {
    try {
      const budgets = await repo.autocompleteBudgets('');
      setState((s) => ({ ...s, budgets }));
    } catch {
      // The dropdown then offers only "Bez rozpočtu"; it retries when opened.
    }
  }, [repo, setState]);

  const preselectAccount = useCallback(async () => {
    const accountId = params.initialAccountId ?? getSettings().defaultAccountId;
    if (!accountId) return;
    let account;
    try {
      account = await repo.account(accountId);
    } catch {
      return;
    }
    // An inactive default account is not offered by the pickers either; an explicit one is respected.
    if (params.initialAccountId === null && !account.active) return;
    const preset = (form: EditorForm) => withPreselectedAccount(form, account, typeWasRequested);
    if (baseline.current) baseline.current = preset(baseline.current);
    setState((s) => ({ ...s, form: preset(s.form) }));
  }, [params.initialAccountId, repo, setState, typeWasRequested]);

  const loadExisting = useCallback(async () => {
    const n = ++loadSeq.current;
    setState((s) => ({ ...s, load: 'loading', loadError: null }));
    try {
      const id = mode === 'EDIT' ? params.transactionId! : params.duplicateOf!;
      const group = await repo.transaction(id);
      if (n !== loadSeq.current) return;
      let form: EditorForm;
      const first = group.splits[0];
      if (mode === 'EDIT') {
        originalDateTime.current = first.date;
        form = groupToEditorForm(group, true, first.date.slice(0, 10), formTimeOf(first.date), nextKey);
      } else {
        const hadTime = formTimeOf(first.date) !== null;
        form = groupToEditorForm(group, false, today(), hadTime ? nowTime() : null, nextKey);
      }
      baseline.current = form;
      setState((s) => ({ ...s, load: 'success', form, reconciled: mode === 'EDIT' && group.splits.some((x) => x.reconciled), serverErrors: new Map(), touched: new Set() }));
      if (mode === 'EDIT') {
        source.attachments.transactionAttachments(group.id).then(
          (list) => setState((s) => ({ ...s, existingAttachments: list.length })),
          () => undefined,
        );
      }
    } catch (e) {
      if (n !== loadSeq.current || isAbort(e)) return;
      setState((s) => ({ ...s, load: 'error', loadError: e }));
    }
  }, [mode, params.duplicateOf, params.transactionId, repo, setState, source.attachments]);

  const load = useCallback(async () => {
    try {
      if (mode === 'NEW') await preselectAccount();
      else await loadExisting();
    } finally {
      accountSettled.current.resolve();
    }
  }, [loadExisting, mode, preselectAccount]);

  useEffect(() => {
    unmounted.current = false;
    repo.primaryCurrency().then(
      (currency) => setState((s) => ({ ...s, primaryCurrency: currency })),
      () => undefined, // Only a fallback for showing a currency symbol before an account is chosen.
    ).finally(() => primarySettled.current.resolve());
    void loadBudgets();
    void load();
    const unsubscribe = source.changes.subscribe(() => void loadBudgets());
    return () => {
      unsubscribe();
      unmounted.current = true;
      loadSeq.current++;
      window.clearTimeout(pickerTimer.current);
    };
    // Loaded once per editor; the screen remounts the editor for other URL parameters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const retryLoad = () => void load();

  const onBudgetMenuOpen = () => {
    if (stateRef.current.budgets.length === 0) void loadBudgets();
  };

  // ---- Form actions ----

  const onTypeChange = (type: EditorForm['type']) => {
    setState((s) => {
      if (type === s.form.type || s.load !== 'success' || s.saving || !isFullyEditable(s.form)) return s;
      return {
        ...s,
        form: withType(s.form, type),
        serverErrors: filterMap(s.serverErrors, (k) => !TYPE_CHANGE_CLEARED.includes(parseFieldKey(k).field)),
        touched: new Set([...s.touched].filter((k) => !['DESTINATION', 'COUNTERPARTY'].includes(parseFieldKey(k).field))),
      };
    });
  };

  const onGroupTitleChange = (text: string) => updateForm([fieldKey('GROUP_TITLE')], (f) => ({ ...f, groupTitle: text }));
  const onDateChange = (date: string) => updateForm([fieldKey('DATE')], (f) => ({ ...f, date }));
  const onTimeChange = (time: string | null) => updateForm([fieldKey('DATE')], (f) => ({ ...f, time }));

  const onAmountChange = (splitKey: number, text: string) =>
    updateSplitForm(splitKey, [fieldKey('AMOUNT', splitKey)], (s) => ({ ...s, amount: amountInputFilter(text) }));

  const onDescriptionChange = (splitKey: number, text: string) =>
    updateSplitForm(splitKey, [fieldKey('DESCRIPTION', splitKey)], (s) => ({ ...s, description: text }));

  const onDescriptionPick = (splitKey: number, item: SuggestionItem) => {
    updateSplitForm(splitKey, [fieldKey('DESCRIPTION', splitKey)], (s) => ({ ...s, description: item.name }));
    const groupId = item.id;
    if (!groupId) return;
    repo.transaction(groupId).then(
      (group: TransactionGroup) => updateForm([], (f) => withEarlierTransaction(f, splitKey, item.name, group)),
      () => undefined,
    );
  };

  const onCounterpartyChange = (splitKey: number, text: string) =>
    updateSplitForm(splitKey, [fieldKey('COUNTERPARTY', splitKey)], (s) => ({ ...s, counterparty: withAccountText(s.counterparty, text) }));

  const onCounterpartyPick = (splitKey: number, item: SuggestionItem) =>
    updateSplitForm(splitKey, [fieldKey('COUNTERPARTY', splitKey)], (s) => ({ ...s, counterparty: accountFieldOfItem(item) }));

  const onCategoryChange = (splitKey: number, text: string) =>
    updateSplitForm(splitKey, [fieldKey('CATEGORY', splitKey)], (s) => ({ ...s, category: text }));

  const onBudgetChange = (splitKey: number, budget: Suggestion | null) =>
    updateSplitForm(splitKey, [fieldKey('BUDGET', splitKey)], (s) => ({ ...s, budgetId: budget?.id ?? null, budgetName: budget?.name ?? null }));

  const onTagInputChange = (splitKey: number, text: string) => updateSplitForm(splitKey, [fieldKey('TAGS', splitKey)], (s) => withTagInput(s, text));
  const onTagInputCommit = (splitKey: number) => updateSplitForm(splitKey, [fieldKey('TAGS', splitKey)], withCommittedTagInput);
  const onTagPick = (splitKey: number, name: string) =>
    updateSplitForm(splitKey, [fieldKey('TAGS', splitKey)], (s) => ({ ...s, tags: mergeTags(s.tags, [name]), tagInput: '' }));
  const onTagRemove = (splitKey: number, tag: string) =>
    updateSplitForm(splitKey, [fieldKey('TAGS', splitKey)], (s) => ({ ...s, tags: s.tags.filter((x) => x !== tag) }));

  const onNotesChange = (splitKey: number, text: string) => updateSplitForm(splitKey, [fieldKey('NOTES', splitKey)], (s) => ({ ...s, notes: text }));

  const onForeignAmountChange = (splitKey: number, text: string) =>
    updateSplitForm(splitKey, [fieldKey('FOREIGN_AMOUNT', splitKey), fieldKey('FOREIGN_CURRENCY', splitKey)], (s) => ({ ...s, foreignAmount: amountInputFilter(text) }));

  const onForeignCurrencyChange = (splitKey: number, text: string) => {
    const clean = [...text].filter((c) => /\p{L}/u.test(c)).join('').toUpperCase().slice(0, MAX_CURRENCY_CODE_LENGTH);
    updateSplitForm(splitKey, [fieldKey('FOREIGN_AMOUNT', splitKey), fieldKey('FOREIGN_CURRENCY', splitKey)], (s) => ({ ...s, foreignCurrencyCode: clean }));
  };

  const onSubscriptionUnlink = (splitKey: number) => updateSplitForm(splitKey, [], (s) => ({ ...s, subscriptionId: null, subscriptionName: null }));

  const onAddSplit = () => {
    const s = stateRef.current;
    if (s.load !== 'success' || s.saving || !isFullyEditable(s.form) || s.form.splits.length >= MAX_SPLITS) return;
    const key = nextKey();
    updateForm([], (f) => withAddedSplit(f, key));
    setState((x) => ({ ...x, focusRequest: key }));
  };

  const onRemoveSplit = (splitKey: number) =>
    setState((s) => {
      if (s.load !== 'success' || s.saving || s.form.splits.length <= 1) return s;
      return {
        ...s,
        form: withoutSplit(s.form, splitKey),
        serverErrors: filterMap(s.serverErrors, (k) => parseFieldKey(k).splitKey !== splitKey),
        touched: new Set([...s.touched].filter((k) => parseFieldKey(k).splitKey !== splitKey)),
      };
    });

  const onFocusRequestHandled = () => setState((s) => (s.focusRequest === null ? s : { ...s, focusRequest: null }));

  /** A field was left: its "required" error becomes visible; a tag typed without Enter is kept. */
  const onFieldBlur = (field: EditorField, splitKey?: number) => {
    if (field === 'TAGS' && splitKey !== undefined) onTagInputCommit(splitKey);
    const key = fieldKey(field, splitKey);
    setState((s) => (s.load !== 'success' || s.touched.has(key) ? s : { ...s, touched: new Set([...s.touched, key]) }));
  };

  // ---- Autocomplete ----

  /** Suggestions for an autocomplete field (the shared AutocompleteField debounces and shows them). */
  const suggest = useCallback(
    (kind: SuggestionKind, splitKey: number) =>
      async (query: string): Promise<AutocompleteItem[]> => {
        const text = query.trim();
        // Earlier descriptions only after the first letter; the other lists are useful right away.
        if (kind === 'DESCRIPTION' && !text) return [];
        const split = stateRef.current.form.splits.find((x) => x.key === splitKey);
        if (!split) return [];
        let items: SuggestionItem[];
        switch (kind) {
          case 'DESCRIPTION':
            items = (await repo.autocompleteDescriptions(text)).map((x) => ({ id: x.id, name: x.name }));
            break;
          case 'CATEGORY':
            items = (await repo.autocompleteCategories(text)).map((x) => ({ id: x.id, name: x.name }));
            items.forEach((x) => knownCategories.current.add(x.name));
            break;
          case 'TAG': {
            const found = await repo.autocompleteTags(text);
            found.forEach((x) => knownTags.current.add(x.name));
            items = found.filter((x) => !split.tags.some((tag) => tag.toLowerCase() === x.name.toLowerCase())).map((x) => ({ id: x.id, name: x.name }));
            break;
          }
          case 'COUNTERPARTY': {
            const type = stateRef.current.form.type;
            const types = type === 'WITHDRAWAL' ? [API_TYPE_EXPENSE] : type === 'DEPOSIT' ? [API_TYPE_REVENUE] : null;
            if (!types) return [];
            items = (await repo.autocompleteAccounts(text, types)).map((a) => ({ id: a.id, name: a.name, accountType: a.type, currency: a.currency }));
            items.forEach((x) => x.id && knownCounterparties.current.set(x.id, x));
            break;
          }
        }
        // Nothing to suggest when the only hit is exactly what is typed already (case matters for the server).
        if (items.length === 1 && items[0].name === text) return [];
        return items.slice(0, MAX_SUGGESTIONS).map((item, i) => {
          const key = `${kind}:${splitKey}:${i}:${item.id ?? ''}:${item.name}`;
          suggestionItems.current.set(key, item);
          return { key, label: item.name, icon: kind === 'COUNTERPARTY' && stateRef.current.form.type === 'DEPOSIT' ? 'Work' : KIND_ICONS[kind] };
        });
      },
    [repo],
  );

  /** The suggestion item behind a picked popup entry. */
  const suggestionOf = (item: AutocompleteItem): SuggestionItem => suggestionItems.current.get(item.key) ?? { id: null, name: item.label };

  // ---- Account picker ----

  const searchAccounts = useCallback(
    (immediate: boolean) => {
      window.clearTimeout(pickerTimer.current);
      const run = async () => {
        const picker = stateRef.current.picker;
        if (!picker) return;
        const n = ++pickerSeq.current;
        setState((s) => {
          if (!s.picker) return s;
          const keepOld = s.picker.results.status === 'success';
          return { ...s, picker: { ...s.picker, results: keepOld ? s.picker.results : { status: 'loading' }, searching: keepOld } };
        });
        const form = stateRef.current.form;
        const types = picker.target === 'ASSET' ? API_OWN_ACCOUNT_TYPES : transferDestinationTypes(form.asset.type);
        let results: PickerResults;
        try {
          const all = await repo.autocompleteAccounts(picker.query, types);
          const seen = new Set<string>();
          const unique = all.filter((a) => !seen.has(a.id) && (seen.add(a.id), true));
          results = { status: 'success', data: picker.target === 'DESTINATION' ? unique.filter((a) => a.id !== form.asset.id) : unique };
        } catch (error) {
          results = { status: 'error', error };
        }
        if (n !== pickerSeq.current) return;
        setState((s) => {
          const current = s.picker;
          if (!current || current.target !== picker.target || current.query !== picker.query) return s;
          return { ...s, picker: { ...current, results, searching: false } };
        });
      };
      if (immediate) void run();
      else pickerTimer.current = window.setTimeout(() => void run(), PICKER_DEBOUNCE_MS);
    },
    [repo, setState],
  );

  const onOpenAccountPicker = (target: PickerTarget) => {
    const s = stateRef.current;
    if (s.load !== 'success' || s.saving || !isFullyEditable(s.form)) return;
    if (target === 'DESTINATION' && s.form.type !== 'TRANSFER') return;
    setState((x) => ({ ...x, picker: { target, query: '', results: { status: 'loading' }, searching: false } }));
    searchAccounts(true);
  };

  const onAccountPickerQueryChange = (query: string) => {
    setState((s) => (s.picker ? { ...s, picker: { ...s.picker, query } } : s));
    searchAccounts(false);
  };

  const onAccountPickerRetry = () => searchAccounts(true);

  const onAccountPick = (target: PickerTarget, account: AccountSuggestion) => {
    window.clearTimeout(pickerTimer.current);
    pickerSeq.current++;
    const field = accountFieldOfSuggestion(account);
    setState((s) => {
      if (s.load !== 'success' || s.saving) return { ...s, picker: null };
      const cleared: EditorField = target === 'ASSET' ? 'ASSET' : 'DESTINATION';
      return {
        ...s,
        form: withPickedAccount(s.form, target, field),
        picker: null,
        serverErrors: filterMap(s.serverErrors, (k) => !([cleared, 'FOREIGN_AMOUNT', 'FOREIGN_CURRENCY'] as EditorField[]).includes(parseFieldKey(k).field)),
      };
    });
  };

  const onAccountPickerDismiss = () => {
    window.clearTimeout(pickerTimer.current);
    pickerSeq.current++;
    setState((s) => {
      if (!s.picker) return s;
      const key = fieldKey(s.picker.target === 'ASSET' ? 'ASSET' : 'DESTINATION');
      return { ...s, picker: null, touched: new Set([...s.touched, key]) };
    });
  };

  const onSwapTransferAccounts = () => updateForm([fieldKey('ASSET'), fieldKey('DESTINATION')], withSwappedAccounts);

  // ---- Save ----

  const finishSave = async (saved: TransactionGroup) => {
    // The scanned receipt only when its switch is on.
    const uploads = stateRef.current.pendingAttachments.filter((a) => !a.isReceipt || stateRef.current.attachReceipt);
    const failed = await uploadAttachments(
      source.attachments,
      attachmentTargetJournal(saved, stateRef.current.form.splits[0]?.journalId ?? null),
      uploads,
      (current, total) => setState((s) => ({ ...s, upload: { current, total } })),
    );
    if (failed > 0) {
      setState((s) => ({ ...s, upload: null, pendingAttachments: [], uploadFailure: { transactionId: saved.id, failed, total: uploads.length } }));
    } else {
      setState((s) => ({ ...s, upload: null, pendingAttachments: [] }));
      eventsRef.current.saved(saved.id);
    }
  };

  const onSave = () => {
    const s = stateRef.current;
    if (s.load !== 'success' || s.saving || isAiBusy(s)) return;
    // Commit tags still being typed, and use existing names that differ only in case.
    const form = withExistingNames(withCommittedTags(s.form), knownCounterparties.current.values(), knownCategories.current, knownTags.current);
    const currency = assetCurrencyOf(s);
    const local = validateForm(form, currency);
    if (local.size > 0) {
      setState((x) => ({ ...x, form, touched: new Set([...x.touched, ...local.keys()]) }));
      eventsRef.current.message(t('editor_fix_errors'));
      return;
    }
    setState((x) => ({ ...x, form, saving: true, serverErrors: new Map() }));
    void (async () => {
      let saved: TransactionGroup;
      try {
        const dateTime = formDateTime(form, originalDateTime.current, baseline.current?.date ?? null, baseline.current?.time ?? null);
        const draft = toDraft(form, dateTime, currency);
        saved = mode === 'EDIT' ? await repo.updateTransaction(params.transactionId!, draft) : await repo.createTransaction(draft);
      } catch (e) {
        if (isFireflyError(e) && e.kind === 'validation') {
          const mapped = mapServerErrors(form, e.fieldErrors);
          setState((x) => ({ ...x, saving: false, serverErrors: mapped.fields }));
          if (Object.keys(mapped.unmapped).length > 0) eventsRef.current.failure(FireflyError.validation(e.message, mapped.unmapped));
          else if (mapped.fields.size > 0) eventsRef.current.message(t('editor_fix_errors'));
          else eventsRef.current.failure(e);
          return;
        }
        setState((x) => ({ ...x, saving: false }));
        if (mode !== 'EDIT' && isFireflyError(e) && writeOutcomeUnknown(e)) {
          // The repository resends the same body with duplicate detection, so saving again is safe.
          eventsRef.current.message(t('editor_save_outcome_unknown'), true);
        } else {
          eventsRef.current.failure(e);
        }
        return;
      }
      // Stay in the saving state: the screen closes now and must not allow a second save.
      baseline.current = form;
      await finishSave(saved);
    })();
  };

  const onUploadFailureAcknowledged = () => {
    const failure = stateRef.current.uploadFailure;
    if (!failure) return;
    setState((s) => ({ ...s, uploadFailure: null }));
    eventsRef.current.saved(failure.transactionId);
  };

  // ---- Attachments ----

  /** Adds picked, dropped or pasted files as pending attachments; returns the ones that were taken. */
  const onFilesPicked = (files: FileList | File[]): PendingAttachment[] => {
    if (stateRef.current.saving) return [];
    const added: PendingAttachment[] = [];
    for (const file of Array.from(files)) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        eventsRef.current.message(t('editor_attachment_too_large', formatFileSize(MAX_ATTACHMENT_BYTES)), true);
        continue;
      }
      if (!isAllowedAttachmentMime(file.type)) {
        eventsRef.current.message(t('editor_attachment_type_not_allowed'), true);
        continue;
      }
      added.push({ id: ++attachmentCounter.current, file, name: file.name, mime: file.type || null, size: file.size });
    }
    if (added.length) setState((s) => ({ ...s, pendingAttachments: [...s.pendingAttachments, ...added] }));
    return added;
  };

  const onRemoveAttachment = (id: number) => {
    if (stateRef.current.saving) return;
    setState((s) => ({ ...s, pendingAttachments: s.pendingAttachments.filter((a) => a.id !== id) }));
  };

  // ---- AI: receipts and "Vytěžit" ----

  /** The form right before the last receipt scan or sentence was applied, for "Vrátit". */
  const beforeFill = useRef<EditorForm | null>(null);
  /** Identifies the running scan / sentence fill; a cancelled or replaced one must not touch the state any more. */
  const scanSeq = useRef(0);
  const sentenceSeq = useRef(0);

  const aiMessage = (e: unknown) => (isFireflyError(e) ? errorMessage(e) : receiptErrorMessage(e, aiErrorMessage));

  /** Names of the user's categories the AI may choose from (empty when they cannot be loaded). */
  const categoryNames = async (): Promise<string[]> => {
    try {
      const names = [...new Set((await repo.autocompleteCategories('')).map((c) => c.name.trim()).filter((n) => n.length > 0))];
      names.forEach((n) => knownCategories.current.add(n));
      return names;
    } catch {
      return [];
    }
  };

  /** Existing expense/revenue accounts named like the merchant (empty on errors: the name is used as typed). */
  const accountSuggestions = async (merchant: string | null | undefined, type: string): Promise<AccountSuggestion[]> => {
    const name = merchant?.trim();
    if (!name) return [];
    try {
      const found = await repo.autocompleteAccounts(name, [type]);
      found.forEach((a) => knownCounterparties.current.set(a.id, { id: a.id, name: a.name, accountType: a.type, currency: a.currency }));
      return found;
    } catch {
      return [];
    }
  };

  /** The document the AI reads: an image downscaled to a JPEG, a PDF as it is. */
  const scanDocument = async (file: Blob, kind: ScannableKind): Promise<{ document: Blob; mime: string }> =>
    kind === 'IMAGE' ? { document: await downscaleToJpeg(file, RECEIPT_MAX_EDGE), mime: RECEIPT_JPEG } : { document: file, mime: RECEIPT_PDF };

  /** Reads [document] and finds the counterparty for the merchant; null when the scan was cancelled meanwhile. */
  const readReceipt = async (document: Blob, mime: string, token: number): Promise<{ scan: ReceiptScan; counterparty: AccountField | null } | null> => {
    const loaded = stateRef.current;
    if (loaded.load !== 'success' || loaded.saving) return null;
    const scan = await ai.scanReceipt(document, await categoryNames(), assetCurrencyOf(loaded)?.code ?? null, mime);
    if (token !== scanSeq.current) return null;
    const counterpartyType = receiptCounterpartyType(stateRef.current.form.type);
    const suggestions = counterpartyType !== null ? await accountSuggestions(scan.merchant, counterpartyType) : [];
    if (token !== scanSeq.current) return null;
    return { scan, counterparty: receiptCounterparty(scan.merchant, suggestions) };
  };

  /** Fills the form from [scan] (remembering the form before it for undo); [receipt] becomes the pending receipt file. */
  const fillFromScan = (scan: ReceiptScan, counterparty: AccountField | null, receipt: Omit<PendingAttachment, 'id' | 'isReceipt'> | null) => {
    const current = stateRef.current;
    if (current.load !== 'success' || current.saving) return;
    const before = current.form;
    const receiptId = receipt ? ++attachmentCounter.current : 0;
    setState((x) => {
      const currency = assetCurrencyOf(x);
      const cleared = receiptFilledFields(x.form.splits[0].key);
      const form = withReceipt(x.form, scan, counterparty, currency?.decimals ?? 2);
      return {
        ...x,
        form,
        serverErrors: filterMap(x.serverErrors, (k) => !cleared.includes(k)),
        receiptResult: receiptResultOf(scan, currency?.code ?? null),
        // A new receipt replaces the file of an earlier scan.
        pendingAttachments: receipt
          ? [...x.pendingAttachments.filter((a) => !a.isReceipt), { ...receipt, id: receiptId, isReceipt: true }]
          : x.pendingAttachments,
        attachReceipt: receipt ? true : x.attachReceipt,
      };
    });
    beforeFill.current = before;
  };

  const canStartAi = (s: EditorState) => s.load === 'success' && !s.saving && !isAiBusy(s) && isFullyEditable(s.form);

  /**
   * A receipt photo or PDF picked in "Z účtenky" (the screen asked for the receipt consent first): read by the AI,
   * applied to the form; the downscaled photo (or the PDF) is kept as the receipt attachment.
   */
  const onReceiptFilePicked = (file: File) => {
    if (!canStartAi(stateRef.current)) return;
    const kind = scannableKind(file.type, file.name);
    if (kind === null) {
      eventsRef.current.message(t('editor_attachment_type_not_allowed'), true);
      return;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      eventsRef.current.message(t('editor_attachment_too_large', formatFileSize(MAX_ATTACHMENT_BYTES)), true);
      return;
    }
    const token = ++scanSeq.current;
    setState((x) => ({ ...x, scanningReceipt: true, receiptResult: null }));
    void (async () => {
      try {
        const { document, mime } = await scanDocument(file, kind);
        if (token !== scanSeq.current) return;
        const read = await readReceipt(document, mime, token);
        if (!read) return;
        const date = read.scan.date ?? stateRef.current.form.date;
        const name = kind === 'IMAGE' ? receiptAttachmentName(date) : file.name || receiptAttachmentName(date).replace(/\.jpg$/, '.pdf');
        fillFromScan(read.scan, read.counterparty, { file: document, name, mime, size: document.size });
      } catch (e) {
        if (token === scanSeq.current && !isAbort(e)) eventsRef.current.message(aiMessage(e), true);
      } finally {
        // A cancelled scan already reset the state (and a newer one may run meanwhile).
        if (token === scanSeq.current) setState((x) => ({ ...x, scanningReceipt: false }));
      }
    })();
  };

  /**
   * "Vytěžit" on a pending attachment (an image or a PDF; the screen asked for the receipt consent first): sends it to
   * the AI and fills the form like a receipt; "Vrátit" undoes it. The attachment itself stays as it is.
   */
  const onScanAttachment = (id: number) => {
    const s = stateRef.current;
    if (!canStartAi(s)) return;
    const item = s.pendingAttachments.find((a) => a.id === id);
    const kind = item ? scannableKind(item.mime, item.name) : null;
    if (!item || kind === null) return;
    const token = ++scanSeq.current;
    setState((x) => ({ ...x, scanningReceipt: true, scanningAttachmentId: id, receiptResult: null }));
    void (async () => {
      try {
        const { document, mime } = await scanDocument(item.file, kind);
        if (token !== scanSeq.current) return;
        const read = await readReceipt(document, mime, token);
        if (read) fillFromScan(read.scan, read.counterparty, null);
      } catch (e) {
        if (token === scanSeq.current && !isAbort(e)) eventsRef.current.message(aiMessage(e), true);
      } finally {
        if (token === scanSeq.current) setState((x) => ({ ...x, scanningReceipt: false, scanningAttachmentId: null }));
      }
    })();
  };

  /**
   * "Vytěžit" on an attachment the transaction already has (from the transaction detail; consent was given there):
   * downloads it once the transaction is loaded and fills the form like a receipt. Nothing is attached again.
   */
  const onScanStoredAttachment = (attachment: StoredAttachmentRef) => {
    const token = ++scanSeq.current;
    setState((x) => ({ ...x, scanningReceipt: true, receiptResult: null }));
    void (async () => {
      try {
        await accountSettled.current.promise;
        if (token !== scanSeq.current || !canStartAi({ ...stateRef.current, scanningReceipt: false })) return;
        const blob = await source.attachments.download(attachment.id);
        const kind = scannableKind(attachment.mime, attachment.name) ?? scannableKind(blob.type, attachment.name);
        if (kind === null) {
          eventsRef.current.message(t('editor_attachment_type_not_allowed'), true);
          return;
        }
        if (token !== scanSeq.current) return;
        const { document, mime } = await scanDocument(blob, kind);
        if (token !== scanSeq.current) return;
        const read = await readReceipt(document, mime, token);
        if (read) fillFromScan(read.scan, read.counterparty, null);
      } catch (e) {
        if (token === scanSeq.current && !isAbort(e)) eventsRef.current.message(aiMessage(e), true);
      } finally {
        if (token === scanSeq.current) setState((x) => ({ ...x, scanningReceipt: false }));
      }
    })();
  };

  const onReceiptScanCancel = () => {
    scanSeq.current++;
    setState((x) => ({ ...x, scanningReceipt: false, scanningAttachmentId: null }));
  };

  /** "Vrátit": the form before the last scan or sentence. The receipt file stays (its switch decides). */
  const onReceiptUndo = () => {
    const before = beforeFill.current;
    const s = stateRef.current;
    if (!before || s.load !== 'success' || s.saving) return;
    beforeFill.current = null;
    setState((x) => ({ ...x, form: before, receiptResult: null, serverErrors: new Map() }));
  };

  const onReceiptResultDismiss = () => {
    beforeFill.current = null;
    setState((x) => ({ ...x, receiptResult: null }));
  };

  const onAttachReceiptChange = (attach: boolean) => setState((x) => ({ ...x, attachReceipt: attach }));

  // ---- AI: "Zadat větou" ----

  const onSentenceChange = (text: string) => setState((x) => ({ ...x, sentence: cleanSentence(text) }));

  /** The dictated transcript replaces the text; the user checks it before clicking "Vyplnit". */
  const onSentenceRecognized = (text: string) => onSentenceChange(text.trim());

  const accountsOrEmpty = async (type: AccountListType): Promise<Account[]> => {
    try {
      return await repo.accounts(type);
    } catch {
      return [];
    }
  };

  /** Active budgets (also refreshes the dropdown); the ones already loaded when the server cannot be reached. */
  const budgetsOrCurrent = async (): Promise<Suggestion[]> => {
    try {
      const budgets = await repo.autocompleteBudgets('');
      setState((x) => ({ ...x, budgets }));
      return budgets;
    } catch {
      return stateRef.current.budgets;
    }
  };

  const primaryCurrencyCode = async (): Promise<string | null> => {
    const known = stateRef.current.primaryCurrency;
    if (known) return known.code;
    try {
      const currency = await repo.primaryCurrency();
      setState((x) => ({ ...x, primaryCurrency: currency }));
      return currency.code;
    } catch {
      return null;
    }
  };

  /** Existing tags whose names contain the proposed ones (empty on errors: unknown tags are then left out). */
  const existingTags = async (proposed: string[]): Promise<string[]> => {
    const seen = new Set<string>();
    const queries = proposed
      .map((x) => x.trim())
      .filter((x) => x.length > 0 && !seen.has(x.toLowerCase()) && (seen.add(x.toLowerCase()), true))
      .slice(0, MAX_SENTENCE_TAGS);
    if (queries.length === 0) return [];
    const found = await Promise.all(queries.map((q) => repo.autocompleteTags(q).then((list) => list.map((x) => x.name), () => [] as string[])));
    const names = [...new Set(found.flat())];
    names.forEach((n) => knownTags.current.add(n));
    return names;
  };

  /**
   * The names sent with the sentence. Lists that cannot be loaded are sent empty (the AI then leaves those fields out)
   * rather than failing the whole fill.
   */
  const loadSentenceInput = async () => {
    const [assets, liabilities, categories, budgets, currencyCode] = await Promise.all([
      accountsOrEmpty('asset'),
      accountsOrEmpty('liabilities'),
      categoryNames(),
      budgetsOrCurrent(),
      primaryCurrencyCode(),
    ]);
    const own = ownSentenceAccounts([...assets, ...liabilities]);
    const context = sentenceParseContext(
      today(),
      own,
      categories,
      budgets,
      // The account already in the form (URL, default, user's pick) wins over the settings default.
      [stateRef.current.form.asset.id, params.initialAccountId, getSettings().defaultAccountId],
      currencyCode,
    );
    return { context, ownAccounts: own.map(accountFieldOf), categories, budgets };
  };

  type SentenceInput = Awaited<ReturnType<typeof loadSentenceInput>>;

  const applySentence = (parsed: ParsedTransaction, input: SentenceInput, counterparty: AccountField | null, tags: SentenceTags) => {
    const current = stateRef.current;
    if (current.load !== 'success' || current.saving) return;
    const before = current.form;
    setState((x) => {
      const form = withParsedSentence(x.form, parsed, input.ownAccounts, counterparty, input.categories, input.budgets, tags.kept, x.primaryCurrency);
      const cleared = sentenceFilledFields(x.form.splits[0].key);
      return {
        ...x,
        form,
        serverErrors: filterMap(x.serverErrors, (k) => !cleared.includes(k)),
        receiptResult: sentenceResultOf(parsed, tags.skipped, form, x.primaryCurrency),
      };
    });
    beforeFill.current = before;
  };

  /**
   * "Vyplnit" (the screen asked for the text-entry consent first): sends the sentence with the names of the active own
   * accounts, categories and budgets to the AI and fills the form from the answer. Nothing is saved.
   */
  const onSentenceSubmit = () => {
    const s = stateRef.current;
    if (!canFillFromSentence(s)) return;
    const text = s.sentence.trim();
    const token = ++sentenceSeq.current;
    setState((x) => ({ ...x, parsingSentence: true, receiptResult: null }));
    void (async () => {
      try {
        const input = await loadSentenceInput();
        if (token !== sentenceSeq.current) return;
        const parsed = await ai.parseTransaction(text, input.context);
        if (token !== sentenceSeq.current) return;
        // The counterparty is looked up among the accounts of the type the form will have.
        const type = parsedTransactionType(parsed.type) ?? stateRef.current.form.type;
        const counterpartyType = receiptCounterpartyType(type);
        const counterparty =
          counterpartyType !== null ? receiptCounterparty(parsed.counterparty, await accountSuggestions(parsed.counterparty, counterpartyType)) : null;
        const tags = matchSentenceTags(parsed.tags, await existingTags(parsed.tags));
        if (token === sentenceSeq.current) applySentence(parsed, input, counterparty, tags);
      } catch (e) {
        if (token === sentenceSeq.current && !isAbort(e)) eventsRef.current.message(sentenceErrorMessage(e, aiErrorMessage), true);
      } finally {
        if (token === sentenceSeq.current) setState((x) => ({ ...x, parsingSentence: false }));
      }
    })();
  };

  const onSentenceCancel = () => {
    sentenceSeq.current++;
    setState((x) => ({ ...x, parsingSentence: false }));
  };

  // ---- Templates ----

  const applyTemplate = async (template: TransactionTemplate) => {
    const current = stateRef.current;
    if (current.load !== 'success' || current.saving || current.applyingTemplate || isSplitForm(current.form)) return;
    if (!isFullyEditable(current.form) || current.mode === 'EDIT') return;
    setState((s) => ({ ...s, applyingTemplate: true }));
    try {
      const resolved = await resolveTemplate(repo, template, today());
      const s = stateRef.current;
      if (s.load !== 'success' || s.saving || isSplitForm(s.form)) return;
      const before = s.form;
      setState((x) => {
        const cleared = templateFilledFields(x.form.splits[0].key);
        return { ...x, form: withTemplate(x.form, resolved, x.primaryCurrency), serverErrors: filterMap(x.serverErrors, (k) => !cleared.includes(k)) };
      });
      beforeTemplate.current = before;
      eventsRef.current.templateApplied(template.name, resolved.missing);
    } finally {
      setState((s) => ({ ...s, applyingTemplate: false }));
    }
  };

  /** A template picked in the editor's sheet. */
  const onTemplatePick = (template: TransactionTemplate) => void applyTemplate(template);

  /** A template from the URL (?template=id): applied once the default account has been preselected. */
  const requestTemplate = useCallback(async (id: string) => {
    await withTimeout(Promise.all([accountSettled.current.promise, primarySettled.current.promise]), PREFILL_WAIT_MS);
    if (unmounted.current) return;
    const template = getTemplate(id);
    if (!template) eventsRef.current.message(t('templates_missing'), true);
    else await applyTemplate(template);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Undo of the last template: the form as it was before. */
  const onTemplateUndo = () => {
    const before = beforeTemplate.current;
    const s = stateRef.current;
    if (!before || s.load !== 'success' || s.saving) return;
    beforeTemplate.current = null;
    setState((x) => ({ ...x, form: before, serverErrors: new Map() }));
  };

  return {
    state,
    stateRef,
    retryLoad,
    onBudgetMenuOpen,
    onTypeChange,
    onGroupTitleChange,
    onDateChange,
    onTimeChange,
    onAmountChange,
    onDescriptionChange,
    onDescriptionPick,
    onCounterpartyChange,
    onCounterpartyPick,
    onCategoryChange,
    onBudgetChange,
    onTagInputChange,
    onTagInputCommit,
    onTagPick,
    onTagRemove,
    onNotesChange,
    onForeignAmountChange,
    onForeignCurrencyChange,
    onSubscriptionUnlink,
    onAddSplit,
    onRemoveSplit,
    onFocusRequestHandled,
    onFieldBlur,
    suggest,
    suggestionOf,
    onOpenAccountPicker,
    onAccountPickerQueryChange,
    onAccountPickerRetry,
    onAccountPick,
    onAccountPickerDismiss,
    onSwapTransferAccounts,
    onSave,
    onUploadFailureAcknowledged,
    onFilesPicked,
    onRemoveAttachment,
    onTemplatePick,
    requestTemplate,
    onTemplateUndo,
    onReceiptFilePicked,
    onScanAttachment,
    onScanStoredAttachment,
    onReceiptScanCancel,
    onReceiptUndo,
    onReceiptResultDismiss,
    onAttachReceiptChange,
    onSentenceChange,
    onSentenceRecognized,
    onSentenceSubmit,
    onSentenceCancel,
  };
}

export type TransactionEditor = ReturnType<typeof useTransactionEditor>;
