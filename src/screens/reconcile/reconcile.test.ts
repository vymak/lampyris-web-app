/* Reconciliation: the sums, the hints, the correction, the whole flow on the demo data and the PDF protocol. */
process.env.TZ = 'Europe/Prague';

import { beforeEach, describe, expect, it } from 'vitest';
import { createDemoDataSourceWith } from '@/data/demo/dataSource';
import { createTransactionRequest, transactionPatchRequest } from '@/data/remote/writeRequests';
import { planBulkChange } from '@/domain/bulk';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big, ZERO } from '@/lib/decimal';
import { EUR, account, group, split } from '@/screens/editor/testFixtures';
import { pdfAssets, openPdf } from '@/test/pdf';
import { correctionDraft, explainingRows, isTicked, listedRange, reconcileReport, reconcileRows, reconcileSums, serverMidnight, unmarkedRows } from './reconcileLogic';
import { reconcileFileName, reconcilePdf } from './reconcilePdf';

beforeEach(() => setLanguageForTests('cs'));

const PERIOD = { start: '2026-12-01', end: '2026-12-15' };
const checking = account();
const at = (day: string) => `${day}T10:00:00+01:00`;
const groups = [
  group([split({ journalId: 'after', date: at('2026-12-16'), amount: new Big(5) })], null, 'g1'),
  group([split({ journalId: 'a', date: at('2026-12-10'), amount: new Big(100) }), split({ journalId: 'b', date: at('2026-12-10'), amount: new Big(20), reconciled: true })], 'Nákup', 'g2'),
  group([split({ journalId: 'in', type: 'DEPOSIT', date: at('2026-12-05'), amount: new Big(1000), sourceId: '50', sourceName: 'Zaměstnavatel', destinationId: '1' })], null, 'g3'),
  group([split({ journalId: 'euro', type: 'TRANSFER', date: at('2026-12-04'), amount: new Big(10), currency: EUR, foreignAmount: new Big(250), foreignCurrency: checking.currency, sourceId: '3', destinationId: '1' })], null, 'g4'),
  group([split({ journalId: 'before', date: at('2026-11-29'), amount: new Big(7) })], null, 'g5'),
  group([split({ journalId: 'settled', date: at('2026-11-28'), amount: new Big(8), reconciled: true })], null, 'g6'),
  group([split({ journalId: 'foreign', sourceId: '9', destinationId: '20', date: at('2026-12-04') })], null, 'g7'),
];
const none = new Map<string, boolean>();

