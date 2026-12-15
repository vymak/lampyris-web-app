import { describe, expect, it } from 'vitest';
import { csvRecords, unescapeFormula } from '@/data/remote/exportCsv';
import { t } from '@/i18n/i18n';
import { addDays, dateOf } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import { LIVE } from '../live';
import { expectAmount, expectFireflyError, liveKit } from '../liveKit';
import { tinyPng, zipBytes } from '../liveFiles';

describe.skipIf(!LIVE)('live: links, insights, CSV export and attachments', () => {
  const kit = liveKit();

  it('links transactions by their journals, lists and unlinks them', async () => {
    const k = kit();
    const checking = await k.asset('Links');
    const shop = k.name('Link shop');
    const purchase = await k.withdrawal(checking, '300', k.name('original purchase'), { destinationName: shop });
    const related = await k.create({
      type: 'WITHDRAWAL',
      groupTitle: k.name('additional payment'),
      splits: [
        { date: k.now(), amount: new Big('80'), description: k.name('additional A'), sourceId: checking.id, destinationName: shop },
        { date: k.now(), amount: new Big('40'), description: k.name('additional B'), sourceId: checking.id, destinationName: shop },
      ],
    });
    const purchaseJournal = purchase.splits[0].journalId;
    // A journal id that differs from the group id, so a group id sent by mistake shows.
    const relatedSplit = related.splits.find((s) => s.journalId !== related.id)!;
    const otherSplit = related.splits.find((s) => s.journalId !== relatedSplit.journalId)!;
    const types = await k.x.linkTypes();
    const type = types.find((x) => x.name === 'Refund') ?? types.find((x) => x.name === 'Related')!;

    const notes = k.name('link note');
    const link = await k.x.createLink(type.id, relatedSplit.journalId, purchaseJournal, notes);
    k.later(`link ${link.id}`, () => k.x.deleteLink(link.id));
    expect(link.linkTypeId).toBe(type.id);
    expect(link.inwardJournalId).toBe(relatedSplit.journalId);
    expect(link.outwardJournalId).toBe(purchaseJournal);
    expect(link.notes).toBe(notes);
    expect((await k.x.linksOfJournal(purchaseJournal)).map((l) => l.id)).toEqual([link.id]);
    expect((await k.x.linksOfJournal(relatedSplit.journalId)).map((l) => l.id)).toEqual([link.id]);
    expect(await k.x.linksOfJournal(otherSplit.journalId)).toEqual([]);

    const group = await k.x.groupOfJournal(relatedSplit.journalId);
    expect(group.id).toBe(related.id);
    expect(group.splits.map((s) => s.journalId).sort()).toEqual(related.splits.map((s) => s.journalId).sort());

    // One link per pair of journals, whatever the type or the direction.
    const otherType = types.find((x) => x.id !== type.id) ?? type;
    const duplicate = await expectFireflyError(() => k.x.createLink(otherType.id, purchaseJournal, relatedSplit.journalId), 'validation');
    expect(duplicate.message).toBe(t('data_link_already_linked'));
    await expectFireflyError(() => k.x.createLink(type.id, purchaseJournal, purchaseJournal), 'validation');

    await k.x.deleteLink(link.id);
    expect(await k.x.linksOfJournal(purchaseJournal)).toEqual([]);
    expect(await k.x.linksOfJournal(relatedSplit.journalId)).toEqual([]);
  });

  it('insight charts and the CSV export include new transactions', async () => {
    const k = kit();
    const checking = await k.asset('Insights');
    const tag = k.name('insight tag');
    const shop = k.name('Insight shop');
    const tagged = await k.withdrawal(checking, '432.10', `${k.name('insights')}, purchase`, { destinationName: shop, tags: [tag], notes: `${k.name('line 1')}\nline 2` });
    const untagged = await k.withdrawal(checking, '15', k.name('untagged'), { destinationId: tagged.splits[0].destinationId, destinationName: null });
    const payer = k.name('Insight payer');
    const income = await k.create({
      type: 'DEPOSIT',
      splits: [{ date: k.now(), amount: new Big('777'), description: k.name('insight income'), sourceName: payer, destinationId: checking.id }],
    });
    const day = dateOf(tagged.splits[0].date);
    const from = addDays(day, -1);
    const to = addDays(day, 1);

    const byCounterparty = await k.x.expensesByCounterparty(from, to);
    expect(byCounterparty.every((r) => r.amount.gt(0))).toBe(true);
    const shopRow = byCounterparty.filter((r) => r.id === tagged.splits[0].destinationId);
    expect(shopRow.map((r) => [r.name, r.amount.toFixed(), r.currency.code])).toEqual([[shop, '447.1', 'CZK']]);

    const byTag = await k.x.expensesByTag(from, to);
    expectAmount(byTag.find((r) => r.name === tag)?.amount, '432.10', 'the tagged withdrawal');
    const withoutTag = byTag.find((r) => r.id === null && r.currency.code === 'CZK');
    expect(withoutTag?.name).toBe(t('data_no_tag'));
    expect(withoutTag!.amount.gte(15)).toBe(true);

    const byRevenue = await k.x.incomeByRevenue(from, to);
    expect(byRevenue.filter((r) => r.id === income.splits[0].sourceId).map((r) => [r.name, r.amount.toFixed()])).toEqual([[payer, '777']]);

    const rows = async (start: string, end: string) => {
      const text = await (await k.x.exportTransactionsCsv(start, end)).text();
      const [header, ...records] = [...csvRecords(text)].map((r) => r.fields);
      expect(header).toEqual(expect.arrayContaining(['group_id', 'journal_id', 'type', 'amount', 'description', 'date', 'notes']));
      return records.filter((f) => f.length > 1).map((f) => Object.fromEntries(header.map((h, i) => [h, f[i] ?? ''])));
    };
    const all = await rows(from, to);
    const row = all.find((r) => r.journal_id === tagged.splits[0].journalId);
    expect(row, 'the tagged withdrawal is exported').toBeDefined();
    expect(row!.group_id).toBe(tagged.id);
    expect(row!.type).toBe('Withdrawal');
    expect(unescapeFormula(row!.description)).toBe(tagged.splits[0].description);
    expect(new Big(unescapeFormula(row!.amount)).toFixed()).toBe('-432.1');
    expect(row!.notes).toContain('line 2');
    expect(all.some((r) => r.journal_id === untagged.splits[0].journalId)).toBe(true);
    expect(all.some((r) => r.journal_id === income.splits[0].journalId)).toBe(true);

    // One day only: asked as day..day+1, the next day's rows dropped.
    const oneDay = await rows(day, day);
    expect(oneDay.some((r) => r.journal_id === tagged.splits[0].journalId)).toBe(true);
    expect(oneDay.every((r) => r.date.startsWith(day))).toBe(true);
  });

  it('attachments are uploaded to a split, listed, downloaded and deleted', async () => {
    const k = kit();
    const checking = await k.asset('Attachments');
    const tx = await k.withdrawal(checking, '199', k.name('purchase with receipt'));
    expect(tx.splits[0].hasAttachments).toBe(false);
    const png = tinyPng();
    const fileName = `${k.name('receipt')}.png`;
    const title = k.name('receipt title');

    const uploaded = await k.att.upload(tx.splits[0].journalId, new Blob([png]), fileName, title);
    k.later(`attachment ${uploaded.id}`, () => k.att.delete(uploaded.id));
    expect(uploaded.size).toBe(png.length);
    expect(uploaded.mime).toBe('image/png');
    expect(uploaded.journalId).toBe(tx.splits[0].journalId);
    expect(uploaded.filename).toBe(fileName);
    expect(uploaded.title).toBe(title);

    expect((await k.att.transactionAttachments(tx.id)).map((a) => a.id)).toEqual([uploaded.id]);
    expect((await k.f.transaction(tx.id)).splits[0].hasAttachments).toBe(true);
    const downloaded = new Uint8Array(await (await k.att.download(uploaded.id)).arrayBuffer());
    expect(Buffer.from(downloaded).equals(png)).toBe(true);

    await k.att.delete(uploaded.id);
    expect(await k.att.transactionAttachments(tx.id)).toEqual([]);
    expect((await k.f.transaction(tx.id)).splits[0].hasAttachments).toBe(false);
  });

  it('a file the server refuses leaves no empty attachment behind', async () => {
    const k = kit();
    const checking = await k.asset('Refused attachment');
    const tx = await k.withdrawal(checking, '55', k.name('refused attachment'));
    const error = await expectFireflyError(() => k.att.upload(tx.splits[0].journalId, new Blob([zipBytes(k.name('archive'))]), `${k.name('archive')}.zip`), 'validation');
    expect(Object.keys(error.fieldErrors)).toEqual(['file']);
    expect(await k.att.transactionAttachments(tx.id)).toEqual([]);
    expect((await k.f.transaction(tx.id)).splits[0].hasAttachments, 'no empty "ghost" record on the split').toBe(false);
    await expectFireflyError(() => k.att.upload(tx.splits[0].journalId, new Blob([]), 'empty.png'), 'validation');
  });
});
