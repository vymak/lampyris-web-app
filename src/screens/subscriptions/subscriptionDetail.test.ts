import { describe, expect, it } from 'vitest';
import type { Currency, Subscription } from '@/domain/models';
import { Big } from '@/lib/decimal';
import { buildSubscriptionDetail, detailWindow } from './subscriptionDetail';

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Koruna' };
const TODAY = '2026-12-18';

function sub(overrides: Partial<Subscription> = {}): Subscription {
  return {
    id: '1',
    name: 'Posilovna',
    currency: CZK,
    amountMin: new Big('890'),
    amountMax: new Big('890'),
    date: '2025-01-05',
    endDate: null,
    repeatFrequency: 'monthly',
    skip: 0,
    active: true,
    payDates: [],
    paidDates: [],
    nextExpectedMatch: null,
    notes: null,
    groupTitle: null,
    groupId: null,
    ...overrides,
  };
}

const paid = (date: string, group: string | null = `g-${date}`) => ({ date, transactionGroupId: group, transactionJournalId: group });

describe('detailWindow', () => {
  it('runs from the first day 12 months back to the last day 3 months ahead', () => {
    expect(detailWindow(TODAY)).toEqual({ start: '2025-12-01', end: '2027-03-31' });
    expect(detailWindow('2026-01-31')).toEqual({ start: '2025-01-01', end: '2026-04-30' });
  });
});

describe('buildSubscriptionDetail', () => {
  it('lists the payments of the window newest first', () => {
    const detail = buildSubscriptionDetail(sub({ paidDates: [paid('2026-10-05'), paid('2026-12-05'), paid('2026-11-04', null), paid('2025-11-05')] }), TODAY);
    expect(detail.paid.map((p) => p.date)).toEqual(['2026-12-05', '2026-11-04', '2026-10-05']);
  });

  it('takes the status of the current month, like the list', () => {
    const detail = buildSubscriptionDetail(sub({ paidDates: [paid('2026-12-05')], payDates: ['2027-01-05', '2027-02-05', '2027-03-05'] }), TODAY);
    expect(detail.item.status).toBe('PAID');
    expect(detail.item.nextDate).toBe('2027-01-05');
  });

  it('shows the expected dates from today on that are not paid', () => {
    // The demo data lists every expected date; the ones on or before the last payment and the overdue ones are left out.
    const payDates = ['2026-10-05', '2026-11-05', '2026-12-05', '2027-01-05', '2027-02-05', '2027-03-05'];
    const detail = buildSubscriptionDetail(sub({ payDates, paidDates: [paid('2026-11-04')] }), TODAY);
    expect(detail.upcoming).toEqual(['2027-01-05', '2027-02-05', '2027-03-05']);
    expect(detail.item.status).toBe('OVERDUE');
  });

  it('counts a payment due today as upcoming', () => {
    const detail = buildSubscriptionDetail(sub({ date: '2025-01-18', payDates: ['2026-12-18', '2027-01-18'] }), TODAY);
    expect(detail.upcoming).toEqual(['2026-12-18', '2027-01-18']);
  });

  it('expects nothing of an inactive subscription', () => {
    const detail = buildSubscriptionDetail(sub({ active: false, payDates: ['2027-01-05'] }), TODAY);
    expect(detail.upcoming).toEqual([]);
    expect(detail.item.status).toBe('INACTIVE');
  });
});
