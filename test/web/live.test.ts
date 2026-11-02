import { describe, expect, it } from 'vitest';
import { applyEvent, emptyLive, type LiveState } from '../../web/live.ts';
import type { Annotation } from '../../web/api.ts';

let n = 0;
const ann = (kind: Annotation['kind'], target: string, text: string, data: Record<string, unknown> = {}, status: Annotation['status'] = 'active'): Annotation =>
  ({ id: ++n, kind, target, commit: 'c', contentHash: 'h', text, data, citations: [], author: 'agent', status, createdAt: n });
const on = (s: LiveState, a: Annotation): LiveState => applyEvent(s, { event: 'annotation', data: a });
const texts = (s: LiveState): string[] => s.annotations.map((a) => a.text);

describe('applyEvent annotation', () => {
  it.each(['description', 'edge-label', 'group-title', 'step-title', 'narration', 'answer', 'entry-point', 'gap-link'] as const)(
    '%s: a newer one for the same target replaces the older', (kind) => {
      const s = on(on(emptyLive, ann(kind, 'sym:a', 'old')), ann(kind, 'sym:a', 'new'));
      expect(texts(s)).toEqual(['new']);
    });
  it('keeps other targets and other kinds', () => {
    let s = on(emptyLive, ann('description', 'sym:a', 'a'));
    s = on(s, ann('description', 'sym:b', 'b'));
    s = on(s, ann('narration', 'sym:a', 'c'));
    expect(texts(s)).toEqual(['a', 'b', 'c']);
  });
  it('spec-link replaces per data.item only', () => {
    let s = on(emptyLive, ann('spec-link', 'sym:a', 'x1', { item: 'i1' }));
    s = on(s, ann('spec-link', 'sym:a', 'x2', { item: 'i2' }));
    s = on(s, ann('spec-link', 'sym:a', 'x1b', { item: 'i1' }));
    expect(texts(s)).toEqual(['x2', 'x1b']);
  });
  it('same id replaces in place and applies accept/reject', () => {
    const a = ann('answer', 'sym:a', 'a');
    let s = on(on(emptyLive, a), ann('description', 'sym:b', 'b'));
    s = on(s, { ...a, status: 'accepted' });
    expect(s.annotations.map((x) => [x.text, x.status])).toEqual([['a', 'accepted'], ['b', 'active']]);
  });
  it('a rejected row is not superseded by a later one', () => {
    let s = on(emptyLive, ann('description', 'sym:a', 'r', {}, 'rejected'));
    s = on(s, ann('description', 'sym:a', 'n'));
    expect(texts(s)).toEqual(['r', 'n']);
  });
  it('bumps viewRev only for annotations', () => {
    const s = on(emptyLive, ann('description', 'sym:a', 'a'));
    expect(s.viewRev).toBe(1);
    expect(applyEvent(s, { event: 'selection', data: { nodes: ['x'] } }).viewRev).toBe(1);
  });
});

describe('applyEvent other events', () => {
  it('sets the selection', () => {
    expect(applyEvent(emptyLive, { event: 'selection', data: { nodes: ['sym:a'] } }).selection).toEqual(['sym:a']);
  });
  it('ignores unknown, question and malformed events', () => {
    expect(applyEvent(emptyLive, { event: 'other', data: {} })).toBe(emptyLive);
    expect(applyEvent(emptyLive, { event: 'question', data: { id: 1 } })).toBe(emptyLive);
    expect(applyEvent(emptyLive, { event: 'annotation', data: 'junk' })).toBe(emptyLive);
    expect(applyEvent(emptyLive, { event: 'selection', data: { nodes: 'x' } })).toBe(emptyLive);
  });
});
