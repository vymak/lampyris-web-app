import { describe, expect, it } from 'vitest';
import { Big, sum } from '@/lib/decimal';
import type { Budget, ChartSeries, Currency, NamedAmount, Subscription } from '@/domain/models';
import type { Period } from '@/domain/period';
import { setLanguageForTests } from '@/i18n/i18n';
import {
  type CashFlowData, type CashFlowSources, buildCashFlowRiver, cashFlowPhase, cashFlowTotal, expandedKeyOf, isCashFlowEmpty,
  streamsByKey,
} from './cashFlowModels';

// Ported from the Android CashFlowModelsTest.
setLanguageForTests('cs');

const czk: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Česká koruna' };
const eur: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
const december: Period = { start: '2026-12-01', end: '2026-12-31' };
const inDecember = '2026-12-12';
const inJanuary = '2027-01-05';

const d = (v: string) => new Big(v);
const amount = (expected: string, actual: Big | null | undefined) => {
  expect(actual, `expected ${expected}`).not.toBeNull();
  expect(actual!.eq(d(expected)), `expected ${expected}, was ${actual}`).toBe(true);
};

const history = (earned: string, spent: string, currency: Currency = czk): ChartSeries[] => [
  { label: 'earned', currency, id: null, points: [{ date: december.start, value: d(earned) }] },
  { label: 'spent', currency, id: null, points: [{ date: december.start, value: d(spent) }] },
];

const named = (id: string | null, name: string, value: string, currency: Currency = czk): NamedAmount => ({ id, name, amount: d(value), currency });

function budget(id: string, name: string, limit: string | null, spent: string, active = true): Budget {
  return {
    id, name, active,
    spent: [{ amount: d(spent), currency: czk }],
    limits: limit === null ? [] : [{ id: `l${id}`, budgetId: id, start: december.start, end: december.end, amount: d(limit), currency: czk, spent: d(spent), period: 'monthly' }],
    autoBudgetType: null, autoBudgetAmount: null, autoBudgetPeriod: null, notes: null, order: null,
  };
}

function subscription(id: string, name: string, min: string, payDates: string[], options: { max?: string; currency?: Currency; active?: boolean } = {}): Subscription {
  const day = payDates[0] ? Number(payDates[0].slice(8, 10)) : 1;
  return {
    id, name, currency: options.currency ?? czk, amountMin: d(min), amountMax: d(options.max ?? min),
    date: `2026-01-${String(day).padStart(2, '0')}`, endDate: null, repeatFrequency: 'monthly', skip: 0, active: options.active ?? true,
    payDates, paidDates: [], nextExpectedMatch: null, notes: null, groupTitle: null, groupId: null,
  };
}

const budgets = [budget('10', 'Jídlo', '9000', '8000'), budget('11', 'Zábava', '2000', '2500'), budget('12', 'Domácnost', null, '0')];

function sources(o: Partial<{ earned: string; spent: string; incomeBySource: NamedAmount[] | null; byBudget: NamedAmount[] | null; byCategory: NamedAmount[] | null; budgetList: Budget[] | null; subscriptions: Subscription[] | null; primary: Currency | null }> = {}): CashFlowSources {
  return {
    period: december,
    primary: 'primary' in o ? o.primary! : czk,
    history: history(o.earned ?? '50000', o.spent ?? '20000'),
    incomeBySource: 'incomeBySource' in o ? o.incomeBySource! : [named('100', 'Zaměstnavatel', '50000')],
    expensesByBudget: 'byBudget' in o ? o.byBudget! : [named('10', 'Jídlo', '8000'), named('11', 'Zábava', '2500'), named(null, 'Bez rozpočtu', '9500')],
    expensesByCategory: 'byCategory' in o ? o.byCategory! : [named('20', 'Potraviny', '12000'), named('21', 'Bydlení', '8000')],
    budgets: 'budgetList' in o ? o.budgetList! : budgets,
    subscriptions: 'subscriptions' in o ? o.subscriptions! : [subscription('30', 'Telefon', '1000', ['2026-12-20'])],
  };
}

