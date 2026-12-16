/*
 * "Propojit s jinou transakcí" (Android: LinkEditor.kt + LinkEditorDialog.kt) as a full-screen dialog over the
 * transaction detail: link type, the resulting sentence with "Prohodit směr", this transaction's split (split
 * transactions), the other transaction (search, the most recent ones for a blank text, or the picked one with its
 * split) and an optional note. Close and "Propojit" sit in its top bar; it cannot be closed while the link is created.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { LinkType, Page, TransactionGroup, TransactionLink } from '@/domain/models';
import { pageHasMore } from '@/domain/models';
import { isFireflyError, writeOutcomeUnknown } from '@/domain/errors';
import { displayTitle, groupDate, groupType, isSplit, mergePage, totalAmount } from '@/domain/transactions';
import { useData } from '@/app/data';
import { useIsDesktop } from '@/ui/useMediaQuery';
import { Button, IconButton } from '@/ui/components/Buttons';
import { Card, InfoBanner } from '@/ui/components/Cards';
import { Chip, TextArea, TextField } from '@/ui/components/Fields';
import { MoneyText } from '@/ui/components/Money';
import { TransactionListItem, TransactionTypeIcon } from '@/ui/components/TransactionList';
import { errorMessage } from '@/ui/components/errors';
import { Icon } from '@/ui/Icon';
import { formatDate } from '@/format/date';
import { dateOf } from '@/lib/dates';
import { t } from '@/i18n/i18n';
import {
  MAX_LINK_NOTES, defaultLinkTypeId, editorAlreadyLinked, editorCanCreate, editorCanSwap, editorDirection, editorOwnSplit,
  editorTargetSplit, editorType, initialSplit, isAlreadyLinkedError, linkEndpoints, linkSentence, linkTypeName,
  reversedDirection, sortLinkTypes, type LinkDirection, type LinkEditorModel, type LinkRow, type LinkTarget,
} from './links';
import { splitNumberOf } from './attachments';

const SEARCH_DEBOUNCE_MS = 400;

type Load<T> = { status: 'loading' } | { status: 'success'; data: T } | { status: 'error'; error: unknown };

export interface LinkEditorDialogProps {
  ownGroup: TransactionGroup;
  /** Links of this transaction, to refuse a second link between the same two splits. */
  existingLinks: TransactionLink[];
  linkTypes: () => Promise<LinkType[]>;
  /** The link was created; the caller closes the editor and shows the new row. */
  onCreated: (row: LinkRow) => void;
  onClose: () => void;
  /** Creating failed in a way the server may still have stored it (e.g. a timeout); the caller reloads the links. */
  onWriteOutcomeUnknown: () => void;
}

