import { describe, expect, it } from 'vitest';
import type { Currency, Page, TransactionGroup, TransactionType } from '@/domain/models';
import type { FireflyRepository } from '@/domain/repository';
import { Big } from '@/lib/decimal';
import { dailyExpenses, dailyOn, loadWithdrawals, MAX_SPENDING_PAGES, parseYearMonth } from './spendingDays';
import { paceDelta, paceIsEmpty, spendingPace, spendingPaceData } from './spendingPace';
import { calendarWeeks, intensityOf, percentile90, spendingCalendarMonth } from './spendingCalendar';

const czk: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Koruna' };
const eur: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
let nextId = 0;

function tx(date: string, amount: string, currency: Currency = czk, type: TransactionType = 'WITHDRAWAL', subscriptionId: string | null = null): TransactionGroup {
  const id = String(++nextId);
  return {
    id,
    title: null,
    splits: [
      {
        journalId: id, type, date: `${date}T23:30:00+01:00`, amount: new Big(amount), currency, foreignAmount: null, foreignCurrency: null,
        description: 'x', sourceId: '1', sourceName: 'Účet', sourceType: null, destinationId: '2', destinationName: 'Obchod',
        destinationType: null, categoryId: null, categoryName: null, budgetId: null, budgetName: null, subscriptionId,
        subscriptionName: null, tags: [], notes: null, reconciled: false, hasAttachments: false, order: 0,
      },
    ],
  };
}

const d = (month: number, day: number) => `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
const eq = (a: Big | null | undefined, b: string) => expect(a?.eq(b)).toBe(true);

describe('daily expenses', () => {
  it('sums withdrawals per day in the primary currency only', () => {
    const groups = [tx(d(12, 1), '100'), tx(d(12, 1), '50'), tx(d(12, 2), '20', eur), tx(d(12, 3), '999', czk, 'TRANSFER')];
    const daily = dailyExpenses(groups, czk);
    expect(daily.currency).toBe(czk);
    eq(dailyOn(daily, d(12, 1)), '150');
    eq(dailyOn(daily, d(12, 3)), '0');
    expect(daily.omittedCurrencies).toEqual(['EUR']);
  });

  it('without the primary currency the one with the most spending is used', () => {
    const daily = dailyExpenses([tx(d(12, 1), '10', eur), tx(d(12, 1), '5', czk)], null);
    expect(daily.currency?.code).toBe('EUR');
  });

  it('subscription payments can be left out', () => {
    const groups = [tx(d(12, 1), '100'), tx(d(12, 1), '300', czk, 'WITHDRAWAL', '9')];
    eq(dailyOn(dailyExpenses(groups, czk), d(12, 1)), '400');
    eq(dailyOn(dailyExpenses(groups, czk, true), d(12, 1)), '100');
  });

  it('reads pages until the last one, at most MAX_SPENDING_PAGES', async () => {
    const pages = (total: number) =>
      ({
        transactions: async (page: number): Promise<Page<TransactionGroup>> => ({ items: [tx(d(12, 1), '1')], currentPage: page, totalPages: total, total }),
      }) as unknown as FireflyRepository;
    const three = await loadWithdrawals(pages(3), d(12, 1), d(12, 31));
    expect(three.groups).toHaveLength(3);
    expect(three.complete).toBe(true);
    const many = await loadWithdrawals(pages(100), d(12, 1), d(12, 31));
    expect(many.groups).toHaveLength(MAX_SPENDING_PAGES);
    expect(many.complete).toBe(false);
  });
});

describe('spending pace', () => {
  it('compares the cumulative spending by the same day of the month', () => {
    const groups = [tx(d(11, 2), '200'), tx(d(11, 20), '500'), tx(d(12, 1), '100'), tx(d(12, 3), '150')];
    const pace = spendingPace(dailyExpenses(groups, czk), d(12, 10));
    expect(pace.current).toHaveLength(31);
    eq(pace.spentToDate, '250');
    eq(pace.previousToDate, '200');
    eq(paceDelta(pace), '50');
    eq(pace.previousTotal, '700');
    expect(pace.current[10]).toBeNull();
    eq(pace.current[9], '250');
  });

  it('a shorter previous month keeps its last value on the missing days', () => {
    const pace = spendingPace(dailyExpenses([tx(d(11, 30), '300'), tx(d(12, 31), '10')], czk), d(12, 31));
    eq(pace.previous[30], '300');
    eq(pace.previousToDate, '300');
  });

  it('the first day of the month compares one day', () => {
    const pace = spendingPace(dailyExpenses([tx(d(11, 1), '40'), tx(d(12, 1), '10')], czk), d(12, 1));
    eq(paceDelta(pace), '-30');
    expect(pace.current.filter((v) => v !== null)).toHaveLength(1);
  });

  it('the card offers the chip only when some payment is a subscription', () => {
    const plain = spendingPaceData([tx(d(12, 1), '10')], d(12, 5), czk, true);
    expect(plain.hasSubscriptionPayments).toBe(false);
    const withSub = spendingPaceData([tx(d(12, 1), '10', czk, 'WITHDRAWAL', '1')], d(12, 5), czk, false);
    expect(withSub.hasSubscriptionPayments).toBe(true);
    expect(paceIsEmpty(withSub.withoutSubscriptions)).toBe(true);
    expect(withSub.complete).toBe(false);
  });
});

describe('spending calendar', () => {
  it('weeks start on Monday and pad the neighbouring months', () => {
    const weeks = calendarWeeks('2026-12'); // 1 Dec 2026 is a Tuesday
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    expect(weeks[0][0]).toBeNull();
    expect(weeks[0][1]).toBe(d(12, 1));
    expect(weeks[weeks.length - 1].filter(Boolean).pop()).toBe(d(12, 31));
    expect(weeks.flat().filter(Boolean)).toHaveLength(31);
  });

  it('the colour scale uses the 90th percentile', () => {
    const values = Array.from({ length: 10 }, (_, i) => new Big((i + 1) * 100));
    eq(percentile90(values), '900');
    expect(intensityOf(new Big(5000), new Big(900))).toBe(1);
    expect(intensityOf(new Big(450), new Big(900))).toBe(0.5);
    expect(intensityOf(new Big(0), new Big(900))).toBe(0);
  });

  it('the average counts the days up to today in the current month', () => {
    const month = spendingCalendarMonth('2026-12', { groups: [tx(d(12, 1), '100'), tx(d(12, 4), '300')], complete: true }, czk, d(12, 4));
    eq(month.total, '400');
    eq(month.average, '100');
    expect(month.groupsByDay.get(d(12, 4))).toHaveLength(1);
  });

  it('a past month averages over all its days, other currencies are listed but not added', () => {
    const month = spendingCalendarMonth('2026-11', { groups: [tx(d(11, 1), '300'), tx(d(11, 2), '5', eur), tx(d(12, 1), '1')], complete: true }, czk, d(12, 4));
    eq(month.total, '300');
    eq(month.average, '10');
    expect(month.omittedCurrencies).toEqual(['EUR']);
    expect(month.groupsByDay.get(d(11, 2))).toHaveLength(1);
  });

  it('parses the month parameter', () => {
    expect(parseYearMonth('2026-12')).toBe('2026-12');
    expect(parseYearMonth('2026-13')).toBeNull();
    expect(parseYearMonth('x')).toBeNull();
    expect(parseYearMonth(null)).toBeNull();
  });
});
