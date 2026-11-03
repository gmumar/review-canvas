import { describe, expect, it } from 'vitest';
import { move, seenKey, stepFocus, stepLabel, type StepState } from '../../web/steps/step-state.ts';
import type { StepDto } from '../../web/api.ts';

const step = (n: number, items: string[] = [`sym:a#f${n}:function`]): StepDto =>
  ({ id: `g.s${n}`, group: 'g', items, lines: 1, dependsOn: [], key: `k${n}`, title: null, after: null });
const state = (n: number, index: number): StepState => ({ steps: Array.from({ length: n }, (_, i) => step(i)), index });

describe('step-state', () => {
  it('labels one-based', () => expect(stepLabel(state(7, 2))).toBe('step 3 of 7'));
  it('labels an empty list', () => expect(stepLabel(state(0, 0))).toBe('no steps'));
  it('clamps at both ends', () => {
    expect(move(state(7, 6), 1).index).toBe(6);
    expect(move(state(7, 0), -1).index).toBe(0);
    expect(move(state(7, 2), 1).index).toBe(3);
    expect(move(state(7, 2), 100).index).toBe(6);
  });
  it('focus is the step items', () => expect(stepFocus(step(1, ['a', 'b']))).toEqual(new Set(['a', 'b'])));
  it('keys seen ticks by head sha', () => expect(seenKey('abc')).toBe('rc-seen:abc'));
});
