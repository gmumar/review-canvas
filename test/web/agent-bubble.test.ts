import { describe, expect, it } from 'vitest';
import { badgeText, bubbleOn, clearBubble, noBubble, type Bubble } from '../../web/agent/bubble.ts';
import type { SseEvent } from '../../web/events.ts';

const run = (id: number, o: { ok?: boolean; wrote?: number; stopped?: boolean } = {}) =>
  ({ id, ok: o.ok ?? true, wrote: o.wrote ?? 0, stopped: o.stopped ?? false });
const agent = (last: ReturnType<typeof run> | null): SseEvent => ({ event: 'agent', data: { running: null, queued: [], last, log: [] } });

describe('bubbleOn', () => {
  it('adds what a finished run wrote', () => {
    expect(bubbleOn(noBubble, agent(run(1, { wrote: 3 })), false)).toEqual({ count: 3, warn: false, seenRun: 1 });
  });
  it('ignores the same run again and adds a new one', () => {
    const a = bubbleOn(noBubble, agent(run(1, { wrote: 3 })), false);
    expect(bubbleOn(a, agent(run(1, { wrote: 3 })), false)).toBe(a);
    expect(bubbleOn(a, agent(run(2, { wrote: 2 })), false).count).toBe(5);
  });
  it('ignores a state with no finished run', () => {
    expect(bubbleOn(noBubble, agent(null), false)).toBe(noBubble);
  });
  it('warns on a failed run, not on a stopped one', () => {
    expect(bubbleOn(noBubble, agent(run(1, { ok: false })), false).warn).toBe(true);
    expect(bubbleOn(noBubble, agent(run(1, { ok: false, stopped: true })), false).warn).toBe(false);
  });
  it('stays clear while the drawer is open, but tracks the run', () => {
    const b: Bubble = { count: 4, warn: true, seenRun: 1 };
    expect(bubbleOn(b, agent(run(2, { wrote: 9 })), true)).toEqual({ count: 0, warn: false, seenRun: 2 });
  });
  it('gives the same object for other events', () => {
    expect(bubbleOn(noBubble, { event: 'annotation', data: {} }, false)).toBe(noBubble);
  });
});

describe('clearBubble', () => {
  it('keeps seenRun', () => {
    expect(clearBubble({ count: 2, warn: true, seenRun: 7 })).toEqual({ count: 0, warn: false, seenRun: 7 });
  });
});

describe('badgeText', () => {
  it('is null when empty', () => expect(badgeText({ count: 0, warn: false, seenRun: null })).toBeNull());
  it('shows the count, capped', () => {
    expect(badgeText({ count: 3, warn: false, seenRun: null })).toBe('3');
    expect(badgeText({ count: 120, warn: false, seenRun: null })).toBe('99+');
  });
  it('shows ! over the count', () => expect(badgeText({ count: 5, warn: true, seenRun: null })).toBe('!'));
});