function assertBalanced(data: CashFlowData) {
  const total = cashFlowTotal(data);
  expect(sum(data.sources.map((s) => s.amount)).eq(total)).toBe(true);
  expect(sum(data.outflows.map((s) => s.amount)).eq(total)).toBe(true);
  if (data.byBudget) expect(sum(data.byBudget.map((s) => s.amount)).eq(data.spent)).toBe(true);
  if (data.byCategory) expect(sum(data.byCategory.map((s) => s.amount)).eq(data.spent)).toBe(true);
}

describe('buildCashFlowRiver', () => {
  it('current period has planned, left and projected saving', () => {
    const data = buildCashFlowRiver(sources(), inDecember);
    expect(data.phase).toBe('CURRENT');
    amount('50000', data.income);
    amount('20000', data.spent);
    amount('1000', data.planned);
    // Jídlo has 1000 left; Zábava is overspent and adds nothing.
    amount('1000', data.left);
    amount('28000', data.saved);
    amount('0', data.deficit);
    expect(data.outflows.map((s) => s.key)).toEqual(['saved', 'spent', 'planned', 'left']);
    expect(data.budgetsLeft.map((b) => b.budgetId)).toEqual(['10']);
    amount('500', data.overspentTotal);
    expect(data.hasLimits).toBe(true);
    expect(data.daysLeft).toBe(20);
    amount('50', data.perDayLeft);
    expect(data.incomplete).toBe(false);
    assertBalanced(data);
  });

  it('past period has only spent and saved', () => {
    const data = buildCashFlowRiver(sources(), inJanuary);
    expect(data.phase).toBe('PAST');
    amount('0', data.planned);
    amount('0', data.left);
    amount('30000', data.saved);
    expect(data.outflows.map((s) => s.key)).toEqual(['saved', 'spent']);
    expect(data.plannedPayments).toEqual([]);
    expect(data.budgetsLeft).toEqual([]);
    expect(data.hasLimits).toBe(false);
    expect(data.daysLeft).toBeNull();
    // Subscriptions are not needed for a past period.
    expect(buildCashFlowRiver(sources({ subscriptions: null }), inJanuary).incomplete).toBe(false);
    assertBalanced(data);
  });

  it('spending above income flows in as deficit', () => {
    const data = buildCashFlowRiver(sources({ earned: '15000', incomeBySource: [named('100', 'Zaměstnavatel', '15000')] }), inJanuary);
    amount('5000', data.deficit);
    amount('0', data.saved);
    expect(data.sources[data.sources.length - 1].key).toBe('deficit');
    expect(data.sources[data.sources.length - 1].kind).toBe('DEFICIT');
    expect(data.outflows.map((s) => s.key)).toEqual(['spent']);
    assertBalanced(data);
  });

  it('no income means the deficit is the only source', () => {
    const data = buildCashFlowRiver(sources({ earned: '0', incomeBySource: [] }), inJanuary);
    expect(data.sources.map((s) => s.key)).toEqual(['deficit']);
    amount('20000', data.deficit);
    assertBalanced(data);
  });

  it('a missing "no budget" row is filled from the remainder', () => {
    const data = buildCashFlowRiver(sources({ byBudget: [named('10', 'Jídlo', '8000'), named('11', 'Zábava', '2500')] }), inJanuary);
    const none = data.byBudget![data.byBudget!.length - 1];
    expect(none.key).toBe('b:none');
    expect(none.kind).toBe('UNBUDGETED');
    amount('9500', none.amount);
    assertBalanced(data);
  });

  it("the server's no-budget row becomes unbudgeted", () => {
    const data = buildCashFlowRiver(sources(), inJanuary);
    expect(data.byBudget!.map((s) => s.key)).toEqual(['b:10', 'b:11', 'b:none']);
    amount('9500', data.byBudget![2].amount);
  });

  it('a breakdown larger than the history wins', () => {
    const data = buildCashFlowRiver(sources({ spent: '1000', byBudget: [named('10', 'Jídlo', '1500')], byCategory: [named('20', 'Potraviny', '1200')] }), inJanuary);
    amount('1500', data.spent);
    const last = data.byCategory![data.byCategory!.length - 1];
    expect(last.key).toBe('c:none');
    amount('300', last.amount);
    assertBalanced(data);
  });

  it('an uncategorized row without id is its own stream', () => {
    const data = buildCashFlowRiver(sources({ byCategory: [named('20', 'Potraviny', '15000'), named(null, '(žádná kategorie)', '5000')] }), inJanuary);
    expect(data.byCategory!.map((s) => s.key)).toEqual(['c:20', 'c:none']);
    expect(data.byCategory![1].kind).toBe('UNCATEGORIZED');
  });

  it('six budgets are all shown, nine are folded', () => {
    const six = [1, 2, 3, 4, 5, 6].map((i) => named(`${i}`, `R${i}`, `${1000 * i}`));
    const sixData = buildCashFlowRiver(sources({ spent: '21000', byBudget: six }), inJanuary);
    expect(sixData.byBudget).toHaveLength(6);
    expect(sixData.byBudget!.some((s) => s.kind === 'OTHER_CHILD')).toBe(false);

    const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => named(`${i}`, `R${i}`, `${1000 * i}`));
    const nineData = buildCashFlowRiver(sources({ spent: '50000', byBudget: nine }), inJanuary);
    expect(nineData.byBudget!.map((s) => s.key)).toEqual(['b:9', 'b:8', 'b:7', 'b:6', 'b:5', 'b:other', 'b:none']);
    const other = nineData.byBudget!.find((s) => s.key === 'b:other')!;
    expect(other.members).toHaveLength(4);
    amount('10000', other.amount);
    amount('5000', nineData.byBudget![nineData.byBudget!.length - 1].amount);
    assertBalanced(nineData);
  });

  it('an overspent budget carries its limit and excess', () => {
    const data = buildCashFlowRiver(sources(), inDecember);
    const fun = data.byBudget!.find((s) => s.key === 'b:11')!;
    amount('2000', fun.limit);
    amount('500', fun.overspent);
    const food = data.byBudget!.find((s) => s.key === 'b:10')!;
    amount('9000', food.limit);
    expect(food.overspent).toBeNull();
  });

  it('tributaries keep cash and fold the remainder', () => {
    const data = buildCashFlowRiver(sources({ incomeBySource: [named('100', 'Zaměstnavatel', '45000'), named('101', 'Cash account', '1000')] }), inJanuary);
    expect(data.sources.map((s) => s.key)).toEqual(['src:100', 'src:101', 'src:other']);
    expect(data.sources[1].kind).toBe('CASH_SOURCE');
    expect(data.sources[1].targetId).toBeNull();
    expect(data.sources[0].targetId).toBe('100');
    amount('4000', data.sources[2].amount);
    assertBalanced(data);
  });

  it('many sources are folded', () => {
    const rows = [1, 2, 3, 4, 5, 6, 7].map((i) => named(`${i}`, `Z${i}`, `${1000 * i}`));
    const data = buildCashFlowRiver(sources({ earned: '28000', incomeBySource: rows }), inJanuary);
    expect(data.sources.map((s) => s.key)).toEqual(['src:7', 'src:6', 'src:5', 'src:4', 'src:other']);
    expect(data.sources[4].members).toHaveLength(3);
    assertBalanced(data);
  });

  it('missing sources give one income stream and mark incomplete', () => {
    const data = buildCashFlowRiver(sources({ incomeBySource: null }), inJanuary);
    expect(data.sources.map((s) => s.kind)).toEqual(['INCOME_TOTAL']);
    expect(data.incomplete).toBe(true);
    assertBalanced(data);
  });

  it('missing breakdowns are null and mark incomplete', () => {
    const data = buildCashFlowRiver(sources({ byBudget: null, byCategory: null }), inJanuary);
    expect(data.byBudget).toBeNull();
    expect(data.byCategory).toBeNull();
    expect(data.incomplete).toBe(true);
    amount('20000', data.spent);
  });

  it('planned counts only active primary-currency payments from today', () => {
    const subscriptions = [
      subscription('1', 'Telefon', '99.99', ['2026-12-20'], { max: '100' }),
      subscription('2', 'Úklid', '500', ['2026-12-14', '2026-12-28']),
      // Overdue: before today.
      subscription('3', 'Nájem', '15000', ['2026-12-05']),
      subscription('4', 'Spotify', '10', ['2026-12-18'], { currency: eur }),
      subscription('5', 'Vypnuté', '300', ['2026-12-22'], { active: false }),
    ];
    const data = buildCashFlowRiver(sources({ subscriptions }), inDecember);
    expect(data.plannedPayments.map((p) => p.subscriptionId)).toEqual(['2', '1']);
    // 99.995 rounds to 100.00 per payment.
    amount('100', data.plannedPayments.find((p) => p.subscriptionId === '1')!.amount);
    amount('1000', data.plannedPayments.find((p) => p.subscriptionId === '2')!.amount);
    amount('1100', data.planned);
    expect(data.omittedCurrencies).toEqual(['EUR']);
    assertBalanced(data);
  });

  it('a payment made a few days early settles its due date', () => {
    const s = { ...subscription('1', 'Telefon', '500', ['2026-12-20']), paidDates: [{ transactionGroupId: '9', transactionJournalId: '9', date: '2026-12-17' }] };
    const data = buildCashFlowRiver(sources({ subscriptions: [s] }), inDecember);
    expect(data.plannedPayments).toEqual([]);
  });

  it('other currencies are listed, not added', () => {
    const src: CashFlowSources = {
      period: december,
      primary: czk,
      history: [...history('50000', '20000'), ...history('100', '40', eur)],
      incomeBySource: [named('100', 'Zaměstnavatel', '50000')],
      expensesByBudget: [named('10', 'Jídlo', '8000'), named('13', 'Dovolená', '40', eur)],
      expensesByCategory: [],
      budgets,
      subscriptions: [],
    };
    const data = buildCashFlowRiver(src, inJanuary);
    amount('50000', data.income);
    amount('20000', data.spent);
    expect(data.omittedCurrencies).toEqual(['EUR']);
    expect(data.byBudget!.some((s) => s.key === 'b:13')).toBe(false);
    assertBalanced(data);
  });

  it('a missing primary currency falls back to the earned currency', () => {
    const data = buildCashFlowRiver(sources({ primary: null }), inJanuary);
    expect(data.currency.code).toBe('CZK');
    amount('50000', data.income);
  });

  it('nothing happened is empty', () => {
    const data = buildCashFlowRiver(
      sources({ earned: '0', spent: '0', incomeBySource: [], byBudget: [], byCategory: [], subscriptions: [], budgetList: [] }),
      inJanuary,
    );
    expect(isCashFlowEmpty(data)).toBe(true);
    expect(data.sources).toEqual([]);
    expect(data.outflows).toEqual([]);
  });

  it('a future period is empty', () => {
    const data = buildCashFlowRiver(sources(), '2026-11-20');
    expect(data.phase).toBe('FUTURE');
    expect(isCashFlowEmpty(data)).toBe(true);
  });

  it('the phase follows today', () => {
    expect(cashFlowPhase(december, '2027-01-01')).toBe('PAST');
    expect(cashFlowPhase(december, december.end)).toBe('CURRENT');
    expect(cashFlowPhase(december, december.start)).toBe('CURRENT');
    expect(cashFlowPhase(december, '2026-11-30')).toBe('FUTURE');
  });

  it('expands the spent stream and lists the shown streams by key', () => {
    const data = buildCashFlowRiver(sources(), inJanuary);
    expect(expandedKeyOf(data, 'SUMMARY')).toBeNull();
    expect(expandedKeyOf(data, 'BUDGETS')).toBe('spent');
    const byKey = streamsByKey(data, 'CATEGORIES');
    expect(byKey.has('c:20')).toBe(true);
    expect(byKey.has('b:10')).toBe(false);
    expect(byKey.has('saved')).toBe(true);
  });
});
