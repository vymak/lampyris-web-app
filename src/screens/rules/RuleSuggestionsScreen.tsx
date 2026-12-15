/*
 * "Návrhy pravidel" (Android: ui/rules/RuleSuggestionsScreen.kt): Gemini proposes Firefly III rules for the
 * uncategorised withdrawals and deposits of the last 30 / 90 / 180 days. Step 1 explains what is sent and asks for
 * consent, step 2 loads the transactions and asks the AI, step 3 lists the proposals (editable condition and action,
 * confidence, matching transactions). The selected ones are created in the chosen rule group; afterwards they can be
 * applied to the period (dry run + confirmation). State lives in RuleSuggestionsController, which survives a visit
 * to a matched transaction or a created rule (the browser's back returns to the same proposals).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useBlocker, useLocation, useNavigate } from 'react-router';
import { useAi, useAiReady } from '@/app/ai';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import { aiErrorMessage } from '@/data/ai';
import { getSettings } from '@/data/settings';
import { AiError } from '@/domain/ai';
import type { DataSource } from '@/domain/repository';
import { periodLabel } from '@/domain/period';
import { formatPeriod } from '@/format/date';
import { formatPercent } from '@/format/money';
import { t, tp } from '@/i18n/i18n';
import { today } from '@/lib/dates';
import { Icon } from '@/ui/Icon';
import { Button } from '@/ui/components/Buttons';
import { Card, CircleIcon, InfoBanner } from '@/ui/components/Cards';
import { ConfirmDialog, Dialog } from '@/ui/components/Dialogs';
import { SegmentedButtons, SelectField, TextField } from '@/ui/components/Fields';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState } from '@/ui/components/States';
import { TransactionListItem } from '@/ui/components/TransactionList';
import { errorMessage } from '@/ui/components/errors';
import { ProgressDialog, goBack } from './RuleApply';
import { actionLabel, triggerLabel, triggerSpec } from './ruleCatalog';
import {
  RuleSuggestionsController, canCreateNewGroup, candidateCount, createdItems, failedCount, isBusy, needsDiscardConfirm, pendingCount,
  type RuleSuggestionsState, type SuggestApply, type SuggestEvent,
} from './ruleSuggestionsController';
import {
  PRESELECT_CONFIDENCE, SET_BUDGET, SET_CATEGORY, SET_DESCRIPTION, SUGGESTION_PERIODS, applyConfirmText, needsWithdrawalQualifier, previewRule,
  suggestionPeriodOf, suggestionTitle, type SuggestionItem, type SuggestionPeriod,
} from './ruleSuggestionsLogic';
import { buildRuleSummary, transactionTypeValueLabel } from './ruleValues';
import './rules.css';

/** Matches shown per suggestion; the rest is summarised as "Dalších: n". */
const MAX_SHOWN_MATCHES = 20;

/** The controller of the last visit: the browser's back to the same history entry picks it up again. */
let lastController: { controller: RuleSuggestionsController; locationKey: string } | null = null;

function useController(source: DataSource, locationKey: string): RuleSuggestionsController {
  const ai = useAi();
  const [controller] = useState(() => {
    if (lastController && lastController.locationKey === locationKey && lastController.controller.source === source) return lastController.controller;
    lastController?.controller.dispose();
    const created = new RuleSuggestionsController({
      source,
      ai,
      newGroupTitle: t('rules_ai_group_title'),
      // The demo data has no has_no_category search operator; its list is filtered here instead.
      serverSearch: () => getSettings().connectionMode === 'server',
      today,
    });
    lastController = { controller: created, locationKey };
    return created;
  });
  return controller;
}

function eventText(event: SuggestEvent): string {
  switch (event.kind) {
    case 'message':
      return event.arg !== undefined ? t(event.key, event.arg) : t(event.key);
    case 'failure':
      return errorMessage(event.error);
    case 'created': {
      const created = tp('rules_ai_created_title', event.created, event.created);
      const failed = tp('rules_ai_failed_count', event.failed, event.failed);
      if (event.failed === 0) return created;
      if (event.created === 0) return failed;
      return t('rules_ai_created_and_failed', created, failed);
    }
  }
}

