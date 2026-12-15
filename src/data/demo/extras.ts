/*
 * ExtrasRepository of the offline demo (Android: data/extras/DemoExtrasRepository.kt, ExportCsv.kt, ExtrasRules.kt).
 *
 * - Link types are the four that Firefly III seeds (Related, Refund, Paid, Reimbursement; not editable). Links are
 *   kept in memory (none are seeded) and join demo JOURNAL ids like on the server: one link per pair of journals, in
 *   either direction. A link whose transaction (or split) was deleted is no longer listed.
 * - Insight charts follow the server's rules (conversion off): withdrawals or deposits only, positive amounts per
 *   (object, currency); per counterparty also a row in the foreign currency of foreign amounts; a withdrawal with N
 *   tags counts under each tag; untagged withdrawals per currency under the "no tag" name.
 * - The CSV export is generated locally in the server's format: the same 53 header columns, signed and
 *   formula-escaped amounts, journal meta columns empty (except recurrence_id).
 */
import type { Big } from '@/lib/decimal';
import type { LocalDate } from '@/lib/dates';
import { FireflyError } from '@/domain/errors';
import { t } from '@/i18n/i18n';
import type { ExtrasRepository } from '@/domain/repository';
import type { Currency, LinkType, NamedAmount, TransactionGroup, TransactionLink, TransactionSplit, TransactionType } from '@/domain/models';
import type { DemoLedger } from './ledger';
import { DemoCurrencies } from './models';
import type { DemoStore } from './store';

// ---------------------------------------------------------------------------------------------------------------
// Links

const FIELD_LINK_TYPE = 'link_type_id';
const FIELD_INWARD = 'inward_id';
const FIELD_OUTWARD = 'outward_id';
const FIELD_NOTES = 'notes';
const MAX_NOTES_LENGTH = 32_768;

/** Firefly III's seeded link types (database/seeders/LinkTypeSeeder.php), sorted by name. */
export const DEMO_LINK_TYPES: LinkType[] = [
  { id: '1', name: 'Related', inward: 'relates to', outward: 'relates to', editable: false },
  { id: '2', name: 'Refund', inward: 'is (partially) refunded by', outward: '(partially) refunds', editable: false },
  { id: '3', name: 'Paid', inward: 'is (partially) paid for by', outward: '(partially) pays for', editable: false },
  { id: '4', name: 'Reimbursement', inward: 'is (partially) reimbursed by', outward: '(partially) reimburses', editable: false },
].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || Number(a.id) - Number(b.id));

/** A database id: digits only, greater than zero; null otherwise. */
function idOf(raw: string | null | undefined): string | null {
  const text = raw?.trim();
  if (!text || !/^\d+$/.test(text)) return null;
  const n = BigInt(text);
  return n > 0n ? n.toString() : null;
}

function linkValidation(fieldErrors: Record<string, string[]>): FireflyError {
  return FireflyError.validation(Object.values(fieldErrors)[0][0], fieldErrors);
}

// ---------------------------------------------------------------------------------------------------------------
// Insight charts

/** Largest first; ties by name, then currency, so the order is stable between loads. */
function namedAmountOrder(a: NamedAmount, b: NamedAmount): number {
  return b.amount.cmp(a.amount) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.currency.code.localeCompare(b.currency.code);
}

/** Positive sums per (id, currency) with a display name, in the shape of the insight endpoints. */
class DemoTotals {
  private readonly entries = new Map<string, { id: string | null; name: string; currency: Currency; amount: Big }>();

  add(id: string | null, name: string, currency: Currency, amount: Big): void {
    const key = `${id ?? ''}|${currency.code}`;
    const entry = this.entries.get(key);
    if (entry) entry.amount = entry.amount.plus(amount);
    else this.entries.set(key, { id, name, currency, amount });
  }

  result(): NamedAmount[] {
    return [...this.entries.values()]
      .map((e) => ({ id: e.id, name: e.name, currency: e.currency, amount: e.amount.abs().round(e.currency.decimals, 1) }))
      .filter((e) => !e.amount.eq(0))
      .sort(namedAmountOrder);
  }
}

