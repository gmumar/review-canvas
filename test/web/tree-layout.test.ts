import { describe, expect, it } from 'vitest';
import { closedSize, gridLayout, layoutTree, union, type Box, type LayoutNode } from '../../web/canvas2/tree-layout.ts';
import { linkLabel, linkTitle } from '../../web/canvas2/link-label.ts';

const node = (id: string, parent: string | null, open = false): LayoutNode => ({ id, parent, label: id, open });
const nodes = [
  node('root', null, true), node('a', 'root', true), node('b', 'root'), node('c', 'root', true),
  node('a1', 'a'), node('a2', 'a', true), node('a2x', 'a2'), node('a2y', 'a2'), node('c1', 'c'),
];
const links = [{ src: 'a1', dst: 'b' }, { src: 'a2x', dst: 'c1' }, { src: 'b', dst: 'c' }, { src: 'a', dst: 'a1' }];

const inside = (inner: Box, outer: Box): boolean => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
const overlap = (p: Box, q: Box): boolean => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;

describe('layoutTree', () => {
  it('puts children inside their parent, with room for the header, and siblings do not overlap', async () => {
    const out = await layoutTree(nodes, links);
    expect(out.has('root')).toBe(false);
    for (const n of nodes) {
      if (n.parent === null || n.parent === 'root') continue;
      expect(inside(out.get(n.id)!, out.get(n.parent)!), `${n.id} in ${n.parent}`).toBe(true);
      expect(out.get(n.id)!.y - out.get(n.parent)!.y).toBeGreaterThanOrEqual(56);
    }
    for (const p of nodes) for (const q of nodes) {
      if (p.id < q.id && p.parent === q.parent && p.parent !== null) expect(overlap(out.get(p.id)!, out.get(q.id)!), `${p.id} vs ${q.id}`).toBe(false);
    }
  });
  it('is deterministic', async () => {
    const one = await layoutTree(nodes, links);
    const two = await layoutTree(nodes, links);
    expect([...two]).toEqual([...one]);
  });
  it('sizes a closed box from its name, about 160×44', () => {
    expect(closedSize('x')).toEqual({ w: 150, h: 44 });
    expect(closedSize('a_much_longer_function_name').w).toBeGreaterThan(200);
    // Too long for one line at the 300 px cap: the box grows taller instead of cutting the name.
    expect(closedSize('x'.repeat(60))).toEqual({ w: 300, h: 44 + 2 * 18 });
    expect(closedSize('y'.repeat(200)).w).toBe(300);
  });
  it('unions boxes', () => {
    expect(union([])).toBeNull();
    expect(union([{ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 5, w: 10, h: 10 }])).toEqual({ x: 0, y: 0, w: 30, h: 15 });
  });
});

describe('grid for link-free children', () => {
  it('wraps into rows, roughly 16:9, without overlap', () => {
    const sizes = Array.from({ length: 24 }, () => ({ w: 160, h: 44 }));
    const g = gridLayout(sizes);
    expect(g.w / g.h).toBeGreaterThan(1.2);
    expect(g.w / g.h).toBeLessThan(3);
    expect(new Set(g.at.map((p) => p.y)).size).toBeGreaterThan(1);
    sizes.forEach((s, i) => sizes.forEach((t, j) => {
      if (i < j) expect(overlap({ ...g.at[i]!, ...s }, { ...g.at[j]!, ...t })).toBe(false);
    }));
    expect(gridLayout([])).toEqual({ at: [], w: 0, h: 0 });
  });
  it('lays out the root level as a grid when nothing links the top boxes', async () => {
    const flat = [node('root', null, true), ...Array.from({ length: 20 }, (_, i) => node(`d${i}`, 'root'))];
    const out = await layoutTree(flat, []);
    const u = union([...out.values()])!;
    expect(u.w / u.h).toBeLessThan(3.5);
    expect(u.h).toBeLessThan(20 * 64 / 2);
  });
});

describe('link labels', () => {
  const k = (calls: number, references: number, imports: number) => ({ calls, references, imports });
  it('says calls, imports or uses from the kinds', () => {
    expect(linkLabel({ kinds: k(2, 0, 0), names: ['f', 'g'], count: 2 })).toBe('f, g');
    expect(linkLabel({ kinds: k(0, 0, 1), names: ['m'], count: 1 })).toBe('m');
    expect(linkLabel({ kinds: k(1, 1, 0), names: ['f'], count: 2 })).toBe('f +1');
  });
  it('shows two names and counts the rest', () => {
    expect(linkLabel({ kinds: k(3, 2, 0), names: ['GraphDiscrepancyDetector', 'load_nodes_from_file', 'c', 'd', 'e'], count: 5 })).toBe('GraphDiscrepancyDetector, load_nodes_from_file +3');
  });
  it('fits the names into about three lines and counts the rest', () => {
    const long = ['a'.repeat(50), 'b'.repeat(50), 'c'];
    const t = linkLabel({ kinds: k(3, 0, 0), names: long, count: 3 });
    expect(t).toBe(`${'a'.repeat(50)} +2`);
    expect(linkLabel({ kinds: k(1, 0, 0), names: ['x'.repeat(200)], count: 1 }).length).toBeLessThan(90);
  });
  it('the hover text lists all names and the trust', () => {
    expect(linkTitle({ kinds: k(1, 0, 0), names: ['a', 'b', 'c'], count: 7, trust: 'ai' })).toBe('calls a, b, c and 4 more (inferred by AI)');
    expect(linkTitle({ kinds: k(1, 0, 0), names: ['a'], count: 1, trust: 'certain' })).toBe('calls a');
  });
});