export default function RuleSuggestionsScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const source = useData();
  const snackbar = useSnackbar();
  const aiReady = useAiReady();
  const controller = useController(source, location.key);
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const leaving = useRef(false);

  useEffect(() => {
    controller.setEventListener((event) => {
      const long = event.kind === 'failure' || (event.kind === 'created' && event.failed > 0);
      snackbar.show(eventText(event), { durationMs: long ? 8000 : 4000 });
    });
    return () => controller.setEventListener(null);
  }, [controller, snackbar]);

  // Groups, rules and names are refreshed silently after writes here or elsewhere; the proposals stay.
  useEffect(() => source.changes.subscribe(() => controller.refreshReference()), [controller, source]);

  // Writes on their way are never abandoned; untouched proposals are not dropped by the browser's back without asking.
  // Opening a matched transaction or a created rule keeps them (the controller survives).
  const blocker = useBlocker(
    ({ historyAction }) => !leaving.current && (isBusy(stateRef.current) || (needsDiscardConfirm(stateRef.current) && historyAction === 'POP')),
  );
  useEffect(() => {
    if (blocker.state === 'blocked' && isBusy(stateRef.current)) blocker.reset();
  }, [blocker]);

  const leave = () => {
    leaving.current = true;
    goBack(navigate, paths.rules());
  };
  const onBack = () => {
    const s = stateRef.current;
    if (isBusy(s)) return;
    if (needsDiscardConfirm(s)) setConfirmDiscard(true);
    else leave();
  };

  const showBottomBar = state.stage === 'REVIEW' && (state.creating !== null || state.items.some((x) => x.status.kind !== 'created'));
  const periodText = state.period ? periodLabel(state.period) : '';

  let content;
  switch (state.stage) {
    case 'INTRO':
      content = <Intro state={state} aiReady={aiReady} controller={controller} />;
      break;
    case 'LOADING_TRANSACTIONS':
    case 'ASKING_AI':
      content = <Loading state={state} onCancel={() => controller.backToIntro()} />;
      break;
    case 'FAILED':
      content =
        state.error instanceof AiError ? (
          <EmptyState
            icon="ErrorOutline"
            title={t('rules_ai_error_title')}
            message={aiErrorMessage(state.error)}
            action={
              <div className="row gap-8" style={{ flexWrap: 'wrap', justifyContent: 'center' }}>
                <Button variant="tonal" onClick={() => controller.retry()}>
                  {t('common_retry')}
                </Button>
                <OtherPeriodButton controller={controller} />
              </div>
            }
          />
        ) : (
          <ErrorState error={state.error} onRetry={() => controller.retry()} />
        );
      break;
    case 'NOTHING_UNCATEGORISED':
      content = (
        <EmptyState icon="TaskAlt" title={t('rules_ai_nothing_title')} message={t('rules_ai_nothing_text', periodText)} action={<OtherPeriodButton controller={controller} />} />
      );
      break;
    case 'NO_SUGGESTIONS':
      content = (
        <EmptyState
          icon="SearchOff"
          title={t('rules_ai_none_title')}
          message={tp('rules_ai_none_text', candidateCount(state), candidateCount(state))}
          action={<OtherPeriodButton controller={controller} />}
        />
      );
      break;
    case 'REVIEW':
      content = (
        <Review
          state={state}
          controller={controller}
          periodText={periodText}
          onOpenRule={(id) => navigate(paths.editRule(id))}
          onOpenTransaction={(id) => navigate(paths.transaction(id))}
        />
      );
      break;
  }

  return (
    <Screen title={t('rules_ai_title')} onBack={onBack}>
      {content}
      {showBottomBar ? <ReviewBottomBar state={state} controller={controller} /> : null}

      {state.showConsent ? (
        // Asked once per screen: the rules counterpart of the receipt consent, naming what this feature sends.
        <Dialog
          icon="CloudUpload"
          title={t('rules_ai_consent_title')}
          onDismiss={() => controller.onConsentDismissed()}
          narrow
          actions={
            <>
              <Button variant="text" onClick={() => controller.onConsentDismissed()} data-skip-focus>
                {t('common_cancel')}
              </Button>
              <Button variant="text" onClick={() => controller.onConsentAgreed()}>
                {t('rules_ai_consent_agree')}
              </Button>
            </>
          }
        >
          <div className="rs-scroll-text">{t('rules_ai_consent_text')}</div>
        </Dialog>
      ) : null}

      {confirmDiscard || (blocker.state === 'blocked' && !isBusy(state)) ? (
        <ConfirmDialog
          title={t('rules_ai_discard_title')}
          text={t('rules_ai_discard_text')}
          confirmLabel={t('rules_ai_discard_confirm')}
          destructive
          onConfirm={() => {
            setConfirmDiscard(false);
            if (blocker.state === 'blocked') {
              leaving.current = true;
              blocker.proceed();
            } else {
              leave();
            }
          }}
          onDismiss={() => {
            setConfirmDiscard(false);
            if (blocker.state === 'blocked') blocker.reset();
          }}
        />
      ) : null}

      <ApplyDialogs apply={state.apply} periodText={periodText} controller={controller} />
    </Screen>
  );
}

