import { describe, expect, it } from 'vitest';
import { dots, move, startNav, stepTarget } from '../../web/steps/step-nav.ts';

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
  it('gives one dot per step when few', () => {
    expect(dots({ index: 1, total: 4 })).toEqual(['done', 'current', 'todo', 'todo']);
  });
  it('compresses 30 steps into at most 12 dots with one current', () => {
    for (const [index, cur] of [[0, 0], [7, 3], [15, 6], [29, 11]] as const) {
      const d = dots({ index, total: 30 });
      expect(d).toHaveLength(12);
      expect(d.filter((x) => x === 'current')).toHaveLength(1);
      expect(d.indexOf('current')).toBe(cur);
    }
    expect(dots({ index: 29, total: 30 }).slice(0, 11).every((x) => x === 'done')).toBe(true);
    expect(dots({ index: 0, total: 30 }).slice(1).every((x) => x === 'todo')).toBe(true);
  });
  it('stepTarget keeps the step page and lights its items', () => {
    expect(stepTarget({ at: 'file:a.ts', page: 2, lit: ['sym:a', 'sym:b'] })).toEqual({ at: 'file:a.ts', page: 2, lit: new Set(['sym:a', 'sym:b']) });
    expect(stepTarget({ at: 'root', page: 0, lit: [] }).lit).toBeNull();
  });
});
