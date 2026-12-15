import { beforeEach, describe, expect, it } from 'vitest';
import { FireflyError } from '@/domain/errors';
import { setLanguageForTests } from '@/i18n/i18n';
import type { LinkType, TransactionGroup, TransactionLink } from '@/domain/models';
import type { ExtrasRepository } from '@/domain/repository';
import {
  connects, defaultLinkDirection, defaultLinkTypeId, editorAlreadyLinked, editorCanCreate, editorDirection, fetchLinksOfGroup,
  initialSplit, isAlreadyLinkedError, isSymmetric, linkEndpoints, linkPhrase, linkSentence, linkTypeName, resolveLinkRows,
  sortLinkTypes, type LinkEditorModel,
} from './links';
import { group, split } from './testData';

const TYPES: LinkType[] = [
  { id: '7', name: 'Záloha', inward: 'je zálohou na', outward: 'má zálohu', editable: true },
  { id: '2', name: 'Refund', inward: 'is (partially) refunded by', outward: '(partially) refunds', editable: false },
  { id: '1', name: 'Related', inward: 'relates to', outward: 'relates to', editable: false },
  { id: '4', name: 'Reimbursement', inward: 'is (partially) reimbursed by', outward: '(partially) reimburses', editable: false },
  { id: '3', name: 'Paid', inward: 'is (partially) paid for by', outward: '(partially) pays for', editable: false },
];

const link = (id: string, linkTypeId: string, inward: string, outward: string, notes: string | null = null): TransactionLink => ({
  id, linkTypeId, inwardJournalId: inward, outwardJournalId: outward, notes,
});

beforeEach(() => setLanguageForTests('cs'));

describe('link types', () => {
  it('sorts the seeded types first, then by name', () => {
    expect(sortLinkTypes(TYPES).map((t) => t.id)).toEqual(['1', '2', '3', '4', '7']);
  });

  it('preselects Related', () => {
    expect(defaultLinkTypeId(TYPES)).toBe('1');
    expect(defaultLinkTypeId([TYPES[0]])).toBe('7');
    expect(defaultLinkTypeId([])).toBeNull();
  });

  it('names and phrases the seeded types in the app language, the others as the server sends them', () => {
    expect(linkTypeName(TYPES[1])).toBe('Vrácení peněz');
    expect(linkTypeName(TYPES[0])).toBe('Záloha');
    expect(linkPhrase(TYPES[1], 'INWARD')).toBe('je (částečně) vrácena transakcí');
    expect(linkPhrase(TYPES[1], 'OUTWARD')).toBe('(částečně) vrací peníze za');
    expect(linkPhrase(TYPES[0], 'OUTWARD')).toBe('má zálohu');
    expect(linkPhrase(null, 'OUTWARD')).toBe('je propojena s');
  });

  it('treats an editable type named like a seeded one as the server names it', () => {
    const custom: LinkType = { id: '9', name: 'Refund', inward: 'a', outward: 'b', editable: true };
    expect(linkPhrase(custom, 'OUTWARD')).toBe('b');
  });

  it('builds the sentence for a split', () => {
    expect(linkSentence(TYPES[2], 'OUTWARD', null)).toBe('Tato transakce souvisí s');
    expect(linkSentence(TYPES[2], 'OUTWARD', 2)).toBe('Část 2 této transakce souvisí s');
  });

  it('knows symmetric types', () => {
    expect(isSymmetric(TYPES[2])).toBe(true);
    expect(isSymmetric(TYPES[1])).toBe(false);
    expect(isSymmetric({ id: '8', name: 'X', inward: 'Same ', outward: 'same', editable: true })).toBe(true);
  });
});

describe('direction', () => {
  it('starts a withdrawal on the outward side unless the other is a withdrawal too', () => {
    expect(defaultLinkDirection('WITHDRAWAL', 'DEPOSIT')).toBe('INWARD');
    expect(defaultLinkDirection('WITHDRAWAL', null)).toBe('INWARD');
    expect(defaultLinkDirection('WITHDRAWAL', 'WITHDRAWAL')).toBe('OUTWARD');
    expect(defaultLinkDirection('DEPOSIT', 'WITHDRAWAL')).toBe('OUTWARD');
  });

  it('maps a direction to inward and outward ids', () => {
    expect(linkEndpoints('OUTWARD', 'own', 'other')).toEqual(['own', 'other']);
    expect(linkEndpoints('INWARD', 'own', 'other')).toEqual(['other', 'own']);
  });
});