function OtherPeriodButton({ controller }: { controller: RuleSuggestionsController }) {
  return (
    <Button variant="outlined" onClick={() => controller.backToIntro()}>
      {t('rules_ai_other_period')}
    </Button>
  );
}

// ---- Step 1: intro ----

const PERIOD_LABELS: Record<SuggestionPeriod, string> = { 30: 'rules_ai_period_30', 90: 'rules_ai_period_90', 180: 'rules_ai_period_180' };

function Intro({ state, aiReady, controller }: { state: RuleSuggestionsState; aiReady: boolean; controller: RuleSuggestionsController }) {
  const p = suggestionPeriodOf(state.periodChoice, today());
  return (
    <div className="stack gap-16 rs-column">
      <Card padding="large" xl>
        <div className="stack gap-12">
          <CircleIcon icon="AutoAwesome" size={48} background="var(--primary-container)" color="var(--on-primary-container)" />
          <h2 className="title-large" style={{ margin: 0 }}>
            {t('rules_ai_intro_title')}
          </h2>
          <p className="body-medium on-surface-variant" style={{ margin: 0 }}>
            {t('rules_ai_intro_text')}
          </p>
        </div>
      </Card>
      <div className="stack gap-8">
        <h2 className="title-small" style={{ margin: 0, padding: '0 4px' }}>
          {t('rules_ai_period_title')}
        </h2>
        <SegmentedButtons<string>
          value={String(state.periodChoice)}
          onChange={(v) => controller.setPeriod(Number(v) as SuggestionPeriod)}
          segments={SUGGESTION_PERIODS.map((days) => ({ value: String(days), label: t(PERIOD_LABELS[days]) }))}
          ariaLabel={t('rules_ai_period_title')}
        />
        <span className="body-small on-surface-variant" style={{ padding: '0 4px' }}>
          {formatPeriod(p.start, p.end)}
        </span>
      </div>
      <InfoBanner title={t('rules_ai_sent_title')} text={t('rules_ai_sent_text')} icon="PrivacyTip" />
      {!aiReady ? <InfoBanner text={t('rules_ai_not_ready')} icon="Key" tone="warning" /> : null}
      <Button icon="AutoAwesome" block large onClick={() => controller.start(aiReady)} disabled={!aiReady}>
        {t('rules_ai_start')}
      </Button>
    </div>
  );
}

