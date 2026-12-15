import { describe, expect, it } from 'vitest';
import type { ChartSeries, Money, Summary } from '@/domain/models';
import { addDays, firstOfMonth, lastOfMonth, today } from '@/lib/dates';
import { Big, ZERO } from '@/lib/decimal';
import { LIVE } from '../live';
import { expectAmount, liveKit } from '../liveKit';

const czk = (list: Money[]) => list.filter((m) => m.currency.code === 'CZK').reduce((acc, m) => acc.plus(m.amount), ZERO);
const seriesTotal = (series: ChartSeries[], label: string) =>
  series.filter((s) => s.label === label && s.currency.code === 'CZK').flatMap((s) => s.points).reduce((acc, p) => acc.plus(p.value), ZERO);

describe.skipIf(!LIVE)('live: dashboard data (summary and charts)', () => {
  const kit = liveKit();

  it('summary and income/expense history count new transactions, transfers excluded', async () => {
    const k = kit();
    const start = firstOfMonth(today());
    const end = lastOfMonth(today());
    const checking = await k.asset('Dashboard', '10000', 'defaultAsset', addDays(start, -40));
    const savings = await k.asset('Dashboard savings', '0', 'savingAsset', addDays(start, -40));
    const before: Summary = await k.f.summary(start, end);
    const historyBefore = await k.f.incomeExpenseHistory(start, end, '1M');

    await k.withdrawal(checking, '123.45', k.name('dashboard purchase'));
    await k.create({
      type: 'DEPOSIT',
      splits: [{ date: k.now(), amount: new Big('678.90'), description: k.name('dashboard income'), sourceName: k.name('Dashboard payer'), destinationId: checking.id }],
    });
    await k.create({
      type: 'TRANSFER',
      splits: [{ date: k.now(), amount: new Big('1000'), description: k.name('dashboard transfer'), sourceId: checking.id, destinationId: savings.id }],
    });

    const after = await k.f.summary(start, end);
    expectAmount(czk(after.spent).minus(czk(before.spent)), '-123.45', 'spent (negative)');
    expectAmount(czk(after.earned).minus(czk(before.earned)), '678.90', 'earned');
    expectAmount(czk(after.balance).minus(czk(before.balance)), '555.45', 'balance = earned + spent');
    expect(after.netWorth.some((m) => m.currency.code === 'CZK')).toBe(true);
    // A one-day summary is allowed (start == end).
    expect((await k.f.summary(today(), today())).spent.length).toBeGreaterThan(0);

    const historyAfter = await k.f.incomeExpenseHistory(start, end, '1M');
    expect(historyAfter.map((s) => s.label)).toEqual(expect.arrayContaining(['earned', 'spent']));
    expect(historyAfter[0].currency.code).toBe('CZK');
    expect(historyAfter[0].points[0].date).toBe(start);
    expectAmount(seriesTotal(historyAfter, 'spent').minus(seriesTotal(historyBefore, 'spent')), '123.45', 'spent in the chart (positive)');
    expectAmount(seriesTotal(historyAfter, 'earned').minus(seriesTotal(historyBefore, 'earned')), '678.90', 'earned in the chart');
    // Weekly buckets start on Monday.
    const weekly = await k.f.incomeExpenseHistory(addDays(today(), -20), today(), '1W');
    for (const p of weekly[0].points.slice(1)) expect(new Date(`${p.date}T00:00:00Z`).getUTCDay()).toBe(1);
  });

  it('balance history ends with the current balance of each account', async () => {
    const k = kit();
    const checking = await k.asset('History', '10000', 'defaultAsset', addDays(today(), -40));
    const second = await k.asset('History 2', '500', 'savingAsset', addDays(today(), -40));
    await k.withdrawal(checking, '250', k.name('history purchase'));
    const start = addDays(today(), -10);

    for (const period of ['1D', '1W', '1M'] as const) {
      const series = await k.f.accountBalanceHistory(start, today(), period, [checking.id, second.id]);
      expect(series.map((s) => s.id), period).toEqual([checking.id, second.id]);
      expect(series[0].label).toBe(checking.name);
      const points = series[0].points;
      expect(points[0].date).toBe(start);
      expectAmount(points[0].value, '10000', `first point (${period})`);
      expect(points[points.length - 1].date, `last point is the end (${period})`).toBe(today());
      expectAmount(points[points.length - 1].value, '9750', `balance at the end (${period})`);
      expectAmount(series[1].points[series[1].points.length - 1].value, '500', `second account (${period})`);
    }
    const all = await k.f.accountBalanceHistory(start, today(), '1D');
    expect(all.some((s) => s.id === checking.id), 'every active asset account by default').toBe(true);
    expect(await k.f.accountBalanceHistory(start, today(), '1D', [])).toEqual([]);
  });
});