describe('rows and sums', () => {
  const rows = reconcileRows(groups, checking, PERIOD);
  const big = (n: number | string) => new Big(n);
  /** Firefly III's balance before the period is the statement's unless given. */
  const sums = (choices: ReadonlyMap<string, boolean>, opening: number, closing: number, before = opening, list = rows) => reconcileSums(list, choices, big(opening), big(closing), big(before));

  it('lists the splits of the account, signed in its currency; only the period is ticked, reconciled or not', () => {
    expect(listedRange(PERIOD)).toEqual({ start: '2026-11-24', end: '2026-12-18' });
    expect(rows.map((r) => [r.journalId, r.amount.toFixed(), r.place, isTicked(r, none)])).toEqual([
      ['after', '-5', 'after', false],
      ['a', '-100', 'in', true],
      ['b', '-20', 'in', true],
      ['in', '1000', 'in', true],
      ['euro', '250', 'in', true],
      ['before', '-7', 'before', false],
      ['settled', '-8', 'before', false],
    ]);
  });

  it('adds up what is ticked and writes only what has no mark yet', () => {
    const s = sums(none, 500, 1630);
    expect([s.ticked.toFixed(), s.computed.toFixed(), s.difference.toFixed(), s.gap.toFixed()]).toEqual(['1130', '1630', '0', '0']);
    const choices = new Map([['in', false], ['before', true]]);
    expect(sums(choices, 500, 1630).difference.toFixed()).toBe('1007');
    expect(unmarkedRows(rows, choices).map((r) => r.journalId)).toEqual(['a', 'euro', 'before']);
  });

  it('lets a transaction of the statement before be left out although it is reconciled', () => {
    // "b" was on the statement before: its opening balance has it already, Firefly III's balance of that day has not.
    expect(sums(none, 480, 1630, 500).difference.toFixed()).toBe('20');
    expect(explainingRows(rows, none, sums(none, 480, 1630, 500)).map((r) => r.journalId)).toEqual(['b']);
    const left = sums(new Map([['b', false]]), 480, 1630, 500);
    expect([left.difference.toFixed(), left.gap.toFixed()]).toEqual(['0', '0']);
  });

  it('offers a transfer that the other account has reconciled already', () => {
    // "settled" arrived on this account only in the period.
    const open = sums(none, 508, 1630, 500);
    expect(open.difference.toFixed()).toBe('-8');
    expect(explainingRows(rows, none, open).map((r) => r.journalId)).toEqual(['settled']);
    const taken = sums(new Map([['settled', true]]), 508, 1630, 500);
    expect([taken.difference.toFixed(), taken.gap.toFixed()]).toEqual(['0', '0']);
  });

  it('does not explain a difference with a payment that is in the opening balance already', () => {
    // An expense of 7 is missing; an equal one from before the period would only hide it.
    const missing = sums(none, 500, 1623);
    expect(missing.difference.toFixed()).toBe('-7');
    expect(explainingRows(rows, none, missing)).toEqual([]);
    // Ticked by hand anyway, the sum fits but the account does not.
    const forced = sums(new Map([['before', true]]), 500, 1623);
    expect([forced.difference.toFixed(), forced.gap.toFixed()]).toEqual(['0', '7']);
  });

  it('tells an older difference from the one of this statement', () => {
    const s = sums(none, 520, 1650, 500);
    expect([s.difference.toFixed(), s.gap.toFixed()]).toEqual(['0', '-20']);
  });

  it('names the one transaction that explains the difference', () => {
    expect(explainingRows(rows, none, sums(none, 500, 1730)).map((r) => r.journalId)).toEqual(['a']);
    expect(explainingRows(rows, none, sums(none, 500, 1630))).toEqual([]);
  });

  it('starts the next statement clean', () => {
    const marked = groups.map((g) => ({ ...g, splits: g.splits.map((x) => ({ ...x, reconciled: x.journalId !== 'after' })) }));
    const next = reconcileRows(marked, checking, { start: '2026-12-16', end: '2026-12-31' });
    const s = sums(none, 1000, 995, 1000, next);
    expect([s.difference.toFixed(), s.gap.toFixed(), unmarkedRows(next, none).map((r) => r.journalId).join()]).toEqual(['0', '0', 'after']);
  });
});

describe('what is written', () => {
  it('marks only the chosen splits and lists every split of the group', () => {
    const plan = planBulkChange(groups[1], { kind: 'reconcile', journalIds: ['a'], reconciled: true });
    expect(plan).toEqual({ status: 'change', patches: [{ journalId: 'a', reconciled: true }] });
    if (plan.status !== 'change') return;
    expect(transactionPatchRequest(groups[1], plan.patches)).toMatchObject({ apply_rules: false, transactions: [{ transaction_journal_id: 'a', reconciled: true }, { transaction_journal_id: 'b' }] });
    expect(planBulkChange(groups[1], { kind: 'reconcile', journalIds: ['b'], reconciled: true })).toEqual({ status: 'unchanged' });
    expect(planBulkChange(groups[1], { kind: 'reconcile', journalIds: ['b'], reconciled: false })).toEqual({ status: 'change', patches: [{ journalId: 'b', reconciled: false }] });
  });

  it('dates the correction by the midnight of the server', () => {
    expect(serverMidnight(groups, PERIOD.end)).toBe('2026-12-15T00:00:00+01:00');
    const utc = groups.map((g) => ({ ...g, splits: g.splits.map((s) => ({ ...s, date: `${s.date.slice(0, 19)}Z` })) }));
    expect(serverMidnight(utc, PERIOD.end)).toBe('2026-12-15T00:00:00Z');
    expect(serverMidnight([], PERIOD.end)).toBe('2026-12-15T00:00:00+01:00');
  });

  it('corrects through the reconciliation account, or with an ordinary transaction without one', () => {
    const body = (difference: number, own: string | null) => createTransactionRequest(correctionDraft(checking, new Big(difference), '2026-12-15T00:00:00+01:00', 'Vyrovnání', own, 'Vyrovnání zůstatku')).transactions[0];
    expect(body(3, '77')).toMatchObject({ type: 'reconciliation', amount: '3', source_id: '77', destination_id: '1', reconciled: true });
    expect(body(-3, '77')).toMatchObject({ type: 'reconciliation', amount: '3', source_id: '1', destination_id: '77', reconciled: true });
    expect(body(3, null)).toMatchObject({ type: 'deposit', source_name: 'Vyrovnání zůstatku', destination_id: '1' });
    expect(body(-3, null)).toMatchObject({ type: 'withdrawal', source_id: '1', destination_name: 'Vyrovnání zůstatku' });
  });
});

