import { describe, expect, it } from 'vitest';
import { parentOf, parseHash, toHash } from '../../web/router.ts';

describe('router', () => {
  it('defaults to the root screen, page 0', () => {
    expect(parseHash('')).toEqual({ at: 'root', page: 0 });
    expect(parseHash('#')).toEqual({ at: 'root', page: 0 });
    expect(parseHash('#/')).toEqual({ at: 'root', page: 0 });
  });
  it('parses the page as the API 0-based number', () => {
    expect(parseHash('#/sym:abc?page=2')).toEqual({ at: 'sym:abc', page: 2 });
    expect(parseHash('#/dir:src?page=0')).toEqual({ at: 'dir:src', page: 0 });
  });
  it('keeps the page on the root route', () => {
    expect(parseHash('#/?page=3')).toEqual({ at: 'root', page: 3 });
  });
  it('clamps unsafe pages to 0', () => {
    expect(parseHash('#/dir:a?page=1e400').page).toBe(0);
    expect(parseHash('#/dir:a?page=99999999999999999999').page).toBe(0);
    expect(parseHash('#/dir:a?page=1.5').page).toBe(0);
  });
  it('ignores a bad page', () => {
    expect(parseHash('#/dir:a?page=-1').page).toBe(0);
    expect(parseHash('#/dir:a?page=x').page).toBe(0);
  });
  it('falls back to root on a malformed escape', () => {
    expect(parseHash('#/%E0%A4%A')).toEqual({ at: 'root', page: 0 });
  });
  it('omits page 0 and writes later pages', () => {
    expect(toHash({ at: 'root', page: 0 })).toBe('#/root');
    expect(toHash({ at: 'dir:src', page: 3 })).toBe('#/dir%3Asrc?page=3');
  });
  it.each([
    'root', 'dir:web/canvas', 'area:abc', 'file:src/a b.ts', 'sym:src/a.ts#f:function', 'sym:a#b/c:d#e',
    'more:dir:src:2', 'sym:100%#x?y=1&z',
  ])('round-trips %s', (at) => {
    for (const page of [0, 1, 7]) expect(parseHash(toHash({ at, page }))).toEqual({ at, page });
  });
  it('parentOf is the previous crumb, null at root or when unknown', () => {
    const crumbs = [{ id: 'root' }, { id: 'dir:a' }, { id: 'file:a/b.ts' }];
    expect(parentOf(crumbs, 'file:a/b.ts')).toBe('dir:a');
    expect(parentOf(crumbs, 'dir:a')).toBe('root');
    expect(parentOf(crumbs, 'root')).toBeNull();
    expect(parentOf(crumbs, 'nope')).toBeNull();
    expect(parentOf([], 'root')).toBeNull();
  });
  it('parentOf passes over skipped levels, which open straight into the next one', () => {
    const crumbs = [{ id: 'root', skipped: true }, { id: 'dir:src', skipped: true }, { id: 'dir:src/pkg' }, { id: 'area:x', skipped: true }, { id: 'file:x/m.py' }];
    expect(parentOf(crumbs, 'file:x/m.py')).toBe('dir:src/pkg');
    expect(parentOf(crumbs, 'dir:src/pkg')).toBeNull();
    expect(parentOf(crumbs, 'dir:src')).toBeNull();
  });
  it('round-trips a flow route with its direction', () => {
    const at = 'flow:sym:src/a.py#f:function';
    for (const dir of ['forward', 'backward'] as const) {
      expect(parseHash(toHash({ at, page: 0, dir }))).toEqual({ at, page: 0, dir });
    }
    expect(toHash({ at, page: 0, dir: 'forward' })).toBe('#/flow%3Asym%3Asrc%2Fa.py%23f%3Afunction?dir=forward');
  });
  it('ignores a bad dir and omits it when absent', () => {
    expect(parseHash('#/flow:x?dir=sideways')).toEqual({ at: 'flow:x', page: 0 });
    expect(toHash({ at: 'dir:a', page: 2 })).toBe('#/dir%3Aa?page=2');
    expect(parseHash('#/flow:x?page=1&dir=backward')).toEqual({ at: 'flow:x', page: 1, dir: 'backward' });
  });
});
