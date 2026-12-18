/*
 * Full-screen editor of a subscription ("Pravidelná platba"; no id = new) (Android: SubscriptionEditorScreen.kt and
 * SubscriptionEditorViewModel.kt). Close (X) asks before discarding changes. A new subscription can also get a rule
 * that links matching transactions to it automatically (Firefly III never does that by itself): first active rule
 * group, or a new one when there is none. Stored frequencies the API cannot take back (e.g. "daily") must be changed.
 * On desktop (web only) it opens in the pane beside the list; a save shows the subscription's detail there, a delete
 * clears the pane.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import type { Currency, Subscription } from '@/domain/models';
import { FireflyError, isFireflyError } from '@/domain/errors';
import { type LocalDate, addYears, firstOfMonth, lastOfMonth, maxDate, today as todayDate } from '@/lib/dates';
import { formatDate } from '@/format/date';
import { t } from '@/i18n/i18n';
import { Icon, type IconName } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { InfoBanner } from '@/ui/components/Cards';
import { ConfirmDialog, Dialog } from '@/ui/components/Dialogs';
import { Chip, SelectField, SwitchRow, TextArea, TextField } from '@/ui/components/Fields';
import { useMoneyString } from '@/ui/components/Money';
import { usePaneExit } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { ErrorState, Skeleton } from '@/ui/components/States';
import { useSnackbar } from '@/ui/components/Snackbar';
import { errorMessage } from '@/ui/components/errors';
import { repeatFrequencyLabel } from '@/ui/components/labels';
import { useEditorGuard } from '@/screens/accounts/editorNavigation';
import { AmountField } from '@/screens/piggybanks/AmountField';
import { ObjectGroupField } from '@/screens/groups/ObjectGroupField';
import {
  EDITABLE_FREQUENCIES, MAX_API_DATE, MAX_EVERY, MAX_RULE_GROUP_TITLE_LENGTH, MAX_RULE_TITLE_LENGTH, MIN_API_DATE, type MatchingRuleRequest,
  type SubscriptionField, type SubscriptionFieldError, type SubscriptionForm, buildMatchingRule, checkAmount, defaultForm, draftToForm,
  effectiveAmountMax, fieldErrorText, formToDraft, previewSubscription, repeatFrequencyFromApi, ruleAmountBounds, sameForm,
  subscriptionFieldForServerKey, uniqueTitle, validateSubscription, visibleErrors,
} from './subscriptionEditorModels';
import { occurrences } from './subscriptionMath';
import { frequencyLabel } from './subscriptionTexts';

interface Loaded {
  form: SubscriptionForm;
  currencies: Currency[];
  /** Edit: the end date stored on the server. The API cannot remove it, only change it. */
  storedEndDate: LocalDate | null;
  /** Edit: the extension date stored on the server (cannot be removed either). */
  storedExtensionDate: LocalDate | null;
  /** Edit: the stored frequency when the API cannot accept it back (e.g. "daily"), else null. */
  unsupportedFrequency: string | null;
}

interface RuleFailure {
  subscriptionId: string;
  subscriptionName: string;
  error: unknown;
  retrying: boolean;
}

/** [list] with [extra] added when it is missing (e.g. a disabled currency still used by the subscription). */
const withCurrency = (list: Currency[], extra: Currency | null | undefined) => (!extra || list.some((c) => c.code === extra.code) ? list : [extra, ...list]);

/** "CZK · Koruna česká" (just the code when the name repeats it). */
const currencyLabel = (c: Currency) => (!c.name.trim() || c.name === c.code ? c.code : `${c.code} · ${c.name}`);

export default function SubscriptionEditorScreen() {
  const { subscriptionId } = useParams();
  // Another subscription (the next one picked beside the list) starts a new form.
  return <SubscriptionEditor key={subscriptionId ?? 'new'} subscriptionId={subscriptionId} />;
}

