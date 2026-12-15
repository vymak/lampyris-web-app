/*
 * Transaction links (Android: LinkModels.kt and the state of LinkEditor.kt).
 *
 * A link connects two transaction JOURNALS (splits), never groups. The server stores it as inward_id (source) and
 * outward_id (destination) and reads it as "<inward> {type.outward} <outward>", and from the other end as
 * "<outward> {type.inward} <inward>". Example: Refund with inward = the refund deposit D and outward = the purchase W:
 * "D (partially) refunds W" / "W is (partially) refunded by D". Only one link may exist per pair of journals,
 * whatever its type or direction.
 */
import type { LinkType, TransactionGroup, TransactionLink, TransactionSplit, TransactionType } from '@/domain/models';
import type { ExtrasRepository } from '@/domain/repository';
import { isFireflyError } from '@/domain/errors';
import { displayTitle, groupType, isSplit } from '@/domain/transactions';
import { t } from '@/i18n/i18n';

/**
 * Which phrase of a LinkType reads from this transaction's point of view. OUTWARD: this split is the link's inward
 * side ("Tato transakce {type.outward} <other>"); INWARD: this split is the outward side ("… {type.inward} <other>").
 */
export type LinkDirection = 'OUTWARD' | 'INWARD';

export const reversedDirection = (d: LinkDirection): LinkDirection => (d === 'OUTWARD' ? 'INWARD' : 'OUTWARD');

/** [inward_id, outward_id] of a link that reads "<own> {phrase of [direction]} <other>". */
export function linkEndpoints(direction: LinkDirection, ownJournalId: string, otherJournalId: string): [string, string] {
  return direction === 'OUTWARD' ? [ownJournalId, otherJournalId] : [otherJournalId, ownJournalId];
}

/**
 * The direction a new link starts with before the user swaps it. A withdrawal is usually the purchase that another
 * transaction refunds, pays for or reimburses, so it takes the outward side; every other transaction starts as the
 * one that refunds, pays or reimburses. Two withdrawals start as OUTWARD.
 */
export function defaultLinkDirection(ownType: TransactionType, otherType: TransactionType | null | undefined): LinkDirection {
  return ownType === 'WITHDRAWAL' && otherType !== 'WITHDRAWAL' ? 'INWARD' : 'OUTWARD';
}

interface DefaultLinkType {
  apiName: string;
  nameKey: string;
  outwardKey: string;
  inwardKey: string;
}

/**
 * The four link types Firefly III seeds (non-editable, global). Their phrases come from the API in English whatever
 * the user's language, so the app shows its own names and phrases for them; any other type uses the server's texts.
 */
const DEFAULT_LINK_TYPES: DefaultLinkType[] = [
  { apiName: 'Related', nameKey: 'tx_link_type_related', outwardKey: 'tx_link_phrase_related', inwardKey: 'tx_link_phrase_related' },
  { apiName: 'Refund', nameKey: 'tx_link_type_refund', outwardKey: 'tx_link_phrase_refund_outward', inwardKey: 'tx_link_phrase_refund_inward' },
  { apiName: 'Paid', nameKey: 'tx_link_type_paid', outwardKey: 'tx_link_phrase_paid_outward', inwardKey: 'tx_link_phrase_paid_inward' },
  {
    apiName: 'Reimbursement',
    nameKey: 'tx_link_type_reimbursement',
    outwardKey: 'tx_link_phrase_reimbursement_outward',
    inwardKey: 'tx_link_phrase_reimbursement_inward',
  },
];

function defaultTypeIndex(type: LinkType): number {
  if (type.editable) return -1;
  const name = type.name.trim().toLowerCase();
  return DEFAULT_LINK_TYPES.findIndex((d) => d.apiName.toLowerCase() === name);
}

const defaultTypeOf = (type: LinkType): DefaultLinkType | null => DEFAULT_LINK_TYPES[defaultTypeIndex(type)] ?? null;

/** Both phrases read the same ("relates to"), so the direction does not matter; such links are sent as OUTWARD. */
export function isSymmetric(type: LinkType): boolean {
  const known = defaultTypeOf(type);
  if (known) return known.apiName === 'Related';
  return type.inward.trim().toLowerCase() === type.outward.trim().toLowerCase();
}

