/*
 * Editor of a recurring transaction (Android: ui/recurrences/RecurrenceEditorScreen.kt + RecurrenceEditorViewModel.kt):
 * a new one or an existing one with exactly one schedule and one part (others are explained as web-only). Type,
 * amount, name and description, accounts (existing ones, searched on the server), category, budget, tags, the
 * schedule (first date, repetition with its moment, interval, weekend handling, live preview), the end condition and
 * options. Unsaved changes are confirmed before leaving. On desktop (web only) it opens in the pane beside the list.
 */
import { useEffect, useRef, useState } from 'react';
import { useBlocker, useNavigate, useParams } from 'react-router';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import type { Currency, RepetitionType, TransactionType, WeekendHandling } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { amountInputFilter } from '@/format/amountExpression';
import { formatDate } from '@/format/date';
import { formatAmountPlain, formatOrdinal } from '@/format/money';
import { addDays, isValidLocalDate, localDate, parts, today as todayDate, type LocalDate } from '@/lib/dates';
import { t } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { InfoBanner } from '@/ui/components/Cards';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { SegmentedButtons, SelectField, SwitchRow, TextArea, TextField } from '@/ui/components/Fields';
import { usePaneExit } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState, Skeleton } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { transactionTypeIcon, transactionTypeLabel } from '@/ui/components/labels';
import {
  AccountField, AmountHero, CARD_BG, EditorCard, FieldSupport, NumberChips, PickerField, RecurrencePickerSheet, TagsInput, WeekdayChips,
  type PickerOption, type PickerState,
} from './RecurrenceEditorFields';
import {
  END_MODES, accountToChoice, accountTypesFor, balanceLabel, defaultRepeatUntil, fallbackChoice, formRule, formWithMomentsFrom, formWithType,
  isTransferCompatible, newRecurrenceForm, normalizedForm, ownAccount, parsedCount, recurrenceFormToDraft, recurrenceToForm,
  suggestionToChoice, validateRecurrenceForm, type AccountChoice, type PickerTarget, type RecurrenceEndMode, type RecurrenceForm,
  type RecurrenceOriginal,
} from './recurrenceForm';
import {
  MAX_SKIP, MAX_TEXT_LENGTH, RECURRENCE_TYPES, REPETITION_TYPES, WEEKEND_HANDLINGS, hasLineBreaks, isEditableInApp, lastOccurrence,
  previewOccurrences, recurrenceFieldFor, yearWith, type RecurrenceField,
} from './recurrenceLogic';
import { formatMonthDay, intervalLabel, repetitionText, repetitionTypeLabel, weekendLabel } from './recurrenceTexts';
import './recurrences.css';

type LoadStatus = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'success' };

const SEARCH_DEBOUNCE_MS = 250;
const MAX_TAG_SUGGESTIONS = 6;

/** Label of an account field: "Z účtu" / "Komu" / "Od koho" / "Na účet". */
function accountFieldLabel(type: TransactionType, target: PickerTarget): string {
  if (target === 'SOURCE') return t(type === 'DEPOSIT' ? 'recur_payer' : 'recur_from_account');
  return t(type === 'WITHDRAWAL' ? 'recur_payee' : 'recur_to_account');
}

export default function RecurrenceEditorScreen() {
  const { recurrenceId } = useParams();
  // Another recurrence starts a new form.
  return <RecurrenceEditor key={recurrenceId ?? 'new'} recurrenceId={recurrenceId} />;
}