// ---- Step 2: loading ----

function Loading({ state, onCancel }: { state: RuleSuggestionsState; onCancel: () => void }) {
  const asking = state.stage === 'ASKING_AI';
  const count = candidateCount(state);
  return (
    <div className="rs-loading" role="status" aria-live="polite">
      <span className="lp-spinner" aria-hidden />
      <span className="title-medium">{asking ? tp('rules_ai_analyzing', count, count) : t('rules_ai_loading_transactions')}</span>
      {asking ? <span className="body-medium on-surface-variant">{t('rules_ai_loading_hint')}</span> : null}
      <Button variant="text" onClick={onCancel}>
        {t('common_cancel')}
      </Button>
    </div>
  );
}

// ---- Step 3: review ----

function Review({
  state,
  controller,
  periodText,
  onOpenRule,
  onOpenTransaction,
}: {
  state: RuleSuggestionsState;
  controller: RuleSuggestionsController;
  periodText: string;
  onOpenRule: (ruleId: string) => void;
  onOpenTransaction: (groupId: string) => void;
}) {
  const enabled = !isBusy(state);
  return (
    <div className="stack gap-12 rs-column">
      <Card padding="large" xl>
        <div className="stack gap-12">
          <h2 className="title-large" style={{ margin: 0 }}>
            {tp('rules_ai_suggested_count', state.items.length, state.items.length)}
          </h2>
          <span className="body-medium c-primary">{t('rules_ai_source_summary', candidateCount(state), periodText)}</span>
          <span className="body-medium on-surface-variant">{t('rules_ai_review_hint')}</span>
        </div>
      </Card>
      {createdItems(state).length > 0 ? <CreatedCard state={state} controller={controller} periodText={periodText} onOpenRule={onOpenRule} /> : null}
      {state.items.map((item) => (
        <SuggestionCard
          key={item.key}
          item={item}
          state={state}
          enabled={enabled && item.status.kind !== 'created'}
          controller={controller}
          onOpenRule={onOpenRule}
          onOpenTransaction={onOpenTransaction}
        />
      ))}
    </div>
  );
}

/** What was created, links to the new rules and "Použít na existující transakce v období". */
function CreatedCard({ state, controller, periodText, onOpenRule }: { state: RuleSuggestionsState; controller: RuleSuggestionsController; periodText: string; onOpenRule: (id: string) => void }) {
  const created = createdItems(state);
  const failed = failedCount(state);
  return (
    <Card padding="none" xl>
      <div className="stack gap-8" style={{ padding: '20px 20px 4px' }}>
        <div className="row gap-12">
          <Icon icon="CheckCircle" style={{ color: 'var(--income)' }} />
          <h2 className="title-medium" style={{ margin: 0 }}>
            {tp('rules_ai_created_title', created.length, created.length)}
          </h2>
        </div>
        {failed > 0 ? <span className="body-medium c-error">{tp('rules_ai_failed_count', failed, failed)}</span> : null}
      </div>
      <div className="stack">
        {created.map((item) => {
          const status = item.status;
          if (status.kind !== 'created') return null;
          return (
            <button key={item.key} type="button" className="rs-created-row" onClick={() => onOpenRule(status.ruleId)} aria-label={`${status.title}, ${t('rules_ai_open_rule')}`}>
              <span className="grow body-large clamp-2">{status.title}</span>
              <Icon icon="KeyboardArrowRight" />
            </button>
          );
        })}
      </div>
      <div className="stack gap-12" style={{ padding: '8px 20px 16px' }}>
        {state.applied ? (
          <InfoBanner text={t('rules_ai_applied', periodText)} tone="success" />
        ) : (
          <>
            <span className="body-medium on-surface-variant">{t('rules_ai_created_hint', periodText)}</span>
            <Button icon="AutoFixHigh" block className="rs-apply-button" onClick={() => controller.startApply()} disabled={isBusy(state) || state.apply !== null}>
              {t('rules_ai_apply')}
            </Button>
          </>
        )}
      </div>
    </Card>
  );
}