function SubscriptionEditor({ subscriptionId }: { subscriptionId: string | undefined }) {
  const isNew = !subscriptionId;
  const source = useData();
  const exit = usePaneExit();
  const snackbar = useSnackbar();
  const today = todayDate();

  const [loadState, setLoadState] = useState<{ status: 'loading' } | { status: 'error'; error: unknown } | { status: 'success'; data: Loaded }>({ status: 'loading' });
  const [loadKey, setLoadKey] = useState(0);
  const [form, setForm] = useState<SubscriptionForm>(() => defaultForm(today));
  const [showAll, setShowAll] = useState(false);
  const [serverErrors, setServerErrors] = useState<Partial<Record<SubscriptionField, SubscriptionFieldError>>>({});
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [ruleFailure, setRuleFailure] = useState<RuleFailure | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  /** Captured when the subscription was created, for retrying the rule. */
  const pendingRule = useRef<MatchingRuleRequest | null>(null);

  // ---- Loading (once; writes elsewhere must not reset the form) ----
  useEffect(() => {
    let alive = true;
    setLoadState({ status: 'loading' });
    const load = async (): Promise<Loaded> => {
      if (!subscriptionId) {
        const [currencies, primary] = await Promise.all([source.management.currencies(), source.firefly.primaryCurrency()]);
        return { form: defaultForm(today, primary.code), currencies: withCurrency(currencies, primary), storedEndDate: null, storedExtensionDate: null, unsupportedFrequency: null };
      }
      const currenciesP = source.management.currencies();
      const primaryP = source.firefly.primaryCurrency().catch(() => null);
      // The subscription from the list endpoint (raw frequency, currency); null when it cannot be loaded.
      const storedP: Promise<Subscription | null> = source.firefly
        .subscriptions(firstOfMonth(today), lastOfMonth(today))
        .then((list) => list.find((s) => s.id === subscriptionId) ?? null)
        .catch(() => null);
      const draft = await source.management.subscriptionDraft(subscriptionId);
      const [currencies, primary, raw] = await Promise.all([currenciesP, primaryP, storedP]);
      const currencyCode = draft.currencyCode ?? raw?.currency.code ?? primary?.code ?? null;
      const list = withCurrency(currencies, raw?.currency.code === currencyCode ? raw?.currency : null);
      const decimals = list.find((c) => c.code === currencyCode)?.decimals ?? 2;
      // "daily" cannot be written back: the user must choose another frequency (the draft holds a placeholder).
      const unsupported = draft.unsupportedFrequency ?? (raw && repeatFrequencyFromApi(raw.repeatFrequency) === null ? raw.repeatFrequency : null);
      return {
        form: draftToForm(draft, currencyCode, decimals, unsupported === null),
        currencies: list,
        storedEndDate: draft.endDate ?? null,
        storedExtensionDate: draft.extensionDate ?? null,
        unsupportedFrequency: unsupported,
      };
    };
    load().then(
      (data) => {
        if (!alive) return;
        setForm(data.form);
        setLoadState({ status: 'success', data });
      },
      (error) => alive && setLoadState({ status: 'error', error }),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, subscriptionId, loadKey]);

  const loaded = loadState.status === 'success' ? loadState.data : null;
  const currency = loaded?.currencies.find((c) => c.code === form.currencyCode) ?? null;
  const decimals = currency?.decimals ?? 2;
  const busy = saving || deleting || ruleFailure !== null;
  const canSave = loaded !== null && !busy;
  const dirty = loaded !== null && !sameForm(form, loaded.form);
  const errors = visibleErrors(validateSubscription(form, decimals, isNew), serverErrors, showAll);
  const errorOf = (field: SubscriptionField) => fieldErrorText(errors[field]);

  // Another navigation (a card beside the pane, the side menu) asks before dropping changes too.
  const { blocker, allowLeave } = useEditorGuard(dirty, busy);
  /** Closes the editor without saving. */
  const leave = () => {
    allowLeave();
    exit.close(paths.subscriptions());
  };
  /**
   * After a save: the detail is web only (Android has none), so beside the list, or when the editor came from it, the
   * saved subscription's detail follows; narrower the editor simply goes back to the list.
   */
  const leaveSaved = (savedId: string) => {
    allowLeave();
    exit.saved(exit.split || exit.fromDetail ? paths.subscription(savedId) : null, paths.subscriptions());
  };
  const requestClose = () => {
    if (busy) return;
    if (dirty) setDiscardOpen(true);
    else leave();
  };

  // ---- Form changes ----
  const update = (cleared: SubscriptionField[], transform: (f: SubscriptionForm) => SubscriptionForm) => {
    if (!loaded || busy) return;
    if (cleared.length) {
      setServerErrors((prev) => {
        const next = { ...prev };
        for (const f of cleared) delete next[f];
        return next;
      });
    }
    setForm(transform);
  };

  const onNameChange = (text: string) =>
    update(['name', 'ruleText'], (f) => ({ ...f, name: text, ruleText: isNew && !f.ruleTextEdited ? text.trim() : f.ruleText }));
  // Both directions start from equal amounts: fixed keeps the minimum, a range starts at min = max.
  const onFixedChange = (fixed: boolean) => update(['amountMin', 'amountMax'], (f) => ({ ...f, fixedAmount: fixed, amountMax: f.amountMin }));
  const onMinChange = (text: string) => update(['amountMin'], (f) => ({ ...f, amountMin: text, amountMax: f.fixedAmount ? text : f.amountMax }));
  const onMaxChange = (text: string) => update(['amountMax'], (f) => ({ ...f, amountMax: text }));
  const onEndDateChange = (date: LocalDate | null) => {
    if (date === null && loaded?.storedEndDate) return; // the API cannot remove a stored end date
    update(['endDate'], (f) => ({ ...f, endDate: date }));
  };
  const onExtensionDateChange = (date: LocalDate | null) => {
    if (date === null && loaded?.storedExtensionDate) return;
    update(['extensionDate'], (f) => ({ ...f, extensionDate: date }));
  };
  const onCreateRuleChange = (enabled: boolean) =>
    update(['ruleText'], (f) => ({
      ...f,
      createRule: enabled,
      // Switching it back on with an empty text starts from the name again.
      ruleText: enabled && !f.ruleText.trim() ? f.name.trim() : f.ruleText,
      ruleTextEdited: enabled && !f.ruleText.trim() ? false : f.ruleTextEdited,
    }));

  // ---- Save ----
  const createMatchingRule = async (request: MatchingRuleRequest) => {
    const management = source.management;
    const groups = await management.ruleGroups();
    // Rules in an inactive group never run automatically, so only an active group will do.
    const group =
      groups.find((g) => g.active) ??
      (await management.createRuleGroup({
        title: uniqueTitle(t('subs_editor_rule_group_title'), groups.map((g) => g.title), MAX_RULE_GROUP_TITLE_LENGTH),
        description: t('subs_editor_rule_group_description'),
        active: true,
      }));
    // Rule titles are unique across all rules (a deleted subscription leaves its rule behind).
    const existing = (await management.rules()).map((r) => r.title);
    const title = uniqueTitle(t('subs_editor_rule_title_format', request.subscriptionName), existing, MAX_RULE_TITLE_LENGTH);
    await management.createRule(buildMatchingRule(request, group.id, title, t('subs_editor_rule_description')));
  };

  const handleValidation = (e: FireflyError, fixedAmount: boolean) => {
    const mapped: Partial<Record<SubscriptionField, SubscriptionFieldError>> = {};
    const unmapped: Record<string, string[]> = {};
    for (const [key, messages] of Object.entries(e.fieldErrors)) {
      const field = subscriptionFieldForServerKey(key, fixedAmount);
      const message = messages.find((m) => m.trim());
      if (field && message) {
        if (!mapped[field]) mapped[field] = { kind: 'server', message };
      } else {
        unmapped[key] = messages;
      }
    }
    setServerErrors(mapped);
    setShowAll(true);
    setSaving(false);
    if (Object.keys(unmapped).length) snackbar.show(errorMessage(FireflyError.validation(e.message, unmapped)));
    else if (Object.keys(mapped).length) snackbar.show(t('subs_editor_fix_errors'));
    else snackbar.show(errorMessage(e));
  };

  const save = async () => {
    if (!canSave || !loaded) return;
    if (validateSubscription(form, decimals, isNew).size > 0) {
      setShowAll(true);
      snackbar.show(t('subs_editor_fix_errors'));
      return;
    }
    const draft = formToDraft(form, decimals, isNew ? null : loaded.form);
    setServerErrors({});
    setSaving(true);
    try {
      let savedId: string;
      if (!subscriptionId) {
        const created = await source.management.createSubscription(draft);
        savedId = created.id;
        if (form.createRule) {
          const request: MatchingRuleRequest = {
            subscriptionName: created.name.trim() ? created.name : draft.name,
            descriptionText: form.ruleText.trim(),
            amountMin: draft.amountMin,
            amountMax: draft.amountMax,
          };
          pendingRule.current = request;
          try {
            await createMatchingRule(request);
          } catch (error) {
            // The subscription exists already: retry or continue without the rule, never create a duplicate.
            setSaving(false);
            setRuleFailure({ subscriptionId: created.id, subscriptionName: request.subscriptionName, error, retrying: false });
            return;
          }
        }
      } else {
        savedId = (await source.management.updateSubscription(subscriptionId, draft)).id;
      }
      // "saving" stays on: the screen closes and must not accept a second click meanwhile.
      leaveSaved(savedId);
    } catch (e) {
      if (isFireflyError(e) && e.kind === 'validation') handleValidation(e, form.fixedAmount);
      else {
        setSaving(false);
        snackbar.show(errorMessage(e));
      }
    }
  };

  const retryRule = async () => {
    const failure = ruleFailure;
    const request = pendingRule.current;
    if (!failure || !request || failure.retrying) return;
    setRuleFailure({ ...failure, retrying: true });
    try {
      await createMatchingRule(request);
      setRuleFailure(null);
      setSaving(true);
      leaveSaved(failure.subscriptionId);
    } catch (error) {
      setRuleFailure({ ...failure, error, retrying: false });
    }
  };

  const skipRule = () => {
    if (!ruleFailure || ruleFailure.retrying) return;
    const savedId = ruleFailure.subscriptionId;
    setRuleFailure(null);
    setSaving(true);
    leaveSaved(savedId);
  };

  // ---- Delete ----
  const remove = async () => {
    if (!subscriptionId || !loaded || busy) return;
    setDeleting(true);
    try {
      await source.management.deleteSubscription(subscriptionId);
      allowLeave();
      exit.deleted(paths.subscriptions());
    } catch (e) {
      setDeleting(false);
      snackbar.show(errorMessage(e));
    }
  };

  const enabled = !busy;
  return (
    <Screen
      title={t(isNew ? 'subs_editor_title_new' : 'subs_editor_title_edit')}
      onClose={requestClose}
      // Ctrl+Enter saves (web only, the same as the Save button).
      onSaveShortcut={canSave ? () => void save() : undefined}
      actions={
        <Button variant="tonal" busy={saving} disabled={!canSave} onClick={() => void save()} aria-label={saving ? t('common_saving') : undefined}>
          {t('common_save')}
        </Button>
      }
    >
      {loadState.status === 'loading' ? (
        <div className="stack gap-16" aria-busy="true" aria-label={t('common_loading')} style={{ paddingTop: 8 }}>
          {[88, 220, 260, 160].map((h) => (
            <Skeleton key={h} height={h} radius={16} />
          ))}
        </div>
      ) : loadState.status === 'error' ? (
        <ErrorState error={loadState.error} onRetry={() => setLoadKey((k) => k + 1)} />
      ) : (
        <div className="stack gap-16" style={{ paddingTop: 8, paddingBottom: 32 }}>
          {loadState.data.unsupportedFrequency ? (
            <InfoBanner tone="warning" text={t('subs_editor_unsupported_frequency', repeatFrequencyLabel(loadState.data.unsupportedFrequency))} />
          ) : null}

          <EditorSection>
            <TextField
              label={t('common_name')}
              value={form.name}
              onChange={onNameChange}
              placeholder={t('subs_editor_name_placeholder')}
              leadingIcon="EventRepeat"
              error={errorOf('name')}
              disabled={!enabled}
              labelBackground="var(--surface-container-low)"
            />
          </EditorSection>

          <EditorSection title={t('common_amount')}>
            <SwitchRow
              title={t('subs_editor_fixed_amount')}
              supporting={t(form.fixedAmount ? 'subs_editor_fixed_amount_on' : 'subs_editor_fixed_amount_off')}
              checked={form.fixedAmount}
              onChange={onFixedChange}
              disabled={!enabled}
            />
            {form.fixedAmount ? (
              <AmountField label={t('common_amount')} value={form.amountMin} onChange={onMinChange} currency={currency} error={errorOf('amountMin')} disabled={!enabled} labelBackground="var(--surface-container-low)" />
            ) : (
              <div className="grid-2" style={{ gap: 12 }}>
                <AmountField label={t('subs_editor_amount_min')} value={form.amountMin} onChange={onMinChange} currency={currency} error={errorOf('amountMin')} disabled={!enabled} labelBackground="var(--surface-container-low)" />
                <AmountField label={t('subs_editor_amount_max')} value={form.amountMax} onChange={onMaxChange} currency={currency} error={errorOf('amountMax')} disabled={!enabled} labelBackground="var(--surface-container-low)" />
              </div>
            )}
            <SelectField
              label={t('common_currency')}
              leadingIcon="CurrencyExchange"
              value={form.currencyCode ?? ''}
              onChange={(code) => update(['currency', 'amountMin', 'amountMax'], (f) => ({ ...f, currencyCode: code || null }))}
              options={loadState.data.currencies.map((c) => ({ value: c.code, label: currencyLabel(c) }))}
              placeholder={form.currencyCode ? undefined : ''}
              error={errorOf('currency')}
              disabled={!enabled}
              labelBackground="var(--surface-container-low)"
            />
          </EditorSection>

          <EditorSection title={t('subs_editor_section_repeat')}>
            <TextField
              type="date"
              label={t('subs_editor_first_date')}
              value={form.date}
              onChange={(v) => update(['date', 'endDate', 'extensionDate'], (f) => ({ ...f, date: v }))}
              min={MIN_API_DATE}
              max={MAX_API_DATE}
              leadingIcon="CalendarMonth"
              supportingText={t('subs_editor_first_date_hint')}
              error={errorOf('date')}
              disabled={!enabled}
              labelBackground="var(--surface-container-low)"
            />
            <div className="label-large on-surface-variant" style={{ paddingTop: 4 }}>
              {t('subs_editor_frequency')}
            </div>
            <div className="lp-chips" role="group" aria-label={t('subs_editor_frequency')}>
              {EDITABLE_FREQUENCIES.map((f) => (
                <Chip key={f} label={repeatFrequencyLabel(f)} selected={form.frequency === f} disabled={!enabled} onClick={() => update(['frequency'], (x) => ({ ...x, frequency: f }))} />
              ))}
            </div>
            {errorOf('frequency') ? <ErrorLine text={errorOf('frequency')!} /> : null}
            {form.frequency !== null ? (
              <>
                <IntervalStepper
                  every={form.every}
                  summary={frequencyLabel(form.frequency, form.every - 1)}
                  onChange={(every) => update(['skip'], (f) => ({ ...f, every: Math.min(MAX_EVERY, Math.max(1, every)) }))}
                  enabled={enabled}
                  error={errorOf('skip')}
                />
                <NextPaymentsPreview form={form} currency={currency} today={today} />
              </>
            ) : null}
          </EditorSection>

          <EditorSection title={t('subs_editor_section_end')}>
            <OptionalDateField
              value={form.endDate}
              label={t('subs_editor_end_date')}
              placeholder={t('subs_editor_end_date_none')}
              icon="EventBusy"
              onChange={onEndDateChange}
              canClear={!loadState.data.storedEndDate}
              enabled={enabled}
              supportingText={loadState.data.storedEndDate ? t('subs_editor_date_locked') : null}
              error={errorOf('endDate')}
              defaultDate={addYears(maxDate(form.date || today, today), 1)}
            />
            <OptionalDateField
              value={form.extensionDate}
              label={t('subs_editor_extension_date')}
              placeholder={t('subs_editor_extension_date_none')}
              icon="Update"
              onChange={onExtensionDateChange}
              canClear={!loadState.data.storedExtensionDate}
              enabled={enabled}
              supportingText={loadState.data.storedExtensionDate ? t('subs_editor_date_locked') : t('subs_editor_extension_date_hint')}
              error={errorOf('extensionDate')}
              defaultDate={addYears(maxDate(form.date || today, today), 1)}
            />
            {(form.endDate !== null && !loadState.data.storedEndDate) || (form.extensionDate !== null && !loadState.data.storedExtensionDate) ? (
              <InfoBanner tone="warning" text={t('subs_editor_dates_permanent')} />
            ) : null}
          </EditorSection>

          <EditorSection title={t('subs_editor_section_other')}>
            <SwitchRow title={t('common_active')} supporting={t('subs_editor_active_hint')} checked={form.active} onChange={(v) => update([], (f) => ({ ...f, active: v }))} disabled={!enabled} />
            <ObjectGroupField value={form.group} onChange={(v) => update(['group'], (f) => ({ ...f, group: v }))} disabled={!enabled} error={errorOf('group')} labelBackground="var(--surface-container-low)" />
            <TextArea
              label={t('common_notes')}
              value={form.notes}
              onChange={(v) => update(['notes'], (f) => ({ ...f, notes: v }))}
              leadingIcon="Notes"
              rows={2}
              error={errorOf('notes')}
              disabled={!enabled}
              labelBackground="var(--surface-container-low)"
            />
          </EditorSection>

          {isNew ? (
            <EditorSection title={t('subs_editor_section_rule')}>
              <SwitchRow icon="AutoFixHigh" title={t('subs_editor_create_rule')} checked={form.createRule} onChange={onCreateRuleChange} disabled={!enabled} />
              {form.createRule ? (
                <div className="stack gap-12">
                  <TextField
                    label={t('subs_editor_rule_text')}
                    value={form.ruleText}
                    onChange={(v) => update(['ruleText'], (f) => ({ ...f, ruleText: v, ruleTextEdited: true }))}
                    leadingIcon="Search"
                    error={errorOf('ruleText')}
                    supportingText={t('subs_editor_rule_text_hint')}
                    disabled={!enabled}
                    labelBackground="var(--surface-container-low)"
                  />
                  <RuleConditionsPreview form={form} currency={currency} />
                </div>
              ) : null}
              <div className="body-small on-surface-variant">{t('subs_editor_rule_footnote')}</div>
            </EditorSection>
          ) : null}

          {!isNew ? (
            <Button
              variant="outlined"
              icon="DeleteOutline"
              block
              busy={deleting}
              disabled={!enabled}
              onClick={() => setDeleteOpen(true)}
              style={{ color: 'var(--error)', borderColor: 'color-mix(in srgb, var(--error) 60%, transparent)', marginTop: 8, minHeight: 48 }}
            >
              {t('subs_editor_delete')}
            </Button>
          ) : null}
        </div>
      )}

      {discardOpen ? (
        <ConfirmDialog
          title={t('subs_editor_discard_title')}
          text={t('subs_editor_discard_text')}
          confirmLabel={t('subs_editor_discard_confirm')}
          dismissLabel={t('subs_editor_keep_editing')}
          destructive
          onConfirm={() => {
            setDiscardOpen(false);
            leave();
          }}
          onDismiss={() => setDiscardOpen(false)}
        />
      ) : null}
      {blocker.state === 'blocked' && !busy ? (
        <ConfirmDialog
          title={t('subs_editor_discard_title')}
          text={t('subs_editor_discard_text')}
          confirmLabel={t('subs_editor_discard_confirm')}
          dismissLabel={t('subs_editor_keep_editing')}
          destructive
          onConfirm={() => blocker.proceed()}
          onDismiss={() => blocker.reset()}
        />
      ) : null}
      {deleteOpen ? (
        <ConfirmDialog
          title={t('subs_editor_delete_title')}
          text={t('subs_editor_delete_text', (loaded?.form.name ?? '').trim())}
          confirmLabel={t('common_delete')}
          destructive
          icon="DeleteOutline"
          onConfirm={() => {
            setDeleteOpen(false);
            void remove();
          }}
          onDismiss={() => setDeleteOpen(false)}
        />
      ) : null}
      {ruleFailure ? (
        <Dialog
          title={t('subs_editor_rule_failed_title')}
          icon="AutoFixHigh"
          narrow
          blocking
          onDismiss={() => undefined}
          actions={
            <>
              <Button variant="text" onClick={skipRule} disabled={ruleFailure.retrying}>
                {t('subs_editor_rule_failed_skip')}
              </Button>
              <Button variant="text" onClick={() => void retryRule()} busy={ruleFailure.retrying}>
                {t('common_retry')}
              </Button>
            </>
          }
        >
          <div style={{ whiteSpace: 'pre-line' }}>{t('subs_editor_rule_failed_text', ruleFailure.subscriptionName, errorMessage(ruleFailure.error))}</div>
        </Dialog>
      ) : null}
    </Screen>
  );
}

// ---- Building blocks ----

function EditorSection({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="lp-card" style={{ background: 'var(--surface-container-low)', padding: 16 }}>
      <div className="stack gap-12">
        {title ? (
          <h2 className="title-small on-surface-variant" style={{ margin: 0, minHeight: 40, display: 'flex', alignItems: 'center' }}>
            {title}
          </h2>
        ) : null}
        {children}
      </div>
    </section>
  );
}

function ErrorLine({ text }: { text: string }) {
  return (
    <div className="body-small" role="alert" style={{ color: 'var(--error)', paddingLeft: 16 }}>
      {text}
    </div>
  );
}

function HintLine({ icon, text }: { icon: IconName; text: string }) {
  return (
    <div className="row align-start on-surface-variant" style={{ gap: 10 }}>
      <Icon icon={icon} size={18} style={{ marginTop: 1 }} />
      <span className="body-medium">{text}</span>
    </div>
  );
}

/** "Interval · Každé 2 měsíce" with − N + buttons (N = skip + 1). */
function IntervalStepper({ every, summary, onChange, enabled, error }: { every: number; summary: string; onChange: (every: number) => void; enabled: boolean; error: string | null }) {
  return (
    <div>
      <div className="row gap-8">
        <div className="grow stack">
          <span className="body-large">{t('subs_editor_interval')}</span>
          <span className="body-medium on-surface-variant">{summary}</span>
        </div>
        <IconButton icon="Remove" tone="filled-tonal" label={t('subs_editor_interval_less')} disabled={!enabled || every <= 1} onClick={() => onChange(every - 1)} />
        <span className="title-medium tnum" style={{ width: 40, textAlign: 'center' }} aria-label={summary}>
          {every}
        </span>
        <IconButton icon="Add" tone="filled-tonal" label={t('subs_editor_interval_more')} disabled={!enabled || every >= MAX_EVERY} onClick={() => onChange(every + 1)} />
      </div>
      {error ? <ErrorLine text={error} /> : null}
    </div>
  );
}

/** The next three expected payments computed from the form (same arithmetic as the list screen). */
function NextPaymentsPreview({ form, currency, today }: { form: SubscriptionForm; currency: Currency | null; today: LocalDate }) {
  const subscription = previewSubscription(form, currency ?? { id: '', code: '', symbol: '', decimals: 2, name: '' });
  if (!subscription) return null;
  const from = maxDate(today, form.date);
  const dates = occurrences(subscription, from, addYears(from, 6), 3);
  if (!dates) return null;
  const text = dates.length ? t('subs_editor_next_payments', dates.map((d) => formatDate(d)).join(' · ')) : t('subs_editor_next_none');
  return <HintLine icon="Event" text={text} />;
}

/** A date that can be empty: the date field, and a clear button that removes it (when allowed). */
function OptionalDateField({
  value,
  label,
  placeholder,
  icon,
  onChange,
  canClear,
  enabled,
  supportingText,
  error,
  defaultDate,
}: {
  value: LocalDate | null;
  label: string;
  placeholder: string;
  icon: IconName;
  onChange: (date: LocalDate | null) => void;
  canClear: boolean;
  enabled: boolean;
  supportingText: string | null;
  error: string | null;
  defaultDate: LocalDate;
}) {
  if (value === null) {
    // Empty: a button-like field that starts the date a year ahead, as the Android date picker does.
    return (
      <TextField
        label={label}
        value=""
        placeholder={placeholder}
        readOnly
        leadingIcon={icon}
        onChange={() => undefined}
        onClick={() => enabled && onChange(defaultDate)}
        onKeyDown={(e) => {
          if (enabled && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            onChange(defaultDate);
          }
        }}
        supportingText={supportingText ?? undefined}
        error={error}
        disabled={!enabled}
        labelBackground="var(--surface-container-low)"
        style={{ cursor: enabled ? 'pointer' : undefined }}
      />
    );
  }
  return (
    <TextField
      type="date"
      label={label}
      value={value}
      onChange={(v) => {
        if (v) onChange(v);
        else if (canClear) onChange(null);
      }}
      min={MIN_API_DATE}
      max={MAX_API_DATE}
      leadingIcon={icon}
      trailing={canClear ? <IconButton icon="Clear" label={t('subs_editor_clear_date', label)} disabled={!enabled} onClick={() => onChange(null)} /> : undefined}
      supportingText={supportingText ?? undefined}
      error={error}
      disabled={!enabled}
      labelBackground="var(--surface-container-low)"
    />
  );
}

/** What the rule will check and do, in plain words. */
function RuleConditionsPreview({ form, currency }: { form: SubscriptionForm; currency: Currency | null }) {
  const money = useMoneyString();
  const decimals = currency?.decimals ?? 2;
  const min = checkAmount(form.amountMin, decimals);
  const max = checkAmount(effectiveAmountMax(form), decimals);
  let amountText = t('subs_editor_rule_preview_amount_missing');
  if (min.kind === 'valid' && max.kind === 'valid' && currency && min.amount.lte(max.amount)) {
    const [lower, upper] = ruleAmountBounds(min.amount, max.amount);
    amountText = t('subs_editor_rule_preview_amount', money(lower, currency), money(upper, currency));
  }
  return (
    <div style={{ background: 'var(--surface-container)', borderRadius: 'var(--shape-md)', padding: '12px 14px' }} className="stack gap-8">
      <div className="label-large on-surface-variant">{t('subs_editor_rule_preview_title')}</div>
      <HintLine icon="Search" text={t('subs_editor_rule_preview_text', form.ruleText.trim() || '…')} />
      <HintLine icon="Payments" text={amountText} />
      <HintLine icon="Link" text={t('subs_editor_rule_preview_link', form.name.trim() || '…')} />
    </div>
  );
}
