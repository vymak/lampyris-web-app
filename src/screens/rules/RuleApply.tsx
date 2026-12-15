/*
 * "Apply to existing transactions" (POST rules/{id}/trigger, rule-groups/{id}/trigger), Android: ui/rules/RuleApply.kt.
 * Irreversible, so it always goes period -> dry run (GET .../test) -> confirmation with the number of matching
 * transactions -> run. Nothing runs without the confirmation. Shared by the rule list, the editor and the test screen.
 */
import { useCallback, useRef, useState } from 'react';
import type { NavigateFunction } from 'react-router';
import { useData } from '@/app/data';
import { type Period, periodLabel } from '@/domain/period';
import { t } from '@/i18n/i18n';
import { Button } from '@/ui/components/Buttons';
import { InfoBanner } from '@/ui/components/Cards';
import { ConfirmDialog, Dialog } from '@/ui/components/Dialogs';
import { DateRangeDialog } from '@/ui/components/PeriodSelector';
import { useSnackbar } from '@/ui/components/Snackbar';
import { errorMessage } from '@/ui/components/errors';
import { type ApplyTarget, defaultRulePeriod } from './rulesList';

/** Where the apply flow is; null = nothing shown. */
export type ApplyFlow =
  | { step: 'pick'; target: ApplyTarget; initial: Period }
  | { step: 'checking'; target: ApplyTarget; period: Period }
  | { step: 'confirm'; target: ApplyTarget; period: Period; count: number }
  | { step: 'nothing'; target: ApplyTarget; period: Period }
  | { step: 'blocked'; target: ApplyTarget }
  | { step: 'running'; target: ApplyTarget; period: Period };

export interface RuleApply {
  flow: ApplyFlow | null;
  /** Starts with the period picker (or explains why there is nothing to apply). */
  begin: (target: ApplyTarget, initial?: Period) => void;
  /** The user picked the period: dry run to count the matching transactions, then ask. */
  onPeriodPicked: (period: Period) => void;
  /** Asks for confirmation with a count that is already known (the test screen has just run the dry run). */
  confirmKnown: (target: ApplyTarget, period: Period, count: number) => void;
  /** The user confirmed: runs the rule(s) on the server (synchronous, may take a while). */
  confirm: () => void;
  /** Closes the flow; a running apply cannot be dismissed (it is already on its way to the server). */
  dismiss: () => void;
}

/** Drives the apply flow; outcomes go to a snackbar. [onDone] runs after a successful apply. */
export function useRuleApply(onDone?: (period: Period) => void): RuleApply {
  const source = useData();
  const snackbar = useSnackbar();
  const [flow, setFlowState] = useState<ApplyFlow | null>(null);
  const flowRef = useRef<ApplyFlow | null>(null);
  const seq = useRef(0);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const setFlow = useCallback((next: ApplyFlow | null) => {
    flowRef.current = next;
    setFlowState(next);
  }, []);

  const begin = useCallback(
    (target: ApplyTarget, initial: Period = defaultRulePeriod()) => {
      if (flowRef.current?.step === 'running') return;
      seq.current++;
      setFlow(target.blocked ? { step: 'blocked', target } : { step: 'pick', target, initial });
    },
    [setFlow],
  );

  const onPeriodPicked = useCallback(
    (period: Period) => {
      const current = flowRef.current;
      if (current?.step !== 'pick') return;
      const target = current.target;
      setFlow({ step: 'checking', target, period });
      const n = ++seq.current;
      const test = target.kind === 'rule' ? source.management.testRule(target.id, period.start, period.end) : source.management.testRuleGroup(target.id, period.start, period.end);
      test.then(
        (matches) => {
          if (n !== seq.current || flowRef.current?.step !== 'checking') return;
          const count = new Set(matches.map((g) => g.id)).size;
          setFlow(count === 0 ? { step: 'nothing', target, period } : { step: 'confirm', target, period, count });
        },
        (e) => {
          if (n !== seq.current) return;
          setFlow(null);
          snackbar.show(errorMessage(e), { durationMs: 8000 });
        },
      );
    },
    [setFlow, snackbar, source],
  );

  const confirmKnown = useCallback(
    (target: ApplyTarget, period: Period, count: number) => {
      if (flowRef.current?.step === 'running') return;
      seq.current++;
      if (target.blocked) setFlow({ step: 'blocked', target });
      else if (count === 0) setFlow({ step: 'nothing', target, period });
      else setFlow({ step: 'confirm', target, period, count });
    },
    [setFlow],
  );

  const confirm = useCallback(() => {
    const current = flowRef.current;
    if (current?.step !== 'confirm') return;
    const { target, period } = current;
    setFlow({ step: 'running', target, period });
    const n = ++seq.current;
    const run = target.kind === 'rule' ? source.management.applyRule(target.id, period.start, period.end) : source.management.applyRuleGroup(target.id, period.start, period.end);
    run.then(
      () => {
        if (n === seq.current) setFlow(null);
        snackbar.show(t('rules_apply_done', periodLabel(period)));
        onDoneRef.current?.(period);
      },
      (e) => {
        if (n === seq.current) setFlow(null);
        snackbar.show(errorMessage(e), { durationMs: 8000 });
      },
    );
  }, [setFlow, snackbar, source]);

  const dismiss = useCallback(() => {
    if (flowRef.current?.step === 'running') return;
    seq.current++;
    setFlow(null);
  }, [setFlow]);

  return { flow, begin, onPeriodPicked, confirmKnown, confirm, dismiss };
}

