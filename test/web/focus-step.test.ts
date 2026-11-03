import { describe, expect, it } from 'vitest';
import type { Part } from '../../src/view/screen.ts';
import { currentPart, partDetail, stepDetail } from '../../web/screens/focus-step.ts';

const part = (stepId: string | null, n: string, range: Part['range'] = null, title: string | null = null): Part => ({ stepId, n, title, lines: 10, range });
const parts = [part('g1.s3', '3a', { start: 1, end: 50 }, 'Setup'), part('g1.s4', '4b', { start: 51, end: 100 })];
const focus = { id: 'sym:m.py#big:function', label: 'big()' };

describe('focus-step', () => {
  it('finds the part of the current step', () => {
    expect(currentPart(parts, 'g1.s4')).toBe(1);
    expect(currentPart(parts, 'g1.s9')).toBe(-1);
    expect(currentPart(parts, null)).toBe(-1);
    expect(currentPart(parts, undefined)).toBe(-1);
  });
  it('two steps of one function give two different parts (ruling BG)', () => {
    expect(currentPart(parts, 'g1.s3')).not.toBe(currentPart(parts, 'g1.s4'));
  });
  it('opens the drawer at the range, numbered like the part list', () => {
    expect(stepDetail(focus, parts, 'g1.s3')).toEqual({ id: focus.id, title: 'Setup', tag: '1', range: { startLine: 1, endLine: 50 } });
    expect(stepDetail(focus, parts, 'g1.s4')).toEqual({ id: focus.id, title: 'big()', tag: '2', range: { startLine: 51, endLine: 100 } });
  });
  it('opens nothing for a step with no part, or a part with no range', () => {
    expect(stepDetail(focus, parts, 'g1.s9')).toBeNull();
    expect(stepDetail(focus, [part('g1.s1', '1')], 'g1.s1')).toBeNull();
    expect(partDetail(focus, part('g1.s1', '1'), 1)).toEqual({ id: focus.id, title: 'big()', tag: '1' });
  });
});
