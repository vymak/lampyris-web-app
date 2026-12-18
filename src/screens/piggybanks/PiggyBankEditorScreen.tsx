/*
 * Full-screen editor of a piggy bank (Android: ui/piggybanks/PiggyBankEditorScreen.kt + PiggyBankEditorViewModel.kt):
 * name, linked asset accounts (one currency), optional target amount and dates, notes and group. Money is added and
 * withdrawn on the list screen; here the saved amounts are only shown. Close (X) asks before discarding changes,
 * delete is confirmed, and unlinking money or lowering the target below the saved amount is confirmed first. On
 * desktop (web only) it opens in the pane beside the list; a save shows the piggy bank's detail there, a delete
 * clears the pane.
 */
import { useState, type ReactNode } from 'react';
import { useParams } from 'react-router';
import type { Currency } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { type Big, ZERO } from '@/lib/decimal';
import { today as todayDate } from '@/lib/dates';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { currencySymbol, formatAmountPlain } from '@/format/money';
import { t, tp } from '@/i18n/i18n';
import { Icon, type IconName } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { InfoBanner } from '@/ui/components/Cards';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { Chip, SwitchRow, TextArea, TextField } from '@/ui/components/Fields';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { usePaneExit } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { ErrorState, Skeleton } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { useEditorGuard } from '@/screens/accounts/editorNavigation';
import { ObjectGroupField } from '@/screens/groups/ObjectGroupField';
import {
  type PiggyAccountOption, type PiggyBankForm, type PiggyField, type PiggyFieldError, type SaveConfirmation, buildOptions, emptyForm,
  formFromDraft, isCompatible, mapServerErrors, monthlyToSave, newOptions, removedWithMoney, sameForm, saveConfirmation, selectedOptions,
  toDraft, validTarget, validatePiggyBank, visiblePiggyErrors,
} from './piggyBankEditor';
import { deletePiggyBankText } from './piggyBankTexts';

const MAX_AMOUNT_TEXT_LENGTH = 18;
const FIELD_BG = 'var(--surface-container-low)';

interface Loaded {
  options: PiggyAccountOption[];
  form: PiggyBankForm;
  storedCurrency: Currency | null;
  savedTotal: Big;
}

export default function PiggyBankEditorScreen() {
  const { piggyBankId } = useParams();
  // Another piggy bank (the next one picked beside the list) starts a new form.
  return <PiggyBankEditor key={piggyBankId ?? 'new'} piggyBankId={piggyBankId} />;
}

function PiggyBankEditor({ piggyBankId }: { piggyBankId: string | undefined }) {
  const exit = usePaneExit();
  const loaded = useLoad<Loaded>(
    async (s) => {
      const today = todayDate();
      if (!piggyBankId) {
        const options = newOptions(await s.firefly.accounts('asset'));
        // With a single account there is nothing to choose.
        const form = { ...emptyForm(today), accountIds: options.length === 1 ? [options[0].id] : [] };
        return { options, form, storedCurrency: null, savedTotal: ZERO };
      }
      const [assets, piggyBanks, draft] = await Promise.all([s.firefly.accounts('asset'), s.firefly.piggyBanks(), s.management.piggyBankDraft(piggyBankId)]);
      const piggy = piggyBanks.find((p) => p.id === piggyBankId);
      if (!piggy) throw FireflyError.notFound();
      const options = buildOptions(assets, draft, piggy);
      const form = formFromDraft(draft, piggy, options, today, (a) => formatAmountPlain(a, piggy.currency.decimals));
      return { options, form, storedCurrency: piggy.currency, savedTotal: piggy.currentAmount };
    },
    [piggyBankId],
  );
  const title = t(piggyBankId ? 'piggy_editor_title_edit' : 'piggy_editor_title_new');

  // The form starts from the first load; later silent reloads do not overwrite what the user typed.
  const [initial, setInitial] = useState<Loaded | null>(null);
  if (loaded.data && !initial) setInitial(loaded.data);

  if (initial) return <EditorForm key={piggyBankId ?? 'new'} piggyBankId={piggyBankId ?? null} title={title} loaded={initial} />;
  return (
    <Screen title={title} onClose={() => exit.close(paths.piggyBanks())}>
      {loaded.state.status === 'error' ? (
        <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />
      ) : (
        <div className="stack gap-16" aria-busy="true" aria-label={t('common_loading')} style={{ paddingTop: 8 }}>
          {[88, 150, 280, 180].map((h) => (
            <Skeleton key={h} height={h} radius={16} />
          ))}
        </div>
      )}
    </Screen>
  );
}

