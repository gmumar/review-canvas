import { describe, expect, it } from 'vitest';
import { centre, exitPoint, intersects } from '../../web/canvas2/edge-exit.ts';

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
