import { describe, expect, it } from 'vitest';
import { easeOut, tweenFrame } from '../../web/canvas2/tween.ts';
import type { Box } from '../../web/canvas2/tree-layout.ts';

const b = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const from = new Map([['p', b(0, 0, 100, 100)], ['a', b(0, 0, 100, 40)], ['gone', b(200, 0, 50, 50)]]);
const to = new Map([['p', b(100, 100, 300, 300)], ['a', b(100, 100, 200, 80)], ['new', b(150, 150, 60, 20)]]);
const parent = (id: string): string | null => (id === 'new' ? 'p' : null);

describe('tweenFrame', () => {
  it('starts exactly at the old layout and ends exactly at the new', () => {
    const f0 = tweenFrame(from, to, parent, 0);
    expect(f0.get('a')!.box).toEqual(b(0, 0, 100, 40));
    const f1 = tweenFrame(from, to, parent, 1);
    expect(f1.get('a')!.box).toEqual(b(100, 100, 200, 80));
    expect([...f1.keys()].sort()).toEqual(['a', 'new', 'p']);
    expect(f1.get('new')).toEqual({ box: b(150, 150, 60, 20), opacity: 1, leaving: false });
  });
  it('interpolates in between, eased', () => {
    const k = easeOut(0.5);
    const box = tweenFrame(from, to, parent, 0.5).get('a')!.box;
    expect(box.x).toBeCloseTo(100 * k);
    expect(box.w).toBeCloseTo(100 + 100 * k);
    expect(box.h).toBeCloseTo(40 + 40 * k);
  });
  it('grows an entering box from its parent centre and fades it in', () => {
    const f = tweenFrame(from, to, parent, 0).get('new')!;
    expect(f.box).toEqual(b(50, 50, 0, 0));
    expect(f.opacity).toBe(0);
    expect(tweenFrame(from, to, parent, 0.5).get('new')!.opacity).toBeCloseTo(easeOut(0.5));
  });
  it('fades a removed box out where it was, then drops it', () => {
    const f = tweenFrame(from, to, parent, 0.5).get('gone')!;
    expect(f.box).toEqual(b(200, 0, 50, 50));
    expect(f.leaving).toBe(true);
    expect(f.opacity).toBeCloseTo(1 - easeOut(0.5));
    expect(tweenFrame(from, to, parent, 1).has('gone')).toBe(false);
  });
  it('with reduced motion jumps straight to the end', () => {
    const f = tweenFrame(from, to, parent, 0, true);
    expect(f.get('a')!.box).toEqual(b(100, 100, 200, 80));
    expect(f.has('gone')).toBe(false);
    expect(f.get('new')!.opacity).toBe(1);
  });
});
