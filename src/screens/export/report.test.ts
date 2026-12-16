/* The financial overview: rankings, comparison with the period before, and the whole PDF from the demo data. */
process.env.TZ = 'Europe/Prague';

import { beforeEach, describe, expect, it } from 'vitest';
import { createDemoDataSourceWith } from '@/data/demo/dataSource';
import type { BudgetLimit, NamedAmount } from '@/domain/models';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import { printable } from '@/lib/pdf/pdfDocument';
import { CZK, EUR } from '@/screens/editor/testFixtures';
import { openPdf, pdfAssets } from '@/test/pdf';
import { budgetLines, flowPeriod, loadReport, monthsPerBar, ranked } from './reportData';
import { comparison, reportFileName, reportPdf } from './reportPdf';

beforeEach(() => setLanguageForTests('cs'));
const TODAY = '2026-12-16';
const demo = () => createDemoDataSourceWith({ today: () => TODAY, latencyMs: 0 });
const named = (name: string, amount: number, currency = CZK): NamedAmount => ({ id: name, name, amount: new Big(amount), currency });

describe('figures', () => {
  it('ranks the main currency and sums up the rest', () => {
    const many = Array.from({ length: 12 }, (_, i) => named(`n${i}`, 100 - i));
    const lines = ranked([...many, named('euro', 999, EUR)], CZK, 'Ostatní');
    expect(lines).toHaveLength(9);
    expect(lines[8]).toMatchObject({ name: 'Ostatní', other: true });
    expect(lines.reduce((s, l) => s + l.share, 0)).toBeCloseTo(1, 4);
    expect(ranked(many.slice(0, 9), CZK, 'Ostatní').some((l) => l.other)).toBe(false);
    expect(ranked([], CZK, 'x')).toEqual([]);
  });

  it('compares with the period before', () => {
    const f = (amount: number, before: number | null) => comparison({ amount: new Big(amount), others: [], before: before === null ? null : new Big(before) });
    expect([f(112, 100), f(80, 100), f(100, 100), f(5, null), f(5, 0)]).toEqual(['o 12\u00a0% víc než předtím', 'o 20\u00a0% míň než předtím', 'stejně jako předtím', null, null]);
  });

  it('leaves out budgets without a limit and spending, and picks the buckets by the length', () => {
    const budget = (name: string, spent: number) => ({ id: name, name, active: true, spent: [{ amount: new Big(-spent), currency: CZK }], limits: [] as BudgetLimit[], autoBudgetType: null, autoBudgetAmount: null, autoBudgetPeriod: null, notes: null, order: null });
    const november = { start: '2026-11-01', end: '2026-11-30' };
    expect(budgetLines([budget('a', 0), budget('b', 5)], CZK, november).map((b) => [b.name, b.spent.toFixed(), b.limit])).toEqual([['b', '5', null]]);
    const limit = (currency = CZK): BudgetLimit => ({ id: 'l', budgetId: 'c', ...november, amount: new Big(100), currency, spent: new Big(60), period: 'monthly' });
    const c = { ...budget('c', 5), limits: [limit(), limit(EUR)] };
    const lines = (period: typeof november) => budgetLines([c], CZK, period).map((b) => [b.currency.code, b.spent.toFixed(), b.limit?.toFixed() ?? null]);
    expect(lines(november)).toEqual([['CZK', '5', '100'], ['EUR', '0', '100']]);
    // A week against the limit of a month would say nothing.
    expect(lines({ start: '2026-11-28', end: '2026-12-04' })).toEqual([['CZK', '5', null]]);
    expect([flowPeriod({ start: '2026-12-01', end: '2026-12-10' }).unit, flowPeriod({ start: '2026-12-01', end: '2026-12-31' }).unit, flowPeriod({ start: '2026-01-01', end: '2026-12-31' }).unit]).toEqual(['day', 'week', 'month']);
  });

  it('knows how many months a bar of a long period has', () => {
    const flow = (dates: string[]) => dates.map((date) => ({ date, income: new Big(1), expenses: new Big(1) }));
    expect([monthsPerBar(flow(['2026-01-01', '2026-02-01', '2026-03-01'])), monthsPerBar(flow(['2024-02-15', '2024-04-01', '2024-07-01'])), monthsPerBar(flow(['2026-01-01']))]).toEqual([1, 3, 1]);
  });

  it('drops what the font cannot print', () => {
    expect([printable('🎉'), printable(' ')]).toEqual(['–', '']);
    expect(printable('Kavárna ☕️🎉 – oběd\n  pro dva')).toBe('Kavárna – oběd pro dva');
  });
});

