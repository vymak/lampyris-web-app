import { describe, expect, it } from 'vitest';
import { extractNavigationState, extractRequestOf } from './extractRequest';

describe('extract request', () => {
  it('round-trips through the navigation state', () => {
    const ref = { id: '7', name: 'uctenka.jpg', mime: 'image/jpeg' };
    expect(extractRequestOf(extractNavigationState(ref))).toEqual(ref);
  });

  it('ignores anything else', () => {
    expect(extractRequestOf(null)).toBeNull();
    expect(extractRequestOf('x')).toBeNull();
    expect(extractRequestOf({ extractAttachment: { id: '' } })).toBeNull();
    expect(extractRequestOf({ extractAttachment: { id: '3', name: 5 } })).toEqual({ id: '3', name: '', mime: null });
  });
});
