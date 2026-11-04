import { useEffect, useRef, useState } from 'react';
import type { Box } from './tree-layout.ts';

export const DURATION_MS = 300;

/** What to draw for one box at one moment. `leaving` boxes are on their way out. */
export interface Placed { box: Box; opacity: number; leaving: boolean }
export type Frame = Map<string, Placed>;

export const easeOut = (t: number): number => 1 - (1 - t) ** 3;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const mix = (a: Box, b: Box, t: number): Box => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t) });
const centre = (b: Box): Box => ({ x: b.x + b.w / 2, y: b.y + b.h / 2, w: 0, h: 0 });

/**
 * The boxes at progress `t` (0 to 1, eased here) between two layouts.
 * A box in both moves and resizes. A new box grows from its parent's centre and fades in.
 * A removed box stays at its last place and fades out. With `reduced` there is no in-between: the end is returned.
 */
export function tweenFrame(from: Map<string, Box>, to: Map<string, Box>, parentOf: (id: string) => string | null, t: number, reduced = false): Frame {
  const out: Frame = new Map();
  const k = reduced || t >= 1 ? 1 : t <= 0 ? 0 : easeOut(t);
  for (const [id, end] of to) {
    const start = from.get(id);
    if (start !== undefined) { out.set(id, { box: k === 1 ? end : mix(start, end, k), opacity: 1, leaving: false }); continue; }
    const p = parentOf(id);
    const origin = centre((p !== null ? from.get(p) ?? to.get(p) : undefined) ?? end);
    out.set(id, { box: k === 1 ? end : mix(origin, end, k), opacity: k, leaving: false });
  }
  if (k < 1) for (const [id, was] of from) if (!to.has(id)) out.set(id, { box: was, opacity: 1 - k, leaving: true });
  return out;
}

/** Plays `tweenFrame` over `DURATION_MS` each time `target` changes, starting from what is on screen now. */
export function useTween(target: Map<string, Box> | null, parentOf: (id: string) => string | null, reduced: boolean): { frame: Frame; settled: boolean } {
  const [frame, setFrame] = useState<Frame>(new Map());
  const [settled, setSettled] = useState(true);
  const shown = useRef<Frame>(frame);
  const parentRef = useRef(parentOf);
  parentRef.current = parentOf;
  useEffect(() => {
    if (target === null) return;
    const from = new Map([...shown.current].filter(([, p]) => !p.leaving).map(([id, p]) => [id, p.box] as const));
    const show = (f: Frame): void => { shown.current = f; setFrame(f); };
    if (reduced || from.size === 0) {
      show(tweenFrame(from, target, parentRef.current, 1, true));
      setSettled(true);
      return;
    }
    setSettled(false);
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number): void => {
      const t = (now - t0) / DURATION_MS;
      if (t >= 1) {
        show(tweenFrame(from, target, parentRef.current, 1));
        setSettled(true);
      } else {
        show(tweenFrame(from, target, parentRef.current, t));
        raf = requestAnimationFrame(step);
      }
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, reduced]);
  return { frame, settled };
}
