import { describe, expect, it } from 'vitest';
import { flowsOf, inFlow, nextFlow } from '../../web/steps/flows.ts';

const st = (key: string, story: number | undefined, lines = 1, text = '') => ({ key, story, lines, text });
const steps = [st('a', 0, 5, 'The flow starts at `a`.'), st('b', 0, 3), st('c', 1, 2, 'The flow starts at `c`.'), st('t', -1, 1)];
const stories = [{ index: 0, title: 'From a', entry: 'ea' }, { index: 1, title: 'From c', entry: 'ec' }];

describe('flows', () => {
  it('lists flows shortest first (tail last) with sizes, seen counts, the reviewed mark and the opening line', () => {
    expect(flowsOf(steps, stories, new Set(['b', 'flow:ec']))).toEqual([
      { story: 1, key: 'flow:ec', title: 'From c', steps: 1, lines: 2, seen: 0, reviewed: true, first: 'The flow starts at `c`.' },
      { story: 0, key: 'flow:ea', title: 'From a', steps: 2, lines: 8, seen: 1, reviewed: false, first: 'The flow starts at `a`.' },
      { story: -1, key: 'flow:also', title: 'Also changed', steps: 1, lines: 1, seen: 0, reviewed: false, first: '' },
    ]);
  });

  it('keeps only the picked flow, or all for null; steps with no story count as the tail', () => {
    expect(inFlow(steps, 1).map((s) => s.key)).toEqual(['c']);
    expect(inFlow(steps, null)).toHaveLength(4);
    expect(inFlow([st('x', undefined)], -1).map((s) => s.key)).toEqual(['x']);
  });

  it('next flow follows the list order, skips reviewed flows, and prefers one with unseen steps', () => {
    // List order: c (2 lines), a (8 lines), tail.
    expect(nextFlow(flowsOf(steps, stories, new Set()), 1)).toBe(0);
    expect(nextFlow(flowsOf(steps, stories, new Set(['a', 'b'])), 1)).toBe(-1);
    expect(nextFlow(flowsOf(steps, stories, new Set(['flow:ea'])), 1)).toBe(-1);
    expect(nextFlow(flowsOf(steps, stories, new Set(['flow:ea', 'flow:also'])), 1)).toBeNull();
  });
});
