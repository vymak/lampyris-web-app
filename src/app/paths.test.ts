import { describe, expect, it } from 'vitest';
import { validRouteIds } from './paths';

describe('validRouteIds', () => {
  it('takes ids of the server and of the demo, and no parameters', () => {
    expect(validRouteIds({})).toBe(true);
    expect(validRouteIds({ transactionId: '1284' })).toBe(true);
    expect(validRouteIds({ budgetId: '320260101', accountId: 'demo-acc_1' })).toBe(true);
  });

  it('refuses an id that is a path, a query or empty (a parameter arrives percent-decoded)', () => {
    for (const id of ['../categories/7', '7/limits/3', '7?x=1', '..', '7 ', '', 'a'.repeat(65)]) {
      expect(validRouteIds({ budgetId: id }), JSON.stringify(id)).toBe(false);
    }
  });
});