/** The seeded types in a fixed order (Related, Refund, Paid, Reimbursement), then the others by name. */
export function sortLinkTypes(types: LinkType[]): LinkType[] {
  const rank = (t: LinkType) => {
    const i = defaultTypeIndex(t);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  return [...types].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      a.name.trim().toLowerCase().localeCompare(b.name.trim().toLowerCase()) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** Type preselected in the editor: Related (neutral, no direction), else the first one. */
export function defaultLinkTypeId(types: LinkType[]): string | null {
  return (types.find((t) => defaultTypeOf(t)?.apiName === 'Related') ?? types[0])?.id ?? null;
}

/** The app's name of a seeded type, the server's name of any other. */
export function linkTypeName(type: LinkType): string {
  const known = defaultTypeOf(type);
  if (known) return t(known.nameKey);
  return type.name.trim() || t('common_unknown');
}

/**
 * The phrase that follows "Tato transakce" for [direction]: the app's own for the seeded types, the server's text for
 * the others, a neutral "je propojena s" for an unknown (deleted) type or a blank phrase.
 */
export function linkPhrase(type: LinkType | null | undefined, direction: LinkDirection): string {
  if (!type) return t('tx_link_phrase_unknown');
  const known = defaultTypeOf(type);
  if (known) return t(direction === 'OUTWARD' ? known.outwardKey : known.inwardKey);
  const raw = direction === 'OUTWARD' ? type.outward : type.inward;
  return raw.trim() || t('tx_link_phrase_unknown');
}

/** "Tato transakce {phrase}" or, for a split of this transaction, "Část 2 této transakce {phrase}". */
export function linkSentence(type: LinkType | null | undefined, direction: LinkDirection, ownSplitNumber: number | null): string {
  const phrase = linkPhrase(type, direction);
  return ownSplitNumber != null ? t('tx_link_sentence_split', ownSplitNumber, phrase) : t('tx_link_sentence', phrase);
}

/** True when a link already connects the journals [a] and [b], in either direction and of any type. */
export function connects(links: TransactionLink[], a: string, b: string): boolean {
  return links.some((l) => (l.inwardJournalId === a && l.outwardJournalId === b) || (l.inwardJournalId === b && l.outwardJournalId === a));
}

/**
 * A 422 on both journal fields. The app never sends a link of a split to itself, so it means the pair is already
 * linked (keyed on the field names; the server's text is not localised).
 */
export function isAlreadyLinkedError(error: unknown): boolean {
  if (!isFireflyError(error) || error.kind !== 'validation') return false;
  const fields = new Set(
    Object.entries(error.fieldErrors)
      .filter(([, messages]) => messages.some((m) => m.trim()))
      .map(([field]) => field.slice(field.lastIndexOf('.') + 1)),
  );
  return fields.has('inward_id') && fields.has('outward_id');
}

const isNotFound = (e: unknown) => isFireflyError(e) && e.kind === 'notFound';

/** One link of this transaction, resolved for display. */
export interface LinkRow {
  id: string;
  link: TransactionLink;
  /** null when the type was deleted. */
  type: LinkType | null;
  direction: LinkDirection;
  /** The split of this transaction the link belongs to. */
  ownJournalId: string;
  /** The whole group on the other side (this group itself when two of its splits are linked). */
  otherGroup: TransactionGroup;
  /** The linked split of [otherGroup]. */
  otherSplit: TransactionSplit;
}

/** Title of the other transaction: its group title, or the split's description when it is a split transaction. */
export function otherTitle(row: Pick<LinkRow, 'otherGroup' | 'otherSplit'>): string {
  const title = isSplit(row.otherGroup) ? row.otherSplit.description.trim() || displayTitle(row.otherGroup) : displayTitle(row.otherGroup);
  return title.trim() || t('tx_detail_no_description');
}

/**
 * The links of every split of [group] (in parallel), deduplicated by link id: a link between two splits of the group
 * comes back for both. A journal that is gone meanwhile has none.
 */
export async function fetchLinksOfGroup(extras: ExtrasRepository, group: TransactionGroup): Promise<TransactionLink[]> {
  const journals = [...new Set(group.splits.map((s) => s.journalId).filter((id) => id.trim()))];
  const lists = await Promise.all(
    journals.map((id) =>
      extras.linksOfJournal(id).catch((e: unknown) => {
        if (isNotFound(e)) return [] as TransactionLink[];
        throw e;
      }),
    ),
  );
  const seen = new Set<string>();
  return lists.flat().filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)));
}

/** By this transaction's split order, then by numeric link id (the API has no order). */
export function linkRowComparator(ownIndex: Map<string, number>): (a: LinkRow, b: LinkRow) => number {
  const num = (id: string) => (/^\d+$/.test(id) ? Number(id) : Number.MAX_SAFE_INTEGER);
  return (a, b) =>
    (ownIndex.get(a.ownJournalId) ?? Number.MAX_SAFE_INTEGER) - (ownIndex.get(b.ownJournalId) ?? Number.MAX_SAFE_INTEGER) ||
    num(a.link.id) - num(b.link.id) ||
    (a.link.id < b.link.id ? -1 : a.link.id > b.link.id ? 1 : 0);
}

export const ownSplitIndex = (group: TransactionGroup) => new Map(group.splits.map((s, i) => [s.journalId, i]));

/**
 * Resolves [links] of [group] for display (the algorithm of Firefly III's own transaction page): the side of [group]
 * decides the direction, the other journal's group is loaded once per journal (this group itself needs no request).
 * A link whose other transaction no longer exists (404) is left out. Sorted by this transaction's split, then by id.
 */
