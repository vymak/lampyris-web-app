/*
 * "Pravidla" (Android: ui/rules/RulesScreen.kt): the rule groups in execution order, each with its rules (title, a
 * short summary, an active switch that saves at once, move up/down). Group menu: add a rule, edit, test, apply to
 * existing transactions (period, dry run, confirmation), delete (with all its rules). FAB = new rule; "Nová skupina"
 * in the top bar; search by rule title. With a Google AI Studio key "Navrhnout pravidla pomocí AI" is in the top bar and
 * as a card at the top of the list (RuleSuggestionsScreen); without one a closable tip points to the AI settings.
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useAiReady } from '@/app/ai';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import type { Rule, RuleGroup, RuleGroupDraft } from '@/domain/models';
import { t, tp } from '@/i18n/i18n';
import { Icon, type IconName } from '@/ui/Icon';
import { Button, Fab, IconButton } from '@/ui/components/Buttons';
import { OverflowMenu } from '@/ui/components/Dialogs';
import { SearchField, Switch } from '@/ui/components/Fields';
import { Screen } from '@/ui/components/Screen';
import { useSelectedDetail } from '@/ui/components/MasterDetail';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState, SkeletonList } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { CircleIcon } from '@/ui/components/Cards';
import { dismissAiTip, useAiTipDismissed } from '@/screens/editor/aiTip';
import { DeleteDialog, RuleApplyDialogs, goBack, useRuleApply } from './RuleApply';
import { RuleGroupDialog, groupTitleError, type RuleGroupDialogState } from './RuleGroupDialog';
import { buildRuleSummary, deletesTransactions, momentShortLabel } from './ruleValues';
import { applyTargetForGroup, buildRuleSections, filterByRuleTitle, moveRuleInSections, type RuleGroupSection } from './rulesList';
import './rules.css';

function toggled(set: Set<string>, id: string, on: boolean): Set<string> {
  const next = new Set(set);
  if (on) next.add(id);
  else next.delete(id);
  return next;
}

export default function RulesScreen() {
  const navigate = useNavigate();
  const selected = useSelectedDetail();
  const source = useData();
  const snackbar = useSnackbar();
  const loaded = useLoad(async (s) => {
    const [groups, rules] = await Promise.all([s.management.ruleGroups(), s.management.rules()]);
    return buildRuleSections(groups, rules);
  }, []);
  const [sections, setSections] = useState<RuleGroupSection[] | null>(null);
  const [busyRuleIds, setBusyRuleIds] = useState<Set<string>>(() => new Set());
  const [busyGroupIds, setBusyGroupIds] = useState<Set<string>>(() => new Set());
  const busyRulesRef = useRef(busyRuleIds);
  const [searchActive, setSearchActive] = useState(false);
  const [query, setQuery] = useState('');
  const [groupDialog, setGroupDialog] = useState<RuleGroupDialogState | null>(null);
  const [deleteGroupId, setDeleteGroupId] = useState<string | null>(null);
  const apply = useRuleApply();
  const aiReady = useAiReady();
  const aiTipDismissed = useAiTipDismissed();
  const suggestRules = () => navigate(paths.ruleSuggestions());

  // A reload must not replace an optimistic change that is still being saved.
  useEffect(() => {
    if (loaded.data && busyRulesRef.current.size === 0) setSections(loaded.data);
  }, [loaded.data]);

  const setRuleBusy = (id: string, busy: boolean) =>
    setBusyRuleIds((prev) => {
      const next = toggled(prev, id, busy);
      busyRulesRef.current = next;
      return next;
    });

  const replaceRule = (ruleId: string, transform: (r: Rule) => Rule) =>
    setSections((prev) => prev && prev.map((s) => (s.rules.some((r) => r.id === ruleId) ? { ...s, rules: s.rules.map((r) => (r.id === ruleId ? transform(r) : r)) } : s)));

  /**
   * Switches a rule on or off right away with a partial update of only `active` (re-sending the cached triggers and
   * actions would revert edits made elsewhere meanwhile).
   */
  const setRuleActive = (rule: Rule, active: boolean) => {
    if (busyRulesRef.current.has(rule.id) || rule.active === active) return;
    replaceRule(rule.id, (r) => ({ ...r, active }));
    setRuleBusy(rule.id, true);
    source.management.setRuleActive(rule.id, active).then(
      (saved) => {
        replaceRule(rule.id, (r) => ({ ...saved, groupTitle: saved.groupTitle ?? r.groupTitle }));
        setRuleBusy(rule.id, false);
      },
      (e) => {
        replaceRule(rule.id, (r) => ({ ...r, active: rule.active }));
        setRuleBusy(rule.id, false);
        snackbar.show(errorMessage(e), { durationMs: 8000 });
      },
    );
  };

  /** Moves a rule one place up (-1) or down (+1) inside its group; the server renumbers the neighbours. */
  const moveRule = (rule: Rule, delta: number) => {
    if (busyRulesRef.current.has(rule.id) || !sections) return;
    const moved = moveRuleInSections(sections, rule.id, delta);
    if (!moved) return;
    setSections(moved);
    setRuleBusy(rule.id, true);
    source.management.moveRule(rule.id, delta).then(
      () => {
        setRuleBusy(rule.id, false);
        loaded.reload(true);
      },
      (e) => {
        setRuleBusy(rule.id, false);
        snackbar.show(errorMessage(e), { durationMs: 8000 });
        loaded.reload(true);
      },
    );
  };

  const saveGroup = (draft: RuleGroupDraft) => {
    const dialog = groupDialog;
    if (!dialog || dialog.saving) return;
    setGroupDialog({ ...dialog, saving: true, error: null });
    const request = dialog.group === null ? source.management.createRuleGroup(draft) : source.management.updateRuleGroup(dialog.group.id, draft);
    request.then(
      () => {
        setGroupDialog(null);
        snackbar.show(t(dialog.group === null ? 'rules_group_created' : 'rules_group_saved'));
      },
      (e) => {
        const titleError = groupTitleError(e);
        setGroupDialog({ ...dialog, saving: false, error: titleError });
        if (titleError === null) snackbar.show(errorMessage(e), { durationMs: 8000 });
      },
    );
  };

  /** Deletes the group and ALL its rules (the user has confirmed). */
  const deleteGroup = (group: RuleGroup) => {
    if (busyGroupIds.has(group.id)) return;
    setBusyGroupIds((prev) => toggled(prev, group.id, true));
    source.management.deleteRuleGroup(group.id).then(
      () => {
        setSections((prev) => prev && prev.filter((s) => s.group.id !== group.id));
        setBusyGroupIds((prev) => toggled(prev, group.id, false));
        snackbar.show(t('rules_group_deleted', group.title));
      },
      (e) => {
        setBusyGroupIds((prev) => toggled(prev, group.id, false));
        snackbar.show(errorMessage(e), { durationMs: 8000 });
        loaded.reload(true);
      },
    );
  };

  const applyGroup = (group: RuleGroup) => apply.begin(applyTargetForGroup(group, (sections ?? []).flatMap((s) => s.rules)));

  const data = sections ?? loaded.data;
  const searching = query.trim() !== '';
  const groupToDelete = deleteGroupId ? data?.find((s) => s.group.id === deleteGroupId) : undefined;

  let content;
  if (loaded.state.status === 'error' && !data) {
    content = <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />;
  } else if (!data) {
    content = <SkeletonList rows={6} />;
  } else if (data.length === 0) {
    content = (
      <EmptyState
        icon="Rule"
        title={t('rules_empty_title')}
        message={t('rules_empty_message')}
        action={
          <div className="stack gap-8" style={{ alignItems: 'center' }}>
            <Button icon="Add" onClick={() => navigate(paths.newRule())}>
              {t('rules_new_rule')}
            </Button>
            {aiReady ? (
              <Button variant="tonal" icon="AutoAwesome" onClick={suggestRules}>
                {t('rules_ai_suggest_short')}
              </Button>
            ) : null}
          </div>
        }
      />
    );
  } else {
    const visible = filterByRuleTitle(data, query);
    content =
      searching && visible.length === 0 ? (
        <EmptyState icon="SearchOff" title={t('common_empty_search')} message={t('rules_search_empty', query.trim())} />
      ) : (
        visible.map((section, index) => (
          <section key={section.group.id} aria-label={section.group.title}>
            <GroupHeader
              section={section}
              first={index === 0}
              busy={busyGroupIds.has(section.group.id)}
              onAddRule={() => navigate(paths.newRule(section.group.id))}
              onEdit={() => setGroupDialog({ group: section.group, saving: false, error: null })}
              onTest={() => navigate(paths.ruleTest({ groupId: section.group.id }))}
              onApply={() => applyGroup(section.group)}
              onDelete={() => setDeleteGroupId(section.group.id)}
            />
            {section.rules.length === 0 ? (
              <div className="rules-empty-group">
                <span className="grow body-medium on-surface-variant">{t('rules_group_empty')}</span>
                <Button variant="text" onClick={() => navigate(paths.newRule(section.group.id))}>
                  {t('rules_group_add_rule')}
                </Button>
              </div>
            ) : (
              <div className="lp-list rules-list">
                {section.rules.map((rule, i) => (
                  <RuleRow
                    key={rule.id}
                    rule={rule}
                    selected={rule.id === selected}
                    busy={busyRuleIds.has(rule.id)}
                    // Moving needs the full group order, so it is off while the list is filtered.
                    canMoveUp={!searching && i > 0}
                    canMoveDown={!searching && i < section.rules.length - 1}
                    onOpen={() => navigate(paths.editRule(rule.id))}
                    onActiveChange={(active) => setRuleActive(rule, active)}
                    onMove={(delta) => moveRule(rule, delta)}
                  />
                ))}
              </div>
            )}
          </section>
        ))
      );
  }

  return (
    <Screen
      title={t('rules_title')}
      onBack={() => goBack(navigate, paths.more())}
      actions={
        <>
          {aiReady ? <IconButton icon="AutoAwesome" label={t('rules_ai_suggest')} tone="on-surface" onClick={suggestRules} /> : null}
          <IconButton
            icon={searchActive ? 'Close' : 'Search'}
            label={t(searchActive ? 'rules_search_close' : 'rules_search_open')}
            tone="on-surface"
            onClick={() => {
              setSearchActive(!searchActive);
              if (searchActive) setQuery('');
            }}
          />
          <IconButton icon="CreateNewFolder" label={t('rules_new_group')} tone="on-surface" onClick={() => setGroupDialog({ group: null, saving: false, error: null })} />
        </>
      }
      fab={<Fab label={t('rules_new_rule')} onClick={() => navigate(paths.newRule())} />}
    >
      {searchActive ? (
        <div className="rules-search">
          <SearchField value={query} onChange={setQuery} placeholder={t('rules_search_placeholder')} autoFocus />
        </div>
      ) : null}
      <div className="rules-busy">{busyGroupIds.size > 0 ? <div className="lp-linear-progress" /> : null}</div>
      {data && data.length > 0 && !searching ? (
        aiReady ? (
          <AiSuggestCard onClick={suggestRules} />
        ) : !aiTipDismissed ? (
          <AiRulesTip />
        ) : null
      ) : null}
      {content}

      {groupDialog ? (
        <RuleGroupDialog
          key={groupDialog.group?.id ?? 'new'}
          state={groupDialog}
          existingTitles={(data ?? []).filter((s) => !s.orphan && s.group.id !== groupDialog.group?.id).map((s) => s.group.title)}
          onDismiss={() => setGroupDialog((d) => (d?.saving ? d : null))}
          onSave={saveGroup}
        />
      ) : null}

      {groupToDelete ? (
        <DeleteDialog
          title={t('rules_group_delete_title', groupToDelete.group.title)}
          text={groupToDelete.rules.length === 0 ? t('rules_group_delete_text_empty') : t('rules_group_delete_text', tp('rules_rules_count', groupToDelete.rules.length))}
          confirmLabel={t('rules_group_delete_confirm')}
          onConfirm={() => {
            setDeleteGroupId(null);
            deleteGroup(groupToDelete.group);
          }}
          onDismiss={() => setDeleteGroupId(null)}
        />
      ) : null}

      <RuleApplyDialogs apply={apply} />
    </Screen>
  );
}