describe('connects and errors', () => {
  it('finds a link in either direction', () => {
    const links = [link('1', '1', 'a', 'b')];
    expect(connects(links, 'b', 'a')).toBe(true);
    expect(connects(links, 'a', 'c')).toBe(false);
  });

  it('recognises the duplicate-link 422', () => {
    const duplicate = FireflyError.validation('x', { inward_id: ['Already have a link'], outward_id: ['Already have a link'] });
    expect(isAlreadyLinkedError(duplicate)).toBe(true);
    expect(isAlreadyLinkedError(FireflyError.validation('x', { notes: ['too long'] }))).toBe(false);
    expect(isAlreadyLinkedError(new Error('x'))).toBe(false);
  });
});

function fakeExtras(linksByJournal: Record<string, TransactionLink[]>, groupsByJournal: Record<string, TransactionGroup | null>): ExtrasRepository {
  return {
    linkTypes: async () => TYPES,
    linksOfJournal: async (id) => {
      const links = linksByJournal[id];
      if (!links) throw FireflyError.notFound();
      return links;
    },
    groupOfJournal: async (id) => {
      const g = groupsByJournal[id];
      if (!g) throw FireflyError.notFound();
      return g;
    },
    createLink: async () => {
      throw new Error('unused');
    },
    deleteLink: async () => undefined,
    expensesByCounterparty: async () => [],
    expensesByTag: async () => [],
    incomeByRevenue: async () => [],
    exportTransactionsCsv: async () => new Blob(),
  };
}

describe('loading links', () => {
  const own = group('10', [split('101'), split('102')], 'Nákup');
  const refund = group('20', [split('201', { type: 'DEPOSIT', description: 'Vratka' })]);

  it('deduplicates links of several splits and resolves both sides', async () => {
    const internal = link('5', '1', '101', '102');
    const refundLink = link('3', '2', '201', '102');
    const gone = link('4', '1', '101', '999');
    const extras = fakeExtras({ '101': [internal, gone], '102': [internal, refundLink] }, { '201': refund });
    const links = await fetchLinksOfGroup(extras, own);
    expect(links.map((l) => l.id)).toEqual(['5', '4', '3']);

    const rows = await resolveLinkRows(extras, own, links, TYPES);
    // The link to a deleted journal is left out; split 1 first, then by id.
    expect(rows.map((r) => [r.id, r.ownJournalId, r.direction, r.otherGroup.id, r.otherSplit.journalId])).toEqual([
      ['5', '101', 'OUTWARD', '10', '102'],
      ['3', '102', 'INWARD', '20', '201'],
    ]);
    expect(rows[1].type?.name).toBe('Refund');
  });

  it('treats a vanished journal as one without links', async () => {
    const extras = fakeExtras({ '101': [] }, {});
    expect(await fetchLinksOfGroup(extras, own)).toEqual([]);
  });
});

describe('editor state', () => {
  const own = group('10', [split('101', { type: 'WITHDRAWAL' })]);
  const other = group('20', [split('201', { type: 'DEPOSIT' }), split('202', { type: 'DEPOSIT' })]);
  const model = (over: Partial<LinkEditorModel> = {}): LinkEditorModel => ({
    ownGroup: own,
    ownJournalId: '101',
    existingLinks: [],
    types: sortLinkTypes(TYPES),
    typeId: '2',
    manualDirection: null,
    target: { group: other, journalId: '202', loading: false, error: null },
    ...over,
  });

  it('chooses the direction by the transaction types until swapped', () => {
    expect(editorDirection(model())).toBe('INWARD');
    expect(editorDirection(model({ manualDirection: 'OUTWARD' }))).toBe('OUTWARD');
    expect(editorDirection(model({ typeId: '1' }))).toBe('OUTWARD');
  });

  it('can create only with a type, a loaded target split and no existing link', () => {
    expect(editorCanCreate(model(), false)).toBe(true);
    expect(editorCanCreate(model(), true)).toBe(false);
    expect(editorCanCreate(model({ target: { group: other, journalId: null, loading: false, error: null } }), false)).toBe(false);
    expect(editorCanCreate(model({ target: { group: other, journalId: '202', loading: true, error: null } }), false)).toBe(false);
    const linked = model({ existingLinks: [link('1', '1', '202', '101')] });
    expect(editorAlreadyLinked(linked)).toBe(true);
    expect(editorCanCreate(linked, false)).toBe(false);
  });

  it('preselects the only possible split', () => {
    expect(initialSplit(other, null, null)).toBeNull();
    expect(initialSplit(other, '202', null)).toBe('202');
    expect(initialSplit(other, null, '201')).toBe('202');
  });
});