function RecurrenceEditor({ recurrenceId }: { recurrenceId: string | undefined }) {
  const isNew = !recurrenceId;
  const navigate = useNavigate();
  const exit = usePaneExit();
  const fromDetail = exit.fromDetail;
  const source = useData();
  const snackbar = useSnackbar();
  const today = todayDate();

  // A new recurrence must start in the future (the web UI enforces it too); tomorrow is the earliest.
  const [form, setForm] = useState<RecurrenceForm>(() => newRecurrenceForm(addDays(todayDate(), 1)));
  const [baseline, setBaseline] = useState<RecurrenceForm | null>(() => (isNew ? form : null));
  const [load, setLoad] = useState<LoadStatus>(() => (isNew ? { status: 'success' } : { status: 'loading' }));
  const [attempt, setAttempt] = useState(0);
  const [notEditable, setNotEditable] = useState(false);
  const [original, setOriginal] = useState<RecurrenceOriginal | null>(null);
  const [originalCurrency, setOriginalCurrency] = useState<Currency | null>(null);
  const [originalTitle, setOriginalTitle] = useState<string | null>(null);
  const [originalNotes, setOriginalNotes] = useState<string | null>(null);
  const [foreignNote, setForeignNote] = useState<string | null>(null);
  const [primaryCurrency, setPrimaryCurrency] = useState<Currency | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<Partial<Record<RecurrenceField, string>>>({});
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  const [showDelete, setShowDelete] = useState(false);
  const pickerSeq = useRef(0);
  const tagSeq = useRef(0);

  const isLoaded = load.status === 'success' && !notEditable;
  const busy = saving || deleting;
  const amountCurrency = ownAccount(form)?.currency ?? originalCurrency ?? primaryCurrency;
  const amountDecimals = amountCurrency?.decimals ?? 2;
  const accountsChanged = !original || form.source?.id !== original.sourceId || form.destination?.id !== original.destinationId;
  const dirty =
    isLoaded && baseline !== null && (isNew ? normalizedForm({ ...form, type: baseline.type }) !== normalizedForm(baseline) : normalizedForm(form) !== normalizedForm(baseline));

  // Visible errors: eager local ones always, the others after the first save attempt; server errors win.
  const local = validateRecurrenceForm(form, { isNew, today, amountDecimals, accountsChanged });
  const errors: Partial<Record<RecurrenceField, string>> = {};
  for (const [field, e] of Object.entries(local) as [RecurrenceField, { key: string; eager: boolean }][]) {
    if (e.eager || submitted) errors[field] = t(e.key);
  }
  Object.assign(errors, serverErrors);
  const error = (f: RecurrenceField) => errors[f] ?? null;

  // ---- Leaving with unsaved changes ----
  const leaving = useRef(false);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => !leaving.current && (dirtyRef.current || busyRef.current) && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    // While saving or deleting, leaving is swallowed: the request is already on its way.
    if (blocker.state === 'blocked' && busyRef.current) blocker.reset();
  }, [blocker]);
  const close = () => {
    if (!busy) exit.close(recurrenceId ? paths.recurrence(recurrenceId) : paths.recurrences());
  };

  // ---- Loading ----
  useEffect(() => {
    source.firefly.primaryCurrency().then(setPrimaryCurrency, () => undefined);
  }, [source]);

  useEffect(() => {
    if (!recurrenceId) return;
    let cancelled = false;
    setLoad({ status: 'loading' });
    (async () => {
      const r = await source.management.recurrence(recurrenceId);
      if (!isEditableInApp(r)) return { r, form: null as RecurrenceForm | null };
      const tx = r.transactions[0];
      const choice = async (id: string | null, name: string | null): Promise<AccountChoice | null> => {
        if (!id) return null;
        try {
          return accountToChoice(await source.firefly.account(id));
        } catch {
          return fallbackChoice(id, name);
        }
      };
      const [src, dst] = await Promise.all([choice(tx.sourceId, tx.sourceName), choice(tx.destinationId, tx.destinationName)]);
      return { r, form: recurrenceToForm(r, src, dst) };
    })().then(
      ({ r, form: loadedForm }) => {
        if (cancelled) return;
        setOriginalTitle(r.title);
        if (!loadedForm) {
          setNotEditable(true);
          setLoad({ status: 'success' });
          return;
        }
        const tx = r.transactions[0];
        setOriginal({
          transactionId: tx.id,
          description: r.description,
          subscriptionId: tx.subscriptionId,
          currencyCode: tx.currency?.code ?? null,
          sourceId: tx.sourceId,
          destinationId: tx.destinationId,
        });
        setOriginalCurrency(tx.currency);
        setOriginalNotes(loadedForm.notes);
        setForeignNote(tx.foreignAmount && tx.foreignAmount.gt(0) ? [formatAmountPlain(tx.foreignAmount), tx.foreignCurrencyCode].filter(Boolean).join(' ') : null);
        setForm(loadedForm);
        setBaseline(loadedForm);
        setServerErrors({});
        setSubmitted(false);
        setLoad({ status: 'success' });
      },
      (e) => {
        if (!cancelled) setLoad({ status: 'error', error: e });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [source, recurrenceId, attempt]);

  // ---- Form changes ----
  const update = (transform: (f: RecurrenceForm) => RecurrenceForm, ...cleared: RecurrenceField[]) => {
    if (!isLoaded || busy) return;
    setForm(transform);
    if (cleared.length) {
      setServerErrors((prev) => {
        const next = { ...prev };
        for (const f of cleared) delete next[f];
        return next;
      });
    }
  };

  const addTag = (f: RecurrenceForm, raw: string): RecurrenceForm => {
    const tag = raw.trim();
    if (!tag || f.tags.some((x) => x.toLowerCase() === tag.toLowerCase())) return f;
    return { ...f, tags: [...f.tags, tag] };
  };

  const suggestTags = (query: string, chosen: string[]) => {
    const n = ++tagSeq.current;
    const text = query.trim();
    if (!text) {
      setTagSuggestions([]);
      return;
    }
    window.setTimeout(() => {
      if (n !== tagSeq.current) return;
      source.firefly.autocompleteTags(text).then(
        (items) => {
          if (n !== tagSeq.current) return;
          const taken = new Set(chosen.map((x) => x.toLowerCase()));
          const names = [...new Set(items.map((i) => i.name).filter((x) => x.trim() && !taken.has(x.toLowerCase())))].slice(0, MAX_TAG_SUGGESTIONS);
          setTagSuggestions(names);
        },
        () => n === tagSeq.current && setTagSuggestions([]),
      );
    }, SEARCH_DEBOUNCE_MS);
  };

  const onTagInputChange = (text: string) => {
    if (text.includes(',')) {
      const pieces = text.split(',');
      const rest = pieces[pieces.length - 1];
      let next = form;
      for (const p of pieces.slice(0, -1)) next = addTag(next, p);
      next = { ...next, tagInput: rest };
      update(() => next, 'TAGS');
      suggestTags(rest, next.tags);
      return;
    }
    update((f) => ({ ...f, tagInput: text }), 'TAGS');
    suggestTags(text, form.tags);
  };

  const commitTag = (tag?: string) => {
    const next = { ...addTag(form, tag ?? form.tagInput), tagInput: '' };
    update(() => next, 'TAGS');
    suggestTags('', next.tags);
    return next;
  };

  // ---- Pickers ----
  const search = (target: PickerTarget, query: string, debounce: boolean, formNow: RecurrenceForm) => {
    const n = ++pickerSeq.current;
    const run = () => {
      if (n !== pickerSeq.current) return;
      const q = query.trim();
      let request: Promise<PickerOption[]>;
      if (target === 'SOURCE' || target === 'DESTINATION') {
        const excluded = target === 'DESTINATION' ? formNow.source?.id : undefined;
        request = source.firefly
          .autocompleteAccounts(q, accountTypesFor(formNow.type, target, formNow.source))
          .then((items) => items.filter((s) => s.id !== excluded).map((s) => ({ id: s.id, name: s.name, account: suggestionToChoice(s), detail: balanceLabel(s) })));
      } else {
        const list = target === 'CATEGORY' ? source.firefly.autocompleteCategories(q) : source.firefly.autocompleteBudgets(q);
        request = list.then((items) => items.filter((s) => s.id !== null).map((s) => ({ id: s.id as string, name: s.name, account: null, detail: null })));
      }
      request.then(
        (options) => n === pickerSeq.current && setPicker((p) => (p && p.target === target ? { ...p, results: { status: 'success', options }, searching: false } : p)),
        (e) => n === pickerSeq.current && setPicker((p) => (p && p.target === target ? { ...p, results: { status: 'error', error: e }, searching: false } : p)),
      );
    };
    if (debounce) window.setTimeout(run, SEARCH_DEBOUNCE_MS);
    else run();
  };

  const openPicker = (target: PickerTarget) => {
    if (!isLoaded || busy) return;
    setPicker({ target, query: '', results: { status: 'loading' }, searching: false });
    search(target, '', false, form);
  };

  const onPick = (option: PickerOption | null) => {
    const target = picker?.target;
    pickerSeq.current++;
    setPicker(null);
    if (!target) return;
    if (target === 'SOURCE') {
      const account = option?.account;
      if (!account) return;
      update((f) => {
        const dst = f.destination && f.destination.id !== account.id && (f.type !== 'TRANSFER' || isTransferCompatible(account, f.destination)) ? f.destination : null;
        return { ...f, source: account, destination: dst };
      }, 'SOURCE', 'DESTINATION', 'AMOUNT');
    } else if (target === 'DESTINATION') {
      const account = option?.account;
      if (!account) return;
      update((f) => ({ ...f, destination: account }), 'DESTINATION', 'AMOUNT');
    } else if (target === 'CATEGORY') {
      update((f) => ({ ...f, category: option ? { id: option.id, name: option.name } : null }), 'CATEGORY');
    } else {
      update((f) => ({ ...f, budget: option ? { id: option.id, name: option.name } : null }), 'BUDGET');
    }
  };

  // ---- Save and delete ----
  const onSave = () => {
    if (!isLoaded || busy) return;
    const current = form.tagInput.trim() ? commitTag() : form;
    setSubmitted(true);
    const problems = validateRecurrenceForm(current, { isNew, today, amountDecimals, accountsChanged });
    const draft = Object.keys(problems).length === 0 ? recurrenceFormToDraft(current, original, amountDecimals) : null;
    if (!draft) {
      snackbar.show(t('recur_fix_errors'));
      return;
    }
    setSaving(true);
    setServerErrors({});
    setPicker(null);
    const request = recurrenceId ? source.management.updateRecurrence(recurrenceId, draft) : source.management.createRecurrence(draft);
    request.then(
      (saved) => {
        // Stays in the saving state: the screen closes now and must not allow a second save.
        leaving.current = true;
        // The saved recurrence's detail (back to it when the editor was opened from it).
        exit.saved(paths.recurrence(saved.id), paths.recurrence(saved.id));
      },
      (e) => {
        setSaving(false);
        if (e instanceof FireflyError && e.kind === 'validation') {
          const mapped: Partial<Record<RecurrenceField, string>> = {};
          let unmapped = false;
          for (const [key, messages] of Object.entries(e.fieldErrors)) {
            const message = messages.find((m) => m.trim());
            if (message === undefined) continue;
            const field = recurrenceFieldFor(key);
            if (field === null) unmapped = true;
            else if (!(field in mapped)) mapped[field] = message;
          }
          setServerErrors(mapped);
          if (Object.keys(mapped).length === 0 || unmapped) snackbar.show(errorMessage(e), { durationMs: 8000 });
          else snackbar.show(t('recur_fix_errors'));
        } else {
          snackbar.show(errorMessage(e), { durationMs: 8000 });
        }
      },
    );
  };

  const onDelete = () => {
    if (!recurrenceId || busy) return;
    setDeleting(true);
    setPicker(null);
    source.management.deleteRecurrence(recurrenceId).then(
      () => {
        leaving.current = true;
        // Beside the list (desktop) the pane clears. Elsewhere the detail below shows a recurrence that is gone: leave
        // it too.
        const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
        if (exit.split) exit.deleted(paths.recurrences());
        else if (fromDetail && idx >= 2) navigate(-2);
        else navigate(paths.recurrences(), { replace: true });
      },
      (e) => {
        setDeleting(false);
        snackbar.show(errorMessage(e), { durationMs: 8000 });
      },
    );
  };

  // ---- Rendering ----
  let content;
  if (load.status === 'loading') {
    content = (
      <div className="recur-editor" aria-busy="true" aria-label={t('common_loading')}>
        <Skeleton height={40} radius={20} />
        <Skeleton height={132} radius={20} />
        <Skeleton height={200} radius={16} />
        <Skeleton height={320} radius={16} />
      </div>
    );
  } else if (load.status === 'error') {
    content = <ErrorState error={load.error} onRetry={() => setAttempt((a) => a + 1)} />;
  } else if (notEditable) {
    content = (
      <EmptyState
        icon="Info"
        title={t('recur_web_only_title')}
        message={t('recur_web_only')}
        action={
          <Button variant="tonal" onClick={close}>
            {t('common_close')}
          </Button>
        }
      />
    );
  } else {
    content = (
      <form
        className="recur-editor"
        onSubmit={(e) => {
          e.preventDefault();
          onSave();
        }}
      >
        <div className="stack gap-8">
          <div style={isNew && !busy ? undefined : { opacity: 0.6, pointerEvents: 'none' }} aria-disabled={!isNew || busy}>
            <SegmentedButtons<TransactionType>
              ariaLabel={t('rules_value_label_transaction_type')}
              value={form.type}
              onChange={(type) => isNew && RECURRENCE_TYPES.includes(type) && update((f) => formWithType(f, type), 'SOURCE', 'DESTINATION', 'BUDGET')}
              segments={RECURRENCE_TYPES.map((type) => ({ value: type, label: transactionTypeLabel(type), icon: transactionTypeIcon(type), className: type.toLowerCase() }))}
            />
          </div>
          {!isNew ? <span className="body-small on-surface-variant" style={{ padding: '0 4px' }}>{t('recur_type_locked')}</span> : null}
        </div>

        <AmountHero
          value={form.amount}
          onChange={(text) => update((f) => ({ ...f, amount: amountInputFilter(text) }), 'AMOUNT')}
          currency={amountCurrency}
          type={form.type}
          error={error('AMOUNT')}
          enabled={!busy}
        />
        {foreignNote ? <InfoBanner text={t('recur_foreign_kept', foreignNote)} icon="CurrencyExchange" /> : null}

        <EditorCard title={t('recur_section_basics')}>
          <TextField
            label={t('recur_field_title')}
            placeholder={t('recur_field_title_placeholder')}
            leadingIcon="Title"
            value={form.title}
            onChange={(text) =>
              update((f) => (f.descriptionFollowsTitle ? { ...f, title: text, transactionDescription: text.slice(0, MAX_TEXT_LENGTH) } : { ...f, title: text }), 'TITLE', 'TX_DESCRIPTION')
            }
            error={error('TITLE')}
            disabled={busy}
            labelBackground={CARD_BG}
          />
          <TextField
            label={t('recur_field_tx_description')}
            leadingIcon="ShortText"
            value={form.transactionDescription}
            onChange={(text) => update((f) => ({ ...f, transactionDescription: text, descriptionFollowsTitle: false }), 'TX_DESCRIPTION')}
            error={error('TX_DESCRIPTION')}
            supportingText={t('recur_field_tx_description_hint')}
            disabled={busy}
            labelBackground={CARD_BG}
          />
        </EditorCard>

        <EditorCard title={t('common_accounts')}>
          <AccountField label={accountFieldLabel(form.type, 'SOURCE')} account={form.source} onClick={() => openPicker('SOURCE')} error={error('SOURCE')} enabled={!busy} />
          {form.type === 'TRANSFER' ? (
            <div className="recur-swap">
              <IconButton
                icon="SwapVert"
                label={t('recur_swap_accounts')}
                tone="filled-tonal"
                disabled={busy || (!form.source && !form.destination)}
                onClick={() => update((f) => (f.type === 'TRANSFER' ? { ...f, source: f.destination, destination: f.source } : f), 'SOURCE', 'DESTINATION')}
              />
            </div>
          ) : null}
          <AccountField label={accountFieldLabel(form.type, 'DESTINATION')} account={form.destination} onClick={() => openPicker('DESTINATION')} error={error('DESTINATION')} enabled={!busy} />
        </EditorCard>

        <EditorCard title={t('recur_section_classification')}>
          <PickerField value={form.category?.name ?? t('common_no_category')} label={t('common_category')} leadingIcon="Category" onClick={() => openPicker('CATEGORY')} error={error('CATEGORY')} enabled={!busy} />
          {form.type === 'WITHDRAWAL' ? (
            <PickerField value={form.budget?.name ?? t('common_no_budget')} label={t('common_budget')} leadingIcon="DonutLarge" onClick={() => openPicker('BUDGET')} error={error('BUDGET')} enabled={!busy} />
          ) : null}
          <TagsInput
            tags={form.tags}
            input={form.tagInput}
            suggestions={tagSuggestions}
            onInputChange={onTagInputChange}
            onCommit={() => commitTag()}
            onPick={(tag) => commitTag(tag)}
            onRemove={(tag) => update((f) => ({ ...f, tags: f.tags.filter((x) => x !== tag) }), 'TAGS')}
            error={error('TAGS')}
            enabled={!busy}
          />
        </EditorCard>

        <ScheduleCard form={form} isNew={isNew} today={today} busy={busy} error={error} update={update} />
        <EndCard form={form} isNew={isNew} busy={busy} error={error} update={update} />

        <EditorCard title={t('recur_section_options')}>
          <SwitchRow icon="AutoFixHigh" title={t('recur_field_apply_rules')} supporting={t('recur_field_apply_rules_hint')} checked={form.applyRules} onChange={(v) => update((f) => ({ ...f, applyRules: v }))} disabled={busy} />
          <SwitchRow icon="PlayCircle" title={t('common_active')} supporting={t('recur_field_active_hint')} checked={form.active} onChange={(v) => update((f) => ({ ...f, active: v }))} disabled={busy} />
          <TextArea
            label={t('common_notes')}
            leadingIcon="Notes"
            value={form.notes}
            onChange={(text) => update((f) => ({ ...f, notes: text }), 'NOTES')}
            error={error('NOTES')}
            supportingText={!isNew && form.notes.trim() !== (originalNotes ?? '').trim() && hasLineBreaks(form.notes) ? t('recur_notes_flatten_hint') : undefined}
            rows={2}
            disabled={busy}
            labelBackground={CARD_BG}
          />
        </EditorCard>

        {!isNew ? (
          <Button variant="outlined" icon="DeleteOutline" block disabled={busy} onClick={() => setShowDelete(true)} style={{ color: 'var(--error)' }}>
            {t('recur_delete')}
          </Button>
        ) : null}
        <button type="submit" hidden />
      </form>
    );
  }

  const pickerTitle = picker
    ? picker.target === 'CATEGORY'
      ? t('recur_pick_category')
      : picker.target === 'BUDGET'
        ? t('recur_pick_budget')
        : accountFieldLabel(form.type, picker.target)
    : '';
  const pickerSelected = picker
    ? picker.target === 'SOURCE'
      ? (form.source?.id ?? null)
      : picker.target === 'DESTINATION'
        ? (form.destination?.id ?? null)
        : picker.target === 'CATEGORY'
          ? (form.category?.id ?? null)
          : (form.budget?.id ?? null)
    : null;
  const counterparty = picker && ((picker.target === 'DESTINATION' && form.type === 'WITHDRAWAL') || (picker.target === 'SOURCE' && form.type === 'DEPOSIT'));

  return (
    <Screen
      title={t(isNew ? 'recur_editor_new' : 'recur_editor_edit')}
      // Ctrl+Enter saves (web only, the same as the Save button).
      onSaveShortcut={isLoaded && !busy ? onSave : undefined}
      onClose={close}
      actions={
        isLoaded ? (
          <Button variant="tonal" onClick={onSave} busy={saving} disabled={busy} aria-label={saving ? t('common_saving') : undefined}>
            {t('common_save')}
          </Button>
        ) : undefined
      }
    >
      {content}

      {picker ? (
        <RecurrencePickerSheet
          picker={picker}
          title={pickerTitle}
          selectedId={pickerSelected}
          noneLabel={picker.target === 'CATEGORY' ? t('common_no_category') : picker.target === 'BUDGET' ? t('common_no_budget') : null}
          emptyHint={counterparty ? t('recur_picker_empty_counterparty') : picker.target === 'CATEGORY' ? t('recur_picker_empty_category') : null}
          onQueryChange={(query) => {
            setPicker({ ...picker, query, searching: true });
            search(picker.target, query, true, form);
          }}
          onPick={onPick}
          onRetry={() => {
            setPicker({ ...picker, results: { status: 'loading' } });
            search(picker.target, picker.query, false, form);
          }}
          onDismiss={() => {
            pickerSeq.current++;
            setPicker(null);
          }}
        />
      ) : null}

      {blocker.state === 'blocked' && !busy ? (
        <ConfirmDialog
          title={t('recur_discard_title')}
          text={t('recur_discard_text')}
          confirmLabel={t('recur_discard_confirm')}
          dismissLabel={t('recur_keep_editing')}
          destructive
          onConfirm={() => blocker.proceed?.()}
          onDismiss={() => blocker.reset?.()}
        />
      ) : null}

      {showDelete ? (
        <ConfirmDialog
          title={t('recur_delete_title')}
          text={t('recur_delete_text', originalTitle ?? form.title)}
          confirmLabel={t('common_delete')}
          destructive
          icon="DeleteOutline"
          onConfirm={() => {
            setShowDelete(false);
            onDelete();
          }}
          onDismiss={() => setShowDelete(false)}
        />
      ) : null}
    </Screen>
  );
}

type Update = (transform: (f: RecurrenceForm) => RecurrenceForm, ...cleared: RecurrenceField[]) => void;

/** First date, repetition type with its moment, interval, weekend handling and the live preview. */
function ScheduleCard({ form, isNew, today, busy, error, update }: { form: RecurrenceForm; isNew: boolean; today: LocalDate; busy: boolean; error: (f: RecurrenceField) => string | null; update: Update }) {
  const momentError = error('MOMENT');
  const skipOptions = Array.from({ length: 12 }, (_, i) => i);
  if (form.skip > 11) skipOptions.push(form.skip);
  const yearlyYear = yearWith(form.yearlyDate, parts(form.firstDate).year);
  const rule = formRule(form);
  const count = form.endMode === 'COUNT' ? parsedCount(form) : null;
  const until = form.endMode === 'UNTIL_DATE' ? form.repeatUntil : null;
  // Only a new recurrence has created nothing yet; the server counts existing transactions too.
  const dates = previewOccurrences(rule, form.skip, form.weekend, form.firstDate, today, { repeatUntil: until, maxRepetitions: isNew ? count : null });
  const last = isNew && count !== null ? lastOccurrence(rule, form.skip, form.weekend, form.firstDate, count) : null;
  const setMoment = (transform: (f: RecurrenceForm) => RecurrenceForm) => update((f) => ({ ...transform(f), momentFollowsFirstDate: false }), 'MOMENT');

  return (
    <EditorCard title={t('recur_section_schedule')}>
      <TextField
        type="date"
        label={t('recur_field_first_date')}
        leadingIcon="Today"
        value={form.firstDate}
        onChange={(date) => {
          if (!isValidLocalDate(date)) return;
          update((f) => (f.momentFollowsFirstDate ? formWithMomentsFrom({ ...f, firstDate: date }, date) : { ...f, firstDate: date }), 'FIRST_DATE', 'END_DATE');
        }}
        supportingText={t('recur_field_first_date_hint')}
        error={error('FIRST_DATE')}
        disabled={busy}
        labelBackground={CARD_BG}
      />
      <SelectField
        label={t('recur_field_repetition')}
        leadingIcon="Repeat"
        value={form.repetitionType}
        options={REPETITION_TYPES.map((type) => ({ value: type, label: repetitionTypeLabel(type) }))}
        onChange={(v) => update((f) => ({ ...f, repetitionType: v as RepetitionType }), 'REPETITION', 'MOMENT', 'SKIP')}
        error={error('REPETITION')}
        disabled={busy}
        labelBackground={CARD_BG}
      />
      {form.repetitionType === 'daily' ? <FieldSupport error={momentError} /> : null}
      {form.repetitionType === 'weekly' ? (
        <div className="stack" style={{ gap: 6 }}>
          <span className="recur-field-label">{t('recur_field_weekday')}</span>
          <WeekdayChips selected={form.weekday} onSelect={(d) => setMoment((f) => ({ ...f, weekday: d }))} enabled={!busy} />
          <FieldSupport error={momentError} />
        </div>
      ) : null}
      {form.repetitionType === 'monthly' ? (
        <SelectField
          label={t('recur_field_day_of_month')}
          leadingIcon="CalendarMonth"
          value={String(form.dayOfMonth)}
          options={Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: t('recur_day_value', i + 1) }))}
          onChange={(v) => setMoment((f) => ({ ...f, dayOfMonth: Math.min(Math.max(Number(v), 1), 31) }))}
          supportingText={form.dayOfMonth > 28 ? t('recur_day_of_month_short_hint') : undefined}
          error={momentError}
          disabled={busy}
          labelBackground={CARD_BG}
        />
      ) : null}
      {form.repetitionType === 'ndom' ? (
        <div className="stack" style={{ gap: 6 }}>
          <span className="recur-field-label">{t('recur_field_week_of_month')}</span>
          <NumberChips values={[1, 2, 3, 4, 5]} selected={form.nthWeek} label={formatOrdinal} onSelect={(w) => setMoment((f) => ({ ...f, nthWeek: w }))} enabled={!busy} />
          <span className="recur-field-label" style={{ paddingTop: 4 }}>
            {t('recur_field_weekday')}
          </span>
          <WeekdayChips selected={form.nthWeekday} onSelect={(d) => setMoment((f) => ({ ...f, nthWeekday: d }))} enabled={!busy} />
          <FieldSupport text={form.nthWeek === 5 ? t('recur_week_five_hint') : null} error={momentError} />
        </div>
      ) : null}
      {form.repetitionType === 'yearly' ? (
        <TextField
          type="date"
          label={t('recur_field_yearly_date')}
          leadingIcon="Event"
          value={localDate(yearlyYear, form.yearlyDate.month, form.yearlyDate.day)}
          onChange={(date) => {
            if (!isValidLocalDate(date)) return;
            const p = parts(date);
            setMoment((f) => ({ ...f, yearlyDate: { month: p.month, day: p.day } }));
          }}
          supportingText={formatMonthDay(form.yearlyDate)}
          error={momentError}
          disabled={busy}
          labelBackground={CARD_BG}
        />
      ) : null}
      <SelectField
        label={t('recur_field_interval')}
        leadingIcon="Repeat"
        value={String(form.skip)}
        options={skipOptions.map((s) => ({ value: String(s), label: intervalLabel(form.repetitionType, s) }))}
        onChange={(v) => update((f) => ({ ...f, skip: Math.min(Math.max(Number(v), 0), MAX_SKIP) }), 'SKIP')}
        error={error('SKIP')}
        disabled={busy}
        labelBackground={CARD_BG}
      />
      <SelectField
        label={t('recur_field_weekend')}
        leadingIcon="Weekend"
        value={String(form.weekend)}
        options={WEEKEND_HANDLINGS.map((w) => ({ value: String(w), label: weekendLabel(w) }))}
        onChange={(v) => update((f) => ({ ...f, weekend: Number(v) as WeekendHandling }), 'WEEKEND')}
        error={error('WEEKEND')}
        disabled={busy}
        labelBackground={CARD_BG}
      />
      <div className="recur-preview">
        <Icon icon="EventRepeat" />
        <div>
          <span className="label-large">{t('recur_preview_title')}</span>
          <span className="title-medium">{repetitionText(rule, form.skip)}</span>
          {form.weekend !== 1 ? <span className="body-medium">{t('recur_preview_weekend', weekendLabel(form.weekend))}</span> : null}
          <span className="body-medium">{dates.length > 0 ? t('recur_preview_next', dates.map(formatDate).join(' · ')) : t('recur_preview_none')}</span>
          {last ? <span className="body-medium">{t('recur_preview_last', formatDate(last))}</span> : null}
          <span className="body-small" style={{ opacity: 0.8 }}>
            {t('recur_preview_note')}
          </span>
        </div>
      </div>
    </EditorCard>
  );
}

