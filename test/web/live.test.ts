import { describe, expect, it } from 'vitest';
import { applyEvent, emptyLive, type LiveState } from '../../web/live.ts';
import type { Annotation, Question } from '../../web/api.ts';

const ann = (id: number, text: string, target = 'sym:a', kind: Annotation['kind'] = 'description'): Annotation =>
  ({ id, kind, target, commit: 'c', contentHash: 'h', text, data: {}, citations: [], author: 'agent', status: 'active', createdAt: id });
const q = (id: number): Question => ({ id, target: 'sym:a', commit: 'c', text: `q${id}`, createdAt: id });

describe('applyEvent', () => {
  it('replaces an older description for the same target and kind', () => {
    let s: LiveState = applyEvent(emptyLive, { event: 'annotation', data: ann(1, 'old') });
    s = applyEvent(s, { event: 'annotation', data: ann(2, 'new') });
    expect(s.annotations.map((a) => a.text)).toEqual(['new']);
  });
  it('keeps other targets and kinds', () => {
    let s = applyEvent(emptyLive, { event: 'annotation', data: ann(1, 'a') });
    s = applyEvent(s, { event: 'annotation', data: ann(2, 'b', 'sym:b') });
    s = applyEvent(s, { event: 'annotation', data: ann(3, 'c', 'sym:a', 'narration') });
    expect(s.annotations).toHaveLength(3);
  });
  it('replaces the same id (review status change)', () => {
    let s = applyEvent(emptyLive, { event: 'annotation', data: ann(1, 'a', 'sym:a', 'answer') });
    s = applyEvent(s, { event: 'annotation', data: { ...ann(1, 'a', 'sym:a', 'answer'), status: 'accepted' } });
    expect(s.annotations).toHaveLength(1);
    expect(s.annotations[0]!.status).toBe('accepted');
  });
  it('appends questions without duplicating an id', () => {
    let s = applyEvent(emptyLive, { event: 'question', data: q(1) });
    s = applyEvent(s, { event: 'question', data: q(2) });
    s = applyEvent(s, { event: 'question', data: q(2) });
    expect(s.questions.map((x) => x.id)).toEqual([1, 2]);
  });
  it('sets the selection', () => {
    expect(applyEvent(emptyLive, { event: 'selection', data: { nodes: ['sym:a'] } }).selection).toEqual(['sym:a']);
  });
  it('bumps rev on every handled event and ignores unknown or malformed ones', () => {
    const s = applyEvent(emptyLive, { event: 'selection', data: { nodes: [] } });
    expect(s.rev).toBe(1);
    expect(applyEvent(s, { event: 'other', data: {} })).toBe(s);
    expect(applyEvent(s, { event: 'annotation', data: 'junk' })).toBe(s);
  });
});
