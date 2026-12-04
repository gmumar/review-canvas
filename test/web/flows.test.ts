import { describe, expect, it } from 'vitest';
import { firstLine, flowsOf, inFlow, nextFlow, pathOfId } from '../../web/steps/flows.ts';

const st = (key: string, story: number | undefined, lines = 1, text = '') => ({ key, story, lines, text });
const steps = [st('a', 0, 5, 'The flow starts at `a`.'), st('b', 0, 3), st('c', 1, 2, 'The flow starts at `c`.'), st('t', -1, 1)];
const stories = [{ index: 0, title: 'From a', entry: 'ea' }, { index: 1, title: 'From c', entry: 'ec' }];

describe('flows', () => {
  it('lists flows biggest first (tail last) with sizes, seen counts, the reviewed mark and the opening line', () => {
    expect(flowsOf(steps, stories, new Set(['b', 'flow:ec']))).toEqual([
      { story: 0, key: 'flow:ea', title: 'From a', steps: 2, lines: 8, seen: 1, reviewed: false, first: 'The flow starts at `a`.', path: 'ea' },
      { story: 1, key: 'flow:ec', title: 'From c', steps: 1, lines: 2, seen: 0, reviewed: true, first: 'The flow starts at `c`.', path: 'ec' },
      { story: -1, key: 'flow:also', title: 'Also changed', steps: 1, lines: 1, seen: 0, reviewed: false, first: '', path: '' },
    ]);
  });

  it('keeps only the picked flow, or all for null; steps with no story count as the tail', () => {
    expect(inFlow(steps, 1).map((s) => s.key)).toEqual(['c']);
    expect(inFlow(steps, null)).toHaveLength(4);
    expect(inFlow([st('x', undefined)], -1).map((s) => s.key)).toEqual(['x']);
  });

  it('next flow follows the list order, skips reviewed flows, and prefers one with unseen steps', () => {
    // List order: a (8 lines), c (2 lines), tail.
    expect(nextFlow(flowsOf(steps, stories, new Set()), 0)).toBe(1);
    expect(nextFlow(flowsOf(steps, stories, new Set(['flow:ec'])), 0)).toBe(-1);
    expect(nextFlow(flowsOf(steps, stories, new Set(['c'])), 0)).toBe(-1);
    expect(nextFlow(flowsOf(steps, stories, new Set(['flow:ec', 'flow:also'])), 0)).toBeNull();
  });

  it('breaks ties by steps, and reads the file path from an id', () => {
    const tie = [st('x', 0, 4), st('y', 1, 2), st('z', 1, 2)];
    expect(flowsOf(tie, stories, new Set()).map((r) => r.story)).toEqual([1, 0]);
    expect(pathOfId('sym:src/a.ts#run:function')).toBe('src/a.ts');
    expect(pathOfId('file:src/a.ts')).toBe('src/a.ts');
  });

  it('drops an opening line that only repeats the title', () => {
    expect(firstLine('The flow starts at `handleSave` (new).', 'From handleSave')).toBe('');
    const long = 'The flow starts at `a` (changed, a route handler).';
    expect(firstLine(long, 'From a')).toBe(long);
    expect(firstLine('The flow starts at `b` (unchanged), which calls `c`.', 'From c')).not.toBe('');
  });
});