function fieldErrorText(error: PiggyFieldError | undefined): string | null {
  if (!error) return null;
  switch (error.kind) {
    case 'local':
      return t(error.key, ...(error.args ?? []));
    case 'plural':
      return tp(error.key, error.count);
    case 'server':
      return error.message;
  }
}

function EditorForm({ piggyBankId, title, loaded }: { piggyBankId: string | null; title: string; loaded: Loaded }) {
  const exit = usePaneExit();
  const source = useData();
  const snackbar = useSnackbar();
  const money = useMoneyString();
  const isNew = piggyBankId === null;
  const today = todayDate();
  const accounts = loaded.options;
  const initialForm = loaded.form;
  const storedCurrency = loaded.storedCurrency;
  const savedTotal = loaded.savedTotal;

  const [form, setForm] = useState<PiggyBankForm>(initialForm);
  const [serverErrors, setServerErrors] = useState<Partial<Record<PiggyField, PiggyFieldError>>>({});
  const [showAll, setShowAll] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<SaveConfirmation | null>(null);

  const busy = saving || deleting;
  const selected = selectedOptions(form, accounts);
  const currency = selected[0]?.currency ?? storedCurrency;
  const decimals = currency?.decimals ?? 2;
  const errors = visiblePiggyErrors(validatePiggyBank(form, accounts, decimals), serverErrors, showAll);
  const dirty = !sameForm(form, initialForm);
  // Another navigation (a card beside the pane, the side menu) asks before dropping changes too.
  const { blocker, allowLeave } = useEditorGuard(dirty, busy);
  const leave = () => {
    allowLeave();
    exit.close(paths.piggyBanks());
  };

  const update = (cleared: PiggyField[], transform: (f: PiggyBankForm) => PiggyBankForm) => {
    if (busy) return;
    if (cleared.length) {
      setServerErrors((e) => {
        const next = { ...e };
        for (const f of cleared) delete next[f];
        return next;
      });
    }
    setForm(transform);
  };

  const toggleAccount = (id: string) => {
    const option = accounts.find((o) => o.id === id);
    if (!option) return;
    const isSelected = form.accountIds.includes(id);
    // One currency per piggy bank: accounts in another currency cannot be added.
    if (!isSelected && !isCompatible(option, selected)) return;
    update(['accounts', 'targetAmount'], (f) => ({ ...f, accountIds: isSelected ? f.accountIds.filter((x) => x !== id) : [...f.accountIds, id] }));
  };

  const requestClose = () => {
    if (busy) return;
    if (dirty) setDiscardOpen(true);
    else leave();
  };

  const save = async () => {
    setConfirmation(null);
    const draft = toDraft(form, accounts, decimals, isNew ? null : initialForm, storedCurrency);
    setServerErrors({});
    setSaving(true);
    try {
      const stored = piggyBankId === null ? await source.management.createPiggyBank(draft) : await source.management.updatePiggyBank(piggyBankId, draft);
      // "saving" stays true: the screen closes and must not accept a second click meanwhile. The detail is web only
      // (Android has none): beside the list, or when the editor came from it, the saved piggy bank's detail follows;
      // narrower the editor simply goes back to the list.
      allowLeave();
      exit.saved(exit.split || exit.fromDetail ? paths.piggyBank(stored.id) : null, paths.piggyBanks());
    } catch (e) {
      setSaving(false);
      if (e instanceof FireflyError && e.kind === 'validation') {
        const { mapped, unmapped } = mapServerErrors(e.fieldErrors);
        setServerErrors(mapped);
        setShowAll(true);
        if (Object.keys(unmapped).length) snackbar.show(errorMessage(FireflyError.validation(e.message, unmapped)));
        else if (Object.keys(mapped).length) snackbar.show(t('piggy_editor_fix_errors'));
        else snackbar.show(errorMessage(e));
      } else {
        snackbar.show(errorMessage(e));
      }
    }
  };

  const onSave = () => {
    if (busy || confirmation) return;
    if (validatePiggyBank(form, accounts, decimals).size > 0) {
      setShowAll(true);
      snackbar.show(t('piggy_editor_fix_errors'));
      return;
    }
    const pending = saveConfirmation({ isNew, accounts, initial: initialForm, form, savedTotal, decimals, currency });
    if (pending) setConfirmation(pending);
    else void save();
  };

  const remove = async () => {
    setDeleteOpen(false);
    if (piggyBankId === null || busy) return;
    setDeleting(true);
    try {
      await source.management.deletePiggyBank(piggyBankId);
      allowLeave();
      exit.deleted(paths.piggyBanks());
    } catch (e) {
      setDeleting(false);
      snackbar.show(errorMessage(e));
    }
  };

  const mixedCurrencies = new Set(accounts.map((a) => a.currency.code)).size > 1;
  const removed = removedWithMoney(accounts, initialForm, form);
  const target = validTarget(form, decimals);
  const saved = isNew ? ZERO : savedTotal;
  const monthly = currency ? monthlyToSave(target, saved, form.startDate, form.targetDate, today, decimals) : null;
  const excessRaw = target ? saved.minus(target) : null;
  const excess = excessRaw && excessRaw.gt(0) ? excessRaw : null;
  const linked = accounts.filter((o) => o.saved !== null && initialForm.accountIds.includes(o.id));

  const deleteText = () => deletePiggyBankText(initialForm.name, savedTotal, storedCurrency, money);

  const confirmationText = (c: SaveConfirmation) => {
    const parts: string[] = [];
    if (c.removedAccounts.length && c.removedAmount) parts.push(t('piggy_editor_confirm_removed', c.removedAccounts.join(', '), money(c.removedAmount, c.currency)));
    if (c.excessOverTarget) parts.push(t('piggy_editor_confirm_excess', money(c.excessOverTarget, c.currency)));
    parts.push(t('piggy_editor_confirm_money_stays'));
    return parts.join('\n\n');
  };

  return (
    <Screen
      title={title}
      onClose={requestClose}
      // Ctrl+Enter saves (web only, the same as the Save button).
      onSaveShortcut={!busy ? onSave : undefined}
      actions={
        <Button variant="tonal" onClick={onSave} busy={saving} disabled={deleting} style={{ marginRight: 8 }}>
          {t('common_save')}
        </Button>
      }
    >
      <form
        className="stack gap-16"
        style={{ paddingTop: 8, paddingBottom: 32 }}
        onSubmit={(e) => {
          e.preventDefault();
          onSave();
        }}
      >
        <Section>
          <TextField
            label={t('common_name')}
            placeholder={t('piggy_editor_name_placeholder')}
            leadingIcon="Savings"
            value={form.name}
            disabled={busy}
            error={fieldErrorText(errors.name)}
            labelBackground={FIELD_BG}
            onChange={(v) => update(['name'], (f) => ({ ...f, name: v }))}
          />
        </Section>

        <Section title={t('common_accounts')}>
          <p className="body-medium on-surface-variant" style={{ margin: 0 }}>{t('piggy_editor_accounts_hint')}</p>
          {accounts.length === 0 ? (
            <InfoBanner tone="warning" text={t('piggy_editor_no_accounts')} />
          ) : (
            <div className="lp-chips">
              {accounts.map((option) => {
                const isSelected = form.accountIds.includes(option.id);
                const compatible = isSelected || isCompatible(option, selected);
                const label = mixedCurrencies ? `${option.name} · ${option.currency.code}` : option.name;
                return (
                  <Chip
                    key={option.id}
                    selected={isSelected}
                    icon="AccountBalance"
                    disabled={busy || !compatible}
                    label={option.active ? label : `${label} (${t('common_inactive')})`}
                    onClick={() => toggleAccount(option.id)}
                  />
                );
              })}
            </div>
          )}
          {errors.accounts ? <ErrorLine text={fieldErrorText(errors.accounts)!} /> : null}
          {selected[0] && mixedCurrencies ? <HintLine icon="Info" text={t('piggy_editor_accounts_currency', selected[0].currency.code)} /> : null}
          {removed.length && storedCurrency ? (
            <InfoBanner
              tone="warning"
              text={t(
                'piggy_editor_accounts_removed_warning',
                removed.map((o) => o.name).join(', '),
                money(removed.reduce((acc, o) => acc.plus(o.saved ?? ZERO), ZERO), storedCurrency),
              )}
            />
          ) : null}
        </Section>

        <Section title={t('piggy_editor_section_goal')}>
          <div style={{ margin: '0 -16px' }}>
            <SwitchRow
              title={t('piggy_editor_has_target')}
              supporting={t(form.hasTarget ? 'piggy_editor_has_target_on' : 'piggy_editor_has_target_off')}
              checked={form.hasTarget}
              disabled={busy}
              onChange={(v) => update(['targetAmount'], (f) => ({ ...f, hasTarget: v }))}
            />
          </div>
          {form.hasTarget ? (
            <TextField
              label={t('piggy_editor_target_amount')}
              placeholder="0"
              leadingIcon="Flag"
              inputMode="decimal"
              autoComplete="off"
              value={form.targetAmount}
              suffix={currency ? currencySymbol(currency) : undefined}
              disabled={busy}
              error={fieldErrorText(errors.targetAmount)}
              labelBackground={FIELD_BG}
              onChange={(v) => {
                if (v.length <= MAX_AMOUNT_TEXT_LENGTH) update(['targetAmount'], (f) => ({ ...f, targetAmount: v }));
              }}
            />
          ) : null}
          <TextField
            type="date"
            label={t('piggy_editor_start_date')}
            leadingIcon="CalendarMonth"
            value={form.startDate}
            disabled={busy}
            error={fieldErrorText(errors.startDate)}
            labelBackground={FIELD_BG}
            onChange={(v) => update(['startDate', 'targetDate'], (f) => ({ ...f, startDate: v }))}
          />
          <TextField
            type="date"
            label={t('piggy_editor_target_date')}
            leadingIcon="Flag"
            value={form.targetDate ?? ''}
            min={form.startDate || undefined}
            disabled={busy}
            error={fieldErrorText(errors.targetDate)}
            supportingText={form.targetDate ? undefined : t('piggy_editor_target_date_none')}
            labelBackground={FIELD_BG}
            onChange={(v) => update(['targetDate'], (f) => ({ ...f, targetDate: v || null }))}
            trailing={
              form.targetDate ? (
                <IconButton icon="Clear" label={t('piggy_editor_clear_date', t('piggy_editor_target_date'))} disabled={busy} onClick={() => update(['targetDate'], (f) => ({ ...f, targetDate: null }))} />
              ) : undefined
            }
          />
          {monthly && currency ? <HintLine icon="TrendingUp" text={t('piggy_save_monthly', money(monthly, currency))} /> : null}
          {excess && storedCurrency ? <InfoBanner tone="warning" text={t('piggy_editor_target_below_saved', money(saved, storedCurrency), money(excess, storedCurrency))} /> : null}
        </Section>

        {!isNew && storedCurrency ? (
          <Section title={t('piggy_editor_section_saved')}>
            {linked.map((option) => {
              const gone = !form.accountIds.includes(option.id);
              return (
                <div key={option.id} className="row gap-12" style={{ minHeight: 40 }}>
                  <Icon icon="AccountBalance" size={20} style={{ color: 'var(--on-surface-variant)' }} />
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="body-large ellipsis">{option.name}</div>
                    {gone ? <div className="body-small" style={{ color: 'var(--warning)' }}>{t('piggy_editor_saved_removed')}</div> : null}
                  </div>
                  <MoneyText amount={option.saved ?? ZERO} currency={storedCurrency} className="amount-small" color={gone ? 'var(--on-surface-variant)' : undefined} />
                </div>
              );
            })}
            {linked.length > 1 ? <hr className="lp-divider" style={{ margin: 0 }} /> : null}
            <div className="row">
              <span className="title-small grow">{t('common_total')}</span>
              <MoneyText amount={savedTotal} currency={storedCurrency} className="amount-list" />
            </div>
            <p className="body-small on-surface-variant" style={{ margin: 0 }}>{t('piggy_editor_saved_hint')}</p>
          </Section>
        ) : null}

        <Section title={t('piggy_editor_section_other')}>
          <ObjectGroupField value={form.group} disabled={busy} labelBackground={FIELD_BG} onChange={(v) => update(['group'], (f) => ({ ...f, group: v }))} />
          {errors.group ? <ErrorLine text={fieldErrorText(errors.group)!} /> : null}
          <TextArea
            label={t('common_notes')}
            leadingIcon="Notes"
            rows={2}
            value={form.notes}
            disabled={busy}
            error={fieldErrorText(errors.notes)}
            labelBackground={FIELD_BG}
            onChange={(v) => update(['notes'], (f) => ({ ...f, notes: v }))}
          />
        </Section>

        {!isNew ? (
          <Button variant="danger-text" icon="DeleteOutline" block busy={deleting} disabled={saving} onClick={() => setDeleteOpen(true)} style={{ border: '1px solid color-mix(in srgb, var(--error) 60%, transparent)', marginTop: 8 }}>
            {t('piggy_editor_delete')}
          </Button>
        ) : null}
      </form>

      {discardOpen ? (
        <ConfirmDialog
          title={t('piggy_editor_discard_title')}
          text={t('piggy_editor_discard_text')}
          confirmLabel={t('piggy_editor_discard_confirm')}
          dismissLabel={t('piggy_editor_keep_editing')}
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
          title={t('piggy_editor_discard_title')}
          text={t('piggy_editor_discard_text')}
          confirmLabel={t('piggy_editor_discard_confirm')}
          dismissLabel={t('piggy_editor_keep_editing')}
          destructive
          onConfirm={() => blocker.proceed()}
          onDismiss={() => blocker.reset()}
        />
      ) : null}
      {deleteOpen ? (
        <ConfirmDialog
          title={t('piggy_editor_delete_title')}
          text={deleteText()}
          confirmLabel={t('common_delete')}
          destructive
          icon="DeleteOutline"
          onConfirm={() => void remove()}
          onDismiss={() => setDeleteOpen(false)}
        />
      ) : null}
      {confirmation ? (
        <ConfirmDialog
          title={t('piggy_editor_confirm_title')}
          text={confirmationText(confirmation)}
          confirmLabel={t('common_save')}
          destructive
          icon="Warning"
          onConfirm={() => void save()}
          onDismiss={() => setConfirmation(null)}
        />
      ) : null}
    </Screen>
  );
}

function Section({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="stack gap-12" style={{ background: FIELD_BG, borderRadius: 'var(--shape-lg)', padding: 16, border: '1px solid var(--card-border)' }}>
      {title ? (
        <h2 className="title-small on-surface-variant" style={{ margin: 0, minHeight: 24, display: 'flex', alignItems: 'center' }}>
          {title}
        </h2>
      ) : null}
      {children}
    </section>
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

function ErrorLine({ text }: { text: string }) {
  return (
    <div className="body-small" role="alert" style={{ color: 'var(--error)', paddingLeft: 16 }}>
      {text}
    </div>
  );
}
