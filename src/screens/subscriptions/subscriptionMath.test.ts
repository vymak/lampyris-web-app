import { beforeAll, describe, expect, it } from 'vitest';
import type { Currency, Subscription } from '@/domain/models';
import { period } from '@/domain/period';
import { Big } from '@/lib/decimal';
import { setLanguageForTests } from '@/i18n/i18n';
import {
  averageAmount, buildSubscriptionItem, buildSubscriptionsData, frequencyText, isDueSoon, monthlyCost, nextOccurrence, occurrences, paidFraction,
  settledOccurrences, stableColorIndex, unitsBetween,
} from './subscriptionMath';
import { formatAmountRange, frequencyLabel, subscriptionSubtitle } from './subscriptionTexts';

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Koruna' };
const EUR: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
const TODAY = '2026-12-10';
const DECEMBER = period('2026-12-01', '2026-12-31');

function sub(overrides: Partial<Subscription> = {}): Subscription {
  return {
    id: '1',
    name: 'Streamovací služba',
    currency: CZK,
    amountMin: new Big('259'),
    amountMax: new Big('259'),
    date: '2025-10-07',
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

beforeAll(() => setLanguageForTests('cs'));

describe('amounts', () => {
  it('averages min and max with two extra decimals', () => {
    expect(averageAmount(sub({ amountMin: new Big('449'), amountMax: new Big('520') })).toString()).toBe('484.5');
    expect(averageAmount(sub({ amountMin: new Big('1'), amountMax: new Big('2.01') })).toFixed(4)).toBe('1.5050');
  });

  it('normalises to one month', () => {
    expect(monthlyCost(sub({ repeatFrequency: 'yearly', amountMin: new Big(1200), amountMax: new Big(1200) }))!.toString()).toBe('100');
    expect(monthlyCost(sub({ repeatFrequency: 'weekly', amountMin: new Big(12), amountMax: new Big(12) }))!.toString()).toBe('52');
    expect(monthlyCost(sub({ repeatFrequency: 'monthly', skip: 1, amountMin: new Big(100), amountMax: new Big(100) }))!.toString()).toBe('50');
    expect(monthlyCost(sub({ repeatFrequency: 'half-year', amountMin: new Big(600), amountMax: new Big(600) }))!.toString()).toBe('100');
    expect(monthlyCost(sub({ repeatFrequency: 'fortnightly' }))).toBeNull();
  });
});

describe('occurrences', () => {
  it('counts whole months like java.time', () => {
    expect(unitsBetween('2026-01-31', '2026-02-28', 'MONTHS')).toBe(0);
    expect(unitsBetween('2026-01-31', '2026-03-31', 'MONTHS')).toBe(2);
    expect(unitsBetween('2024-02-29', '2026-02-28', 'YEARS')).toBe(1);
    expect(unitsBetween('2026-12-01', '2026-12-15', 'WEEKS')).toBe(2);
  });

  it('keeps the 31st at the end of shorter months', () => {
    expect(occurrences(sub({ date: '2026-01-31' }), '2026-01-01', '2026-04-30')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  });

  it('respects skip and the end date', () => {
    expect(occurrences(sub({ date: '2026-01-15', skip: 1 }), '2026-01-01', '2026-12-31')).toEqual(['2026-01-15', '2026-03-15', '2026-05-15', '2026-07-15', '2026-09-15', '2026-11-15']);
    expect(occurrences(sub({ date: '2026-01-15', endDate: '2026-03-01' }), '2026-01-01', '2026-12-31')).toEqual(['2026-01-15', '2026-02-15']);
  });

  it('jumps close to a far start', () => {
    expect(occurrences(sub({ date: '2000-01-01', repeatFrequency: 'daily' }), '2026-12-30', '2027-01-01')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01']);
  });

  it('is null without an anchor or with an unknown frequency', () => {
    expect(occurrences(sub({ date: null }), '2026-01-01', '2026-12-31')).toBeNull();
    expect(occurrences(sub({ repeatFrequency: 'x' }), '2026-01-01', '2026-12-31')).toBeNull();
  });

  it('finds the next occurrence', () => {
    expect(nextOccurrence(sub(), '2026-12-08')).toBe('2027-01-07');
  });

  it('settles the nearest due date only inside the period', () => {
    const s = sub({ date: '2026-01-20' });
    expect([...settledOccurrences(s, DECEMBER, ['2026-12-17'])!]).toEqual(['2026-12-20']);
    // A late payment for November's due date does not settle December's one.
    expect([...settledOccurrences(s, DECEMBER, ['2026-12-01'])!]).toEqual([]);
  });
});

describe('items', () => {
  it('marks paid subscriptions and finds the next payment after the period', () => {
    const item = buildSubscriptionItem(
      sub({ paidDates: [{ transactionGroupId: '101', transactionJournalId: '201', date: '2026-12-07' }], nextExpectedMatch: '2027-01-07' }),
      DECEMBER,
      TODAY,
    );
    expect(item.status).toBe('PAID');
    expect(item.nextDate).toBe('2027-01-07');
    expect(item.unpaidDates).toEqual([]);
  });

  it('marks overdue and expected payments', () => {
    const overdue = buildSubscriptionItem(sub({ date: '2026-07-01', payDates: ['2026-12-01'] }), DECEMBER, TODAY);
    expect(overdue.status).toBe('OVERDUE');
    expect(overdue.overdueCount).toBe(1);
    const expected = buildSubscriptionItem(sub({ date: '2024-06-12', payDates: ['2026-12-12'] }), DECEMBER, TODAY);
    expect(expected.status).toBe('EXPECTED');
    expect(expected.nextDate).toBe('2026-12-12');
    expect(isDueSoon(expected, TODAY)).toBe(true);
    expect(isDueSoon(expected, '2026-12-01')).toBe(false);
  });

  it('drops due dates on or before the last payment and those a payment settled early', () => {
    const item = buildSubscriptionItem(
      sub({ date: '2026-01-12', payDates: ['2026-12-12'], paidDates: [{ transactionGroupId: '1', transactionJournalId: '1', date: '2026-12-09' }] }),
      DECEMBER,
      TODAY,
    );
    expect(item.unpaidDates).toEqual([]);
    expect(item.status).toBe('PAID');
  });

  it('is not due when nothing falls into the period', () => {
    const item = buildSubscriptionItem(sub({ date: '2025-02-01', repeatFrequency: 'yearly' }), DECEMBER, TODAY);
    expect(item.status).toBe('NOT_DUE');
    expect(item.nextDate).toBe('2027-02-01');
  });

  it('has no monthly cost when inactive or ended', () => {
    expect(buildSubscriptionItem(sub({ active: false }), DECEMBER, TODAY).monthlyCost).toBeNull();
    expect(buildSubscriptionItem(sub({ endDate: '2026-11-30' }), DECEMBER, TODAY).monthlyCost).toBeNull();
    expect(buildSubscriptionItem(sub({ active: false }), DECEMBER, TODAY).status).toBe('INACTIVE');
  });
});

describe('screen data', () => {
  const list = [
    sub({ id: '1', name: 'Streamovací služba', paidDates: [{ transactionGroupId: '101', transactionJournalId: '201', date: '2026-12-07' }], nextExpectedMatch: '2027-01-07' }),
    sub({ id: '2', name: 'Mobilní tarif', amountMin: new Big(449), amountMax: new Big(520), date: '2024-06-12', payDates: ['2026-12-12'] }),
    sub({ id: '3', name: 'Posilovna', amountMin: new Big(890), amountMax: new Big(890), date: '2026-07-01', payDates: ['2026-12-01'] }),
    sub({ id: '4', name: 'Pojištění auta', amountMin: new Big(8400), amountMax: new Big(8400), date: '2025-02-01', repeatFrequency: 'yearly' }),
    sub({ id: '5', name: 'Časopis', active: false, skip: 1 }),
    sub({ id: '6', name: 'Cloud', currency: EUR, amountMin: new Big(5), amountMax: new Big(5), date: '2026-01-20', payDates: ['2026-12-20'] }),
  ];

  it('sorts by the next date and splits off the inactive ones', () => {
    const data = buildSubscriptionsData(list, DECEMBER, TODAY, CZK);
    expect(data.active.map((i) => i.subscription.id)).toEqual(['3', '2', '6', '1', '4']);
    expect(data.inactive.map((i) => i.subscription.id)).toEqual(['5']);
  });

  it('sums per currency with the primary currency first', () => {
    const data = buildSubscriptionsData(list, DECEMBER, TODAY, EUR);
    expect(data.summaries.map((s) => s.currency.code)).toEqual(['EUR', 'CZK']);
    const czk = buildSubscriptionsData(list, DECEMBER, TODAY, CZK).summaries[0];
    expect(czk.paid.toString()).toBe('259');
    expect(czk.remaining.toString()).toBe('1374.5');
    expect(czk.expected.toString()).toBe('1633.5');
    expect(czk.overdueCount).toBe(1);
    expect(czk.activeCount).toBe(4);
    expect(czk.monthlyTotal.toString()).toBe('2333.5');
    expect(paidFraction(czk)).toBeCloseTo(259 / 1633.5);
  });
});

describe('texts', () => {
  it('describes frequencies in natural units', () => {
    expect(frequencyText('monthly', 1)).toEqual({ kind: 'months', count: 2 });
    expect(frequencyText('quarterly', 1)).toEqual({ kind: 'plain', frequency: 'half-year' });
    expect(frequencyText('half-year', 1)).toEqual({ kind: 'plain', frequency: 'yearly' });
    expect(frequencyText('yearly', 2)).toEqual({ kind: 'years', count: 3 });
    expect(frequencyText('quarterly', 3)).toEqual({ kind: 'plain', frequency: 'yearly' });
    expect(frequencyText('quarterly', 7)).toEqual({ kind: 'years', count: 2 });
    expect(frequencyText('odd', 0)).toEqual({ kind: 'raw', value: 'odd' });
  });

  it('labels frequencies in Czech', () => {
    expect(frequencyLabel('monthly', 0)).toBe('Měsíčně');
    expect(frequencyLabel('monthly', 1)).toBe('Každé 2 měsíce');
    expect(frequencyLabel('weekly', 4)).toBe('Každých 5 týdnů');
  });

  it('builds the row subtitle', () => {
    const item = buildSubscriptionItem(sub({ date: '2024-06-12', payDates: ['2026-12-11'] }), DECEMBER, TODAY);
    expect(subscriptionSubtitle(item, TODAY)).toBe('Měsíčně · platba zítra');
  });

  it('formats an amount range', () => {
    expect(formatAmountRange(new Big(449), new Big(520), CZK)).toBe('449,00–520,00\u00a0Kč');
    setLanguageForTests('en');
    expect(formatAmountRange(new Big(449), new Big(520), EUR)).toBe('€449.00–€520.00');
    setLanguageForTests('cs');
  });

  it('picks stable colour slots', () => {
    expect(stableColorIndex('Posilovna', 8)).toBe(stableColorIndex('  posilovna ', 8));
    expect(stableColorIndex('x', 8)).toBeGreaterThanOrEqual(0);
    expect(stableColorIndex('x', 8)).toBeLessThan(8);
  });
});
