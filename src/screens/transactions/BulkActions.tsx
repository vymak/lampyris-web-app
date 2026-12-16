/*
 * Bulk actions of the transaction table (web only): the contextual bar shown while rows are selected, and the dialog
 * that asks for the value, says what will happen, runs the change with progress (it can be stopped) and ends with a
 * summary listing what failed or was skipped and why.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { bulkFailures, type BulkChange, type BulkResult } from '@/domain/bulk';
import { FireflyError } from '@/domain/errors';
import type { Suggestion, TransactionGroup } from '@/domain/models';
import { displayTitle } from '@/domain/transactions';
import { useData } from '@/app/data';
import { Button, IconButton } from '@/ui/components/Buttons';
import { Dialog } from '@/ui/components/Dialogs';
import { AutocompleteField, SelectField, type AutocompleteItem } from '@/ui/components/Fields';
import { InfoBanner } from '@/ui/components/Cards';
import { errorMessage } from '@/ui/components/errors';
import { Icon, type IconName } from '@/ui/Icon';
import { language, t } from '@/i18n/i18n';
import { matching, mergeTags, parseTagInput } from '../editor/editorLogic';
import { budgetApplicableCount, bulkSummary, tagsOf, type BulkProblem, type BulkSummary } from './tableLogic';

export type BulkKind = 'category' | 'budget' | 'addTags' | 'removeTags' | 'delete';

const ACTIONS: { kind: BulkKind; label: string; icon: IconName }[] = [
  { kind: 'category', label: 'web_table_bulk_category', icon: 'Category' },
  { kind: 'budget', label: 'web_table_bulk_budget', icon: 'DonutLarge' },
  { kind: 'addTags', label: 'web_table_bulk_add_tags', icon: 'Sell' },
  { kind: 'removeTags', label: 'web_table_bulk_remove_tags', icon: 'LabelOff' },
  { kind: 'delete', label: 'common_delete', icon: 'DeleteOutline' },
];

/** The contextual bar: the count, the actions and "Zrušit výběr" (Esc does the same). */
export function BulkBar({ count, onAction, onClear }: { count: number; onAction: (kind: BulkKind) => void; onClear: () => void }) {
  return (
    <div className="txt-bulkbar" role="toolbar" aria-label={t('web_table_bulk_toolbar')}>
      <IconButton icon="Close" label={t('web_table_clear_selection')} onClick={onClear} tone="on-surface" />
      <span className="txt-bulkbar-count" aria-live="polite">
        {t('web_table_selected_count', count)}
      </span>
      <span className="grow" />
      <div className="txt-bulkbar-actions">
        {ACTIONS.map((a) => (
          <Button key={a.kind} variant={a.kind === 'delete' ? 'danger-text' : 'text'} icon={a.icon} onClick={() => onAction(a.kind)}>
            {t(a.label)}
          </Button>
        ))}
      </div>
    </div>
  );
}

type Phase = { name: 'input' } | { name: 'running'; finished: number; total: number; stopping: boolean } | { name: 'result'; summary: BulkSummary };

export interface BulkDialogProps {
  kind: BulkKind;
  /** The selected groups, in the order shown. */
  groups: TransactionGroup[];
  /** The run finished: what stays selected (failed, cancelled) and the ids that were done. Called once. */
  onFinished: (keepSelected: string[], doneIds: string[]) => void;
  /** Close the dialog (after the result or before the run). */
  onDismiss: () => void;
}

