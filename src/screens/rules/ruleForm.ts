/*
 * Form model of the rule editor and its pure logic (Android: ui/rules/RuleEditorModels.kt): conversion from/to the
 * domain model, local validation and the mapping of server field errors (FireflyError fieldErrors) to fields.
 */
import type { Rule, RuleDraft, RuleGroup, RuleTriggerMoment } from '@/domain/models';
import { t } from '@/i18n/i18n';
import { MAX_DESCRIPTION_LENGTH, MAX_TITLE_LENGTH } from './ruleCatalog';
import { normalizeAction, normalizeTrigger, validateAction, validateTrigger, valueErrorKey } from './ruleValues';

/**
 * One condition or one action of the form. [key] is a local id (stable list key, error target). [type] may be a key
 * the app does not know; it is sent back unchanged. [active] and [stopProcessing] are kept as loaded.
 */
export interface RuleItemRow {
  key: number;
  type: string;
  value: string;
  /** Triggers only: negation. */
  prohibited: boolean;
  active: boolean;
  stopProcessing: boolean;
}

export function row(key: number, type: string, value: string, extra: Partial<Omit<RuleItemRow, 'key' | 'type' | 'value'>> = {}): RuleItemRow {
  return { key, type, value, prohibited: false, active: true, stopProcessing: false, ...extra };
}

export interface RuleForm {
  title: string;
  groupId: string | null;
  description: string;
  active: boolean;
  /** true = all conditions must match. */
  strict: boolean;
  stopProcessing: boolean;
  moment: RuleTriggerMoment;
  triggers: RuleItemRow[];
  actions: RuleItemRow[];
}

export function emptyRuleForm(overrides: Partial<RuleForm> = {}): RuleForm {
  return {
    title: '',
    groupId: null,
    description: '',
    active: true,
    strict: true,
    stopProcessing: false,
    moment: 'store-journal',
    triggers: [],
    actions: [],
    ...overrides,
  };
}

/** A place in the form an error belongs to: a section or a row (`row:<key>`). */
export type RuleFieldKey = 'title' | 'group' | 'description' | 'moment' | 'triggers' | 'actions' | `row:${number}`;
export const rowField = (key: number): RuleFieldKey => `row:${key}`;

/** A field error: a local message (text key) or the server's text. */
export type RuleFieldError = { kind: 'local'; key: string } | { kind: 'server'; message: string };

export type RuleFieldErrors = Partial<Record<RuleFieldKey, RuleFieldError>>;

export const fieldErrorText = (e: RuleFieldError | null | undefined): string | null =>
  !e ? null : e.kind === 'local' ? t(e.key) : e.message;

const local = (key: string): RuleFieldError => ({ kind: 'local', key });

/** Builds the editor rows of a loaded rule; [nextKey] hands out the local row keys. */
export function ruleToForm(rule: Rule, nextKey: () => number): RuleForm {
  return {
    title: rule.title,
    groupId: rule.groupId,
    description: rule.description ?? '',
    active: rule.active,
    strict: rule.strict,
    stopProcessing: rule.stopProcessing,
    moment: rule.moment,
    triggers: rule.triggers.map((x) => ({ key: nextKey(), type: x.type, value: x.value, prohibited: x.prohibited, active: x.active, stopProcessing: x.stopProcessing })),
    actions: rule.actions.map((x) => ({ key: nextKey(), type: x.type, value: x.value, prohibited: false, active: x.active, stopProcessing: x.stopProcessing })),
  };
}

/**
 * The draft that is sent. EVERY row is sent in form order (also inactive ones and unknown keys), so the server's
 * error keys `triggers.N` / `actions.N` point at form row N. Values are normalized. The description is always sent
 * as the plain text of the form ("" clears it).
 */
