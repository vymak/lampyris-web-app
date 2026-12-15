/*
 * The rule editor (Android: ui/rules/RuleEditorScreen.kt + RuleEditorViewModel.kt): title, group (?group= preselects
 * it for a new rule), description, active, when to run, stop processing, all/any triggers, the triggers and actions
 * with every type of the catalogue, save and delete. For a stored rule the menu offers a test and "apply to existing
 * transactions". Unsaved changes are confirmed before leaving.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useBlocker, useNavigate, useParams, useSearchParams } from 'react-router';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import type { Rule, RuleGroup, RuleGroupDraft, RuleTriggerMoment } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { today } from '@/lib/dates';
import { t } from '@/i18n/i18n';
import { Button } from '@/ui/components/Buttons';
import { InfoBanner } from '@/ui/components/Cards';
import { ConfirmDialog, OverflowMenu } from '@/ui/components/Dialogs';
import { SwitchRow, TextArea, TextField } from '@/ui/components/Fields';
import { Screen } from '@/ui/components/Screen';
import { useMasterDetail } from '@/ui/components/MasterDetail';
import { useSnackbar } from '@/ui/components/Snackbar';
import { ErrorState, Skeleton } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { DeleteDialog, RuleApplyDialogs, goBack, useRuleApply } from './RuleApply';
import {
  AddRowButton, MomentSelector, RuleEditorSection, RuleGroupField, RuleItemCard, RulePickerSheet, StrictSelector, type RuleSuggestion,
  type SuggestFn,
} from './RuleEditorComponents';
import { RuleGroupDialog, groupTitleError, type RuleGroupDialogState } from './RuleGroupDialog';
import { ALL_ACCOUNT_TYPES, MAX_TITLE_LENGTH, NO_VALUE_ACTION, actionSpec, initialTriggerValue, triggerSpec, type RuleValueKind } from './ruleCatalog';
import {
  emptyRuleForm, fieldErrorText, formToDraft, mapServerErrors, row, rowField, ruleToForm, sameForm, validateRuleForm, type RuleFieldErrors,
  type RuleFieldKey, type RuleForm, type RuleItemRow,
} from './ruleForm';
import { searchKey } from './ruleValues';
import { applyTargetForRule } from './rulesList';
import './rules.css';

type LoadStatus = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'success' };

interface PickerState {
  forTriggers: boolean;
  /** Row whose type is replaced; null = add a new row. */
  replaceKey: number | null;
}

const without = (errors: RuleFieldErrors, ...keys: RuleFieldKey[]): RuleFieldErrors => {
  const next = { ...errors };
  for (const k of keys) delete next[k];
  return next;
};

function moved(rows: RuleItemRow[], key: number, delta: number): RuleItemRow[] {
  const index = rows.findIndex((r) => r.key === key);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= rows.length) return rows;
  const next = [...rows];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  return next;
}

