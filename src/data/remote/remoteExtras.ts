/*
 * ExtrasRepository over the Firefly III REST API v1 (Android: RemoteExtrasRepository.kt + ExtrasRules.kt; verified
 * against the v6.7.15 source, docs/PHASE4_NOTES.md, whose reviewer corrections override).
 *
 * - Links join JOURNALS (split ids), never groups; ids are sent as JSON numbers. Creating a link for a pair that is
 *   linked already (either direction, any type) is a validation error in the UI language.
 * - Link types are global and change only by the site owner: they are cached for LINK_TYPES_TTL_MS (an unknown type
 *   id from the server drops the cache).
 * - Insight charts: positive amounts, one entry per (object, currency), largest first.
 * - The CSV export needs `Accept: application/json` (`text/csv` gives 406, and errors must come back as JSON).
 */
import { FireflyError, isAbort, isFireflyError } from '@/domain/errors';
import type { Currency, LinkType, NamedAmount, TransactionGroup, TransactionLink } from '@/domain/models';
import type { ChangeEmitter, ExtrasRepository } from '@/domain/repository';
import { t } from '@/i18n/i18n';
import { addDays, type LocalDate } from '@/lib/dates';
import { ZERO } from '@/lib/decimal';
import { bool, singleResource, str, text, type Resource } from './dto';
import { CurrencyResolver, amountOf, insightRows, namedAmounts, toCurrency, toTransactionGroup, type InsightRow } from './mappers';
import { rowsOfDay } from './exportCsv';
import { notify, type Rest } from './rest';
import { ordered } from './remoteFirefly';

/** Page size of the link and link type lists (the server allows up to 65536). */
const LIST_LIMIT = 100;
export const LINK_TYPES_TTL_MS = 15 * 60_000;
/**
 * Largest CSV export accepted (200 MiB; a row is a few hundred bytes, so far beyond any real ledger). The export has
 * no size that could be checked first, so a response without an end must not fill the memory.
 */
const MAX_EXPORT_BYTES = 200 * 1024 * 1024;

export const FIELD_LINK_TYPE = 'link_type_id';
export const FIELD_INWARD = 'inward_id';
export const FIELD_OUTWARD = 'outward_id';
export const FIELD_NOTES = 'notes';
/** Longest link note the server accepts (`max:32768`). */
export const MAX_NOTES_LENGTH = 32_768;

