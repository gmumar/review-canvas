import { describe, expect, it } from 'vitest';
import { anchorView, contains, MIN_READABLE_ZOOM, onScreen, pickView, readableUnion } from '../../web/canvas2/view-pick.ts';

const o = { padding: 0.1, maxZoom: 1.2 };
describe('pickView', () => {
  it('fits a target that is readable at 0.85 or more', () => {
    const v = pickView({ x: 0, y: 0, w: 800, h: 400 }, null, 1000, 600, o);
    expect(v.zoom).toBeGreaterThanOrEqual(MIN_READABLE_ZOOM);
    expect(v.zoom).toBeLessThanOrEqual(1.2);
  });
  it('never goes below 0.85: it centres on the primary box instead', () => {
    const v = pickView({ x: 0, y: 0, w: 5000, h: 3000 }, { x: 4000, y: 2000, w: 100, h: 40 }, 1000, 600, o);
    expect(v.zoom).toBe(MIN_READABLE_ZOOM);
    expect(4050 * v.zoom + v.x).toBeCloseTo(500);
    expect(2020 * v.zoom + v.y).toBeCloseTo(300);
  });
  it('can anchor a big box at its top left', () => {
    const v = pickView({ x: 100, y: 50, w: 5000, h: 3000 }, null, 1000, 600, { ...o, anchor: 'topleft' });
    expect(v.zoom).toBe(MIN_READABLE_ZOOM);
    expect(100 * v.zoom + v.x).toBeGreaterThan(0);
    expect(100 * v.zoom + v.x).toBeLessThan(120);
  });
});

describe('readableUnion', () => {
  it('adds the nearest neighbours that still fit at a readable zoom and leaves the far ones out', () => {
    const main = { x: 1000, y: 1000, w: 150, h: 44 };
    const near = { x: 700, y: 1000, w: 150, h: 44 };
    const far = { x: 5000, y: 1000, w: 150, h: 44 };
    const u = readableUnion(main, [far, near], 1000, 600, 0.15);
    expect(u).toEqual({ x: 700, y: 1000, w: 450, h: 44 });
    expect(pickView(u, main, 1000, 600, { padding: 0.15, maxZoom: 1.2 }).zoom).toBeGreaterThanOrEqual(MIN_READABLE_ZOOM);
  });
});

describe('contains', () => {
  it('is true only for a box that holds the other whole', () => {
    expect(contains({ x: 0, y: 0, w: 100, h: 100 }, { x: 10, y: 10, w: 20, h: 20 })).toBe(true);
    expect(contains({ x: 0, y: 0, w: 100, h: 100 }, { x: 90, y: 10, w: 20, h: 20 })).toBe(false);
  });
});

describe('anchorView', () => {
  const vp = { x: 100, y: 50, zoom: 0.5 };
  const sx = (b: { x: number }, v: { x: number; zoom: number }): number => b.x * v.zoom + v.x;
  it('keeps a moved box at the same screen spot, at the same zoom', () => {
    const was = { x: 200, y: 100, w: 100, h: 40 }; const now = { x: 600, y: 900, w: 100, h: 40 };
    const v = anchorView(vp, was, now, 1000, 800);
    expect(v.zoom).toBe(0.5);
    expect(sx(now, v)).toBeCloseTo(sx(was, vp));
    expect(now.y * v.zoom + v.y).toBeCloseTo(was.y * vp.zoom + vp.y);
  });
  it('pans only enough to bring a grown box into view', () => {
    const was = { x: 1600, y: 100, w: 100, h: 40 }; const now = { x: 1600, y: 100, w: 400, h: 40 };
    const v = anchorView(vp, was, now, 1000, 800, 40);
    expect(sx(now, v) + now.w * v.zoom).toBeCloseTo(960);
  });
  it('shows the top left of a box too big to fit', () => {
    const was = { x: 0, y: 0, w: 100, h: 40 }; const now = { x: 0, y: 0, w: 5000, h: 40 };
    expect(sx(now, anchorView(vp, was, now, 1000, 800, 40))).toBeCloseTo(40);
  });
  it('onScreen is true for a box partly in view', () => {
    expect(onScreen({ x: -10, y: 0, w: 30, h: 10 }, { x: 0, y: 0, zoom: 1 }, 100, 100)).toBe(true);
    expect(onScreen({ x: 200, y: 0, w: 30, h: 10 }, { x: 0, y: 0, zoom: 1 }, 100, 100)).toBe(false);
  });
});