/** A blocking progress dialog; without [onCancel] it cannot be dismissed. */
export function ProgressDialog({ text, onCancel }: { text: string; onCancel?: () => void }) {
  return (
    <Dialog
      onDismiss={() => onCancel?.()}
      blocking={!onCancel}
      narrow
      actions={
        onCancel ? (
          <Button variant="text" onClick={onCancel}>
            {t('common_cancel')}
          </Button>
        ) : undefined
      }
    >
      <div className="rules-progress" role="status">
        <span className="lp-spinner" aria-hidden />
        <span className="body-large" style={{ color: 'var(--on-surface)' }}>
          {text}
        </span>
      </div>
    </Dialog>
  );
}

function InfoDialog({ icon, title, text, onDismiss }: { icon: 'Info' | 'Block'; title: string; text: string; onDismiss: () => void }) {
  return (
    <Dialog
      icon={icon}
      title={title}
      onDismiss={onDismiss}
      narrow
      actions={
        <Button variant="text" onClick={onDismiss}>
          {t('common_ok')}
        </Button>
      }
    >
      {text}
    </Dialog>
  );
}

/** The dialogs of the apply flow: period picker, dry-run progress, confirmation, "nothing to do", running. */
export function RuleApplyDialogs({ apply }: { apply: RuleApply }) {
  const flow = apply.flow;
  if (!flow) return null;
  switch (flow.step) {
    case 'pick':
      return <DateRangeDialog initial={flow.initial} onDismiss={apply.dismiss} onConfirm={apply.onPeriodPicked} />;
    case 'checking':
      return <ProgressDialog text={t('rules_apply_checking', periodLabel(flow.period))} onCancel={apply.dismiss} />;
    case 'running':
      return <ProgressDialog text={t('rules_apply_running')} />;
    case 'nothing':
      return <InfoDialog icon="Info" title={t('rules_apply_nothing_title')} text={t('rules_apply_nothing_text', periodLabel(flow.period))} onDismiss={apply.dismiss} />;
    case 'blocked': {
      const noRules = flow.target.blocked === 'NO_ACTIVE_RULES';
      return (
        <InfoDialog
          icon="Block"
          title={t(noRules ? 'rules_apply_no_active_rules_title' : 'rules_apply_inactive_rule_title')}
          text={t(noRules ? 'rules_apply_no_active_rules_text' : 'rules_apply_inactive_rule_text', flow.target.title)}
          onDismiss={apply.dismiss}
        />
      );
    }
    case 'confirm': {
      const target = flow.target;
      const isGroup = target.kind === 'group';
      return (
        <Dialog
          icon="AutoFixHigh"
          title={t(isGroup ? 'rules_apply_title_group' : 'rules_apply_title_rule')}
          onDismiss={apply.dismiss}
          narrow
          actions={
            <>
              <Button variant="text" onClick={apply.dismiss} data-skip-focus>
                {t('common_cancel')}
              </Button>
              <Button variant="danger-text" onClick={apply.confirm}>
                {t(target.deletesTransactions ? 'rules_apply_confirm_delete' : 'rules_apply_confirm')}
              </Button>
            </>
          }
        >
          <div className="stack gap-12">
            <div>{t(isGroup ? 'rules_apply_text_group' : 'rules_apply_text_rule', target.title, periodLabel(flow.period), flow.count)}</div>
            <div className="body-medium" style={{ color: 'var(--error)' }}>
              {t('rules_apply_irreversible')}
            </div>
            {target.deletesTransactions ? <InfoBanner text={t('rules_apply_delete_warning')} icon="Warning" tone="error" /> : null}
          </div>
        </Dialog>
      );
    }
  }
}

/** Back to the previous screen, or to [fallback] when the app was opened on this URL. */
export function goBack(navigate: NavigateFunction, fallback: string): void {
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
  if (idx > 0) navigate(-1);
  else navigate(fallback, { replace: true });
}

/** A confirmation for deletes in this feature (destructive, with the delete icon). */
export function DeleteDialog({ title, text, confirmLabel, onConfirm, onDismiss, busy }: { title: string; text: string; confirmLabel: string; onConfirm: () => void; onDismiss: () => void; busy?: boolean }) {
  return <ConfirmDialog title={title} text={text} confirmLabel={confirmLabel} onConfirm={onConfirm} onDismiss={onDismiss} destructive icon="DeleteForever" busy={busy} />;
}
