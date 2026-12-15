import { describe, expect, it } from 'vitest';
import { buildSearchQuery, dayNet, groupByDay, parseListType } from './transactionsList';
import { CZK, EUR, group, split } from './testData';

describe('buildSearchQuery', () => {
  it('passes the text through without filters', () => {
    expect(buildSearchQuery('  rohlik amount_more:100 ', 'all', null)).toBe('rohlik amount_more:100');
  });

  it('adds the type and the inclusive period as operators', () => {
    expect(buildSearchQuery('albert', 'withdrawal', { start: '2026-12-01', end: '2026-12-31' })).toBe(
      'albert type:withdrawal date_after:2026-12-01 date_before:2026-12-31',
    );
  });

  it('leaves out a blank text', () => {
    expect(buildSearchQuery('  ', 'deposit', null)).toBe('type:deposit');
  });
});

describe('parseListType', () => {
  it('reads known types and falls back to all', () => {
    expect(parseListType('transfer')).toBe('transfer');
    expect(parseListType('nonsense')).toBe('all');
    expect(parseListType(null)).toBe('all');
  });
});

describe('dayNet', () => {
  it('adds deposits, subtracts withdrawals and ignores transfers, per currency', () => {
    const net = dayNet([
      group('1', [split('1', { amount: '349.90' })]),
      group('2', [split('2', { type: 'DEPOSIT', amount: '1000' })]),
      group('3', [split('3', { type: 'TRANSFER', amount: '5000' })]),
      group('4', [split('4', { amount: '12.5', currency: EUR })]),
    ]);
    expect(net.map((m) => [m.currency.code, m.amount.toString()])).toEqual([
      ['CZK', '650.1'],
      ['EUR', '-12.5'],
    ]);
  });

  it('leaves out a day of transfers only', () => {
    expect(dayNet([group('3', [split('3', { type: 'TRANSFER' })])])).toEqual([]);
  });

  it('counts every split of a split transaction', () => {
    const net = dayNet([group('1', [split('1', { amount: 100 }), split('2', { amount: 50 })])]);
    expect(net[0].amount.toString()).toBe('-150');
    expect(net[0].currency).toBe(CZK);
  });
});

describe('groupByDay', () => {
  it('groups by the date in the timestamp offset, keeping the server order', () => {
    const days = groupByDay([
      group('1', [split('1', { date: '2026-12-12T23:30:00+01:00' })]),
      group('2', [split('2', { date: '2026-12-12T08:00:00+01:00' })]),
      group('3', [split('3', { date: '2026-12-11T00:00:00+01:00' })]),
    ]);
    expect(days.map((d) => [d.date, d.groups.map((g) => g.id)])).toEqual([
      ['2026-12-12', ['1', '2']],
      ['2026-12-11', ['3']],
    ]);
    expect(days[0].net[0].amount.toString()).toBe('-200');
  });
});
