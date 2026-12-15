/*
 * The "Propojení" card of the transaction detail (Android: LinksCard.kt and the link part of
 * TransactionDetailViewModel.kt): every link of every split as a sentence from this transaction's side with the other
 * transaction's title, date and amount. A row opens the other transaction, its menu removes the link after a
 * confirmation; "Propojit s jinou transakcí" opens the link editor.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LinkType, TransactionGroup, TransactionLink } from '@/domain/models';
import { isAbort, isFireflyError } from '@/domain/errors';
import { useData } from '@/app/data';
import { Card } from '@/ui/components/Cards';
import { Button } from '@/ui/components/Buttons';
import { ConfirmDialog, OverflowMenu } from '@/ui/components/Dialogs';
import { MoneyText } from '@/ui/components/Money';
import { TransactionTypeIcon } from '@/ui/components/TransactionList';
import { useSnackbar } from '@/ui/components/Snackbar';
import { errorMessage } from '@/ui/components/errors';
import { formatDate } from '@/format/date';
import { dateOf } from '@/lib/dates';
import { t, tp } from '@/i18n/i18n';
import { fetchLinksOfGroup, linkRowComparator, linkSentence, otherTitle, ownSplitIndex, resolveLinkRows, type LinkRow } from './links';
import { splitNumberOf } from './attachments';

interface LinksState {
  status: 'loading' | 'success' | 'error';
  rows: LinkRow[] | null;
  error: unknown;
}

export interface LinksController {
  state: LinksState;
  deletingIds: Set<string>;
  /** All link types, cached for the screen (they change only by the site owner). */
  linkTypes: () => Promise<LinkType[]>;
  /** Reload (silently when rows are shown). */
  reload: () => void;
  /** Shows a link created in the editor right away; the change it emits reloads the links afterwards. */
  addRow: (row: LinkRow) => void;
  remove: (linkId: string) => void;
}

const isNotFound = (e: unknown) => isFireflyError(e) && e.kind === 'notFound';

/** The links of every split of [group], reloaded with every new load of the group. */
export function useTransactionLinks(group: TransactionGroup | undefined): LinksController {
  const source = useData();
  const snackbar = useSnackbar();
  const [state, setState] = useState<LinksState>({ status: 'loading', rows: null, error: null });
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  const [attempt, setAttempt] = useState(0);
  const typesCache = useRef<LinkType[] | null>(null);
  const seq = useRef(0);
  const groupRef = useRef(group);
  groupRef.current = group;

  const linkTypes = useCallback(async () => {
    if (typesCache.current) return typesCache.current;
    const types = await source.extras.linkTypes();
    typesCache.current = types;
    return types;
  }, [source]);

  /**
   * Link types for showing [links]: the cache, reloaded when a link has a type the cache does not know. A failure only
   * costs the phrases: such links read "je propojena s".
   */
  const typesFor = useCallback(
    async (links: TransactionLink[]) => {
      const cached = typesCache.current;
      if (links.length === 0) return cached ?? [];
      if (cached && links.every((l) => cached.some((ty) => ty.id === l.linkTypeId))) return cached;
      try {
        typesCache.current = await source.extras.linkTypes();
        return typesCache.current;
      } catch {
        return cached ?? [];
      }
    },
    [source],
  );

  useEffect(() => {
    if (!group) return;
    const n = ++seq.current;
    setState((prev) => (prev.rows ? prev : { status: 'loading', rows: null, error: null }));
    void (async () => {
      try {
        const links = await fetchLinksOfGroup(source.extras, group);
        const rows = await resolveLinkRows(source.extras, group, links, await typesFor(links));
        if (n === seq.current) setState({ status: 'success', rows, error: null });
      } catch (e) {
        if (n !== seq.current || isAbort(e)) return;
        // A background reload keeps the shown links; the transaction reload already reports connection problems.
        setState((prev) => (prev.rows ? prev : { status: 'error', rows: null, error: e }));
      }
    })();
  }, [group, attempt, source, typesFor]);

  const addRow = (row: LinkRow) => {
    const g = groupRef.current;
    if (!state.rows || !g) {
      setAttempt((a) => a + 1);
    } else {
      setState((prev) =>
        prev.rows ? { ...prev, rows: [...prev.rows.filter((r) => r.id !== row.id), row].sort(linkRowComparator(ownSplitIndex(g))) } : prev,
      );
    }
    snackbar.show(t('tx_link_created'));
  };

  const remove = (linkId: string) => {
    if (deletingIds.has(linkId)) return;
    setDeletingIds((prev) => new Set(prev).add(linkId));
    source.extras
      .deleteLink(linkId)
      .catch((e: unknown) => {
        // Already gone (deleted elsewhere, or with one of the transactions): the result is the same.
        if (!isNotFound(e)) throw e;
      })
      .then(() => {
        setState((prev) => (prev.rows ? { ...prev, rows: prev.rows.filter((r) => r.id !== linkId) } : prev));
        snackbar.show(t('tx_link_deleted'));
      })
      .catch((e: unknown) => snackbar.show(errorMessage(e)))
      .finally(() =>
        setDeletingIds((prev) => {
          const next = new Set(prev);
          next.delete(linkId);
          return next;
        }),
      );
  };

  return { state, deletingIds, linkTypes, reload: () => setAttempt((a) => a + 1), addRow, remove };
}

// ------------------------------------------------------------------------------------------ UI

function AddLinkButton({ enabled, outlined, onClick }: { enabled: boolean; outlined: boolean; onClick: () => void }) {
  return (
    <Button variant={outlined ? 'outlined' : 'text'} icon="AddLink" block={outlined} disabled={!enabled} onClick={onClick} style={outlined ? { height: 48 } : undefined}>
      {t('tx_links_add')}
    </Button>
  );
}

