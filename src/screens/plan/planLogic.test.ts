import { beforeAll, describe, expect, it } from 'vitest';
import type { Budget, BudgetLimit, ChartSeries, Currency } from '@/domain/models';
import { monthPeriod } from '@/domain/period';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import { parseAmountInput } from '@/screens/budgets/budgetLimit';
import {
  averageIncome, cellKey, changedElsewhere, expectedLimit, fillMonth, limitText, pastMonths, planChanges, planProblem, planRows, plannableMonths, plannedTotal, pruneEdits, roundUpLimit, withStored,
} from './planLogic';

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Česká koruna' };
const EUR: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
const TODAY = '2026-12-17';
const MONTHS = plannableMonths(TODAY);
const [DEC, JAN, FEB] = MONTHS;

beforeAll(() => setLanguageForTests('cs'));

let nextId = 0;
function limit(amount: string, start: string, end: string, currency = CZK): BudgetLimit {
  return { id: String(++nextId), budgetId: 'b', start, end, amount: new Big(amount), currency, spent: null, period: null };
}
const monthly = (amount: string, date: string, currency = CZK) => limit(amount, monthPeriod(date).start, monthPeriod(date).end, currency);
function budget(id: string, name: string, extra: Partial<Budget> = {}): Budget {
  return { id, name, active: true, spent: [], limits: [], autoBudgetType: null, autoBudgetAmount: null, autoBudgetPeriod: null, notes: null, order: null, ...extra };
}
const spent = (amount: string, currency = CZK) => [{ amount: new Big(amount), currency }];

/** Spending of September to December and the limit of every past month. */
function past(id: string, values: string[], limits: string | null = null) {
  return pastMonths(TODAY).map((month, i) => ({ month, budgets: [budget(id, id, { spent: spent(values[i]), limits: limits ? [monthly(limits, month.start)] : [] })] }));
}
const text = (value: Big | null | undefined) => value?.toString() ?? null;

describe('months', () => {
  it('shows three whole months and the current one, and plans a year ahead', () => {
    expect(pastMonths(TODAY).map((m) => m.start)).toEqual(['2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01']);
    expect(MONTHS).toHaveLength(13);
    expect(DEC).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    expect(MONTHS[12]).toEqual({ start: '2027-12-01', end: '2027-12-31' });
  });
});