export function BulkDialog({ kind, groups, onFinished, onDismiss }: BulkDialogProps) {
  const source = useData();
  const [phase, setPhase] = useState<Phase>({ name: 'input' });
  const [change, setChange] = useState<BulkChange | null>(kind === 'category' ? { kind: 'category', categoryName: null } : kind === 'budget' ? { kind: 'budget', budgetId: null } : null);
  /** The server may have to create the category or tag: several requests at once could each create their own. */
  const [mayCreate, setMayCreate] = useState(true);
  const [budgetName, setBudgetName] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const deleting = kind === 'delete';
  const count = groups.length;
  const titles = useMemo(() => new Map(groups.map((g) => [g.id, displayTitle(g)])), [groups]);

  const run = async () => {
    const ids = groups.map((g) => g.id);
    const abort = new AbortController();
    controller.current = abort;
    setPhase({ name: 'running', finished: 0, total: ids.length, stopping: false });
    const options = {
      signal: abort.signal,
      ...((kind === 'category' || kind === 'addTags') && mayCreate ? { concurrency: 1 } : {}),
      onProgress: (finished: number, total: number) => setPhase((p) => (p.name === 'running' ? { ...p, finished, total } : p)),
    };
    let result: BulkResult;
    try {
      result = deleting ? await source.firefly.deleteTransactions(ids, options) : await source.firefly.updateTransactions(ids, change!, options);
    } catch (e) {
      // The repositories report per group; this is a failure before any group ran.
      const error = e instanceof FireflyError ? e : new FireflyError('server', e instanceof Error ? e.message : String(e), 0);
      result = { items: ids.map((id) => ({ id, status: 'failed' as const, error })) };
    }
    const summary = bulkSummary(result, (id) => titles.get(id) ?? id);
    onFinished(summary.keepSelected, result.items.filter((i) => i.status === 'done').map((i) => i.id));
    setPhase({ name: 'result', summary });
    if (bulkFailures(result).length) console.warn('Bulk edit failures', bulkFailures(result).map((f) => `${f.id}: ${f.error?.message}`));
  };

  const stop = () => {
    controller.current?.abort();
    setPhase((p) => (p.name === 'running' ? { ...p, stopping: true } : p));
  };

  if (phase.name === 'running') {
    const percent = phase.total ? Math.round((phase.finished / phase.total) * 100) : 0;
    return (
      <Dialog title={deleting ? t('web_table_bulk_delete_title', count) : t(ACTIONS.find((a) => a.kind === kind)!.label)} onDismiss={() => undefined} blocking narrow actions={
        <Button variant="text" onClick={stop} disabled={phase.stopping}>
          {t('web_table_bulk_stop')}
        </Button>
      }>
        <div className="stack gap-12">
          <div
            className="txt-progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={phase.total}
            aria-valuenow={phase.finished}
            aria-label={t('web_table_bulk_progress', phase.finished, phase.total)}
          >
            <div className="txt-progress-bar" style={{ width: `${percent}%` }} />
          </div>
          <span className="body-medium on-surface">{t('web_table_bulk_progress', phase.finished, phase.total)}</span>
          {phase.stopping ? <span className="body-small">{t('web_table_bulk_stopping')}</span> : null}
        </div>
      </Dialog>
    );
  }

  if (phase.name === 'result') return <ResultDialog summary={phase.summary} deleting={deleting} onDismiss={onDismiss} />;

  if (deleting) {
    return (
      <Dialog
        title={t('web_table_bulk_delete_title', count)}
        icon="DeleteOutline"
        destructive
        narrow
        onDismiss={onDismiss}
        actions={
          <>
            <Button variant="text" onClick={onDismiss} data-skip-focus>
              {t('common_cancel')}
            </Button>
            <Button variant="danger-text" onClick={() => void run()}>
              {t('common_delete')}
            </Button>
          </>
        }
      >
        <div className="stack gap-12">
          <span>{t('web_table_bulk_delete_text')}</span>
          <span>{t('web_table_bulk_delete_one_by_one')}</span>
        </div>
      </Dialog>
    );
  }

  const action = ACTIONS.find((a) => a.kind === kind)!;
  const removal =
    change?.kind === 'category' && !change.categoryName ? 'web_table_bulk_category_remove' : change?.kind === 'budget' && !change.budgetId ? 'web_table_bulk_budget_remove' : null;
  return (
    <Dialog
      title={t(action.label)}
      icon={action.icon}
      form
      onDismiss={onDismiss}
      actions={
        <>
          <Button variant="text" onClick={onDismiss}>
            {t('common_cancel')}
          </Button>
          {/* An empty field clears it in every transaction: the button must not just say "Apply". */}
          <Button variant={removal ? 'danger-text' : 'text'} onClick={() => void run()} disabled={!change}>
            {t(removal ?? 'common_apply')}
          </Button>
        </>
      }
    >
      <div className="stack gap-16">
        {kind === 'category' ? <CategoryInput onChange={(next, known) => { setChange(next); setMayCreate(!known); }} /> : null}
        {kind === 'budget' ? (
          <BudgetInput
            onChange={(id, name) => {
              setChange({ kind: 'budget', budgetId: id });
              setBudgetName(name);
            }}
          />
        ) : null}
        {kind === 'addTags' ? <AddTagsInput onChange={(tags, known) => { setChange(tags.length ? { kind: 'addTags', tags } : null); setMayCreate(!known); }} /> : null}
        {kind === 'removeTags' ? <RemoveTagsInput groups={groups} onChange={(tags) => setChange(tags.length ? { kind: 'removeTags', tags } : null)} /> : null}
        <WhatHappens change={change} kind={kind} groups={groups} budgetName={budgetName} />
        <span className="body-small on-surface-variant">{t('web_table_bulk_one_by_one')}</span>
      </div>
    </Dialog>
  );
}

