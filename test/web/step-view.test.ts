import { describe, expect, it } from 'vitest';
import { orderSteps, stepsInView } from '../../web/steps/step-state.ts';

const s = (id: string, ...items: string[]) => ({ id, items });
const layersOf = new Map<string, number[]>([['a', [0]], ['b', [1]], ['c', [0, 1]], ['d', [2]]]);

describe('stepsInView', () => {
  const steps = [s('s1', 'a'), s('s2', 'b'), s('s3', 'c'), s('s4', 'd'), s('s5', 'a', 'd'), s('s6', 'zz')];
  const ids = (l: Parameters<typeof stepsInView>[2]) => stepsInView(steps, layersOf, l).map((x) => x.id);
  it('whole stack means every step', () => expect(ids('stack')).toEqual(['s1', 's2', 's3', 's4', 's5', 's6']));
  it('one layer keeps steps with any item in that layer', () => expect(ids('one:1')).toEqual(['s2', 's3']));
  it('upto keeps steps in any layer up to it', () => expect(ids('upto:1')).toEqual(['s1', 's2', 's3', 's5']));
  it('a step is in view when only one of its items is', () => expect(ids('one:2')).toEqual(['s4', 's5']));
});

describe('orderSteps', () => {
  const steps = [s('s1'), s('s2'), s('s3')];
  it('follows the reading order by first appearance, unlisted steps last', () => {
    expect(orderSteps(steps, [{ step: 's3' }, { step: 's1' }, { step: 's3' }]).map((x) => x.id)).toEqual(['s3', 's1', 's2']);
  });
  it('keeps the order when there is no reading', () => expect(orderSteps(steps, null)).toBe(steps));
});