describe('the PDF', () => {
  it('of a finished month compares it with the month before and ends with the account balances', async () => {
    const ds = demo();
    const period = { start: '2026-11-01', end: '2026-11-30' };
    const report = await loadReport(ds, period, TODAY, { transactions: false, otherName: 'Ostatní' });
    const summary = await ds.firefly.summary(period.start, period.end);
    expect(report.income.amount.eq(summary.earned[0].amount)).toBe(true);
    expect(report.expenses.amount.gt(0)).toBe(true);
    expect(report.expenses.before).not.toBeNull();
    expect(report.balancesAt).toBe('2026-11-30');
    // The table explains the net worth: liabilities belong to it.
    const own = report.accounts.filter((x) => x.account.includeInNetWorth && x.account.currency.code === 'CZK').reduce((s, x) => s.plus(x.end), new Big(0));
    expect(own.toFixed(2)).toBe(report.netWorth.amount.toFixed(2));
    const flow = report.flow.reduce((s, f) => s.plus(f.income), new Big(0));
    expect(flow.eq(report.income.amount)).toBe(true);
    const a = report.accounts[0];
    const [history] = await ds.firefly.accountBalanceHistory('2026-11-30', '2026-11-30', '1D', [a.account.id]);
    expect(a.end.eq(history.points.at(-1)!.value)).toBe(true);
    const file = await openPdf(reportPdf(pdfAssets(), report), 'report-month');
    expect(file.pages).toBeLessThanOrEqual(2);
    expect(reportFileName(period)).toBe('lampyris-prehled-2026-11-01-2026-11-30.pdf');
  });

  it('of a running month takes the net worth and the balances of the same day', async () => {
    const ds = demo();
    const [own] = await ds.firefly.accounts('asset');
    const period = { start: '2026-12-01', end: '2026-12-31' };
    const before = await loadReport(ds, period, TODAY, { transactions: false, otherName: 'x' });
    await ds.firefly.createTransaction({ type: 'WITHDRAWAL', applyRules: false, splits: [{ date: '2026-12-28T10:00:00+01:00', amount: new Big(15000), description: 'Dopředu', sourceId: own.id, destinationName: 'Obchod' }] });
    const after = await loadReport(ds, period, TODAY, { transactions: false, otherName: 'x' });
    expect(after.netWorth.amount.eq(before.netWorth.amount)).toBe(true);
    expect(after.accounts[0].end.eq(before.accounts[0].end)).toBe(true);
    expect(after.expenses.amount.minus(before.expenses.amount).toFixed()).toBe('15000');
  });

  it('of a running year has no comparison, today\u2019s balances and every transaction', async () => {
    setLanguageForTests('en');
    const ds = demo();
    const report = await loadReport(ds, { start: '2026-01-01', end: '2026-12-31' }, TODAY, { transactions: true, otherName: 'Other' });
    expect([report.income.before, report.balancesAt, report.flowUnit, report.truncated]).toEqual([null, TODAY, 'month', false]);
    expect(report.transactions!.length).toBeGreaterThan(100);
    const file = await openPdf(reportPdf(pdfAssets(), report), 'report-year');
    expect(file.pages).toBeGreaterThan(3);
  });
});
