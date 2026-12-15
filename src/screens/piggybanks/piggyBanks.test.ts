import { describe, expect, it } from 'vitest';
import type { Currency, PiggyBank } from '@/domain/models';
import { Big } from '@/lib/decimal';
import {
  buildPiggyBanksData, defaultAccountId, divideCeiling, leftToSave, monthsBetween, quickFillAmount, toUi, validateAmount, withUpdated,
} from './piggyBanks';
import { evaluatedText, insertAtSelection } from './AmountField';

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Czech koruna' };
const EUR: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
const TODAY = '2026-12-11';

function piggy(overrides: Partial<PiggyBank> = {}): PiggyBank {
  return {
    id: '1',
    name: 'Dovolená',
    currency: CZK,
    targetAmount: new Big('40000'),
    currentAmount: new Big('18500'),
    leftToSave: null,
    percentage: null,
    startDate: null,
    targetDate: null,
    accounts: [{ accountId: 'a1', accountName: 'Spořicí účet', currentAmount: new Big('18500') }],
    groupTitle: null,
    notes: null,
    active: true,
    order: null,
    groupId: null,
    ...overrides,
  };
}

describe('monthsBetween', () => {
  it('counts whole months like java.time', () => {
    expect(monthsBetween('2026-12-11', '2027-06-11')).toBe(6);
    expect(monthsBetween('2026-12-11', '2027-06-10')).toBe(5);
    expect(monthsBetween('2026-12-11', '2026-12-31')).toBe(0);
    expect(monthsBetween('2027-06-11', '2026-12-11')).toBe(-6);
  });
});

describe('divideCeiling', () => {
  it('rounds up exactly', () => {
    expect(divideCeiling(new Big('21500'), 6, 2).toFixed(2)).toBe('3583.34');
    expect(divideCeiling(new Big('600'), 6, 2).toFixed(2)).toBe('100.00');
    expect(divideCeiling(new Big('10'), 3, 0).toFixed(0)).toBe('4');
  });
});

describe('toUi', () => {
  it('computes progress, percent and the monthly amount', () => {
    const ui = toUi(piggy({ targetDate: '2027-06-11' }), TODAY);
    expect(ui.fraction).toBeCloseTo(0.4625);
    expect(ui.percent).toBe(46);
    expect(ui.reached).toBe(false);
    expect(ui.leftToSave!.toString()).toBe('21500');
    expect(ui.monthlyNeeded!.toFixed(2)).toBe('3583.34');
    expect(ui.canAdd).toBe(true);
    expect(ui.canWithdraw).toBe(true);
    expect(ui.targetDatePassed).toBe(false);
  });

  it('marks a reached target and caps the percent below 100 otherwise', () => {
    const reached = toUi(piggy({ currentAmount: new Big('40000') }), TODAY);
    expect(reached.reached).toBe(true);
    expect(reached.percent).toBe(100);
    expect(reached.canAdd).toBe(false);
    const almost = toUi(piggy({ currentAmount: new Big('39999.99'), percentage: 99.99 }), TODAY);
    expect(almost.percent).toBe(99);
  });

  it('has no progress without a target', () => {
    const ui = toUi(piggy({ targetAmount: null }), TODAY);
    expect(ui.fraction).toBeNull();
    expect(ui.percent).toBeNull();
    expect(ui.leftToSave).toBeNull();
    expect(ui.monthlyNeeded).toBeNull();
  });

  it('flags a passed target date and uses a future start date', () => {
    expect(toUi(piggy({ targetDate: '2026-12-01' }), TODAY).targetDatePassed).toBe(true);
    // From 2027-03-11 to 2027-06-11: 3 months.
    const ui = toUi(piggy({ startDate: '2027-03-11', targetDate: '2027-06-11', currentAmount: new Big('10000'), accounts: [] }), TODAY);
    expect(ui.monthlyNeeded!.toFixed(2)).toBe('10000.00');
    expect(ui.canAdd).toBe(false);
    expect(ui.canWithdraw).toBe(false);
  });
});

