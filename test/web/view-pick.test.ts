import { describe, expect, it } from 'vitest';
import { MIN_READABLE_ZOOM, pickView } from '../../web/canvas2/view-pick.ts';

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