function LinkRowItem({
  row,
  group,
  deleting,
  enabled,
  onOpen,
  onDelete,
}: {
  row: LinkRow;
  group: TransactionGroup;
  deleting: boolean;
  enabled: boolean;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const title = otherTitle(row);
  const other = row.otherSplit;
  const otherSplitNumber = splitNumberOf(row.otherGroup, other.journalId);
  const details = [formatDate(dateOf(other.date)), otherSplitNumber != null ? t('tx_detail_split_part', otherSplitNumber, row.otherGroup.splits.length) : null]
    .filter(Boolean)
    .join(' · ');
  // A link between two splits of this transaction has nothing to open.
  const openable = row.otherGroup.id !== group.id;
  const content = (
    <>
      <span style={{ position: 'relative', width: 48, height: 48, flex: '0 0 48px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
        <TransactionTypeIcon type={other.type} size={40} />
        {deleting ? (
          <span className="lp-spinner" aria-hidden style={{ position: 'absolute', inset: 0, width: 48, height: 48, borderWidth: 3, borderColor: 'transparent', borderTopColor: 'var(--primary)' }} />
        ) : null}
      </span>
      <span className="lp-list-item-text">
        <span className="label-medium on-surface-variant clamp-2">{linkSentence(row.type, row.direction, splitNumberOf(group, row.ownJournalId))}</span>
        <span className="body-large clamp-2" style={{ overflowWrap: 'anywhere' }}>{t('tx_link_other_quoted', title)}</span>
        <span className="body-medium on-surface-variant row" style={{ gap: 0, minWidth: 0 }}>
          <span className="ellipsis">{details}&nbsp;·&nbsp;</span>
          <MoneyText amount={other.amount} currency={other.currency} type={other.type} />
        </span>
        {deleting ? <span className="sr-only">{t('tx_link_deleting')}</span> : null}
        {row.link.notes?.trim() ? (
          <span className="body-small on-surface-variant" style={{ paddingTop: 2, whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>
            {row.link.notes.trim()}
          </span>
        ) : null}
      </span>
    </>
  );
  const style = { padding: '8px 4px 8px 20px', gap: 12, minHeight: 72, background: 'transparent' } as const;
  return (
    <div className="row" style={{ paddingRight: 4 }}>
      {openable ? (
        <button
          type="button"
          className="lp-list-item plain"
          style={style}
          disabled={!enabled || deleting}
          aria-busy={deleting || undefined}
          title={t('tx_link_open')}
          onClick={onOpen}
        >
          {content}
        </button>
      ) : (
        <div className="lp-list-item plain" style={style}>
          {content}
        </div>
      )}
      <OverflowMenu
        label={t('tx_link_options', title)}
        items={[{ label: t('tx_link_delete'), icon: 'LinkOff', onClick: onDelete, danger: true, disabled: !enabled || deleting }]}
      />
    </div>
  );
}

/**
 * Without links (or while they load for the first time) only "Propojit s jinou transakcí" is shown. [enabled] is
 * false while the transaction itself is being deleted.
 */
export function LinksSection({
  group,
  controller: c,
  enabled,
  onOpen,
  onAdd,
}: {
  group: TransactionGroup;
  controller: LinksController;
  enabled: boolean;
  onOpen: (groupId: string) => void;
  onAdd: () => void;
}) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const rows = c.state.rows;
  const confirmRow = confirmDeleteId ? rows?.find((r) => r.id === confirmDeleteId) ?? null : null;

  // Removed meanwhile (e.g. the other transaction was deleted).
  useEffect(() => {
    if (confirmDeleteId && !confirmRow) setConfirmDeleteId(null);
  }, [confirmDeleteId, confirmRow]);

  return (
    <>
      {c.state.status === 'loading' || rows?.length === 0 ? (
        <AddLinkButton enabled={enabled} outlined onClick={onAdd} />
      ) : (
        <Card padding="none">
          <div style={{ padding: '8px 0 4px' }}>
            <div className="row" style={{ padding: '8px 20px 4px' }}>
              <h2 className="title-medium grow" style={{ margin: 0 }}>{t('tx_links_title')}</h2>
              {rows && rows.length > 0 ? <span className="label-large on-surface-variant">{tp('tx_links_count', rows.length)}</span> : null}
            </div>
            {!rows ? (
              <div className="row" style={{ padding: '4px 8px 4px 20px' }}>
                <span className="body-medium c-error grow">{t('tx_links_load_error')}</span>
                <Button variant="text" onClick={c.reload}>{t('common_retry')}</Button>
              </div>
            ) : (
              rows.map((row) => (
                <LinkRowItem
                  key={row.id}
                  row={row}
                  group={group}
                  deleting={c.deletingIds.has(row.id)}
                  enabled={enabled}
                  onOpen={() => onOpen(row.otherGroup.id)}
                  onDelete={() => setConfirmDeleteId(row.id)}
                />
              ))
            )}
            <hr className="lp-divider" style={{ margin: '4px 20px' }} />
            <div style={{ padding: '0 8px' }}>
              <AddLinkButton enabled={enabled} outlined={false} onClick={onAdd} />
            </div>
          </div>
        </Card>
      )}

      {confirmRow ? (
        <ConfirmDialog
          title={t('tx_link_delete_title')}
          text={t('tx_link_delete_text', otherTitle(confirmRow))}
          confirmLabel={t('tx_link_delete')}
          destructive
          icon="LinkOff"
          onDismiss={() => setConfirmDeleteId(null)}
          onConfirm={() => {
            setConfirmDeleteId(null);
            c.remove(confirmRow.id);
          }}
        />
      ) : null}
    </>
  );
}
