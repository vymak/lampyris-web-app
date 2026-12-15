import { beforeAll, describe, expect, it } from 'vitest';
import type { Currency, SubscriptionDraft } from '@/domain/models';
import { Big } from '@/lib/decimal';
import { setLanguageForTests } from '@/i18n/i18n';
import {
  type SubscriptionForm, buildMatchingRule, checkAmount, defaultForm, draftToForm, fieldErrorText, formToDraft, previewSubscription,
  repeatFrequencyFromApi, ruleAmountBounds, subscriptionFieldForServerKey, uniqueTitle, validateSubscription, visibleErrors,
} from './subscriptionEditorModels';

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Koruna' };

beforeAll(() => setLanguageForTests('cs'));

const valid = (overrides: Partial<SubscriptionForm> = {}): SubscriptionForm => ({
  ...defaultForm('2026-12-07', 'CZK'),
  name: 'Streamovací služba',
  amountMin: '259',
  amountMax: '259',
  ruleText: 'Streamovací služba',
  ...overrides,
});

describe('checkAmount', () => {
  it('accepts plain amounts and calculations', () => {
    expect(checkAmount('259,50', 2)).toEqual({ kind: 'valid', amount: new Big('259.5') });
    const sum = checkAmount('100+59', 2);
    expect(sum.kind === 'valid' && sum.amount.toString()).toBe('159');
  });

  it('rejects empty, invalid, zero, too precise and too large amounts', () => {
    expect(checkAmount('  ', 2).kind).toBe('empty');
    expect(checkAmount('abc', 2).kind).toBe('invalid');
    expect(checkAmount('0', 2).kind).toBe('invalid');
    const whole = checkAmount('1,5', 0);
    expect(whole.kind === 'invalid' && fieldErrorText(whole.error)).toBe('Zadejte částku bez desetinných míst');
    expect(checkAmount('10019092020', 2).kind).toBe('invalid');
  });
});

describe('validateSubscription', () => {
  it('passes a valid form', () => {
    expect(validateSubscription(valid(), 2, true).size).toBe(0);
  });

  it('checks required fields lazily and others eagerly', () => {
    const problems = validateSubscription(valid({ name: '', amountMin: '', amountMax: '', ruleText: '' }), 2, true);
    expect([...problems.keys()]).toEqual(['name', 'amountMin', 'ruleText']);
    expect([...problems.values()].every((p) => !p.eager)).toBe(true);
    expect(Object.keys(visibleErrors(problems, {}, false))).toEqual([]);
    expect(Object.keys(visibleErrors(problems, {}, true))).toEqual(['name', 'amountMin', 'ruleText']);
  });

  it('checks the range, dates, frequency and rule text', () => {
    const problems = validateSubscription(
      valid({ fixedAmount: false, amountMin: '500', amountMax: '400', date: '2040-01-01', frequency: null, endDate: '2039-01-01', ruleText: 'a"b' }),
      2,
      true,
    );
    expect(fieldErrorText(problems.get('amountMax')!.error)).toBe('Nejvyšší částka nesmí být menší než nejnižší');
    expect(problems.get('date')!.eager).toBe(true);
    expect(problems.has('frequency')).toBe(true);
    expect(fieldErrorText(problems.get('endDate')!.error)).toBe('Konec musí být později než první platba');
    expect(problems.get('ruleText')!.eager).toBe(true);
  });

  it('skips the rule checks when editing', () => {
    expect(validateSubscription(valid({ ruleText: '' }), 2, false).size).toBe(0);
  });

  it('lets server errors win', () => {
    const errors = visibleErrors(validateSubscription(valid({ name: '' }), 2, true), { name: { kind: 'server', message: 'taken' } }, true);
    expect(fieldErrorText(errors.name)).toBe('taken');
  });
});