function EndCard({ form, isNew, busy, error, update }: { form: RecurrenceForm; isNew: boolean; busy: boolean; error: (f: RecurrenceField) => string | null; update: Update }) {
  const modeLabel = (mode: RecurrenceEndMode) => t(mode === 'FOREVER' ? 'recur_end_forever' : mode === 'UNTIL_DATE' ? 'recur_end_until' : 'recur_end_count_short');
  const countError = error('END_COUNT');
  return (
    <EditorCard title={t('recur_section_end')}>
      <div style={busy ? { opacity: 0.6, pointerEvents: 'none' } : undefined}>
        <SegmentedButtons<RecurrenceEndMode>
          ariaLabel={t('recur_section_end')}
          value={form.endMode}
          onChange={(mode) => update((f) => ({ ...f, endMode: mode, repeatUntil: mode === 'UNTIL_DATE' ? defaultRepeatUntil(f) : f.repeatUntil }), 'END_DATE', 'END_COUNT')}
          segments={END_MODES.map((mode) => ({ value: mode, label: modeLabel(mode) }))}
        />
      </div>
      {form.endMode === 'FOREVER' ? <FieldSupport text={t('recur_end_forever_hint')} /> : null}
      {form.endMode === 'UNTIL_DATE' ? (
        <TextField
          type="date"
          label={t('recur_field_until')}
          leadingIcon="EventBusy"
          value={form.repeatUntil ?? ''}
          min={form.firstDate}
          onChange={(date) => isValidLocalDate(date) && update((f) => ({ ...f, repeatUntil: date }), 'END_DATE')}
          error={error('END_DATE')}
          disabled={busy}
          labelBackground={CARD_BG}
        />
      ) : null}
      {form.endMode === 'COUNT' ? (
        <TextField
          label={t('recur_end_count')}
          leadingIcon="Repeat"
          inputMode="numeric"
          value={form.repetitionCount}
          onChange={(text) => update((f) => ({ ...f, repetitionCount: text.replace(/\D/g, '').slice(0, 3) }), 'END_COUNT')}
          error={countError}
          supportingText={t(isNew ? 'recur_field_count_hint' : 'recur_field_count_hint_edit')}
          disabled={busy}
          labelBackground={CARD_BG}
        />
      ) : null}
    </EditorCard>
  );
}