function ConfidenceChip({ confidence }: { confidence: number }) {
  const percent = formatPercent(confidence * 100);
  const tone = confidence >= 0.8 ? 'high' : confidence >= PRESELECT_CONFIDENCE ? 'medium' : 'low';
  return (
    <span className={`rs-chip ${tone}`} role="img" aria-label={t('rules_ai_confidence_description', percent)}>
      {t('rules_ai_confidence', percent)}
    </span>
  );
}

function SuggestionCard({
  item,
  state,
  enabled,
  controller,
  onOpenRule,
  onOpenTransaction,
}: {
  item: SuggestionItem;
  state: RuleSuggestionsState;
  enabled: boolean;
  controller: RuleSuggestionsController;
  onOpenRule: (ruleId: string) => void;
  onOpenTransaction: (groupId: string) => void;
}) {
  const title = suggestionTitle(item);
  const status = item.status;
  return (
    <Card padding="none" xl>
      <div className="rs-card-head">
        {status.kind === 'created' ? (
          <span className="rs-check" aria-label={t('rules_ai_status_created')} role="img">
            <Icon icon="CheckCircle" style={{ color: 'var(--income)' }} />
          </span>
        ) : (
          <span className="rs-check">
            <input
              type="checkbox"
              className="lp-checkbox"
              checked={item.selected}
              disabled={!enabled}
              aria-label={t('rules_ai_select', title)}
              onChange={(e) => controller.setSelected(item.key, e.target.checked)}
            />
          </span>
        )}
        <div className="grow stack gap-4" style={{ minWidth: 0, paddingTop: 10 }}>
          <span className="title-medium clamp-2">{title}</span>
          <span className="body-medium on-surface-variant">{buildRuleSummary(previewRule(item))}</span>
          <div className="row gap-8" style={{ flexWrap: 'wrap', paddingTop: 4 }}>
            <ConfidenceChip confidence={item.confidence} />
            {status.kind === 'created' ? <span className="rs-chip status">{t('rules_ai_status_created')}</span> : null}
            {status.kind === 'creating' ? <span className="rs-chip status">{t('rules_ai_status_creating')}</span> : null}
          </div>
        </div>
      </div>

      {status.kind === 'created' ? (
        <div style={{ paddingLeft: 48 }}>
          <Button variant="text" onClick={() => onOpenRule(status.ruleId)}>
            {t('rules_ai_open_rule')}
          </Button>
        </div>
      ) : (
        <div className="stack gap-8" style={{ padding: '8px 16px 0' }}>
          <TriggerValueField item={item} enabled={enabled} onChange={(v) => controller.setTriggerValue(item.key, v)} />
          <ActionValueField item={item} state={state} enabled={enabled} onChange={(v) => controller.setActionValue(item.key, v)} />
          {needsWithdrawalQualifier(item) ? (
            <span className="body-small on-surface-variant" style={{ padding: '0 4px' }}>
              {t('rules_ai_withdrawals_only')}
            </span>
          ) : null}
          <SuggestionWarnings item={item} />
        </div>
      )}

      <MatchesSection item={item} state={state} onToggle={() => controller.toggleExpanded(item.key)} onOpenTransaction={onOpenTransaction} />
    </Card>
  );
}

function SuggestionWarnings({ item }: { item: SuggestionItem }) {
  return (
    <>
      {item.status.kind === 'failed' ? <InfoBanner text={errorMessage(item.status.error)} tone="error" /> : null}
      {item.duplicateOf !== null ? <InfoBanner text={t('rules_ai_duplicate', item.duplicateOf)} tone="warning" /> : null}
      {item.conflict ? <InfoBanner text={t('rules_ai_conflict')} tone="warning" /> : null}
      {item.actionType === SET_DESCRIPTION ? <InfoBanner text={t('rules_ai_set_description_warning')} tone="warning" /> : null}
      {item.confidence < PRESELECT_CONFIDENCE ? <InfoBanner text={t('rules_ai_low_confidence')} icon="Info" /> : null}
    </>
  );
}

