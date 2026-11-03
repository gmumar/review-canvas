import { describe, expect, it } from 'vitest';
import { seenKey, stepFocus } from '../../web/steps/step-state.ts';
import type { StepDto } from '../../web/api.ts';

const step = (items: string[]): StepDto =>
  ({ id: 'g.s1', group: 'g', items, lines: 1, dependsOn: [], key: 'k1', title: null, after: null, at: 'root', page: 0, lit: [] });

describe('step-state', () => {
  it('focus is the step items', () => expect(stepFocus(step(['a', 'b']))).toEqual(new Set(['a', 'b'])));
  it('keys seen ticks by head sha', () => expect(seenKey('abc')).toBe('rc-seen:abc'));
});