export function LinkEditorDialog({ ownGroup, existingLinks, linkTypes, onCreated, onClose, onWriteOutcomeUnknown }: LinkEditorDialogProps) {
  const source = useData();
  const [types, setTypes] = useState<Load<LinkType[]>>({ status: 'loading' });
  const [typesAttempt, setTypesAttempt] = useState(0);
  const [typeId, setTypeId] = useState<string | null>(null);
  const [manualDirection, setManualDirection] = useState<LinkDirection | null>(null);
  const [ownJournalId, setOwnJournalId] = useState(ownGroup.splits[0].journalId);
  const [query, setQuery] = useState('');
  const [applied, setApplied] = useState('');
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [results, setResults] = useState<Load<TransactionGroup[]>>({ status: 'loading' });
  const [searching, setSearching] = useState(false);
  const [moreResults, setMoreResults] = useState(false);
  const [target, setTarget] = useState<LinkTarget | null>(null);
  const [notes, setNotes] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const ownRef = useRef(ownGroup);
  ownRef.current = ownGroup;
  const pickSeq = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);

  const model: LinkEditorModel = {
    ownGroup,
    ownJournalId,
    existingLinks,
    types: types.status === 'success' ? types.data : null,
    typeId,
    manualDirection,
    target,
  };
  const type = editorType(model);
  const direction = editorDirection(model);
  const canCreate = editorCanCreate(model, creating);
  const alreadyLinked = editorAlreadyLinked(model);

  // ---- Close (Escape too), body scroll lock ----
  const closeRef = useRef(() => {});
  closeRef.current = () => {
    if (!creating) onClose();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, []);

  // ---- This transaction was reloaded meanwhile: keep the chosen split when it still exists ----
  useEffect(() => {
    if (!ownGroup.splits.some((s) => s.journalId === ownJournalId)) setOwnJournalId(ownGroup.splits[0].journalId);
  }, [ownGroup, ownJournalId]);

  // ---- Link types ----
  useEffect(() => {
    let cancelled = false;
    setTypes({ status: 'loading' });
    linkTypes().then(
      (loaded) => {
        if (cancelled) return;
        const sorted = sortLinkTypes(loaded);
        setTypes({ status: 'success', data: sorted });
        setTypeId((current) => (current && sorted.some((x) => x.id === current) ? current : defaultLinkTypeId(sorted)));
      },
      (e: unknown) => {
        if (!cancelled) setTypes({ status: 'error', error: e });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [linkTypes, typesAttempt]);

  // ---- Search: a blank text shows the most recent transactions right away; typed text waits for a pause ----
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === applied) return;
    const timer = window.setTimeout(() => setApplied(trimmed), trimmed ? SEARCH_DEBOUNCE_MS : 0);
    return () => window.clearTimeout(timer);
  }, [query, applied]);

  useEffect(() => {
    let cancelled = false;
    setSearching(true);
    setResults((r) => (r.status === 'error' ? { status: 'loading' } : r));
    const find: Promise<Page<TransactionGroup>> = applied ? source.firefly.searchTransactions(applied, 1) : source.firefly.transactions(1);
    find.then(
      (page) => {
        if (cancelled) return;
        const own = ownRef.current;
        // A page may hold a split group twice (pages count splits); this transaction itself only when it has
        // several splits (two of them can be linked).
        const groups = mergePage([], page.items).filter((g) => g.id !== own.id || isSplit(own));
        setResults({ status: 'success', data: groups });
        setMoreResults(pageHasMore(page));
        setSearching(false);
      },
      (e: unknown) => {
        if (cancelled) return;
        setResults({ status: 'error', error: e });
        setMoreResults(false);
        setSearching(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [applied, searchAttempt, source]);

  // ---- Picked transaction ----
  const pick = (group: TransactionGroup) => {
    if (creating) return;
    const n = ++pickSeq.current;
    setError(null);
    if (group.id === ownGroup.id) {
      // Another split of this transaction: already loaded in full.
      setTarget({ group: ownGroup, journalId: initialSplit(ownGroup, null, ownJournalId), loading: false, error: null });
      return;
    }
    // A search result may hold only the matching splits: load the whole group.
    const preferred = group.splits.length === 1 ? group.splits[0].journalId : null;
    setTarget({ group, journalId: null, loading: true, error: null });
    source.firefly.transaction(group.id).then(
      (full) => {
        if (n === pickSeq.current) setTarget({ group: full, journalId: initialSplit(full, preferred, null), loading: false, error: null });
      },
      (e: unknown) => {
        if (n === pickSeq.current) setTarget((prev) => (prev ? { ...prev, loading: false, error: e } : prev));
      },
    );
  };

  const clearTarget = () => {
    if (creating) return;
    pickSeq.current++;
    setTarget(null);
    setError(null);
  };

  const chooseOwnSplit = (journalId: string) => {
    if (creating) return;
    setOwnJournalId(journalId);
    // A split cannot be linked to itself (two splits of this transaction can).
    setTarget((prev) => (prev && prev.journalId === journalId ? { ...prev, journalId: null } : prev));
    setError(null);
  };

  const chooseTargetSplit = (journalId: string) => {
    if (!target || creating || target.loading || journalId === ownJournalId) return;
    setTarget({ ...target, journalId });
    setError(null);
  };

  // ---- Create ----
  const create = () => {
    if (!canCreate || !type || !target) return;
    const own = editorOwnSplit(model);
    const other = editorTargetSplit(model);
    if (!own || !other) return;
    const otherGroup = target.group;
    const [inward, outward] = linkEndpoints(direction, own.journalId, other.journalId);
    setCreating(true);
    setError(null);
    source.extras.createLink(type.id, inward, outward, notes.trim() || null).then(
      (link) => {
        setCreating(false);
        onCreated({
          id: link.id,
          link,
          type,
          direction: link.inwardJournalId === own.journalId ? 'OUTWARD' : 'INWARD',
          ownJournalId: own.journalId,
          otherGroup,
          otherSplit: other,
        });
      },
      (e: unknown) => {
        setCreating(false);
        setError(e);
        // A failure is shown at the top, wherever the user had scrolled to.
        scroller.current?.scrollTo({ top: 0, behavior: 'smooth' });
        if (isFireflyError(e) && writeOutcomeUnknown(e)) onWriteOutcomeUnknown();
      },
    );
  };

  const enabled = !creating;
  const desktop = useIsDesktop();
  const title = t('tx_link_editor_title');

  return createPortal(
    <div
      ref={scroller}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'var(--surface)', overflowY: 'auto', color: 'var(--on-surface)' }}
    >
      <header className="lp-topbar">
        <div className="lp-topbar-inner">
          {desktop ? null : <IconButton className="lp-topbar-nav" icon="Close" label={t('common_close')} tone="on-surface" onClick={() => closeRef.current()} disabled={creating} />}
          <div className="lp-topbar-title">
            <h1>{title}</h1>
          </div>
          <div className="lp-topbar-actions" style={{ paddingRight: 8 }}>
            <Button variant="tonal" onClick={create} disabled={!canCreate} busy={creating} aria-label={creating ? t('common_saving') : undefined}>
              {t('tx_link_editor_create')}
            </Button>
            {desktop ? <IconButton icon="Close" label={t('common_close')} tone="on-surface" onClick={() => closeRef.current()} disabled={creating} /> : null}
          </div>
        </div>
      </header>
      <div style={{ height: 4 }}>{creating ? <div className="lp-linear-progress" /> : null}</div>

      <div className="lp-content" style={{ paddingTop: 4, paddingBottom: 32 }}>
        <div className="stack gap-12">
          {error ? (
            <InfoBanner tone="error" text={isAlreadyLinkedError(error) ? t('tx_link_error_already_linked') : errorMessage(error)} />
          ) : null}

          <EditorSection title={t('tx_link_editor_type')}>
            {types.status === 'loading' ? (
              <div className="row" style={{ height: 48 }}>
                <span className="lp-spinner" style={{ width: 24, height: 24, borderWidth: 3 }} aria-label={t('common_loading')} />
              </div>
            ) : types.status === 'error' ? (
              <div className="row gap-8">
                <span className="body-medium c-error grow">
                  {t('tx_link_editor_types_error')} {errorMessage(types.error)}
                </span>
                <Button variant="text" onClick={() => setTypesAttempt((a) => a + 1)}>{t('common_retry')}</Button>
              </div>
            ) : (
              <div className="lp-chips" role="group" aria-label={t('tx_link_editor_type')}>
                {types.data.map((x) => (
                  <Chip
                    key={x.id}
                    label={linkTypeName(x)}
                    selected={x.id === typeId}
                    disabled={!enabled}
                    onClick={() => {
                      setTypeId(x.id);
                      setError(null);
                    }}
                  />
                ))}
              </div>
            )}
          </EditorSection>

          {type ? (
            <SentencePreview
              sentence={t(
                'tx_link_sentence_with_other',
                linkSentence(type, direction, splitNumberOf(ownGroup, ownJournalId)),
                targetName(model),
              )}
              canSwap={editorCanSwap(model)}
              enabled={enabled}
              onSwap={() => {
                setManualDirection(reversedDirection(direction));
                setError(null);
              }}
            />
          ) : null}

          {isSplit(ownGroup) ? (
            <EditorSection title={t('tx_link_editor_own_split')}>
              <SplitChooser group={ownGroup} selectedId={ownJournalId} excludedId={null} enabled={enabled} onChoose={chooseOwnSplit} name="own-split" />
            </EditorSection>
          ) : null}

          {target == null ? (
            <>
              <div>
                <h3 className="title-small on-surface-variant" style={{ margin: '4px 0 8px 16px' }}>
                  {t('tx_link_editor_transaction')}
                </h3>
                <TextField
                  value={query}
                  onChange={setQuery}
                  placeholder={t('tx_link_editor_search')}
                  aria-label={t('tx_link_editor_search')}
                  leadingIcon="Search"
                  disabled={!enabled}
                  enterKeyHint="search"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      setApplied(query.trim());
                      e.currentTarget.blur();
                    }
                  }}
                  trailing={query ? <IconButton icon="Close" label={t('common_clear')} onClick={() => setQuery('')} /> : undefined}
                />
                <div style={{ height: 4, padding: '0 16px', marginTop: 4 }}>{searching ? <div className="lp-linear-progress" /> : null}</div>
              </div>
              <SearchResults
                results={results}
                blankQuery={query.trim() === ''}
                moreResults={moreResults}
                onPick={pick}
                onRetry={() => setSearchAttempt((a) => a + 1)}
              />
            </>
          ) : (
            <>
              <TargetSection
                target={target}
                ownGroup={ownGroup}
                ownJournalId={ownJournalId}
                enabled={enabled}
                onChange={clearTarget}
                onRetry={() => pick(target.group)}
                onChooseSplit={chooseTargetSplit}
              />
              {alreadyLinked && !(error && isAlreadyLinkedError(error)) ? <InfoBanner tone="warning" text={t('tx_link_error_already_linked')} /> : null}
              <TextArea
                label={t('tx_link_editor_notes')}
                placeholder={t('common_optional')}
                value={notes}
                onChange={(v) => setNotes(v.slice(0, MAX_LINK_NOTES))}
                disabled={!enabled}
                rows={3}
              />
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Name of the other transaction in the sentence: "…" until one is picked. */
function targetName(m: LinkEditorModel): string {
  const target = m.target;
  if (!target) return t('tx_link_other_placeholder');
  const split = editorTargetSplit(m);
  const title = isSplit(target.group) && split ? split.description.trim() || displayTitle(target.group) : displayTitle(target.group);
  return title.trim() || t('tx_detail_no_description');
}

/** A tonal block with a heading, like the editors' form sections. */
function EditorSection({ title, trailing, children }: { title: string; trailing?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <div className="stack gap-12">
        <div className="row">
          <h3 className="title-small on-surface-variant grow" style={{ margin: 0 }}>{title}</h3>
          {trailing}
        </div>
        {children}
      </div>
    </Card>
  );
}

function SentencePreview({ sentence, canSwap, enabled, onSwap }: { sentence: string; canSwap: boolean; enabled: boolean; onSwap: () => void }) {
  return (
    <div className="stack gap-8" style={{ padding: 16, borderRadius: 'var(--shape-lg)', background: 'var(--secondary-container)', color: 'var(--on-secondary-container)' }}>
      <div className="row gap-12">
        <Icon icon="Link" />
        <span className="body-large grow" aria-live="polite" style={{ overflowWrap: 'anywhere' }}>{sentence}</span>
      </div>
      {canSwap ? (
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button variant="outlined" icon="SwapVert" disabled={!enabled} onClick={onSwap}>
            {t('tx_link_editor_swap')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function SearchResults({
  results,
  blankQuery,
  moreResults,
  onPick,
  onRetry,
}: {
  results: Load<TransactionGroup[]>;
  blankQuery: boolean;
  moreResults: boolean;
  onPick: (g: TransactionGroup) => void;
  onRetry: () => void;
}) {
  if (results.status === 'loading') {
    return (
      <div className="row" style={{ height: 160, justifyContent: 'center' }} aria-busy="true">
        <span className="lp-spinner" />
        <span className="sr-only">{t('common_loading')}</span>
      </div>
    );
  }
  if (results.status === 'error') {
    return (
      <div className="stack gap-12" style={{ padding: 24, alignItems: 'center', textAlign: 'center' }} role="alert">
        <span className="title-small">{t('tx_link_editor_results_error')}</span>
        <span className="body-medium on-surface-variant">{errorMessage(results.error)}</span>
        <Button variant="tonal" onClick={onRetry}>{t('common_retry')}</Button>
      </div>
    );
  }
  if (results.data.length === 0) {
    return (
      <div className="stack gap-12 on-surface-variant" style={{ padding: '40px 24px', alignItems: 'center', textAlign: 'center' }}>
        <Icon icon="SearchOff" />
        <span className="body-large">{t('common_empty_search')}</span>
      </div>
    );
  }
  return (
    <div>
      <h3 className="title-small on-surface-variant" style={{ margin: '4px 16px 8px' }}>
        {t(blankQuery ? 'tx_link_editor_recent' : 'tx_link_editor_results')}
      </h3>
      <div className="lp-list">
        {results.data.map((g) => (
          <TransactionListItem key={g.id} group={g} showDate onClick={() => onPick(g)} />
        ))}
      </div>
      {moreResults ? (
        <p className="body-medium on-surface-variant" style={{ textAlign: 'center', margin: 0, padding: '16px 24px' }}>
          {t('tx_link_editor_more_results')}
        </p>
      ) : null}
    </div>
  );
}

/** The picked transaction ("Změnit" goes back to the search), its loading or error, and its split to link. */
function TargetSection({
  target,
  ownGroup,
  ownJournalId,
  enabled,
  onChange,
  onRetry,
  onChooseSplit,
}: {
  target: LinkTarget;
  ownGroup: TransactionGroup;
  ownJournalId: string;
  enabled: boolean;
  onChange: () => void;
  onRetry: () => void;
  onChooseSplit: (journalId: string) => void;
}) {
  const group = target.group;
  const type = groupType(group);
  return (
    <EditorSection
      title={t('tx_link_editor_selected')}
      trailing={<Button variant="text" disabled={!enabled} onClick={onChange}>{t('tx_link_editor_change')}</Button>}
    >
      <div className="row gap-16">
        <TransactionTypeIcon type={type} />
        <div className="grow stack" style={{ minWidth: 0 }}>
          <span className="body-large clamp-2" style={{ overflowWrap: 'anywhere' }}>{displayTitle(group).trim() || t('tx_detail_no_description')}</span>
          <span className="body-medium on-surface-variant">{formatDate(dateOf(groupDate(group)))}</span>
        </div>
        <MoneyText amount={totalAmount(group)} currency={group.splits[0].currency} type={type} className="body-large" />
      </div>
      {target.loading ? <div className="lp-linear-progress" aria-label={t('common_loading')} /> : null}
      {!target.loading && target.error ? (
        <div className="row gap-8">
          <span className="body-medium c-error grow">
            {t('tx_link_editor_target_error')} {errorMessage(target.error)}
          </span>
          <Button variant="text" disabled={!enabled} onClick={onRetry}>{t('common_retry')}</Button>
        </div>
      ) : null}
      {!target.loading && !target.error && isSplit(group) ? (
        <>
          <span className="label-large on-surface-variant">{t('tx_link_editor_target_split')}</span>
          <SplitChooser
            group={group}
            selectedId={target.journalId}
            // Two splits of this transaction can be linked, a split with itself cannot.
            excludedId={group.id === ownGroup.id ? ownJournalId : null}
            enabled={enabled}
            onChoose={onChooseSplit}
            name="target-split"
          />
        </>
      ) : null}
    </EditorSection>
  );
}

/** Radio list of the splits of [group]: number, description and amount; [excludedId] is shown disabled. */
function SplitChooser({
  group,
  selectedId,
  excludedId,
  enabled,
  onChoose,
  name,
}: {
  group: TransactionGroup;
  selectedId: string | null;
  excludedId: string | null;
  enabled: boolean;
  onChoose: (journalId: string) => void;
  name: string;
}) {
  return (
    <div role="radiogroup" className="stack">
      {group.splits.map((split, index) => {
        const excluded = split.journalId === excludedId;
        const rowEnabled = enabled && !excluded;
        return (
          <label
            key={split.journalId}
            className="lp-list-item plain"
            style={{ padding: '6px 4px', gap: 12, minHeight: 56, cursor: rowEnabled ? 'pointer' : 'default', opacity: excluded ? 0.5 : 1 }}
          >
            <input
              type="radio"
              className="lp-radio"
              name={name}
              checked={split.journalId === selectedId}
              disabled={!rowEnabled}
              onChange={() => onChoose(split.journalId)}
            />
            <span className="lp-list-item-text">
              <span className="label-medium c-primary">{t('tx_detail_split_part', index + 1, group.splits.length)}</span>
              <span className="body-large clamp-2">{split.description.trim() || t('tx_detail_no_description')}</span>
            </span>
            <MoneyText amount={split.amount} currency={split.currency} type={split.type} className="body-medium" />
          </label>
        );
      })}
    </div>
  );
}
