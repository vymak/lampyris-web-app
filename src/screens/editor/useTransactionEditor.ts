/*
 * State holder of the transaction editor (Android: TransactionEditorViewModel without the AI parts): loads the
 * transaction to edit or duplicate (or preselects the account of a new one), keeps the form, answers autocomplete,
 * runs the account picker, applies templates and saves through firefly.createTransaction / updateTransaction, then
 * uploads the picked files to the first split.
 *
 * The form is not reloaded on source.changes (that would discard the user's input); only the budget list is.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AccountSuggestion, Currency, Suggestion, TransactionGroup } from '@/domain/models';
import { FireflyError, isAbort, isFireflyError, writeOutcomeUnknown } from '@/domain/errors';
import { useData } from '@/app/data';
import { getSettings } from '@/data/settings';
import { amountInputFilter } from '@/format/amountExpression';
import { t } from '@/i18n/i18n';
import { today } from '@/lib/dates';
import type { AutocompleteItem } from '@/ui/components/Fields';
import type { IconName } from '@/ui/Icon';
import { getTemplate, type TransactionTemplate } from '@/screens/templates/templateStore';
import {
  API_OWN_ACCOUNT_TYPES, API_TYPE_EXPENSE, API_TYPE_REVENUE, MAX_CURRENCY_CODE_LENGTH, MAX_SPLITS, MAX_SUGGESTIONS, TYPE_CHANGE_CLEARED,
  accountFieldOfItem, accountFieldOfSuggestion, fieldKey, formDateTime, formTimeOf, groupToEditorForm, initialTypeOf, isFormDirty,
  isFullyEditable, isSplitForm, mapServerErrors, mergeTags, newEditorForm, nowTime, parseFieldKey, toDraft, transferDestinationTypes,
  updateSplit, validateForm, withAccountText, withAddedSplit, withCommittedTagInput, withCommittedTags, withEarlierTransaction,
  withExistingNames, withPickedAccount, withPreselectedAccount, withSwappedAccounts, withTagInput, withType, withoutSplit,
  type EditorField, type EditorForm, type EditorMode, type FieldKey, type SplitForm, type SuggestionItem,
} from './editorLogic';
import { resolveTemplate, templateFilledFields, withTemplate } from './templateLogic';
import {
  MAX_ATTACHMENT_BYTES, attachmentTargetJournal, formatFileSize, isAllowedAttachmentMime, uploadAttachments, type PendingAttachment,
} from './attachmentLogic';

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
  upload: { current: number; total: number } | null;
  uploadFailure: { transactionId: string; failed: number; total: number } | null;
  // ---- Derived ----
  dirty: boolean;
  /** Visible error text per field. */
  errors: Map<FieldKey, string>;
  canSave: boolean;
}

export const assetCurrencyOf = (s: EditorState): Currency | null => s.form.asset.currency ?? s.primaryCurrency;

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
      canSave: loaded && !s.saving && local.size === 0,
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
      upload: null,
      uploadFailure: null,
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
      setState((s) => ({ ...s, load: 'success', form, serverErrors: new Map(), touched: new Set() }));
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
    const uploads = stateRef.current.pendingAttachments;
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
    if (s.load !== 'success' || s.saving) return;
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

  const onFilesPicked = (files: FileList | File[]) => {
    if (stateRef.current.saving) return;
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
  };

  const onRemoveAttachment = (id: number) => {
    if (stateRef.current.saving) return;
    setState((s) => ({ ...s, pendingAttachments: s.pendingAttachments.filter((a) => a.id !== id) }));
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
  };
}

export type TransactionEditor = ReturnType<typeof useTransactionEditor>;