export function formToDraft(form: RuleForm): RuleDraft {
  return {
    groupId: form.groupId ?? '',
    title: form.title.trim(),
    description: form.description.trim(),
    active: form.active,
    strict: form.strict,
    stopProcessing: form.stopProcessing,
    moment: form.moment,
    triggers: form.triggers.map((r) => ({
      type: r.type,
      value: normalizeTrigger(r.type, r.value),
      prohibited: r.prohibited,
      active: r.active,
      stopProcessing: r.stopProcessing,
    })),
    actions: form.actions.map((r) => ({
      type: r.type,
      value: normalizeAction(r.type, r.value),
      active: r.active,
      stopProcessing: r.stopProcessing,
    })),
  };
}

/** The full draft of an existing rule with its stored values (complete trigger and action lists). */
export function ruleToDraft(rule: Rule): RuleDraft {
  return {
    groupId: rule.groupId,
    title: rule.title,
    description: rule.description ?? '',
    active: rule.active,
    strict: rule.strict,
    stopProcessing: rule.stopProcessing,
    moment: rule.moment,
    triggers: rule.triggers,
    actions: rule.actions,
  };
}

/** Local validation of the whole form; empty = the form can be sent. */
export function validateRuleForm(form: RuleForm, groups: RuleGroup[]): RuleFieldErrors {
  const errors: RuleFieldErrors = {};
  const title = form.title.trim();
  if (!title) errors.title = local('rules_error_title_required');
  else if (title.length > MAX_TITLE_LENGTH) errors.title = local('rules_error_title_too_long');
  if (!form.groupId?.trim() || !groups.some((g) => g.id === form.groupId)) errors.group = local('rules_error_group_required');
  if (form.description.trim().length > MAX_DESCRIPTION_LENGTH) errors.description = local('rules_error_description_too_long');
  for (const r of form.triggers) {
    const e = validateTrigger(r.type, normalizeTrigger(r.type, r.value));
    if (e) errors[rowField(r.key)] = local(valueErrorKey(e));
  }
  for (const r of form.actions) {
    const e = validateAction(r.type, normalizeAction(r.type, r.value));
    if (e) errors[rowField(r.key)] = local(valueErrorKey(e));
  }
  if (!form.triggers.some((r) => r.active)) errors.triggers = local('rules_error_no_active_trigger');
  if (!form.actions.some((r) => r.active)) errors.actions = local('rules_error_no_active_action');
  return errors;
}

const ROW_ERROR_KEY = /^(triggers|actions)\.(\d+)(\..*)?$/;

/**
 * Maps the server's 422 field keys to form fields. [sent] is the form whose draft was sent (row N of the draft is
 * row N of the form). Returns the mapped errors and the messages that fit no field.
 */
export function mapServerErrors(fieldErrors: Record<string, string[]>, sent: RuleForm): { mapped: RuleFieldErrors; unmapped: string[] } {
  const mapped: RuleFieldErrors = {};
  const unmapped: string[] = [];
  for (const [field, messages] of Object.entries(fieldErrors)) {
    const message = messages.find((m) => m.trim());
    if (message === undefined) continue;
    let target: RuleFieldKey | null = null;
    switch (field) {
      // "Rule must have at least one trigger/action." is reported under title as well.
      case 'title': target = 'title'; break;
      case 'description': target = 'description'; break;
      case 'rule_group_id':
      case 'rule_group_title': target = 'group'; break;
      case 'trigger': target = 'moment'; break;
      case 'triggers': target = 'triggers'; break;
      case 'actions': target = 'actions'; break;
      default: {
        const m = ROW_ERROR_KEY.exec(field);
        if (m) {
          const isTrigger = m[1] === 'triggers';
          const rows = isTrigger ? sent.triggers : sent.actions;
          const r = rows[Number(m[2])];
          target = r ? rowField(r.key) : isTrigger ? 'triggers' : 'actions';
        }
      }
    }
    if (target === null) unmapped.push(message);
    else if (!(target in mapped)) mapped[target] = { kind: 'server', message };
  }
  return { mapped, unmapped };
}

/** Structural equality of two forms (unsaved changes). */
export function sameForm(a: RuleForm, b: RuleForm): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