describe('planRows', () => {
  it('keeps active budgets in the user order, with limits and the average of whole months', () => {
    const planned = [budget('2', 'Zábava', { order: 2 }), budget('1', 'Jídlo', { order: 1, limits: [monthly('10000', JAN.start)] }), budget('3', 'Staré', { active: false })];
    const rows = planRows(planned, MONTHS, past('1', ['9000', '9600', '10200', '4000'], '9500'), CZK, TODAY);
    expect(rows.map((r) => r.name)).toEqual(['Jídlo', 'Zábava']);
    expect(text(rows[0].average)).toBe('9600');
    expect(rows[0].past.map((p) => [text(p.spent), text(p.limit)])).toEqual([['9000', '9500'], ['9600', '9500'], ['10200', '9500'], ['4000', '9500']]);
    expect(rows[0].cells.get(JAN.start)).toEqual({ kind: 'limit', amount: new Big('10000'), auto: null });
    expect(rows[0].cells.get(FEB.start)).toEqual({ kind: 'limit', amount: null, auto: null });
    expect(rows[1].average).toBeNull();
  });

  it('does not average over months before the first spending of any budget', () => {
    const rows = planRows([budget('1', 'Jídlo')], MONTHS, past('1', ['0', '4000', '0', '100']), CZK, TODAY);
    expect(text(rows[0].average)).toBe('2000');
  });

  it('only shows the share of a limit with other dates', () => {
    const [row] = planRows([budget('1', 'Dovolená', { limits: [limit('36500', '2027-01-01', '2027-12-31')] })], MONTHS, [], CZK, TODAY);
    expect(row.cells.get(JAN.start)).toEqual({ kind: 'covered', amount: new Big('3100') });
    expect(row.cells.get(DEC.start)?.kind).toBe('limit');
    // Typing there is not possible, and nothing would be written.
    expect(planChanges([row], MONTHS, new Map([[cellKey('1', JAN), '5']]))).toEqual([]);
  });

  it('knows what a monthly auto-budget will set', () => {
    const auto = { autoBudgetType: 'reset', autoBudgetAmount: new Big('3000') };
    const rows = planRows([budget('1', 'A', { ...auto, autoBudgetPeriod: 'monthly' }), budget('2', 'B', { ...auto, autoBudgetPeriod: 'yearly' })], MONTHS, [], CZK, TODAY);
    expect(text(expectedLimit(rows[0], JAN, new Map()))).toBe('3000');
    expect(expectedLimit(rows[1], JAN, new Map())).toBeNull();
    expect(text(plannedTotal(rows, JAN, new Map(), CZK))).toBe('3000');
  });

  it('promises no auto-budget for the running month, whose first day is over', () => {
    const [row] = planRows([budget('1', 'A', { autoBudgetType: 'reset', autoBudgetAmount: new Big('3000'), autoBudgetPeriod: 'monthly' })], MONTHS, [], CZK, TODAY);
    expect(expectedLimit(row, DEC, new Map())).toBeNull();
  });

  it('keeps a budget in its currency when no future limit says which', () => {
    const euros = pastMonths(TODAY).map((month) => ({ month, budgets: [budget('1', 'A', { spent: spent('5', EUR), limits: [monthly('100', month.start, EUR)] })] }));
    expect(planRows([budget('1', 'A')], MONTHS, euros, CZK, TODAY)[0].currency.code).toBe('EUR');
    // Only spent in euros.
    expect(planRows([budget('1', 'A')], MONTHS, [{ month: DEC, budgets: [budget('1', 'A', { spent: spent('5', EUR) })] }], CZK, TODAY)[0].currency.code).toBe('EUR');
    // An auto-budget in euros, spent in both.
    const auto = { autoBudgetType: 'reset', autoBudgetAmount: new Big('10'), autoBudgetPeriod: 'monthly', autoBudgetCurrencyCode: 'EUR' };
    const both = [{ month: DEC, budgets: [budget('1', 'A', { spent: [...spent('5'), ...spent('5', EUR)] })] }];
    const [row] = planRows([budget('1', 'A', auto)], MONTHS, both, CZK, TODAY);
    expect([row.currency.code, text(expectedLimit(row, JAN, new Map()))]).toEqual(['EUR', '10']);
    // Its amount is never taken for crowns.
    const [limited] = planRows([budget('1', 'A', { ...auto, limits: [monthly('500', JAN.start)] })], MONTHS, both, CZK, TODAY);
    expect([limited.currency.code, expectedLimit(limited, FEB, new Map())]).toEqual(['CZK', null]);
  });

  it('never adds up currencies', () => {
    const rows = planRows([budget('1', 'A', { limits: [monthly('100', JAN.start, EUR)] }), budget('2', 'B', { limits: [monthly('500', JAN.start), monthly('20', JAN.start, EUR)] })], MONTHS, past('1', ['50', '50', '50', '50']), CZK, TODAY);
    expect(rows.map((r) => r.currency.code)).toEqual(['EUR', 'CZK']);
    expect(text(plannedTotal(rows, JAN, new Map(), CZK))).toBe('500');
    // Spent in crowns, limited in euros: no average in euros.
    expect(rows[0].average).toBeNull();
  });
});