describe('on the demo data', () => {
  it('marks the period, books the correction without touching income and expenses, and fits afterwards', async () => {
    const ds = createDemoDataSourceWith({ today: () => '2026-12-16', latencyMs: 0 });
    const own = (await ds.firefly.accounts('asset')).find((a) => a.accountNumber === '2801234567/2010')!;
    const balance = async (day: string) => (await ds.firefly.accountBalanceHistory(day, day, '1D', [own.id]))[0].points.at(-1)!.value;
    const load = async () => {
      const range = listedRange(PERIOD);
      return reconcileRows((await ds.firefly.accountTransactions(own.id, 1, range.start, range.end)).items, own, PERIOD);
    };
    const opening = await balance('2026-11-30');
    const stored = await balance('2026-12-15');
    const closing = stored.plus('12.34');
    const before = await ds.firefly.summary(PERIOD.start, PERIOD.end);

    const rows = await load();
    const sums = reconcileSums(rows, none, opening, closing, opening);
    expect(sums.difference.toFixed()).toBe('12.34');
    const toMark = unmarkedRows(rows, none);
    const result = await ds.firefly.updateTransactions([...new Set(toMark.map((r) => r.groupId))], { kind: 'reconcile', journalIds: toMark.map((r) => r.journalId), reconciled: true });
    expect(result.items.every((i) => i.status === 'done')).toBe(true);
    await ds.firefly.createTransaction(correctionDraft(own, sums.difference, serverMidnight([], PERIOD.end), 'Vyrovnání', await ds.firefly.reconciliationAccountId(own), 'x'));

    const after = await load();
    expect(after.filter((r) => r.place === 'in').every((r) => r.reconciled)).toBe(true);
    expect(reconcileSums(after, none, opening, closing, opening).difference.eq(0)).toBe(true);
    expect(unmarkedRows(after, none)).toEqual([]);
    expect((await balance('2026-12-15')).eq(closing)).toBe(true);
    const summary = await ds.firefly.summary(PERIOD.start, PERIOD.end);
    expect(summary.earned[0].amount.eq(before.earned[0].amount)).toBe(true);
    expect((await ds.firefly.accounts('all')).some((a) => a.type === 'RECONCILIATION')).toBe(false);
  });
});

describe('the protocol', () => {
  it('lists what was reconciled, the correction and what stayed open', async () => {
    const rows = reconcileRows(groups, checking, PERIOD);
    const choices = new Map([['euro', false]]);
    const [opening, closing] = [new Big(500), new Big(1380)];
    const sums = reconcileSums(rows, choices, opening, closing, new Big(490));
    const report = reconcileReport(checking, PERIOD, opening, closing, rows, choices, sums);
    expect([report.rows.map((r) => r.journalId), report.open.map((r) => r.journalId), report.difference.eq(ZERO), report.gap.toFixed()]).toEqual([['in', 'b', 'a'], ['euro'], true, '-10']);
    expect(reconcileFileName(report)).toBe('lampyris-odsouhlaseni-2026-12-01-2026-12-15.pdf');
    const file = await openPdf(reconcilePdf(pdfAssets(), report), 'reconcile');
    expect(file.pages).toBe(1);
    expect(file.bytes).toBeLessThan(400_000);
  });
});
