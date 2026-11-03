import { describe, expect, it } from 'vitest';
import { parseHash, toHash } from '../../web/router.ts';

describe('router', () => {
  it('starts with nothing open', () => {
    for (const h of ['', '#', '#/']) expect(parseHash(h)).toEqual({ open: [], keep: [], at: null });
  });
  it('round-trips open, keep and at', () => {
    const r = { open: ['dir:src', 'area:a b'], keep: ['sym:x#f:function'], at: 'dir:src' };
    expect(parseHash(toHash(r))).toEqual(r);
  });
  it('writes the bare root as #/', () => {
    expect(toHash({ open: [], keep: [], at: null })).toBe('#/');
  });
  it('drops duplicates and empty ids and caps each list at 50', () => {
    const many = Array.from({ length: 80 }, (_, i) => `dir:d${i}`);
    expect(parseHash(`#/?open=${many.join(',')}`).open).toHaveLength(50);
    expect(parseHash('#/?open=a,,a,b').open).toEqual(['a', 'b']);
  });
});

describe('trace in the hash', () => {
  it('round-trips trace=1 with a keep set, and drops it without one', () => {
    const r = { open: [], keep: ['sym:a'], at: null, trace: true };
    expect(parseHash(toHash(r))).toEqual(r);
    expect(toHash({ open: [], keep: [], at: null, trace: true })).toBe('#/');
  });
});