describe('edits', () => {
  const rows = planRows([budget('1', 'Jídlo', { order: 1, limits: [monthly('10000', JAN.start)] }), budget('2', 'Doprava', { order: 2 })], MONTHS, past('1', ['9000', '9600', '10260', '4000']), CZK, TODAY);

  it('turns typed texts into changes', () => {
    const edits = new Map([[cellKey('1', JAN), '10 500'], [cellKey('1', FEB), '9000+500'], [cellKey('2', JAN), '']]);
    expect(planChanges(rows, MONTHS, edits).map((c) => [c.budgetName, c.month.start, text(c.from), text(c.to)])).toEqual([
      ['Jídlo', '2027-01-01', '10000', '10500'],
      ['Jídlo', '2027-02-01', null, '9500'],
    ]);
    expect(text(plannedTotal(rows, JAN, edits, CZK))).toBe('10500');
  });

  it('an emptied field removes the limit, the stored amount is no change', () => {
    expect(planChanges(rows, MONTHS, new Map([[cellKey('1', JAN), ' ']])).map((c) => c.to)).toEqual([null]);
    expect(planChanges(rows, MONTHS, new Map([[cellKey('1', JAN), '10000,00']]))).toEqual([]);
  });

  it.each([['abc', 'invalid'], ['-5', 'negative'], ['0', 'zero']])('reports "%s" as %s and writes nothing', (typed, kind) => {
    const edits = new Map([[cellKey('1', JAN), typed]]);
    expect(planProblem(rows, MONTHS, edits)?.problem.kind).toBe(kind);
    expect(planChanges(rows, MONTHS, edits)).toEqual([]);
    // The total keeps counting with the stored limit.
    expect(text(plannedTotal(rows, JAN, edits, CZK))).toBe('10000');
  });

  it('forgets edits that are stored', () => {
    const edits = new Map([[cellKey('1', JAN), '10000'], [cellKey('2', JAN), '300'], [cellKey('2', FEB), 'x']]);
    expect([...pruneEdits(rows, MONTHS, edits).keys()]).toEqual([cellKey('2', JAN), cellKey('2', FEB)]);
    const open = new Map([[cellKey('2', JAN), '300']]);
    expect(pruneEdits(rows, MONTHS, open)).toBe(open);
  });

  it('copies the month before, also what was just typed', () => {
    const filled = fillMonth(rows, MONTHS, new Map([[cellKey('2', JAN), '700']]), FEB, 'previous');
    expect([...filled].map(([k, v]) => [k, v.toString()])).toEqual([[cellKey('1', FEB), '10000'], [cellKey('2', FEB), '700']]);
    // Nothing to copy for a budget without a limit, and nothing when it is the same already.
    expect(fillMonth(rows, MONTHS, new Map([[cellKey('1', FEB), '10000']]), FEB, 'previous').size).toBe(0);
  });

  it('does not copy over a month the auto-budget will set', () => {
    const growing = planRows([budget('1', 'A', { autoBudgetType: 'rollover', autoBudgetAmount: new Big('800'), autoBudgetPeriod: 'monthly', limits: [monthly('900', JAN.start)] })], MONTHS, past('1', ['500', '500', '500', '500']), CZK, TODAY);
    expect(growing[0].carriesOver).toBe(true);
    expect(fillMonth(growing, MONTHS, new Map(), FEB, 'previous').size).toBe(0);
    // The average is the user's own decision.
    expect(text(fillMonth(growing, MONTHS, new Map(), FEB, 'average').get(cellKey('1', FEB)))).toBe('500');
    // Removing a limit hands the month back to the auto-budget.
    expect(planChanges(growing, MONTHS, new Map([[cellKey('1', JAN), '']])).map((c) => [c.to, text(c.auto)])).toEqual([[null, '800']]);
  });

  it('notices limits changed elsewhere', () => {
    const changes = planChanges(rows, MONTHS, new Map([[cellKey('1', JAN), '10500'], [cellKey('2', JAN), '300']]));
    const jan = (amount: string) => ({ limits: [monthly(amount, JAN.start)] });
    const names = (fresh: Budget[]) => changedElsewhere(changes, fresh, TODAY).map((c) => c.budgetName);
    expect(names([budget('1', 'Jídlo', jan('10000.00')), budget('2', 'Doprava')])).toEqual([]);
    expect(names([budget('1', 'Jídlo', jan('9000')), budget('2', 'Doprava', jan('200'))])).toEqual(['Jídlo', 'Doprava']);
    expect(names([budget('1', 'Jídlo'), budget('2', 'Doprava', { limits: [limit('3650', '2027-01-01', '2027-12-31')] })])).toEqual(['Jídlo', 'Doprava']);
    expect(names([budget('1', 'Jídlo', { ...jan('10000'), active: false })])).toEqual(['Jídlo', 'Doprava']);
  });

  it('copies the last whole month into the current one', () => {
    const withLimits = planRows([budget('1', 'Jídlo')], MONTHS, past('1', ['1', '1', '1', '1'], '9500'), CZK, TODAY);
    expect(text(fillMonth(withLimits, MONTHS, new Map(), DEC, 'previous').get(cellKey('1', DEC)))).toBe('9500');
  });

  it('fills in the average, rounded up', () => {
    expect([...fillMonth(rows, MONTHS, new Map(), FEB, 'average')].map(([k, v]) => [k, v.toString()])).toEqual([[cellKey('1', FEB), '9700']]);
    expect(['9620', '9600', '431', '42.1'].map((v) => roundUpLimit(new Big(v)).toString())).toEqual(['9700', '9600', '440', '43']);
  });
});