/** The sentence that says what Apply will do. */
function WhatHappens({ change, kind, groups, budgetName }: { change: BulkChange | null; kind: BulkKind; groups: TransactionGroup[]; budgetName: string | null }) {
  const count = groups.length;
  const quoted = (tags: string[]) => tags.map((tag) => (language() === 'cs' ? `„${tag}“` : `“${tag}”`)).join(', ');
  let text: string;
  let note: string | null = null;
  if (!change) {
    text = kind === 'removeTags' ? t('web_table_bulk_remove_tags_pick') : t('web_table_bulk_tags_empty');
  } else {
    switch (change.kind) {
      case 'category':
        text = change.categoryName ? t('web_table_bulk_category_text', change.categoryName, count) : t('web_table_bulk_category_remove_text', count);
        break;
      case 'budget': {
        const applicable = budgetApplicableCount(groups);
        text = change.budgetId ? t('web_table_bulk_budget_text', budgetName ?? change.budgetId, applicable, count) : t('web_table_bulk_budget_remove_text', applicable, count);
        note = t('web_table_bulk_budget_note');
        break;
      }
      case 'addTags':
        text = t('web_table_bulk_add_tags_text', quoted(change.tags), count);
        break;
      case 'removeTags':
        text = t('web_table_bulk_remove_tags_text', quoted(change.tags), count);
        break;
    }
  }
  return <InfoBanner icon="Info" text={note ? <>{text} <strong>{note}</strong></> : text} />;
}

function useAll(load: () => Promise<Suggestion[]>): Suggestion[] | null {
  const [items, setItems] = useState<Suggestion[] | null>(null);
  const loadRef = useRef(load);
  useEffect(() => {
    let alive = true;
    loadRef.current().then(
      (list) => alive && setItems(list),
      () => alive && setItems([]),
    );
    return () => {
      alive = false;
    };
  }, []);
  return items;
}

const filterSuggestions = (all: Suggestion[] | null, query: string, icon: IconName): AutocompleteItem[] => {
  const q = query.trim().toLowerCase();
  return (all ?? [])
    .filter((s) => !q || s.name.toLowerCase().includes(q))
    .slice(0, 30)
    .map((s) => ({ key: s.id ?? s.name, label: s.name, icon }));
};

function CategoryInput({ onChange }: { onChange: (change: BulkChange, known: boolean) => void }) {
  const source = useData();
  const all = useAll(() => source.firefly.autocompleteCategories(''));
  const [text, setText] = useState('');
  const update = (value: string) => {
    setText(value);
    const name = matching(all ?? [], value, (s) => s.name)?.name ?? value.trim();
    onChange({ kind: 'category', categoryName: name || null }, (all ?? []).some((s) => s.name === name));
  };
  const isNew = text.trim() !== '' && all !== null && !matching(all, text, (s) => s.name);
  return (
    <AutocompleteField
      label={t('common_category')}
      value={text}
      onChange={update}
      suggest={async (q) => filterSuggestions(all, q, 'Category')}
      onSelect={(item) => update(item.label)}
      leadingIcon="Category"
      labelBackground="var(--surface-container-high)"
      supportingText={isNew ? t('web_table_new_category') : undefined}
      autoFocus
    />
  );
}

function BudgetInput({ onChange }: { onChange: (id: string | null, name: string | null) => void }) {
  const source = useData();
  const all = useAll(() => source.firefly.autocompleteBudgets(''));
  const [value, setValue] = useState('');
  const budgets = (all ?? []).filter((b): b is Suggestion & { id: string } => b.id !== null);
  return (
    <SelectField
      label={t('common_budget')}
      value={value}
      onChange={(v) => {
        setValue(v);
        onChange(v || null, budgets.find((b) => b.id === v)?.name ?? null);
      }}
      options={budgets.map((b) => ({ value: b.id, label: b.name }))}
      placeholder={t('common_no_budget')}
      leadingIcon="DonutLarge"
      labelBackground="var(--surface-container-high)"
    />
  );
}