const TRANSACTION_TYPE_OPTIONS = ['withdrawal', 'deposit', 'transfer'];

function TriggerValueField({ item, enabled, onChange }: { item: SuggestionItem; enabled: boolean; onChange: (value: string) => void }) {
  const kind = triggerSpec(item.triggerType)?.kind;
  const label = triggerLabel(item.triggerType);
  const error = item.triggerError ? t(item.triggerError) : null;
  if (kind === 'TRANSACTION_TYPE') {
    const options = TRANSACTION_TYPE_OPTIONS.includes(item.triggerValue) ? TRANSACTION_TYPE_OPTIONS : [item.triggerValue, ...TRANSACTION_TYPE_OPTIONS];
    return (
      <SelectField
        label={label}
        value={item.triggerValue}
        onChange={onChange}
        options={options.map((o) => ({ value: o, label: transactionTypeValueLabel(o), disabled: !TRANSACTION_TYPE_OPTIONS.includes(o) }))}
        error={error}
        disabled={!enabled}
        labelBackground="var(--surface-container)"
      />
    );
  }
  return (
    <TextField
      label={label}
      value={item.triggerValue}
      onChange={onChange}
      error={error}
      disabled={!enabled}
      inputMode={kind === 'AMOUNT' ? 'decimal' : undefined}
      labelBackground="var(--surface-container)"
    />
  );
}

function ActionValueField({ item, state, enabled, onChange }: { item: SuggestionItem; state: RuleSuggestionsState; enabled: boolean; onChange: (value: string) => void }) {
  const label = actionLabel(item.actionType);
  const error = item.actionError ? t(item.actionError) : null;
  const names = item.actionType === SET_CATEGORY ? state.reference.categories : item.actionType === SET_BUDGET ? state.reference.budgets : null;
  if (names === null) {
    return <TextField label={label} value={item.actionValue} onChange={onChange} error={error} disabled={!enabled} labelBackground="var(--surface-container)" />;
  }
  // A name that is not (or no longer) one of the user's stays visible with its error until another one is picked.
  const options = names.includes(item.actionValue) ? names : [item.actionValue, ...names];
  return (
    <SelectField
      label={label}
      value={item.actionValue}
      onChange={onChange}
      options={options.map((name) => ({ value: name, label: name || '–', disabled: !names.includes(name) }))}
      error={error}
      disabled={!enabled}
      labelBackground="var(--surface-container)"
    />
  );
}