describe('after writing', () => {
  it('a stored limit is no change, also before the table is loaded again', () => {
    const rows = planRows([budget('1', 'Jídlo', { limits: [monthly('10000', JAN.start)] })], MONTHS, [], CZK, TODAY);
    const written = withStored(rows, MONTHS, new Map([[cellKey('1', JAN), new Big('500')], [cellKey('1', FEB), new Big('700')]]));
    expect(planChanges(written, MONTHS, new Map([[cellKey('1', JAN), '500'], [cellKey('1', FEB), '800']])).map((c) => [text(c.from), text(c.to)])).toEqual([['700', '800']]);
    expect(withStored(written, MONTHS, new Map([[cellKey('1', JAN), null]]))[0].cells.get(JAN.start)).toEqual({ kind: 'limit', amount: null, auto: null });
    expect(withStored(rows, MONTHS, new Map())).toBe(rows);
  });
});

describe('limitText', () => {
  it.each(['cs', 'en'] as const)('reads back as the same amount in %s, also with a digit deleted', (lang) => {
    setLanguageForTests(lang);
    const read = (typed: string, decimals = 2) => {
      const input = parseAmountInput(typed, decimals);
      return input.kind === 'valid' ? input.amount.toString() : input.kind;
    };
    for (const amount of ['9500', '1234567.5', '12']) expect(read(limitText(new Big(amount), CZK))).toBe(amount);
    expect(read(limitText(new Big('1.234'), { ...CZK, decimals: 8 }), 8)).toBe('1.234');
    // Never 9.50.
    expect(read(limitText(new Big('9500'), CZK).slice(0, -1))).toBe('950');
    setLanguageForTests('cs');
  });
});

describe('averageIncome', () => {
  const whole = pastMonths(TODAY).slice(0, -1);
  const earned = (values: string[], currency = CZK): ChartSeries => ({ label: 'earned', currency, id: null, points: whole.map((m, i) => ({ date: m.start, value: new Big(values[i]) })) });

  it('is the average of the whole months in whole units', () => {
    expect(text(averageIncome([earned(['50000', '54000', '55000.5']), { ...earned(['1', '1', '1']), label: 'spent' }], whole, CZK))).toBe('53000');
  });

  it('does not count months before the first income, but later ones without any', () => {
    expect(text(averageIncome([earned(['0', '40000', '0'])], whole, CZK))).toBe('20000');
  });

  it('is unknown without income in the primary currency', () => {
    expect(averageIncome([earned(['0', '0', '0']), earned(['9', '9', '9'], EUR)], whole, CZK)).toBeNull();
    expect(averageIncome([], whole, CZK)).toBeNull();
  });
});
