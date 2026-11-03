import { describe, expect, it } from 'vitest';
import { traceChoice } from '../../web/panels/trace-choice.ts';

describe('traceChoice', () => {
  it('is off while loading or with nowhere to go, jumps with one place, and offers a pick with several', () => {
    expect(traceChoice(null)).toBe('off');
    expect(traceChoice([])).toBe('off');
    expect(traceChoice([{ id: 'a', label: 'a()' }])).toBe('jump');
    expect(traceChoice([{ id: 'a', label: 'a()' }, { id: 'b', label: 'b()' }])).toBe('pick');
  });
});