describe('buildPiggyBanksData', () => {
  it('groups by title (ungrouped last) and sums the primary currency', () => {
    const data = buildPiggyBanksData(
      [
        piggy({ id: '1', groupTitle: null }),
        piggy({ id: '2', groupTitle: 'Spoření', targetAmount: new Big('30000'), currentAmount: new Big('12300') }),
        piggy({ id: '3', groupTitle: 'Spoření', targetAmount: null, currentAmount: new Big('25000') }),
        piggy({ id: '4', currency: EUR, currentAmount: new Big('100') }),
      ],
      CZK,
      TODAY,
    );
    expect(data.sections.map((s) => s.title)).toEqual(['Spoření', null]);
    expect(data.sections[0].items.map((i) => i.piggyBank.id)).toEqual(['2', '3']);
    const s = data.summary!;
    expect(s.currency.code).toBe('CZK');
    expect(s.saved.toString()).toBe('55800');
    expect(s.savedTowardsTargets!.toString()).toBe('30800');
    expect(s.targetTotal!.toString()).toBe('70000');
    expect(Math.floor(s.fraction! * 100)).toBe(44);
    expect(s.count).toBe(4);
    expect(s.withTargetCount).toBe(2);
    expect(s.hasOtherCurrencies).toBe(true);
  });

  it('has no summary when empty and replaces an updated piggy bank', () => {
    expect(buildPiggyBanksData([], CZK, TODAY).summary).toBeNull();
    const data = buildPiggyBanksData([piggy()], CZK, TODAY);
    const updated = withUpdated(data, piggy({ currentAmount: new Big('40000') }), TODAY);
    expect(updated.summary!.reachedCount).toBe(1);
  });
});

describe('validateAmount', () => {
  const p = piggy();
  const account = p.accounts[0];
  it('rejects bad input', () => {
    expect(validateAmount('', 'add', p, account).kind).toBe('empty');
    expect(validateAmount('abc', 'add', p, account).kind).toBe('invalid');
    expect(validateAmount('0', 'add', p, account).kind).toBe('notPositive');
  });
  it('limits adding to the rest of the target and withdrawing to the saved amount', () => {
    expect(validateAmount('25000', 'add', p, account)).toMatchObject({ kind: 'overTarget' });
    expect(validateAmount('20000', 'withdraw', p, account)).toMatchObject({ kind: 'overSaved' });
    const v = validateAmount('100+50,5', 'add', p, account);
    expect(v.kind).toBe('valid');
    if (v.kind === 'valid') expect(v.amount.toString()).toBe('150.5');
  });
  it('rejects decimals for a currency without them', () => {
    const whole = piggy({ currency: { ...CZK, decimals: 0 } });
    expect(validateAmount('12,5', 'add', whole, whole.accounts[0])).toEqual({ kind: 'tooManyDecimals', maxDecimals: 0 });
  });
});

describe('sheet helpers', () => {
  const p = piggy({
    accounts: [
      { accountId: 'a', accountName: 'A', currentAmount: new Big('10') },
      { accountId: 'b', accountName: 'B', currentAmount: new Big('500') },
    ],
  });
  it('preselects the account', () => {
    expect(defaultAccountId(p, 'add')).toBe('a');
    expect(defaultAccountId(p, 'withdraw')).toBe('b');
  });
  it('offers the quick-fill amount', () => {
    expect(quickFillAmount('add', p, p.accounts[0])!.toString()).toBe(leftToSave(p)!.toString());
    expect(quickFillAmount('withdraw', p, p.accounts[1])!.toString()).toBe('500');
    expect(quickFillAmount('add', piggy({ targetAmount: null }), null)).toBeNull();
  });
});

describe('AmountField helpers', () => {
  it('inserts at the selection', () => {
    expect(insertAtSelection('100', 3, 3, '+')).toEqual({ text: '100+', caret: 4 });
    expect(insertAtSelection('100', 0, 1, '2')).toEqual({ text: '200', caret: 1 });
  });
  it('evaluates a calculation', () => {
    expect(evaluatedText('100+50', 2)).toBe('150');
    expect(evaluatedText('1/0', 2)).toBeNull();
  });
});
