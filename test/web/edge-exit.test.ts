import { describe, expect, it } from 'vitest';
import { centre, exitPoint, intersects, mergeFar, mostlyIn, placePills, PILL_H } from '../../web/canvas2/edge-exit.ts';

const view = { x: 0, y: 0, w: 100, h: 100 };
describe('exitPoint', () => {
  it('finds where a line leaves the view, to the right, down and diagonally', () => {
    expect(exitPoint({ x: 50, y: 50 }, { x: 300, y: 50 }, view)).toEqual({ x: 100, y: 50 });
    expect(exitPoint({ x: 50, y: 50 }, { x: 50, y: -400 }, view)).toEqual({ x: 50, y: 0 });
    expect(exitPoint({ x: 50, y: 50 }, { x: 250, y: 250 }, view)).toEqual({ x: 100, y: 100 });
  });
  it('pulls the point back in by the inset', () => {
    expect(exitPoint({ x: 50, y: 50 }, { x: 300, y: 50 }, view, 10)).toEqual({ x: 90, y: 50 });
  });
  it('returns the far end when it is already in view', () => {
    expect(exitPoint({ x: 10, y: 10 }, { x: 60, y: 70 }, view)).toEqual({ x: 60, y: 70 });
  });
  it('tells whether a box is in view', () => {
    expect(intersects({ x: 90, y: 90, w: 50, h: 50 }, view)).toBe(true);
    expect(intersects({ x: 100, y: 0, w: 50, h: 50 }, view)).toBe(false);
    expect(centre({ x: 0, y: 0, w: 10, h: 20 })).toEqual({ x: 5, y: 10 });
  });
});

describe('pills', () => {
  const far = (id: string, dir: 'from' | 'to' = 'from') => ({ far: id, farLabel: `${id}.py`, dir, near: { x: 0, y: 0 }, farAt: { x: 1, y: 1 } });
  it('merges by far box, with a count', () => {
    const m = mergeFar([far('d'), far('d'), far('d'), far('e'), far('f', 'to'), far('g'), far('g', 'to')]);
    expect(m.map((x) => x.text)).toEqual(['← from d.py (3)', '← from e.py', '→ to f.py', '↔ g.py (2)']);
  });
  it('keeps every pill inside the view, 8 px from the edge, and never overlaps', () => {
    const W = 600; const H = 400;
    const wants = [
      { x: 0, y: 200 }, { x: -50, y: 205 }, { x: 0, y: 210 }, { x: 10, y: 1000 }, { x: 5, y: -300 }, { x: 300, y: 0 }, { x: 310, y: 2 }, { x: 305, y: -20 },
      { x: 600, y: 100 }, { x: 640, y: 102 }, { x: 590, y: 98 }, { x: 300, y: 400 }, { x: 900, y: 900 }, { x: 0, y: 0 }, { x: 0, y: 1 },
    ];
    const out = placePills(wants.map((want, i) => ({ key: `k${i}`, text: `← from some_file_${i}.py (${i + 2})`, want })), W, H);
    expect(out.length).toBeGreaterThan(8);
    for (const p of out) {
      expect(p.x).toBeGreaterThanOrEqual(8); expect(p.y).toBeGreaterThanOrEqual(8);
      expect(p.x + p.w).toBeLessThanOrEqual(W - 8); expect(p.y + p.h).toBeLessThanOrEqual(H - 8);
      expect(p.h).toBe(PILL_H);
    }
    out.forEach((p, i) => out.forEach((q, j) => { if (i < j) expect(intersects(p, q), `${p.key} vs ${q.key}`).toBe(false); }));
  });
  it('stacks pills wanting the same spot along their side', () => {
    const out = placePills([0, 1, 2].map((i) => ({ key: `k${i}`, text: 'x', want: { x: 0, y: 100 } })), 400, 300);
    expect(new Set(out.map((p) => p.y)).size).toBe(3);
    expect(new Set(out.map((p) => p.x))).toEqual(new Set([8]));
  });
  it('leaves out pills that cannot fit', () => {
    const out = placePills(Array.from({ length: 30 }, (_, i) => ({ key: `k${i}`, text: 'x', want: { x: 0, y: 50 } })), 400, 120);
    expect(out.length).toBeLessThan(30);
    expect(out.length).toBeGreaterThan(0);
  });
});

describe('mostlyIn', () => {
  const view = { x: 0, y: 0, w: 100, h: 100 };
  it('counts a box as in sight only when half of it or more is inside the view', () => {
    expect(mostlyIn({ x: 60, y: 0, w: 60, h: 20 }, view)).toBe(true);
    expect(mostlyIn({ x: 80, y: 0, w: 60, h: 20 }, view)).toBe(false);
    expect(mostlyIn({ x: 200, y: 0, w: 60, h: 20 }, view)).toBe(false);
  });
});