/** "Sedí na N načtených transakcí" with the list of them (click opens the transaction). */
function MatchesSection({ item, state, onToggle, onOpenTransaction }: { item: SuggestionItem; state: RuleSuggestionsState; onToggle: () => void; onOpenTransaction: (id: string) => void }) {
  const count = item.matchGroupIds.length;
  if (count === 0) {
    return (
      <div className="row gap-8 rs-matches-none">
        <Icon icon="Warning" size={18} style={{ color: 'var(--warning)' }} />
        <span className="body-medium on-surface-variant">{t('rules_ai_matches_none')}</span>
      </div>
    );
  }
  return (
    <div style={{ paddingBottom: 8 }}>
      <button
        type="button"
        className="rs-matches-toggle"
        onClick={onToggle}
        aria-expanded={item.expanded}
        title={t(item.expanded ? 'rules_ai_hide_matches' : 'rules_ai_show_matches')}
      >
        <span className="grow label-large">{tp('rules_ai_matches', count, count)}</span>
        <Icon icon={item.expanded ? 'ExpandLess' : 'ExpandMore'} />
      </button>
      {item.expanded ? (
        <div className="rs-matches">
          {item.matchGroupIds.slice(0, MAX_SHOWN_MATCHES).map((id) => {
            const group = state.groupsById.get(id);
            return group ? <TransactionListItem key={id} group={group} onClick={() => onOpenTransaction(id)} showDate /> : null;
          })}
          {count > MAX_SHOWN_MATCHES ? (
            <span className="body-small on-surface-variant" style={{ padding: '8px 20px' }}>
              {t('rules_ai_matches_more', count - MAX_SHOWN_MATCHES)}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const NEW_GROUP = '__new__';

/** Group picker and "Vytvořit vybraná pravidla", or the progress while creating. */
function ReviewBottomBar({ state, controller }: { state: RuleSuggestionsState; controller: RuleSuggestionsController }) {
  const creating = state.creating;
  const selected = state.ruleGroups.find((g) => g.id === state.targetGroupId) ?? null;
  const groupText = (title: string, active: boolean) => (active ? title : t('rules_group_title_inactive', title));
  const options = state.ruleGroups.map((g) => ({ value: g.id, label: groupText(g.title, g.active) }));
  if (canCreateNewGroup(state) || state.targetGroupId === null) options.push({ value: NEW_GROUP, label: t('rules_ai_group_new', state.newGroupTitle) });
  const supporting = selected === null ? t('rules_ai_group_new_hint') : !selected.active ? t('rules_group_inactive_hint') : undefined;
  const count = pendingCount(state);
  return (
    <div className="rs-bottom-bar">
      <div className="rs-bottom-inner stack gap-8">
        {creating ? (
          <div className="stack gap-8" role="status" aria-live="polite">
            <span className="body-medium">{t('rules_ai_creating', creating.done, creating.total)}</span>
            <progress className="rs-progress" max={Math.max(1, creating.total)} value={creating.done} />
          </div>
        ) : (
          <>
            <SelectField
              label={t('rules_ai_group_label')}
              value={state.targetGroupId ?? NEW_GROUP}
              onChange={(v) => controller.setTargetGroup(v === NEW_GROUP ? null : v)}
              options={options}
              supportingText={supporting}
              disabled={isBusy(state)}
              labelBackground="var(--surface-container)"
            />
            <Button block large onClick={() => controller.createSelected()} disabled={count === 0 || state.apply !== null}>
              {t('rules_ai_create', count)}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

// ---- Apply dialogs ----

function ApplyDialogs({ apply, periodText, controller }: { apply: SuggestApply | null; periodText: string; controller: RuleSuggestionsController }) {
  if (!apply) return null;
  const dismiss = () => controller.dismissApply();
  switch (apply.step) {
    case 'checking':
      return <ProgressDialog text={t('rules_ai_apply_checking', apply.done, apply.total)} onCancel={dismiss} />;
    case 'running':
      return <ProgressDialog text={t('rules_ai_apply_running', apply.done, apply.total)} />;
    case 'nothing':
      return (
        <Dialog
          icon="Info"
          title={t('rules_apply_nothing_title')}
          onDismiss={dismiss}
          narrow
          actions={
            <Button variant="text" onClick={dismiss}>
              {t('common_ok')}
            </Button>
          }
        >
          {t('rules_apply_nothing_text', periodText)}
        </Dialog>
      );
    case 'confirm':
      // Like a destructive confirmation, but the text scrolls: it can list replaced categories.
      return (
        <Dialog
          icon="AutoFixHigh"
          title={t('rules_ai_apply_title')}
          onDismiss={dismiss}
          narrow
          actions={
            <>
              <Button variant="text" onClick={dismiss} data-skip-focus>
                {t('common_cancel')}
              </Button>
              <Button variant="danger-text" onClick={() => controller.confirmApply()}>
                {t('rules_apply_confirm')}
              </Button>
            </>
          }
        >
          <div className="rs-scroll-text">{applyConfirmText(apply.ruleIds.length, apply.count, apply.overwrites, periodText)}</div>
        </Dialog>
      );
  }
}