/** The foreign currency side of [split], when it has one in another currency. */
function foreignPart(split: TransactionSplit): [Currency, Big] | null {
  if (split.foreignCurrency == null || split.foreignAmount == null) return null;
  return split.foreignCurrency.code === split.currency.code ? null : [split.foreignCurrency, split.foreignAmount];
}

/** expense per destination (WITHDRAWAL) or income per source (DEPOSIT), with a row of the foreign amount too. */
function byAccount(l: DemoLedger, from: LocalDate, to: LocalDate, type: TransactionType): NamedAmount[] {
  const totals = new DemoTotals();
  for (const { split } of l.index.splitsIn(from, to)) {
    if (split.type !== type) continue;
    const id = type === 'WITHDRAWAL' ? split.destinationId : split.sourceId;
    if (id == null) continue;
    const name = (type === 'WITHDRAWAL' ? split.destinationName : split.sourceName) ?? '';
    totals.add(id, name, split.currency, split.amount);
    const foreign = foreignPart(split);
    if (foreign) totals.add(id, name, foreign[0], foreign[1]);
  }
  return totals.result();
}

/** expense per tag + no tag: each tag of a withdrawal counts its whole amount; foreign amounts are ignored. */
function byTag(l: DemoLedger, from: LocalDate, to: LocalDate): NamedAmount[] {
  const tagsByName = new Map(l.tags.map((tag) => [tag.name.trim().toLowerCase(), tag]));
  const totals = new DemoTotals();
  for (const { split } of l.index.splitsIn(from, to)) {
    if (split.type !== 'WITHDRAWAL') continue;
    const seen = new Set<string>();
    const names = split.tags.map((x) => x.trim()).filter((x) => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
    if (names.length === 0) {
      totals.add(null, t('data_no_tag'), split.currency, split.amount);
      continue;
    }
    for (const name of names) {
      const tag = tagsByName.get(name.toLowerCase());
      if (tag) totals.add(tag.id, tag.name, split.currency, split.amount);
    }
  }
  return totals.result();
}

// ---------------------------------------------------------------------------------------------------------------
// CSV export (Firefly III v6.7.15 ExportDataGenerator::exportTransactions with league/csv): UTF-8 without BOM, "," as
// delimiter, '"' as enclosure, LF line endings, minimal quoting like PHP fputcsv and formula escaping since v6.7.0.

/** The 53 header columns, in order: 28 base columns and the 25 firefly.journal_meta_fields. */
export const EXPORT_COLUMNS = [
  'user_id', 'group_id', 'journal_id', 'created_at', 'updated_at', 'group_title', 'type', 'currency_code',
  'amount', 'foreign_currency_code', 'foreign_amount', 'primary_currency_code', 'pc_amount', 'pc_foreign_amount',
  'description', 'date', 'source_name', 'source_iban', 'source_type', 'destination_name', 'destination_iban',
  'destination_type', 'reconciled', 'category', 'budget', 'bill', 'tags', 'notes',
  'sepa_cc', 'sepa_ct_op', 'sepa_ct_id', 'sepa_db', 'sepa_country', 'sepa_ep', 'sepa_ci', 'sepa_batch_id',
  'external_url', 'interest_date', 'book_date', 'process_date', 'due_date', 'payment_date', 'invoice_date',
  'recurrence_id', 'internal_reference', 'bunq_payment_id', 'import_hash', 'import_hash_v2', 'external_id',
  'original_source', 'recurrence_total', 'recurrence_count', 'recurrence_date',
];

type Cell = { text: string | null } | { raw: string };

const FORMULA_STARTS = ['=', '-', '+', '@', '\t', '\r', "'"];
const QUOTE_TRIGGERS = /[,"\\ \t\r\n]/;

/** "'" before a text cell that a spreadsheet would read as a formula (league/csv EscapeFormula). */
const escapeFormula = (value: string) => (value !== '' && FORMULA_STARTS.includes(value[0]) ? `'${value}` : value);

const quoted = (value: string) => (QUOTE_TRIGGERS.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

function csvLine(cells: Cell[]): string {
  return cells.map((cell) => ('raw' in cell ? quoted(cell.raw) : quoted(escapeFormula(cell.text ?? '')))).join(',') + '\n';
}

/** The database names of the transaction types, as in the server's export. */
const EXPORT_TYPE_NAMES: Record<TransactionType, string> = {
  WITHDRAWAL: 'Withdrawal',
  DEPOSIT: 'Deposit',
  TRANSFER: 'Transfer',
  RECONCILIATION: 'Reconciliation',
  OPENING_BALANCE: 'Opening balance',
  LIABILITY_CREDIT: 'Liability credit',
  OTHER: '',
};

function exportCells(l: DemoLedger, group: TransactionGroup, split: TransactionSplit): Record<string, Cell> {
  // Withdrawals are negative, and so is an opening balance taken from an asset account; everything else positive.
  const negative = split.type === 'WITHDRAWAL' || (split.type === 'OPENING_BALANCE' && split.sourceType === 'Asset account');
  const signed = (amount: Big | null, currency: Currency | null): string | null => {
    if (amount == null || currency == null) return null;
    const scaled = amount.abs().toFixed(currency.decimals, 1);
    return negative ? `-${scaled}` : scaled;
  };
  const foreign = foreignPart(split);
  const primary = l.primary;
  const pcAmount =
    split.currency.code === primary.code
      ? split.amount
      : foreign && foreign[0].code === primary.code
        ? foreign[1]
        : DemoCurrencies.convert(split.amount, split.currency, primary);
  const pcForeign = foreign ? DemoCurrencies.convert(foreign[1], foreign[0], primary) : null;
  // The demo keeps no timestamps: the journal date stands in for the group's created/updated time.
  const groupDate = group.splits[0].date;
  return {
    user_id: { raw: '1' },
    group_id: { raw: group.id },
    journal_id: { raw: split.journalId },
    created_at: { text: groupDate },
    updated_at: { text: groupDate },
    group_title: { text: group.title },
    type: { text: EXPORT_TYPE_NAMES[split.type] },
    currency_code: { text: split.currency.code },
    amount: { text: signed(split.amount, split.currency) },
    foreign_currency_code: { text: foreign?.[0].code ?? null },
    foreign_amount: { text: signed(foreign?.[1] ?? null, foreign?.[0] ?? null) },
    primary_currency_code: { text: primary.code },
    pc_amount: { text: signed(pcAmount, primary) },
    pc_foreign_amount: { text: signed(pcForeign, primary) },
    description: { text: split.description },
    date: { text: split.date },
    source_name: { text: split.sourceName },
    source_iban: { text: l.findAccount(split.sourceId)?.iban ?? null },
    source_type: { text: split.sourceType },
    destination_name: { text: split.destinationName },
    destination_iban: { text: l.findAccount(split.destinationId)?.iban ?? null },
    destination_type: { text: split.destinationType },
    reconciled: { raw: split.reconciled ? '1' : '' },
    category: { text: split.categoryName },
    budget: { text: split.budgetName },
    bill: { text: split.subscriptionName },
    tags: { text: split.tags.join(',') },
    notes: { text: split.notes },
    external_id: { text: split.externalId ?? null },
    recurrence_id: { text: l.recurrenceOfGroup.get(group.id) ?? null },
  };
}

/** The whole export of the splits dated [from]..[to] (inclusive), newest first like the server. */
export function exportCsv(l: DemoLedger, from: LocalDate, to: LocalDate): string {
  let out = EXPORT_COLUMNS.map(quoted).join(',') + '\n';
  const refs = [...l.index.splitsIn(from, to)].sort(
    (a, b) => b.millis - a.millis || a.split.order - b.split.order || Number(b.split.journalId) - Number(a.split.journalId),
  );
  for (const ref of refs) {
    const cells = exportCells(l, ref.group, ref.split);
    out += csvLine(EXPORT_COLUMNS.map((column) => cells[column] ?? { text: null }));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------

const ordered = (start: LocalDate, end: LocalDate): [LocalDate, LocalDate] => (end < start ? [end, start] : [start, end]);

export function createDemoExtras(store: DemoStore): ExtrasRepository {
  const links = new Map<string, TransactionLink>();
  let lastLinkId = 0;

  return {
    async linkTypes() {
      await store.delay();
      return DEMO_LINK_TYPES.map((x) => ({ ...x }));
    },

    async linksOfJournal(journalId) {
      const id = journalId.trim();
      const existing = await store.read((l) => l.journalIds());
      if (!existing.has(id)) throw FireflyError.notFound();
      return [...links.values()]
        .filter((x) => (x.inwardJournalId === id || x.outwardJournalId === id) && existing.has(x.inwardJournalId) && existing.has(x.outwardJournalId))
        .sort((a, b) => Number(a.id) - Number(b.id));
    },

    async groupOfJournal(journalId) {
      const id = journalId.trim();
      const group = await store.read((l) => l.groups.find((g) => g.splits.some((s) => s.journalId === id)));
      if (!group) throw FireflyError.notFound();
      return group;
    },

    async createLink(linkTypeId, inwardJournalId, outwardJournalId, notes) {
      // Local checks first (every id a positive number, two different journals, notes not too long).
      const errors: Record<string, string[]> = {};
      const type = idOf(linkTypeId);
      const inward = idOf(inwardJournalId);
      const outward = idOf(outwardJournalId);
      const note = notes?.trim() || null;
      if (type == null) errors[FIELD_LINK_TYPE] = [t('data_link_unknown_type')];
      if (inward == null) errors[FIELD_INWARD] = [t('data_link_unknown_journal')];
      if (outward == null) errors[FIELD_OUTWARD] = [t('data_link_unknown_journal')];
      if (inward != null && inward === outward) {
        errors[FIELD_INWARD] = [t('data_link_same_journal')];
        errors[FIELD_OUTWARD] = [t('data_link_same_journal')];
      }
      if (note != null && note.length > MAX_NOTES_LENGTH) errors[FIELD_NOTES] = [t('data_link_notes_too_long')];
      if (Object.keys(errors).length) throw linkValidation(errors);
      if (!DEMO_LINK_TYPES.some((x) => x.id === type)) throw linkValidation({ [FIELD_LINK_TYPE]: [t('data_link_unknown_type')] });
      const existing = await store.read((l) => l.journalIds());
      if (!existing.has(inward!)) errors[FIELD_INWARD] = [t('data_link_unknown_journal')];
      if (!existing.has(outward!)) errors[FIELD_OUTWARD] = [t('data_link_unknown_journal')];
      if (Object.keys(errors).length) throw linkValidation(errors);
      const connects = (x: TransactionLink) =>
        (x.inwardJournalId === inward && x.outwardJournalId === outward) || (x.inwardJournalId === outward && x.outwardJournalId === inward);
      if ([...links.values()].some(connects)) {
        throw linkValidation({ [FIELD_INWARD]: [t('data_link_already_linked')], [FIELD_OUTWARD]: [t('data_link_already_linked')] });
      }
      lastLinkId++;
      const link: TransactionLink = { id: String(lastLinkId), linkTypeId: type!, inwardJournalId: inward!, outwardJournalId: outward!, notes: note };
      links.set(link.id, link);
      store.changes.emit();
      return { ...link };
    },

    async deleteLink(linkId) {
      await store.delay();
      if (!links.delete(linkId.trim())) throw FireflyError.notFound();
      store.changes.emit();
    },

    async expensesByCounterparty(start, end) {
      const [from, to] = ordered(start, end);
      return store.read((l) => byAccount(l, from, to, 'WITHDRAWAL'));
    },

    async expensesByTag(start, end) {
      const [from, to] = ordered(start, end);
      return store.read((l) => byTag(l, from, to));
    },

    async incomeByRevenue(start, end) {
      const [from, to] = ordered(start, end);
      return store.read((l) => byAccount(l, from, to, 'DEPOSIT'));
    },

    async exportTransactionsCsv(start, end) {
      const [from, to] = ordered(start, end);
      const csv = await store.read((l) => exportCsv(l, from, to));
      return new Blob([csv], { type: 'text/csv;charset=utf-8' });
    },
  };
}
