import { getViewportForBounds } from '@xyflow/react';
import type { Box } from './tree-layout.ts';

/** Text smaller than this is not readable, so no fit goes below it. */
export const MIN_READABLE_ZOOM = 0.85;

export interface Viewport { x: number; y: number; zoom: number }

/**
 * The view for showing `target` in a `w`×`h` area. If it fits at a readable zoom, it is fitted.
 * If not, the zoom stays readable and the view sits on `primary` (the box that matters most; the target's
 * middle when there is none), or on the target's top left when `anchor` is 'topleft'. The rest is left to panning.
 */
export function pickView(target: Box, primary: Box | null, w: number, h: number, o: { padding: number; maxZoom: number; anchor?: 'centre' | 'topleft' }): Viewport {
  const bounds = (b: Box) => ({ x: b.x, y: b.y, width: b.w, height: b.h });
  const fit = getViewportForBounds(bounds(target), w, h, 0.05, o.maxZoom, o.padding);
  if (fit.zoom >= MIN_READABLE_ZOOM) return fit;
  const zoom = MIN_READABLE_ZOOM;
  if (o.anchor === 'topleft') {
    const m = Math.min(w, h) * o.padding;
    return { x: m - target.x * zoom, y: m - target.y * zoom, zoom };
  }
  const at = primary ?? target;
  return { x: w / 2 - (at.x + at.w / 2) * zoom, y: h / 2 - (at.y + at.h / 2) * zoom, zoom };
}

/**
 * The largest set of boxes, `primary` first and then `others` nearest first, whose union still fits a `w`×`h`
 * area at a readable zoom. Returns that union, so a fit shows those boxes whole instead of cutting all of them.
 */
export function readableUnion(primary: Box, others: Box[], w: number, h: number, padding: number): Box {
  const mid = (b: Box): [number, number] => [b.x + b.w / 2, b.y + b.h / 2];
  const [px, py] = mid(primary);
  const dist = (b: Box): number => { const [x, y] = mid(b); return Math.hypot(x - px, y - py); };
  let u = primary;
  for (const b of [...others].sort((a, c) => dist(a) - dist(c))) {
    const x = Math.min(u.x, b.x); const y = Math.min(u.y, b.y);
    const next = { x, y, w: Math.max(u.x + u.w, b.x + b.w) - x, h: Math.max(u.y + u.h, b.y + b.h) - y };
    if (getViewportForBounds({ x: next.x, y: next.y, width: next.w, height: next.h }, w, h, 0.05, 2, padding).zoom < MIN_READABLE_ZOOM) continue;
    u = next;
  }
  return u;
}

/** True when `outer` holds `inner` entirely. */
export const contains = (outer: Box, inner: Box): boolean =>
  outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.w >= inner.x + inner.w && outer.y + outer.h >= inner.y + inner.h;
