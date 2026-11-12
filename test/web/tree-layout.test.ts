import { describe, expect, it } from 'vitest';
import { closedSize, gridLayout, hiddenExtra, layoutTree, linkKey, union, type Box, type LayoutNode, type Pt } from '../../web/canvas2/tree-layout.ts';
import { labelPoint, routePath } from '../../web/canvas2/route.ts';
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
    const { boxes: out } = await layoutTree(nodes, links);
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
    expect([...two.boxes]).toEqual([...one.boxes]);
    expect([...two.routes]).toEqual([...one.routes]);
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
  it('lines boxes of different sizes up in columns and rows', () => {
    const sizes = [150, 300, 180, 220, 150, 260, 300, 150, 170].map((w, i) => ({ w, h: i === 4 ? 80 : 44 }));
    const g = gridLayout(sizes);
    const cols = new Set(g.at.filter((p) => p.y === 0).map((p) => p.x)).size;
    expect(cols).toBeGreaterThan(1);
    // Row-major: box i sits in column i % cols, at that column's x, and every box in a row shares its y.
    g.at.forEach((p, i) => {
      expect(p.x).toBe(g.at[i % cols]!.x);
      expect(p.y).toBe(g.at[i - (i % cols)]!.y);
    });
  });
  it('orders siblings like a file explorer: folders first, then files, by name', async () => {
    const kid = (id: string, kind: string, label: string): LayoutNode => ({ id, parent: 'root', label, open: false, kind });
    const flat = [
      { id: 'root', parent: null, label: 'root', open: true }, kid('m', 'more', '+3 more'), kid('f10', 'file', 'f10.py'),
      kid('b', 'file', 'B.py'), kid('dz', 'dir', 'z/'), kid('f2', 'file', 'f2.py'), kid('da', 'area', 'a/'), kid('fs', 'files', '4 files'),
    ];
    const { boxes } = await layoutTree(flat, []);
    const at = (id: string) => boxes.get(id)!;
    const order = flat.slice(1).map((n) => n.id).sort((p, q) => at(p).y - at(q).y || at(p).x - at(q).x);
    expect(order).toEqual(['da', 'dz', 'fs', 'b', 'f2', 'f10', 'm']);
  });
  it('lays out the root level as a grid when nothing links the top boxes', async () => {
    const flat = [node('root', null, true), ...Array.from({ length: 20 }, (_, i) => node(`d${i}`, 'root'))];
    const { boxes: out } = await layoutTree(flat, []);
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

const touches = (p: Pt, b: Box, eps = 1.5): boolean => p.x >= b.x - eps && p.x <= b.x + b.w + eps && p.y >= b.y - eps && p.y <= b.y + b.h + eps
  && (Math.abs(p.x - b.x) <= eps || Math.abs(p.x - (b.x + b.w)) <= eps || Math.abs(p.y - b.y) <= eps || Math.abs(p.y - (b.y + b.h)) <= eps);
/** Does the (axis-aligned) segment cross the inside of the box? */
const crosses = (a: Pt, b: Pt, box: Box): boolean => {
  const x0 = Math.min(a.x, b.x); const x1 = Math.max(a.x, b.x); const y0 = Math.min(a.y, b.y); const y1 = Math.max(a.y, b.y);
  const m = 1;
  return x0 < box.x + box.w - m && x1 > box.x + m && y0 < box.y + box.h - m && y1 > box.y + m;
};

describe('routes', () => {
  // Two columns of boxes inside areas, one box in the middle in the way of a straight line, and unlinked boxes.
  const fx = [
    node('root', null, true), node('A', 'root', true), node('B', 'root', true), node('M', 'root'), node('U1', 'root'), node('U2', 'root'),
    node('a1', 'A'), node('a2', 'A'), node('b1', 'B'), node('b2', 'B'), node('m', 'M'),
  ];
  const fl = [{ src: 'b1', dst: 'a1' }, { src: 'b2', dst: 'a2' }, { src: 'M', dst: 'a1' }, { src: 'b1', dst: 'M' }, { src: 'B', dst: 'a2' }];
  const ancestors = (id: string): string[] => { const out: string[] = []; for (let c: string | null | undefined = id; c != null; c = fx.find((n) => n.id === c)?.parent) out.push(c); return out; };

  it('routes every link, from the used box to its user, touching both', async () => {
    const { boxes, routes } = await layoutTree(fx, fl);
    expect(routes.size).toBe(fl.length);
    for (const l of fl) {
      const r = routes.get(linkKey(l))!;
      expect(r.length, linkKey(l)).toBeGreaterThanOrEqual(2);
      expect(touches(r[0]!, boxes.get(l.dst)!), `start of ${linkKey(l)}`).toBe(true);
      expect(touches(r[r.length - 1]!, boxes.get(l.src)!), `end of ${linkKey(l)}`).toBe(true);
    }
  });
  it('no segment passes through a box that is not an end or holds one', async () => {
    const { boxes, routes } = await layoutTree(fx, fl);
    for (const l of fl) {
      const r = routes.get(linkKey(l))!;
      const allowed = new Set([...ancestors(l.src), ...ancestors(l.dst)]);
      for (let i = 1; i < r.length; i++) {
        for (const [id, box] of boxes) if (!allowed.has(id)) expect(crosses(r[i - 1]!, r[i]!, box), `${linkKey(l)} through ${id}`).toBe(false);
      }
    }
  });
  it('keeps children inside open boxes that hold links, and leaves unlinked boxes in a block', async () => {
    const { boxes } = await layoutTree(fx, fl);
    expect(inside(boxes.get('a1')!, boxes.get('A')!)).toBe(true);
    expect(overlap(boxes.get('U1')!, boxes.get('U2')!)).toBe(false);
  });
  it('leaves the used box on its right side and enters the user on its left, even against the flow', async () => {
    // A cycle (x2 uses x1, x1 uses x2) and a link to an open box make some links run right to left.
    const cyc = [...fx, node('x1', 'root'), node('x2', 'root')];
    const links = [...fl, { src: 'x2', dst: 'x1' }, { src: 'x1', dst: 'x2' }, { src: 'a2', dst: 'b2' }];
    const { boxes, routes } = await layoutTree(cyc, links);
    for (const l of links) {
      const r = routes.get(linkKey(l))!; const used = boxes.get(l.dst)!; const user = boxes.get(l.src)!;
      // Within the 1 px a port sits outside its box.
      expect(Math.abs(r[0]!.x - (used.x + used.w)), `start of ${linkKey(l)}`).toBeLessThanOrEqual(1.5);
      expect(Math.abs(r[r.length - 1]!.x - user.x), `end of ${linkKey(l)}`).toBeLessThanOrEqual(1.5);
    }
  });
  it('gives no route to a link between a box and something inside it', async () => {
    const { routes } = await layoutTree(fx, [{ src: 'A', dst: 'a1' }, { src: 'b1', dst: 'a1' }]);
    expect(routes.has('A>a1')).toBe(false);
    expect(routes.has('b1>a1')).toBe(true);
  });
});

describe('route drawing', () => {
  it('puts the label at the middle of the longest segment', () => {
    expect(labelPoint([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 100 }, { x: 40, y: 100 }])).toEqual({ x: 10, y: 50 });
    expect(labelPoint([])).toEqual({ x: 0, y: 0 });
    // A short last piece ends in the arrowhead: the label goes on an earlier piece, even a shorter one.
    expect(labelPoint([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 100, y: 30 }])).toEqual({ x: 20, y: 0 });
  });
  it('rounds corners and clamps the radius to half the short segment', () => {
    expect(routePath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }])).toBe('M0 0L92 0Q100 0 100 8L100 50');
    expect(routePath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 50 }])).toBe('M0 0L5 0Q10 0 10 5L10 50');
    expect(routePath([{ x: 0, y: 0 }, { x: 5, y: 0 }])).toBe('M0 0L5 0');
  });
});