/** "Navrhnout pravidla pomocí AI" at the top of the list (only when a Gemini key and model are set up). */
function AiSuggestCard({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="rules-ai-card" onClick={onClick}>
      <CircleIcon icon="AutoAwesome" background="var(--primary-container)" color="var(--on-primary-container)" />
      <span className="grow stack gap-4">
        <span className="title-medium">{t('rules_ai_suggest')}</span>
        <span className="body-small on-surface-variant">{t('rules_ai_card_text')}</span>
      </span>
      <Icon icon="KeyboardArrowRight" />
    </button>
  );
}

/** Closable hint that rules can be suggested by AI once a key is added in Settings. */
function AiRulesTip() {
  return (
    <div className="rules-ai-tip">
      <Icon icon="AutoAwesome" size={20} />
      <span className="grow body-small" style={{ padding: '8px 0' }}>
        {t('rules_ai_tip')}
      </span>
      <IconButton icon="Close" label={t('rules_ai_tip_dismiss')} size={20} onClick={dismissAiTip} />
    </div>
  );
}

function GroupHeader({
  section,
  first,
  busy,
  onAddRule,
  onEdit,
  onTest,
  onApply,
  onDelete,
}: {
  section: RuleGroupSection;
  first: boolean;
  busy: boolean;
  onAddRule: () => void;
  onEdit: () => void;
  onTest: () => void;
  onApply: () => void;
  onDelete: () => void;
}) {
  const group = section.group;
  const meta = [tp('rules_rules_count', section.rules.length), group.active ? null : t('rules_group_inactive')].filter(Boolean).join(' · ');
  return (
    <div className={`rules-group-header${first ? ' first' : ''}${group.active ? '' : ' inactive'}`}>
      <div className="rules-group-text">
        <h2 className="rules-group-title">{group.title}</h2>
        <span className="label-medium on-surface-variant">{meta}</span>
        {group.description?.trim() ? (
          <span className="body-small on-surface-variant" style={{ marginTop: 2, overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
            {group.description}
          </span>
        ) : null}
      </div>
      {!section.orphan ? (
        <OverflowMenu
          label={t('rules_group_menu', group.title)}
          items={[
            { label: t('rules_group_add_rule'), icon: 'Add', onClick: onAddRule, disabled: busy },
            { label: t('rules_group_edit'), icon: 'Edit', onClick: onEdit, disabled: busy },
            { label: t('rules_group_test'), icon: 'Science', onClick: onTest, disabled: busy },
            { label: t('rules_group_apply'), icon: 'AutoFixHigh', onClick: onApply, disabled: busy },
            { label: t('rules_group_delete'), icon: 'DeleteOutline', onClick: onDelete, danger: true, disabled: busy },
          ]}
        />
      ) : null}
    </div>
  );
}

function RuleMeta({ icon, text, danger }: { icon?: IconName; text: string; danger?: boolean }) {
  return (
    <span className={`rules-meta-item${danger ? ' danger' : ''}`}>
      {icon ? <Icon icon={icon} size={14} /> : null}
      {text}
    </span>
  );
}

/** One rule: title, summary, when it runs, the active switch and the move menu. Clicking opens the editor. */
function RuleRow({
  rule,
  selected,
  busy,
  canMoveUp,
  canMoveDown,
  onOpen,
  onActiveChange,
  onMove,
}: {
  rule: Rule;
  selected: boolean;
  busy: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onOpen: () => void;
  onActiveChange: (active: boolean) => void;
  onMove: (delta: number) => void;
}) {
  return (
    <div className={`lp-list-item rules-row${selected ? ' selected' : ''}`}>
      <button type="button" data-row className={`rules-row-main${rule.active ? '' : ' dimmed'}`} aria-current={selected ? 'true' : undefined} onClick={onOpen}>
        <span className="title-medium ellipsis">{rule.title}</span>
        <span className="rules-row-summary">{buildRuleSummary(rule)}</span>
        <span className="rules-meta">
          <RuleMeta icon={rule.active ? 'Bolt' : 'PauseCircle'} text={rule.active ? momentShortLabel(rule.moment) : t('rules_rule_inactive')} />
          {rule.stopProcessing ? <RuleMeta text={t('rules_stops_processing')} /> : null}
          {deletesTransactions(rule) ? <RuleMeta icon="DeleteForever" text={t('rules_deletes_transactions')} danger /> : null}
        </span>
      </button>
      <Switch checked={rule.active} onChange={onActiveChange} disabled={busy} label={t('rules_rule_active_switch', rule.title)} />
      {!busy && (canMoveUp || canMoveDown) ? (
        <OverflowMenu
          label={t('rules_rule_menu', rule.title)}
          items={[
            { label: t('rules_move_up'), icon: 'KeyboardArrowUp', onClick: () => onMove(-1), disabled: !canMoveUp },
            { label: t('rules_move_down'), icon: 'KeyboardArrowDown', onClick: () => onMove(1), disabled: !canMoveDown },
          ]}
        />
      ) : (
        <IconButton icon="MoreVert" label={t('rules_rule_menu', rule.title)} tone="on-surface" disabled />
      )}
    </div>
  );
}
