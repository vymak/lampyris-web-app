/*
 * Dry run of a rule (?rule=) or a rule group (?group=), Android: ui/rules/RuleTestScreen.kt + RuleTestViewModel.kt:
 * pick the period (last three months by default) and see which transactions it would change. Nothing changes here
 * unless the user clicks "Použít na tyto transakce" and confirms the dialog.
 */
import { useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import type { TransactionGroup } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { type Period, periodLabel } from '@/domain/period';
import type { DataSource } from '@/domain/repository';
import { groupDate, mergePage } from '@/domain/transactions';
import { epochMillis } from '@/lib/dates';
import { t, tp } from '@/i18n/i18n';
import { Button } from '@/ui/components/Buttons';
import { InfoBanner } from '@/ui/components/Cards';
import { PeriodSelector } from '@/ui/components/PeriodSelector';
import { Screen } from '@/ui/components/Screen';
import { EmptyState, ErrorState, Skeleton, SkeletonList } from '@/ui/components/States';
import { DayGroupedTransactions } from '@/ui/components/TransactionList';
import { RuleApplyDialogs, goBack, useRuleApply } from './RuleApply';
import { type ApplyTarget, applyTargetForGroup, applyTargetForRule, defaultRulePeriod } from './rulesList';
import './rules.css';

/** What a dry run found: the tested rule or group and the transactions it would change (newest first). */
interface RuleTestResult {
  target: ApplyTarget;
  transactions: TransactionGroup[];
  period: Period;
}

async function loadTarget(source: DataSource, ruleId: string | null, groupId: string | null): Promise<ApplyTarget> {
  if (ruleId) return applyTargetForRule(await source.management.rule(ruleId));
  if (groupId) {
    const [groups, rules] = await Promise.all([source.management.ruleGroups(), source.management.rules()]);
    const group = groups.find((g) => g.id === groupId);
    if (!group) throw FireflyError.notFound();
    return applyTargetForGroup(group, rules);
  }
  throw FireflyError.notFound();
}

async function runTest(source: DataSource, ruleId: string | null, groupId: string | null, period: Period): Promise<RuleTestResult> {
  const target = await loadTarget(source, ruleId, groupId);
  // A group without active rules makes the server answer 500 ("No rules in this rule group."): skip the call.
  if (target.blocked === 'NO_ACTIVE_RULES') return { target, transactions: [], period };
  const matches =
    target.kind === 'rule'
      ? await source.management.testRule(target.id, period.start, period.end)
      : await source.management.testRuleGroup(target.id, period.start, period.end);
  // Split groups can come back in pieces; merge them like any paged transaction list.
  const transactions = mergePage([], matches)
    .map((g, i) => [g, i] as const)
    .sort(([a, ai], [b, bi]) => epochMillis(groupDate(b)) - epochMillis(groupDate(a)) || ai - bi)
    .map(([g]) => g);
  return { target, transactions, period };
}

export default function RuleTestScreen() {
  const [params] = useSearchParams();
  const ruleId = params.get('rule');
  const groupId = params.get('group');
  const isGroup = !ruleId && !!groupId;
  const navigate = useNavigate();
  const [period, setPeriod] = useState<Period>(() => defaultRulePeriod());
  const apply = useRuleApply();
  const loaded = useLoad((source) => runTest(source, ruleId, groupId, period), [ruleId, groupId, period.start, period.end]);

  // Another period is loading: the old result stays visible, dimmed.
  const last = useRef<RuleTestResult | undefined>(undefined);
  if (loaded.data) last.current = loaded.data;
  if (loaded.state.status === 'error') last.current = undefined;
  const result = loaded.data ?? (loaded.state.status === 'loading' ? last.current : undefined);
  const updating = loaded.state.status === 'loading' && !!result;

  let content;
  if (loaded.state.status === 'error') {
    content = <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />;
  } else if (!result) {
    content = (
      <div className="stack gap-12" style={{ paddingTop: 8 }} aria-busy="true">
        <Skeleton height={200} radius={28} />
        <SkeletonList rows={6} />
      </div>
    );
  } else {
    const target = result.target;
    const count = result.transactions.length;
    const noActiveRules = target.blocked === 'NO_ACTIVE_RULES';
    content = (
      <div className={updating ? 'rules-dimmed' : undefined}>
        <div className="rules-test-summary">
          <div className="stack">
            <span className="title-large" style={{ overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
              {target.title}
            </span>
            {!noActiveRules ? (
              <span className="headline-small" style={{ color: 'var(--primary)' }}>
                {tp('rules_test_count', count)}
              </span>
            ) : null}
          </div>
          <InfoBanner text={t(target.kind === 'group' ? 'rules_test_info_group' : 'rules_test_info_rule')} icon="Info" />
          {target.blocked === 'INACTIVE_RULE' ? <InfoBanner text={t('rules_test_inactive_rule')} icon="PauseCircle" tone="warning" /> : null}
          {target.deletesTransactions && count > 0 ? <InfoBanner text={t('rules_test_delete_warning')} icon="Warning" tone="error" /> : null}
          {target.blocked === null && count > 0 ? (
            <Button variant="danger" icon="AutoFixHigh" block disabled={updating || loaded.refreshing} onClick={() => apply.confirmKnown(target, result.period, count)}>
              {t('rules_test_apply')}
            </Button>
          ) : null}
        </div>
        {noActiveRules ? (
          <EmptyState icon="Rule" title={t('rules_test_no_active_rules_title')} message={t('rules_test_no_active_rules_message')} />
        ) : count === 0 ? (
          <EmptyState icon="SearchOff" title={t('rules_test_empty_title')} message={t('rules_test_empty_message', periodLabel(result.period))} />
        ) : (
          <DayGroupedTransactions groups={result.transactions} onOpen={(id) => navigate(paths.transaction(id))} showDayTotals={false} />
        )}
      </div>
    );
  }

  return (
    <Screen title={t(isGroup ? 'rules_test_title_group' : 'rules_test_title_rule')} onBack={() => goBack(navigate, paths.rules())}>
      <PeriodSelector value={period} onChange={setPeriod} />
      <div className="rules-busy" style={{ margin: '0 24px' }}>{updating ? <div className="lp-linear-progress" /> : null}</div>
      {content}
      <RuleApplyDialogs apply={apply} />
    </Screen>
  );
}