describe('an open file is a page of rows', () => {
  const nodes = [
    { id: 'root', parent: null, label: 'root', open: true },
    { id: 'file:a', parent: 'root', label: 'a.py', open: true, kind: 'file' },
    { id: 's:a1', parent: 'file:a', label: 'helper()', open: false, kind: 'symbol', line: 30 },
    { id: 's:a2', parent: 'file:a', label: 'main()', open: false, kind: 'symbol', line: 3 },
    { id: 'file:b', parent: 'root', label: 'b.py', open: true, kind: 'file' },
    { id: 's:b1', parent: 'file:b', label: 'run()', open: false, kind: 'symbol', line: 1 },
  ];
  it('lists rows in source order inside the page, and links enter and leave at the row', async () => {
    const out = await layoutTree(nodes, [{ src: 's:a2', dst: 's:a1' }, { src: 's:b1', dst: 's:a2' }]);
    const box = (id: string) => out.boxes.get(id)!;
    expect(box('s:a2').y).toBeLessThan(box('s:a1').y);
    for (const r of ['s:a1', 's:a2']) {
      expect(box(r).x).toBeGreaterThanOrEqual(box('file:a').x);
      expect(box(r).x + box(r).w).toBeLessThanOrEqual(box('file:a').x + box('file:a').w);
    }
    // Across pages: from main()'s row on the right of a.py into run()'s row on the left of b.py.
    const across = out.routes.get('s:b1>s:a2')!;
    expect(across[0]!.y).toBeCloseTo(box('s:a2').y + box('s:a2').h / 2, 0);
    expect(across[across.length - 1]!.y).toBeCloseTo(box('s:b1').y + box('s:b1').h / 2, 0);
    // Inside a page: a lane on the left, from helper()'s row up into main()'s row.
    const inside = out.routes.get('s:a2>s:a1')!;
    expect(inside).toHaveLength(4);
    expect(inside[1]!.x).toBeLessThan(box('s:a1').x);
    expect(inside[3]!.y).toBeCloseTo(box('s:a2').y + box('s:a2').h / 2, 0);
  });
});

it('a closed box leaves room for the hidden marker and the +N hidden count', () => {
  const base = { id: 'a', parent: 'root', label: 'backend/', open: false };
  expect(hiddenExtra(base)).toBe(0);
  expect(hiddenExtra({ ...base, hiddenLinks: 4 })).toBeGreaterThan(0);
  expect(hiddenExtra({ ...base, hidden: 'collapsed' })).toBeGreaterThan(0);
  expect(closedSize('backend/', hiddenExtra({ ...base, hiddenLinks: 4 })).w).toBeGreaterThan(closedSize('backend/').w);
});