function AddTagsInput({ onChange }: { onChange: (tags: string[], known: boolean) => void }) {
  const source = useData();
  // Every tag: the autocomplete gives only the first 20.
  const all = useAll(async () => (await source.firefly.tags()).map((tag) => ({ id: tag.id, name: tag.name })));
  const [tags, setTags] = useState<string[]>([]);
  const [text, setText] = useState('');
  const set = (next: string[]) => {
    setTags(next);
    onChange(next, next.every((tag) => (all ?? []).some((s) => s.name === tag)));
  };
  const add = (values: string[]) => {
    set(mergeTags(tags, values.map((v) => matching(all ?? [], v, (s) => s.name)?.name ?? v)));
    setText('');
  };
  return (
    <div className="stack gap-8">
      <div
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.defaultPrevented && text.trim()) {
            e.preventDefault();
            add(parseTagInput(text));
          }
        }}
      >
        <AutocompleteField
          label={t('editor_tags_placeholder')}
          value={text}
          onChange={(v) => (v.includes(',') ? add(parseTagInput(v)) : setText(v))}
          suggest={async (q) => filterSuggestions(all, q, 'Sell').filter((s) => !tags.some((tag) => tag.toLowerCase() === s.label.toLowerCase()))}
          onSelect={(item) => add([item.label])}
          leadingIcon="Sell"
          labelBackground="var(--surface-container-high)"
          supportingText={t('editor_tags_hint')}
          autoCapitalize="none"
          autoFocus
        />
      </div>
      {tags.length ? (
        <div className="lp-chips">
          {tags.map((tag) => (
            <button key={tag} type="button" className="lp-chip has-icon" onClick={() => set(tags.filter((x) => x !== tag))} aria-label={t('editor_remove_tag', tag)}>
              <Icon icon="Sell" size={18} />
              {tag}
              <Icon icon="Close" size={18} />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function RemoveTagsInput({ groups, onChange }: { groups: TransactionGroup[]; onChange: (tags: string[]) => void }) {
  const present = useMemo(() => tagsOf(groups, language()), [groups]);
  const [picked, setPicked] = useState<string[]>([]);
  if (present.length === 0) return <span className="body-medium">{t('web_table_bulk_remove_tags_none')}</span>;
  return (
    <div className="lp-chips" role="group" aria-label={t('common_tags')}>
      {present.map((tag) => {
        const on = picked.includes(tag);
        return (
          <button
            key={tag}
            type="button"
            className={`lp-chip has-icon${on ? ' selected' : ''}`}
            aria-pressed={on}
            onClick={() => {
              const next = on ? picked.filter((x) => x !== tag) : [...picked, tag];
              setPicked(next);
              onChange(next);
            }}
          >
            <Icon icon={on ? 'Check' : 'Sell'} size={18} />
            {tag}
          </button>
        );
      })}
    </div>
  );
}

function reasonText(problem: BulkProblem): string {
  switch (problem.reason) {
    case 'failed':
      return problem.error ? errorMessage(problem.error) : t('common_error_generic');
    case 'noWithdrawal':
      return t('web_table_reason_no_withdrawal');
    case 'alreadyDeleted':
      return t('web_table_reason_already_deleted');
    case 'cancelled':
      return t('web_table_reason_cancelled');
  }
}

function ResultDialog({ summary, deleting, onDismiss }: { summary: BulkSummary; deleting: boolean; onDismiss: () => void }) {
  const lines: [string, number, string][] = [
    [deleting ? 'web_table_result_deleted' : 'web_table_result_done', summary.done, 'c-income'],
    ['web_table_result_unchanged', summary.unchanged, ''],
    ['web_table_result_skipped', summary.skipped, ''],
    ['web_table_result_failed', summary.failed, 'c-expense'],
    ['web_table_result_cancelled', summary.cancelled, ''],
  ];
  return (
    <Dialog
      title={t(deleting ? 'web_table_bulk_delete_result_title' : 'web_table_bulk_result_title')}
      icon={summary.failed ? 'ErrorOutline' : 'TaskAlt'}
      destructive={summary.failed > 0}
      onDismiss={onDismiss}
      actions={
        <Button variant="text" onClick={onDismiss}>
          {t('common_close')}
        </Button>
      }
    >
      <div className="stack gap-12 on-surface">
        <ul className="txt-result-counts" aria-label={t(deleting ? 'web_table_bulk_delete_result_title' : 'web_table_bulk_result_title')}>
          {lines
            .filter(([key, n]) => n > 0 || key === 'web_table_result_done' || key === 'web_table_result_deleted')
            .map(([key, n, tone]) => (
              <li key={key} className={tone}>
                {t(key, n)}
              </li>
            ))}
        </ul>
        {summary.problems.length ? (
          <section className="stack gap-8">
            <h3 className="title-small" style={{ margin: 0 }}>
              {t('web_table_result_problems')}
            </h3>
            <ul className="txt-result-problems">
              {summary.problems.map((p) => (
                <li key={p.id} className={p.reason === 'failed' ? 'failed' : ''}>
                  <Icon icon={p.reason === 'failed' ? 'ErrorOutline' : 'Info'} size={18} />
                  <span>
                    <strong>{p.title}</strong>: {reasonText(p)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {summary.keepSelected.length ? <span className="body-small on-surface-variant">{t('web_table_result_kept_selected')}</span> : null}
      </div>
    </Dialog>
  );
}