export default function RuleEditorScreen() {
  const { ruleId } = useParams();
  const [params] = useSearchParams();
  const initialGroupId = params.get('group');
  const navigate = useNavigate();
  const source = useData();
  const snackbar = useSnackbar();
  const masterDetail = useMasterDetail();
  const apply = useRuleApply();

  const keySeq = useRef(1);
  const nextKey = useCallback(() => keySeq.current++, []);
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<LoadStatus>({ status: 'loading' });
  const [groups, setGroups] = useState<RuleGroup[]>([]);
  const [form, setForm] = useState<RuleForm>(() => emptyRuleForm());
  const [initialForm, setInitialForm] = useState<RuleForm>(() => emptyRuleForm());
  const [errors, setErrors] = useState<RuleFieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [focusRowKey, setFocusRowKey] = useState<number | null>(null);
  const [groupDialog, setGroupDialog] = useState<RuleGroupDialogState | null>(null);
  const [savedRule, setSavedRule] = useState<Rule | null>(null);
  const [showDelete, setShowDelete] = useState(false);
  const listCache = useRef(new Map<RuleValueKind, RuleSuggestion[]>());

  const isNew = !ruleId;
  const isLoaded = load.status === 'success';
  const busy = saving || deleting;
  const dirty = isLoaded && !sameForm(form, initialForm);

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
  const leave = (deleted = false) => {
    leaving.current = true;
    // A deleted rule beside the list (desktop) clears the pane.
    if (deleted && masterDetail?.split) masterDetail.close();
    else goBack(navigate, paths.rules());
  };

  // ---- Loading ----
  useEffect(() => {
    let cancelled = false;
    setLoad({ status: 'loading' });
    Promise.all([source.management.ruleGroups(), ruleId ? source.management.rule(ruleId) : Promise.resolve(null)]).then(
      ([loadedGroups, rule]) => {
        if (cancelled) return;
        const sorted = [...loadedGroups].sort((a, b) => a.order - b.order);
        let initial: RuleForm;
        if (rule) {
          initial = ruleToForm(rule, nextKey);
        } else {
          // A new rule: preselected group, "description contains" -> "set category" as a starting point.
          const groupId =
            (initialGroupId && sorted.some((g) => g.id === initialGroupId) ? initialGroupId : null) ?? sorted.find((g) => g.active)?.id ?? sorted[0]?.id ?? null;
          initial = emptyRuleForm({
            groupId,
            triggers: [row(nextKey(), 'description_contains', '')],
            actions: [row(nextKey(), 'set_category', '')],
          });
        }
        setGroups(sorted);
        setForm(initial);
        setInitialForm(initial);
        setErrors({});
        setSavedRule(rule);
        setLoad({ status: 'success' });
      },
      (error) => {
        if (!cancelled) setLoad({ status: 'error', error });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [source, ruleId, initialGroupId, nextKey, attempt]);

  // ---- Form changes ----
  const canEdit = isLoaded && !busy;
  const updateForm = (transform: (f: RuleForm) => RuleForm, ...clear: RuleFieldKey[]) => {
    if (!canEdit) return;
    setForm(transform);
    if (clear.length) setErrors((e) => without(e, ...clear));
  };
  const updateRow = (key: number, transform: (r: RuleItemRow) => RuleItemRow) =>
    updateForm(
      (f) =>
        f.triggers.some((r) => r.key === key)
          ? { ...f, triggers: f.triggers.map((r) => (r.key === key ? transform(r) : r)) }
          : { ...f, actions: f.actions.map((r) => (r.key === key ? transform(r) : r)) },
      rowField(key),
    );

  const onPick = (type: string) => {
    const p = picker;
    setPicker(null);
    if (!p || !canEdit) return;
    if (p.forTriggers) {
      const spec = triggerSpec(type);
      const initial = spec ? initialTriggerValue(spec) : '';
      if (p.replaceKey !== null) {
        const replaceKey = p.replaceKey;
        setForm((f) => ({
          ...f,
          triggers: f.triggers.map((r) => {
            if (r.key !== replaceKey) return r;
            const keepValue = !!spec && spec.kind !== 'NONE' && triggerSpec(r.type)?.kind === spec.kind;
            return { ...r, type, value: keepValue ? r.value : initial };
          }),
        }));
        setErrors((e) => without(e, rowField(replaceKey), 'triggers'));
        setFocusRowKey(spec?.kind !== 'NONE' ? replaceKey : null);
      } else {
        const added = row(nextKey(), type, initial);
        setForm((f) => ({ ...f, triggers: [...f.triggers, added] }));
        setErrors((e) => without(e, 'triggers'));
        setFocusRowKey(spec?.kind !== 'NONE' ? added.key : null);
      }
    } else {
      const spec = actionSpec(type);
      if (p.replaceKey !== null) {
        const replaceKey = p.replaceKey;
        setForm((f) => ({
          ...f,
          actions: f.actions.map((r) => {
            if (r.key !== replaceKey) return r;
            const keepValue = !!spec && spec.kind !== 'NONE' && actionSpec(r.type)?.kind === spec.kind;
            return { ...r, type, value: keepValue ? r.value : NO_VALUE_ACTION };
          }),
        }));
        setErrors((e) => without(e, rowField(replaceKey), 'actions'));
        setFocusRowKey(spec?.kind !== 'NONE' ? replaceKey : null);
      } else {
        const added = row(nextKey(), type, NO_VALUE_ACTION);
        setForm((f) => ({ ...f, actions: [...f.actions, added] }));
        setErrors((e) => without(e, 'actions'));
        setFocusRowKey(spec?.kind !== 'NONE' ? added.key : null);
      }
    }
  };

  const removeRow = (key: number) =>
    updateForm((f) => ({ ...f, triggers: f.triggers.filter((r) => r.key !== key), actions: f.actions.filter((r) => r.key !== key) }), rowField(key));

  const moveRow = (key: number, delta: number) =>
    updateForm((f) => (f.triggers.some((r) => r.key === key) ? { ...f, triggers: moved(f.triggers, key, delta) } : { ...f, actions: moved(f.actions, key, delta) }));

  // ---- Suggestions ----
  const cached = async (kind: RuleValueKind, loader: () => Promise<RuleSuggestion[]>) => {
    const hit = listCache.current.get(kind);
    if (hit) return hit;
    const items = await loader();
    listCache.current.set(kind, items);
    return items;
  };
  const filterLocally = (items: RuleSuggestion[], query: string) => {
    const key = searchKey(query);
    return key ? items.filter((i) => searchKey(i.label).includes(key) || searchKey(i.value).includes(key)) : items;
  };
  const byLabel = (items: RuleSuggestion[]) => [...items].sort((a, b) => (searchKey(a.label) < searchKey(b.label) ? -1 : searchKey(a.label) > searchKey(b.label) ? 1 : 0));
  const suggest: SuggestFn = async (kind, query, accountTypes) => {
    const named = (items: { name: string }[]) => items.map((i) => ({ value: i.name, label: i.name }));
    switch (kind) {
      case 'ACCOUNT':
        return named(await source.firefly.autocompleteAccounts(query, accountTypes.length ? accountTypes : ALL_ACCOUNT_TYPES));
      case 'CATEGORY':
        return named(await source.firefly.autocompleteCategories(query));
      case 'BUDGET':
        return named(await source.firefly.autocompleteBudgets(query));
      case 'TAG':
        return named(await source.firefly.autocompleteTags(query));
      case 'SUBSCRIPTION':
        return filterLocally(
          await cached(kind, async () => {
            const day = today();
            return byLabel(named(await source.firefly.subscriptions(day, day)));
          }),
          query,
        );
      case 'PIGGY_BANK':
        return filterLocally(await cached(kind, async () => byLabel(named(await source.firefly.piggyBanks()))), query);
      case 'CURRENCY':
        return filterLocally(await cached(kind, async () => (await source.management.currencies()).map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` }))), query);
      default:
        return [];
    }
  };

  // ---- Groups ----
  const saveGroup = (draft: RuleGroupDraft) => {
    const dialog = groupDialog;
    if (!dialog || dialog.saving) return;
    setGroupDialog({ ...dialog, saving: true, error: null });
    source.management.createRuleGroup(draft).then(
      async (created) => {
        // The create response may carry a stale order; the list is fetched again.
        let list: RuleGroup[];
        try {
          list = await source.management.ruleGroups();
        } catch {
          list = [...groups, created];
        }
        const seen = new Set<string>();
        setGroups(list.filter((g) => (seen.has(g.id) ? false : (seen.add(g.id), true))).sort((a, b) => a.order - b.order));
        setGroupDialog(null);
        setForm((f) => ({ ...f, groupId: created.id }));
        setErrors((e) => without(e, 'group'));
        snackbar.show(t('rules_group_created'));
      },
      (e) => {
        const titleError = groupTitleError(e);
        setGroupDialog({ ...dialog, saving: false, error: titleError });
        if (titleError === null) snackbar.show(errorMessage(e), { durationMs: 8000 });
      },
    );
  };

  // ---- Save, delete, test, apply ----
  const onSave = () => {
    if (!isLoaded || busy) return;
    const local = validateRuleForm(form, groups);
    if (Object.keys(local).length > 0) {
      setErrors(local);
      snackbar.show(t('rules_error_fix_fields'));
      return;
    }
    const sent = form;
    const draft = formToDraft(sent);
    setSaving(true);
    setErrors({});
    setPicker(null);
    const request = savedRule ? source.management.updateRule(savedRule.id, draft) : source.management.createRule(draft);
    request.then(
      (saved) => {
        setSavedRule(saved);
        setInitialForm(sent);
        setSaving(false);
        leave();
      },
      (e) => {
        setSaving(false);
        if (e instanceof FireflyError && e.kind === 'validation') {
          const { mapped, unmapped } = mapServerErrors(e.fieldErrors, sent);
          setErrors(mapped);
          if (Object.keys(mapped).length === 0 || unmapped.length > 0) snackbar.show(errorMessage(e), { durationMs: 8000 });
          else snackbar.show(t('rules_error_fix_fields'));
        } else {
          snackbar.show(errorMessage(e), { durationMs: 8000 });
        }
      },
    );
  };

  const onDelete = () => {
    const rule = savedRule;
    if (!rule || busy) return;
    setDeleting(true);
    setPicker(null);
    source.management.deleteRule(rule.id).then(
      () => leave(true),
      (e) => {
        setDeleting(false);
        snackbar.show(errorMessage(e), { durationMs: 8000 });
      },
    );
  };

  /** Test and apply run on the STORED rule, so unsaved changes must be saved first. */
  const storedRuleOrWarn = (): Rule | null => {
    if (!savedRule || busy) return null;
    if (dirty) {
      snackbar.show(t('rules_save_first'));
      return null;
    }
    return savedRule;
  };

  const error = (key: RuleFieldKey) => fieldErrorText(errors[key]);

  let content;
  if (load.status === 'loading') {
    content = (
      <div className="rules-editor" aria-busy="true" aria-label={t('common_loading')}>
        {[220, 200, 260, 180].map((h) => (
          <Skeleton key={h} height={h} radius={28} />
        ))}
      </div>
    );
  } else if (load.status === 'error') {
    content = <ErrorState error={load.error} onRetry={() => setAttempt((a) => a + 1)} />;
  } else {
    const enabled = !busy;
    const rowList = (rows: RuleItemRow[], isTrigger: boolean) =>
      rows.length === 0 ? (
        <span className="body-medium on-surface-variant" style={{ padding: '8px 4px' }}>
          {t(isTrigger ? 'rules_triggers_empty' : 'rules_actions_empty')}
        </span>
      ) : (
        rows.map((r, index) => (
          <RuleItemCard
            key={r.key}
            row={r}
            isTrigger={isTrigger}
            index={index}
            count={rows.length}
            error={error(rowField(r.key))}
            enabled={enabled}
            autoFocus={focusRowKey === r.key}
            suggest={suggest}
            actions={{
              onChangeType: () => canEdit && setPicker({ forTriggers: isTrigger, replaceKey: r.key }),
              onValueChange: (value) => updateRow(r.key, (x) => ({ ...x, value })),
              onProhibitedChange: (prohibited) => updateRow(r.key, (x) => ({ ...x, prohibited })),
              onActiveChange: (active) => {
                updateRow(r.key, (x) => ({ ...x, active }));
                setErrors((e) => without(e, 'triggers', 'actions'));
              },
              onMove: (delta) => moveRow(r.key, delta),
              onRemove: () => removeRow(r.key),
            }}
          />
        ))
      );
    content = (
      <form
        className="rules-editor"
        onSubmit={(e) => {
          e.preventDefault();
          onSave();
        }}
      >
        {!isNew && !form.active ? <InfoBanner text={t('rules_editor_inactive_banner')} tone="warning" /> : null}

        <RuleEditorSection>
          <TextField
            label={t('rules_field_title')}
            placeholder={t('rules_field_title_placeholder')}
            leadingIcon="Title"
            value={form.title}
            onChange={(title) => updateForm((f) => ({ ...f, title }), 'title')}
            error={error('title')}
            disabled={!enabled}
            maxLength={MAX_TITLE_LENGTH + 50}
            labelBackground="var(--surface-container-low)"
          />
          {groups.length === 0 ? (
            <InfoBanner
              text={t('rules_no_groups')}
              tone={errors.group ? 'error' : 'info'}
              action={
                <Button variant="outlined" icon="CreateNewFolder" disabled={!enabled} onClick={() => setGroupDialog({ group: null, saving: false, error: null })}>
                  {t('rules_group_create')}
                </Button>
              }
            />
          ) : (
            <RuleGroupField
              groups={groups}
              selectedId={form.groupId}
              onSelect={(groupId) => updateForm((f) => ({ ...f, groupId }), 'group')}
              onNewGroup={() => !busy && setGroupDialog({ group: null, saving: false, error: null })}
              enabled={enabled}
              error={error('group')}
            />
          )}
          <TextArea
            label={t('rules_field_description')}
            leadingIcon="Notes"
            value={form.description}
            onChange={(description) => updateForm((f) => ({ ...f, description }), 'description')}
            error={error('description')}
            disabled={!enabled}
            rows={1}
            labelBackground="var(--surface-container-low)"
          />
          <SwitchRow title={t('rules_active_label')} supporting={t('rules_active_hint')} checked={form.active} onChange={(active) => updateForm((f) => ({ ...f, active }))} disabled={!enabled} />
        </RuleEditorSection>

        <RuleEditorSection title={t('rules_section_when')}>
          <MomentSelector selected={form.moment} onSelect={(moment: RuleTriggerMoment) => updateForm((f) => ({ ...f, moment }), 'moment')} enabled={enabled} error={error('moment')} />
          <SwitchRow
            title={t('rules_stop_processing_label')}
            supporting={t('rules_stop_processing_hint')}
            checked={form.stopProcessing}
            onChange={(stopProcessing) => updateForm((f) => ({ ...f, stopProcessing }))}
            disabled={!enabled}
          />
        </RuleEditorSection>

        <RuleEditorSection title={t('rules_section_triggers')}>
          <StrictSelector strict={form.strict} onChange={(strict) => updateForm((f) => ({ ...f, strict }))} enabled={enabled} />
          {rowList(form.triggers, true)}
          {errors.triggers ? <InfoBanner text={error('triggers')} tone="error" /> : null}
          <AddRowButton label={t('rules_add_trigger')} enabled={enabled} onClick={() => canEdit && setPicker({ forTriggers: true, replaceKey: null })} />
        </RuleEditorSection>

        <RuleEditorSection title={t('rules_section_actions')}>
          <span className="rules-hint">{t('rules_actions_hint')}</span>
          {rowList(form.actions, false)}
          {errors.actions ? <InfoBanner text={error('actions')} tone="error" /> : null}
          <AddRowButton label={t('rules_add_action')} enabled={enabled} onClick={() => canEdit && setPicker({ forTriggers: false, replaceKey: null })} />
        </RuleEditorSection>
        <button type="submit" hidden />
      </form>
    );
  }

  const currentPickerType = picker?.replaceKey != null ? [...form.triggers, ...form.actions].find((r) => r.key === picker.replaceKey)?.type ?? null : null;

  return (
    <Screen
      title={t(isNew ? 'rules_editor_title_new' : 'rules_editor_title_edit')}
      // Ctrl+Enter saves (web only, the same as the Save button).
      onSaveShortcut={isLoaded && !busy ? onSave : undefined}
      onClose={() => {
        if (!busy) goBack(navigate, paths.rules());
      }}
      actions={
        <>
          <Button variant="tonal" onClick={onSave} busy={saving} disabled={!isLoaded || busy} aria-label={saving ? t('common_saving') : undefined}>
            {t('common_save')}
          </Button>
          {savedRule ? (
            <OverflowMenu
              items={[
                {
                  label: t('rules_menu_test'),
                  icon: 'Science',
                  disabled: busy,
                  onClick: () => {
                    const rule = storedRuleOrWarn();
                    if (rule) navigate(paths.ruleTest({ ruleId: rule.id }));
                  },
                },
                {
                  label: t('rules_menu_apply'),
                  icon: 'AutoFixHigh',
                  disabled: busy,
                  onClick: () => {
                    const rule = storedRuleOrWarn();
                    if (rule) apply.begin(applyTargetForRule(rule));
                  },
                },
                { label: t('rules_menu_delete'), icon: 'DeleteOutline', danger: true, disabled: busy, onClick: () => setShowDelete(true) },
              ]}
            />
          ) : null}
        </>
      }
    >
      {content}

      {picker ? <RulePickerSheet forTriggers={picker.forTriggers} currentType={currentPickerType} onPick={onPick} onDismiss={() => setPicker(null)} /> : null}

      {groupDialog ? (
        <RuleGroupDialog state={groupDialog} existingTitles={groups.map((g) => g.title)} onDismiss={() => setGroupDialog((d) => (d?.saving ? d : null))} onSave={saveGroup} />
      ) : null}

      <RuleApplyDialogs apply={apply} />

      {blocker.state === 'blocked' && !busy ? (
        <ConfirmDialog
          title={t('rules_discard_title')}
          text={t('rules_discard_text')}
          confirmLabel={t('rules_discard_confirm')}
          dismissLabel={t('rules_keep_editing')}
          destructive
          onConfirm={() => blocker.proceed?.()}
          onDismiss={() => blocker.reset?.()}
        />
      ) : null}

      {showDelete && savedRule ? (
        <DeleteDialog
          title={t('rules_delete_title', savedRule.title)}
          text={t('rules_delete_text')}
          confirmLabel={t('common_delete')}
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
