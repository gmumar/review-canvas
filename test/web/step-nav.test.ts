import { describe, expect, it } from 'vitest';
import { move, startNav } from '../../web/steps/step-nav.ts';

describe('step-nav', () => {
  it('starts at step 1, or not at all when there are no steps', () => {
    expect(startNav([])).toBeNull();
    expect(startNav([{ key: 'a' }, { key: 'b' }])).toEqual({ index: 0, total: 2 });
  });
  it('clamps at both ends', () => {
    expect(move({ index: 0, total: 3 }, -1)).toEqual({ index: 0, total: 3 });
    expect(move({ index: 2, total: 3 }, 1)).toEqual({ index: 2, total: 3 });
    expect(move({ index: 1, total: 3 }, 1)).toEqual({ index: 2, total: 3 });
  });
});
