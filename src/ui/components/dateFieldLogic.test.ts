import { describe, expect, it } from 'vitest';
import { clampDate, inRange, isFinishedDate, monthGrid, moveFocus, parseTypedDate, weekdayOrder, yearRange } from './dateFieldLogic';

describe('parseTypedDate', () => {
  it('reads Czech dates with and without spaces, a short year and no year', () => {
    expect(parseTypedDate('18. 12. 2026', false, 2026)).toBe('2026-12-18');
    expect(parseTypedDate('18.12.2026', false, 2026)).toBe('2026-12-18');
    expect(parseTypedDate('1. 2. 2025', false, 2026)).toBe('2025-02-01');
    expect(parseTypedDate('18. 12. 26', false, 2026)).toBe('2026-12-18');
    expect(parseTypedDate('5. 3.', false, 2027)).toBe('2027-03-05');
    expect(parseTypedDate('5/3/2026', false, 2026)).toBe('2026-03-05');
  });

  it('reads ISO dates in both languages', () => {
    expect(parseTypedDate('2026-12-18', false, 2000)).toBe('2026-12-18');
    expect(parseTypedDate('2026-2-3', true, 2000)).toBe('2026-02-03');
  });

  it('reads English dates in US order and with month names', () => {
    expect(parseTypedDate('12/18/2026', true, 2026)).toBe('2026-12-18');
    expect(parseTypedDate('3/5', true, 2027)).toBe('2027-03-05');
    expect(parseTypedDate('Dec 18, 2026', true, 2026)).toBe('2026-12-18');
    expect(parseTypedDate('december 1', true, 2026)).toBe('2026-12-01');
    expect(parseTypedDate('18 Dec 2026', true, 2026)).toBe('2026-12-18');
  });

  it('refuses incomplete and impossible dates', () => {
    expect(parseTypedDate('', false, 2026)).toBeNull();
    expect(parseTypedDate('18', false, 2026)).toBeNull();
    expect(parseTypedDate('31. 2. 2026', false, 2026)).toBeNull();
    expect(parseTypedDate('29. 2. 2025', false, 2026)).toBeNull();
    expect(parseTypedDate('29. 2. 2024', false, 2026)).toBe('2024-02-29');
    expect(parseTypedDate('13/40/2026', true, 2026)).toBeNull();
    expect(parseTypedDate('Foo 3, 2026', true, 2026)).toBeNull();
    expect(parseTypedDate('18. 12. 202', false, 2026)).toBeNull();
  });
});

describe('isFinishedDate', () => {
  it('waits for a four-digit year while typing', () => {
    expect(isFinishedDate('5. 3. 2026')).toBe(true);
    expect(isFinishedDate('2026-03-05')).toBe(true);
    expect(isFinishedDate('Dec 18, 2026')).toBe(true);
    expect(isFinishedDate('5. 3. 20')).toBe(false);
    expect(isFinishedDate('5. 3.')).toBe(false);
  });
});

describe('range', () => {
  it('checks and clamps to min and max', () => {
    expect(inRange('2026-01-05', '2026-01-01', '2026-01-31')).toBe(true);
    expect(inRange('2025-12-31', '2026-01-01', null)).toBe(false);
    expect(inRange('2026-02-01', undefined, '2026-01-31')).toBe(false);
    expect(clampDate('2025-12-31', '2026-01-01', null)).toBe('2026-01-01');
    expect(clampDate('2026-02-01', null, '2026-01-31')).toBe('2026-01-31');
    expect(clampDate('2026-01-15', '', '')).toBe('2026-01-15');
  });

  it('offers the years between min and max, else a century back', () => {
    expect(yearRange(2026, '2024-05-01', '2027-01-01')).toEqual([2024, 2025, 2026, 2027]);
    const years = yearRange(2026);
    expect(years[0]).toBe(1926);
    expect(years.at(-1)).toBe(2046);
  });
});

describe('monthGrid', () => {
  it('starts weeks on Monday', () => {
    // December 2026 starts on a Tuesday and has 31 days.
    const weeks = monthGrid('2026-12-18', false);
    expect(weeks[0]).toEqual([null, '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
    expect(weeks.at(-1)).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', null, null, null]);
    expect(weeks).toHaveLength(5);
  });

  it('starts weeks on Sunday for the US calendar', () => {
    const weeks = monthGrid('2026-12-01', true);
    expect(weeks[0].slice(0, 3)).toEqual([null, null, '2026-12-01']);
    expect(weekdayOrder(true)[0]).toBe(7);
    expect(weekdayOrder(false)[0]).toBe(1);
  });
});

describe('moveFocus', () => {
  it('moves by days, weeks, months and years', () => {
    expect(moveFocus('2026-12-31', 'ArrowRight', false, false)).toBe('2027-01-01');
    expect(moveFocus('2026-12-01', 'ArrowUp', false, false)).toBe('2026-11-24');
    expect(moveFocus('2026-03-31', 'PageUp', false, false)).toBe('2026-02-28');
    expect(moveFocus('2026-01-15', 'PageUp', false, false)).toBe('2025-12-15');
    expect(moveFocus('2024-02-29', 'PageDown', true, false)).toBe('2025-02-28');
    expect(moveFocus('2026-12-18', 'Tab', false, false)).toBeNull();
  });

  it('goes to the start and end of the week of the grid', () => {
    // 2026-12-18 is a Friday.
    expect(moveFocus('2026-12-18', 'Home', false, false)).toBe('2026-12-14');
    expect(moveFocus('2026-12-18', 'End', false, false)).toBe('2026-12-20');
    expect(moveFocus('2026-12-18', 'Home', false, true)).toBe('2026-12-13');
    expect(moveFocus('2026-12-18', 'End', false, true)).toBe('2026-12-19');
  });
});
