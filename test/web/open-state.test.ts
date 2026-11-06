import { describe, expect, it } from 'vitest';
import { clickBox, collapseTo, escape, keepFunction, setKeep } from '../../web/canvas2/open-state.ts';
import type { Route } from '../../web/router.ts';

const n = (id: string, parent: string | null, open = false) => ({ id, parent, open });
// root > a (> a1 (> f1), a2), b (> b1), c
const tree = (open: string[] = []) => [
  n('root', null, true), n('a', 'root', open.includes('a')), n('b', 'root', open.includes('b')), n('c', 'root'),
  ...(open.includes('a') ? [n('a1', 'a', open.includes('a1')), n('a2', 'a')] : []),
  ...(open.includes('a1') ? [n('f1', 'a1')] : []),
  ...(open.includes('b') ? [n('b1', 'b')] : []),
];
const route = (open: string[], keep: string[] = [], at: string | null = null): Route => ({ open, keep, at });

describe('clickBox', () => {
  it('opens a closed box and closes its open siblings', () => {
    expect(clickBox(route(['b']), tree(['b']), 'a')).toEqual(route(['a'], [], 'a'));
  });
  it('closes the sibling subtrees too, and keeps the path to the box open', () => {
    const v = clickBox(route(['a', 'a1']), tree(['a', 'a1']), 'b');
    expect(v.open).toEqual(['b']);
    expect(clickBox(route(['a']), tree(['a']), 'a2').open).toEqual(['a', 'a2']);
  });
  it('leaves a kept sibling open', () => {
    // b holds the kept b1, so b is open only through the keep rule and stays open
    const nodes = [...tree(['b']).map((x) => (x.id === 'b' ? { ...x, open: true } : x))];
    const v = clickBox(route([], ['b1']), nodes, 'a');
    expect(v.keep).toEqual(['b1']);
    expect(nodes.find((x) => x.id === 'b')!.open).toBe(true);
    expect(v.open).toEqual(['a']);
  });
  it('closes an open box with everything below it', () => {
    const v = clickBox(route(['a', 'a1'], ['f1'], 'a1'), tree(['a', 'a1']), 'a');
    expect(v).toEqual(route([], [], null));
  });
  it('a +N more box opens without closing its siblings', () => {
    const nodes = [n('root', null, true), n('a', 'root', true), n('x', 'a'), n('more:a', 'a')];
    expect(clickBox(route(['a']), nodes, 'more:a').open).toEqual(['a', 'more:a']);
  });
  it('ignores unknown boxes and the root', () => {
    const v = route(['a']);
    expect(clickBox(v, tree(['a']), 'zzz')).toBe(v);
    expect(clickBox(v, tree(['a']), 'root')).toBe(v);
  });
});

describe('collapseTo', () => {
  it('closes everything below a crumb, kept boxes too', () => {
    expect(collapseTo(route(['a', 'a1'], ['f1']), tree(['a', 'a1']), 'a')).toEqual(route(['a'], [], 'a'));
  });
  it('the root crumb collapses everything', () => {
    expect(collapseTo(route(['a'], ['f1'], 'a'), tree(['a']), 'root')).toEqual(route([], [], null));
  });
});

describe('keepFunction', () => {
  it('replaces keep with the function, its callers and callees, letting go of earlier clicks', () => {
    expect(keepFunction(route(['a'], ['x']), 'f', ['c1', 'c2']).keep).toEqual(['f', 'c1', 'c2']);
  });
  it('keeps no more than 50, the function first', () => {
    const many = Array.from({ length: 60 }, (_, i) => `s${i}`);
    const k = keepFunction(route([]), 'f', many).keep;
    expect(k).toHaveLength(50);
    expect(k[0]).toBe('f');
  });
  it('setKeep replaces the set', () => {
    expect(setKeep(route(['a'], ['x']), ['y', 'y', 'z']).keep).toEqual(['y', 'z']);
  });
});

describe('escape', () => {
  it('clears the keep set first, then closes the deepest open box, then does nothing', () => {
    const nodes = tree(['a', 'a1']);
    const a = escape(route(['a', 'a1'], ['f1']), nodes)!;
    expect(a).toEqual({ ...route(['a', 'a1'], []), trace: false });
    const b = escape(a, nodes)!;
    expect(b.open).toEqual(['a']);
    expect(b.at).toBe('a');
    const c = escape(b, tree(['a']))!;
    expect(c.open).toEqual([]);
    expect(c.at).toBeNull();
    expect(escape(c, tree())).toBeNull();
  });
});

describe('trace flag', () => {
  it('is set only by a trace, and a function click or Esc clears it', () => {
    const t = setKeep(route([], []), ['f', 'g'], true);
    expect(t.trace).toBe(true);
    expect(setKeep(route([], []), ['f']).trace).toBe(false);
    expect(keepFunction(t, 'h', []).trace).toBe(false);
    expect(escape(t, tree(['a']))?.trace).toBe(false);
  });
});