/** A database id: digits only, greater than zero; null otherwise. */
export function idOf(raw: string | null | undefined): number | null {
  const s = raw?.trim();
  if (!s || !/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Body of POST transaction-links: ids as JSON NUMBERS (the server's `different:outward_id` rule is a strict ===). */
export interface LinkStoreRequest {
  link_type_id: number;
  inward_id: number;
  outward_id: number;
  notes?: string;
}

/** Validation error with the first message as its text. */
function linkValidation(fieldErrors: Record<string, string[]>): FireflyError {
  return FireflyError.validation(Object.values(fieldErrors)[0]?.[0] ?? '', fieldErrors);
}

export const alreadyLinked = () =>
  linkValidation({ [FIELD_INWARD]: [t('data_link_already_linked')], [FIELD_OUTWARD]: [t('data_link_already_linked')] });

const unknownLinkType = () => linkValidation({ [FIELD_LINK_TYPE]: [t('data_link_unknown_type')] });

/**
 * The body of a new link after the local checks (every id a positive number, the two journals different, notes not
 * too long); whether the type and the journals exist is up to the server. Notes are trimmed; blank notes are left out.
 */
export function linkStoreRequest(linkTypeId: string, inwardJournalId: string, outwardJournalId: string, notes?: string | null): LinkStoreRequest {
  const errors: Record<string, string[]> = {};
  const type = idOf(linkTypeId);
  const inward = idOf(inwardJournalId);
  const outward = idOf(outwardJournalId);
  const note = notes?.trim() || null;
  if (type === null) errors[FIELD_LINK_TYPE] = [t('data_link_unknown_type')];
  if (inward === null) errors[FIELD_INWARD] = [t('data_link_unknown_journal')];
  if (outward === null) errors[FIELD_OUTWARD] = [t('data_link_unknown_journal')];
  if (inward !== null && inward === outward) {
    errors[FIELD_INWARD] = [t('data_link_same_journal')];
    errors[FIELD_OUTWARD] = [t('data_link_same_journal')];
  }
  if (note !== null && note.length > MAX_NOTES_LENGTH) errors[FIELD_NOTES] = [t('data_link_notes_too_long')];
  if (type === null || inward === null || outward === null || Object.keys(errors).length > 0) throw linkValidation(errors);
  const body: LinkStoreRequest = { link_type_id: type, inward_id: inward, outward_id: outward };
  if (note !== null) body.notes = note;
  return body;
}

/** The after-hook message for a pair that is linked already; hard-coded English in v6.7.15. */
export const isAlreadyLinkedMessage = (m: string) => m.toLowerCase().includes('already have a link');

/** Hard-coded English messages for a journal that is missing, deleted or not the user's ("Invalid inward ID."). */
export function isUnknownJournalMessage(m: string): boolean {
  const s = m.toLowerCase();
  return s.includes('is unknown') || s.includes('invalid inward id') || s.includes('invalid outward id');
}

/** Null when the type has no name (cannot be shown or matched). A missing `editable` counts as user-made. */
export function toLinkType(r: Resource): LinkType | null {
  const a = r.attributes;
  const name = text(a.name);
  if (!name) return null;
  return { id: r.id.trim(), name, inward: text(a.inward) ?? '', outward: text(a.outward) ?? '', editable: bool(a.editable) ?? true };
}

/** Null when a journal id or the type id is missing. Blank notes become null. */
export function toTransactionLink(r: Resource): TransactionLink | null {
  const a = r.attributes;
  const inward = text(a.inward_id);
  const outward = text(a.outward_id);
  const type = text(a.link_type_id);
  if (!inward || !outward || !type) return null;
  const notes = str(a.notes);
  return { id: r.id.trim(), linkTypeId: type, inwardJournalId: inward, outwardJournalId: outward, notes: notes?.trim() ? notes : null };
}

const numeric = (id: string) => idOf(id) ?? Number.MAX_SAFE_INTEGER;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Link types by name (ignoring case), then by numeric id. */
const linkTypeOrder = (x: LinkType, y: LinkType) => cmp(x.name.toLowerCase(), y.name.toLowerCase()) || numeric(x.id) - numeric(y.id) || cmp(x.id, y.id);
/** Links by numeric id (the order they were created in). */
const linkOrder = (x: TransactionLink, y: TransactionLink) => numeric(x.id) - numeric(y.id) || cmp(x.id, y.id);

/**
 * Insight group rows (plus the per-currency totals of [noneRows], named [noneName] with id null) as positive
 * NamedAmounts per currency, zero rows dropped, largest first; ties by name, then currency, so the order is stable.
 * Rows without an id are dropped: on expense/tag they are the foreign-currency rows the v6.7.15 TagController
 * overwrites instead of summing (no id, no name, wrong amount). Rows of the same (id, currency) are summed.
 */
export function insightAmounts(rows: InsightRow[], noneRows: InsightRow[], noneName: string, resolver: CurrencyResolver): NamedAmount[] {
  const groups = new Map<string, InsightRow[]>();
  for (const row of rows) {
    const id = text(row.id);
    if (!id) continue;
    const key = JSON.stringify([id, resolver.resolve(row.currencyId, row.currencyCode).code]);
    groups.set(key, [...(groups.get(key) ?? []), { ...row, id }]);
  }
  const merged = [...groups.values()].map((group) => {
    const values = group.map((r) => amountOf(r.difference)).filter((v) => v !== null);
    return {
      ...group[0],
      name: group.find((r) => r.name?.trim())?.name ?? group[0].name,
      difference: values.length ? values.reduce((acc, v) => acc.plus(v), ZERO).toFixed() : null,
    };
  });
  return namedAmounts(merged, noneRows, noneName, resolver).sort(
    (x, y) => y.amount.cmp(x.amount) || cmp(x.name.toLowerCase(), y.name.toLowerCase()) || cmp(x.currency.code, y.currency.code),
  );
}

export class RemoteExtrasRepository implements ExtrasRepository {
  private primary: Currency | null = null;
  private cachedLinkTypes: { types: LinkType[]; loadedAt: number } | null = null;

  constructor(
    private readonly rest: Rest,
    private readonly changes: ChangeEmitter,
    private readonly nowMs: () => number = () => Date.now(),
  ) {}

  // ---- Transaction links ----

  async linkTypes(): Promise<LinkType[]> {
    const now = this.nowMs();
    const cached = this.cachedLinkTypes;
    if (cached && now - cached.loadedAt >= 0 && now - cached.loadedAt < LINK_TYPES_TTL_MS) return cached.types;
    const types = (await this.rest.allPages('link-types', {}, LIST_LIMIT))
      .map(toLinkType)
      .filter((x): x is LinkType => x !== null)
      .sort(linkTypeOrder);
    this.cachedLinkTypes = { types, loadedAt: now };
    return types;
  }

  /**
   * Links where the journal is the inward side (first) or the outward side (then). 404 for a deleted or foreign
   * journal. Unlike `GET transaction-links` it does not hide links to soft-deleted journals.
   */
  async linksOfJournal(journalId: string): Promise<TransactionLink[]> {
    return this.journalLinks(journalPathId(journalId));
  }

  private async journalLinks(journalId: string): Promise<TransactionLink[]> {
    return (await this.rest.allPages(`transaction-journals/${journalId}/links`, {}, LIST_LIMIT))
      .map(toTransactionLink)
      .filter((x): x is TransactionLink => x !== null)
      .sort(linkOrder);
  }

  /** The whole transaction GROUP that contains the journal (data.id is the group id). */
  async groupOfJournal(journalId: string): Promise<TransactionGroup> {
    const id = journalPathId(journalId);
    const group = toTransactionGroup(singleResource(await this.rest.get(`transaction-journals/${id}`)));
    if (!group) throw new FireflyError('server', `The transaction of journal ${id} has no readable split`, 0);
    return group;
  }

  /** Answers 200 (not 201). 422 when the pair is linked already (either direction, any type) or unknown. */
  async createLink(linkTypeId: string, inwardJournalId: string, outwardJournalId: string, notes?: string | null): Promise<TransactionLink> {
    const request = linkStoreRequest(linkTypeId, inwardJournalId, outwardJournalId, notes);
    let created: Resource;
    try {
      created = singleResource(await this.rest.post('transaction-links', request));
    } catch (e) {
      if (isFireflyError(e) && e.kind === 'validation') throw await this.linkValidationError(request, e);
      throw e;
    }
    notify(this.changes);
    // Stored: an unreadable item must not turn the success into an error.
    return (
      toTransactionLink(created) ?? {
        id: created.id,
        linkTypeId: String(request.link_type_id),
        inwardJournalId: String(request.inward_id),
        outwardJournalId: String(request.outward_id),
        notes: request.notes ?? null,
      }
    );
  }

  /**
   * The 422 of POST transaction-links with messages in the UI language where the server's are hard-coded English: a
   * pair linked already (by the after-hook message, or by looking the pair up in the links of the inward journal if a
   * later server words it differently), an unknown link type (the cached types are dropped), a journal that does not
   * exist any more. Other messages (translated by the server into the user's language) are kept.
   */
  private async linkValidationError(request: LinkStoreRequest, error: FireflyError): Promise<FireflyError> {
    const fields = error.fieldErrors;
    const journalMessages = [...(fields[FIELD_INWARD] ?? []), ...(fields[FIELD_OUTWARD] ?? [])];
    if (journalMessages.some(isAlreadyLinkedMessage)) return alreadyLinked();
    if (FIELD_LINK_TYPE in fields) {
      this.cachedLinkTypes = null;
      return unknownLinkType();
    }
    if (journalMessages.length > 0 && (await this.isLinked(request))) return alreadyLinked();
    if (journalMessages.some(isUnknownJournalMessage)) {
      const mapped: Record<string, string[]> = {};
      for (const [field, messages] of Object.entries(fields)) {
        const journalField = field === FIELD_INWARD || field === FIELD_OUTWARD;
        mapped[field] = journalField && messages.some(isUnknownJournalMessage) ? [t('data_link_unknown_journal')] : messages;
      }
      return linkValidation(mapped);
    }
    return error;
  }

  /** Whether the two journals of [request] are linked (either direction); false when that cannot be read. */
  private async isLinked(request: LinkStoreRequest): Promise<boolean> {
    const inward = String(request.inward_id);
    const outward = String(request.outward_id);
    try {
      return (await this.journalLinks(inward)).some(
        (l) => (l.inwardJournalId === inward && l.outwardJournalId === outward) || (l.inwardJournalId === outward && l.outwardJournalId === inward),
      );
    } catch (e) {
      if (isAbort(e)) throw e;
      return false;
    }
  }

  /** 204; a hard delete. */
  async deleteLink(linkId: string): Promise<void> {
    const id = idOf(linkId);
    if (id === null) throw FireflyError.notFound();
    await this.rest.del(`transaction-links/${id}`);
    notify(this.changes);
  }

  // ---- Insight charts (bare arrays, no paging, unsorted; start == end is allowed) ----

  /** Rows per (destination account, currency), negative; plus a row in the foreign currency of foreign amounts. */
  expensesByCounterparty(start: LocalDate, end: LocalDate): Promise<NamedAmount[]> {
    return this.insight('insight/expense/expense', start, end);
  }

  /** Rows per (tag, currency), negative; a journal with N tags counts N times; plus the untagged totals. */
  async expensesByTag(start: LocalDate, end: LocalDate): Promise<NamedAmount[]> {
    const [from, to] = ordered(start, end);
    const [rows, untagged, primary] = await Promise.all([
      this.rows('insight/expense/tag', from, to),
      this.rows('insight/expense/no-tag', from, to),
      this.primaryOrNull(),
    ]);
    return insightAmounts(rows, untagged, t('data_no_tag'), new CurrencyResolver(primary));
  }

  /** Rows per (source account, currency), positive. */
  incomeByRevenue(start: LocalDate, end: LocalDate): Promise<NamedAmount[]> {
    return this.insight('insight/income/revenue', start, end);
  }

  private async insight(path: string, start: LocalDate, end: LocalDate): Promise<NamedAmount[]> {
    const [from, to] = ordered(start, end);
    const [rows, primary] = await Promise.all([this.rows(path, from, to), this.primaryOrNull()]);
    return insightAmounts(rows, [], '', new CurrencyResolver(primary));
  }

  private async rows(path: string, start: LocalDate, end: LocalDate): Promise<InsightRow[]> {
    return insightRows(await this.rest.get(path, { start, end }));
  }

  /** The primary currency (cached), only to show primary-currency rows with their symbol. */
  private async primaryOrNull(): Promise<Currency | null> {
    if (this.primary) return this.primary;
    try {
      this.primary = toCurrency(singleResource(await this.rest.get('currencies/primary')));
      return this.primary;
    } catch (e) {
      if (isAbort(e)) throw e;
      return null;
    }
  }

  // ---- Export ----

  /**
   * The CSV of every journal (split) dated start..end (both inclusive). The server needs start STRICTLY before end
   * (equal dates give 422): one day is asked as day..day+1 and the next day's rows are dropped. Success is 200 with
   * application/octet-stream; the CSV is built in memory on the server before the first byte is sent.
   */
  async exportTransactionsCsv(start: LocalDate, end: LocalDate): Promise<Blob> {
    const [from, to] = ordered(start, end);
    const singleDay = from === to;
    const response = await this.rest.raw('GET', 'data/export/transactions', {
      query: { start: from, end: singleDay ? addDays(to, 1) : to, type: 'csv' },
      accept: 'application/json',
    });
    // Success is application/octet-stream; JSON here would be an error or not the export at all.
    if ((response.headers.get('Content-Type') ?? '').toLowerCase().includes('json')) {
      throw new FireflyError('server', 'JSON instead of the CSV export', response.status);
    }
    const length = Number(response.headers.get('Content-Length') ?? 0);
    if (length > MAX_EXPORT_BYTES) throw tooLarge();
    const blob = await response.blob();
    if (blob.size > MAX_EXPORT_BYTES) throw tooLarge();
    if (!singleDay) return blob;
    return new Blob([rowsOfDay(await blob.text(), from)], { type: blob.type || 'text/csv' });
  }
}

const tooLarge = () => new FireflyError('server', `The server sent more than ${MAX_EXPORT_BYTES / (1024 * 1024)} MiB`, 0);

/** The journal id for a path: digits only, otherwise the journal cannot exist (not found, no request). */
function journalPathId(journalId: string): string {
  const id = idOf(journalId);
  if (id === null) throw FireflyError.notFound();
  return String(id);
}
