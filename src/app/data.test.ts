import { describe, expect, it } from 'vitest';
import { reloadBatches } from './data';

describe('reloadBatches', () => {
  it('reloads the shown pages after the first in batches', () => {
    expect(reloadBatches(1, 10, 4)).toEqual([]);
    expect(reloadBatches(2, 10, 4)).toEqual([[2]]);
    expect(reloadBatches(10, 40, 4)).toEqual([[2, 3, 4, 5], [6, 7, 8, 9], [10]]);
  });

  it('stops where the server now ends', () => {
    expect(reloadBatches(40, 6, 4)).toEqual([[2, 3, 4, 5], [6]]);
    expect(reloadBatches(5, 1, 4)).toEqual([]);
  });
});