describe('drafts', () => {
  it('builds a new draft', () => {
    const draft = formToDraft(valid({ every: 3, group: ' Zábava ', notes: '' }), 2, null);
    expect(draft).toMatchObject({ name: 'Streamovací služba', repeatFrequency: 'monthly', skip: 2, notes: null, groupTitle: 'Zábava', currencyCode: 'CZK' });
    expect(draft.amountMax.toString()).toBe('259');
  });

  it('sends the group only when it changed', () => {
    const initial = valid({ group: 'Zábava' });
    expect(formToDraft(initial, 2, initial).groupTitle).toBeNull();
    expect(formToDraft({ ...initial, group: '' }, 2, initial).groupTitle).toBe('');
    expect(formToDraft({ ...initial, notes: '' }, 2, initial).notes).toBe('');
  });

  it('reads a stored draft back', () => {
    const draft: SubscriptionDraft = {
      name: 'Mobil',
      amountMin: new Big('449'),
      amountMax: new Big('520.5'),
      date: '2024-06-12',
      repeatFrequency: 'monthly',
      skip: 1,
      endDate: '2027-06-30',
      active: true,
      currencyCode: 'CZK',
      notes: null,
      groupTitle: null,
    };
    const form = draftToForm(draft, 'CZK', 2, false);
    expect(form).toMatchObject({ fixedAmount: false, amountMin: '449', amountMax: '520,50', frequency: null, every: 2, endDate: '2027-06-30', createRule: false });
  });

  it('maps server keys to fields', () => {
    expect(subscriptionFieldForServerKey('amount_max', true)).toBe('amountMin');
    expect(subscriptionFieldForServerKey('amount_max', false)).toBe('amountMax');
    expect(subscriptionFieldForServerKey('repeat_freq.0', false)).toBe('frequency');
    expect(subscriptionFieldForServerKey('object_group_title', false)).toBe('group');
    expect(subscriptionFieldForServerKey('weird', false)).toBeNull();
  });

  it('knows the frequencies the API accepts back', () => {
    expect(repeatFrequencyFromApi('half_year')).toBe('half-year');
    expect(repeatFrequencyFromApi('daily')).toBeNull();
  });
});

describe('matching rule', () => {
  it('widens the amount window by one percent', () => {
    const [lower, upper] = ruleAmountBounds(new Big('259'), new Big('259'));
    expect(lower.toFixed(2)).toBe('256.41');
    expect(upper.toFixed(2)).toBe('261.59');
    const [l2, u2] = ruleAmountBounds(new Big('449.99'), new Big('520.01'));
    expect(l2.toFixed(2)).toBe('445.49');
    expect(u2.toFixed(2)).toBe('525.22');
  });

  it('makes titles unique ignoring case', () => {
    expect(uniqueTitle('Pravidelné platby', ['jiné'], 100)).toBe('Pravidelné platby');
    expect(uniqueTitle('Pravidelné platby', ['pravidelné platby ', 'Pravidelné platby (2)'], 100)).toBe('Pravidelné platby (3)');
    expect(uniqueTitle('abcdef', ['abcdef'], 6)).toBe('ab (2)');
  });

  it('builds the rule', () => {
    const rule = buildMatchingRule({ subscriptionName: 'Netflix', descriptionText: ' NETFLIX ', amountMin: new Big(259), amountMax: new Big(259) }, 'g1', 'Pravidelná platba: Netflix', 'desc');
    expect(rule).toMatchObject({ groupId: 'g1', strict: true, moment: 'store-journal', active: true });
    expect(rule.triggers.map((x) => [x.type, x.value])).toEqual([
      ['description_contains', 'NETFLIX'],
      ['amount_more', '256.41'],
      ['amount_less', '261.59'],
    ]);
    expect(rule.actions).toEqual([{ type: 'link_to_bill', value: 'Netflix', active: true, stopProcessing: false }]);
  });

  it('previews the schedule only with a frequency and a date', () => {
    expect(previewSubscription(valid({ every: 2 }), CZK)).toMatchObject({ skip: 1, repeatFrequency: 'monthly', date: '2026-12-07' });
    expect(previewSubscription(valid({ frequency: null }), CZK)).toBeNull();
    expect(previewSubscription(valid({ date: '' }), CZK)).toBeNull();
  });
});