export async function resolveLinkRows(
  extras: ExtrasRepository,
  group: TransactionGroup,
  links: TransactionLink[],
  types: LinkType[],
): Promise<LinkRow[]> {
  const ownIndex = ownSplitIndex(group);
  const typesById = new Map(types.map((t) => [t.id, t]));
  const sides = links.map((link) =>
    ownIndex.has(link.inwardJournalId)
      ? { link, own: link.inwardJournalId, other: link.outwardJournalId, direction: 'OUTWARD' as const }
      : { link, own: link.outwardJournalId, other: link.inwardJournalId, direction: 'INWARD' as const },
  );
  const otherIds = [...new Set(sides.map((s) => s.other).filter((id) => !ownIndex.has(id)))];
  const others = new Map(
    await Promise.all(
      otherIds.map(async (id) => {
        try {
          return [id, await extras.groupOfJournal(id)] as const;
        } catch (e) {
          // A link to a deleted journal (very old data): hidden, as on the server's own page.
          if (isNotFound(e)) return [id, null] as const;
          throw e;
        }
      }),
    ),
  );
  const rows: LinkRow[] = [];
  for (const side of sides) {
    const otherGroup = ownIndex.has(side.other) ? group : others.get(side.other);
    if (!otherGroup) continue;
    const otherSplit = otherGroup.splits.find((s) => s.journalId === side.other);
    if (!otherSplit) continue;
    rows.push({
      id: side.link.id,
      link: side.link,
      type: typesById.get(side.link.linkTypeId) ?? null,
      direction: side.direction,
      ownJournalId: side.own,
      otherGroup,
      otherSplit,
    });
  }
  return rows.sort(linkRowComparator(ownIndex));
}

// ------------------------------------------------------------------------------------------ Editor state

/** A transaction picked as the other side of a new link. */
export interface LinkTarget {
  /** The search result while [loading], then the whole group (all its splits). */
  group: TransactionGroup;
  /** The chosen split; null while a split transaction waits for the user's choice. */
  journalId: string | null;
  loading: boolean;
  error: unknown;
}

/** What the editor's derived values depend on. */
export interface LinkEditorModel {
  ownGroup: TransactionGroup;
  ownJournalId: string;
  existingLinks: TransactionLink[];
  types: LinkType[] | null;
  typeId: string | null;
  /** Set once the user tapped "Prohodit směr". */
  manualDirection: LinkDirection | null;
  target: LinkTarget | null;
}

export const editorType = (m: LinkEditorModel): LinkType | null => m.types?.find((t) => t.id === m.typeId) ?? null;
export const editorOwnSplit = (m: LinkEditorModel): TransactionSplit | null => m.ownGroup.splits.find((s) => s.journalId === m.ownJournalId) ?? null;

/** The chosen split of the picked transaction, once its whole group has loaded. */
export function editorTargetSplit(m: LinkEditorModel): TransactionSplit | null {
  const target = m.target;
  if (!target || target.loading || target.error) return null;
  return target.group.splits.find((s) => s.journalId === target.journalId) ?? null;
}

/** The type has two different phrases, so "Prohodit směr" changes the meaning. */
export function editorCanSwap(m: LinkEditorModel): boolean {
  const type = editorType(m);
  return type != null && !isSymmetric(type);
}

/** Direction of the link to create: automatic by the transaction types until the user swaps it. */
export function editorDirection(m: LinkEditorModel): LinkDirection {
  const type = editorType(m);
  if (!type || isSymmetric(type)) return 'OUTWARD';
  if (m.manualDirection) return m.manualDirection;
  const own = editorOwnSplit(m)?.type ?? groupType(m.ownGroup);
  const other = editorTargetSplit(m)?.type ?? (m.target ? groupType(m.target.group) : null);
  return defaultLinkDirection(own, other);
}

/** The two chosen splits are linked already (the server allows one link per pair, any type or direction). */
export function editorAlreadyLinked(m: LinkEditorModel): boolean {
  const other = editorTargetSplit(m);
  return other != null && connects(m.existingLinks, m.ownJournalId, other.journalId);
}

export function editorCanCreate(m: LinkEditorModel, creating: boolean): boolean {
  const other = editorTargetSplit(m);
  return !creating && other != null && editorType(m) != null && editorOwnSplit(m) != null && other.journalId !== m.ownJournalId && !editorAlreadyLinked(m);
}

/** The only split other than [exclude], else [preferred] when it is one of them, else none (the user chooses). */
export function initialSplit(group: TransactionGroup, preferred: string | null, exclude: string | null): string | null {
  const candidates = group.splits.filter((s) => s.journalId !== exclude);
  if (candidates.length === 1) return candidates[0].journalId;
  if (preferred != null && candidates.some((s) => s.journalId === preferred)) return preferred;
  return null;
}

/** Firefly III accepts link notes of 1 to 32768 characters. */
export const MAX_LINK_NOTES = 32_768;
