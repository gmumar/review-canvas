import { getViewportForBounds } from '@xyflow/react';
import type { Box } from './tree-layout.ts';

/** Text smaller than this is not readable, so no fit goes below it. */
export const MIN_READABLE_ZOOM = 0.85;

export interface Viewport { x: number; y: number; zoom: number }

/**
 * The view for showing `target` in a `w`×`h` area. If it fits at a readable zoom, it is fitted.
 * If not, the zoom stays readable and the view sits on `primary` (the box that matters most; the target's
 * middle when there is none), or on the target's top left when `anchor` is 'topleft'. The rest is left to panning.
 *
 * `minZoom` sets a floor on the zoom level — the view will never zoom out past it. This prevents
 * symbol-click fits from zooming the camera far out just to include distant neighbours.
 */
export function pickView(target: Box, primary: Box | null, w: number, h: number, o: { padding: number; maxZoom: number; minZoom?: number; anchor?: 'centre' | 'topleft' }): Viewport {
  const bounds = (b: Box) => ({ x: b.x, y: b.y, width: b.w, height: b.h });
  const effectiveMin = Math.max(MIN_READABLE_ZOOM, o.minZoom ?? 0);
  const fit = getViewportForBounds(bounds(target), w, h, 0.05, o.maxZoom, o.padding);
  if (fit.zoom >= effectiveMin) return fit;
  const zoom = effectiveMin;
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

/** The view shifted so a box the layout moved from `was` to `now` stays at the same spot on screen (same zoom). */
export const follow = (vp: Viewport, was: Box, now: Box): Viewport =>
  ({ x: vp.x + (was.x - now.x) * vp.zoom, y: vp.y + (was.y - now.y) * vp.zoom, zoom: vp.zoom });

/**
 * The view panned only as much as needed to bring `b` into the `w`×`h` area, `margin` px in from each edge
 * (same zoom). When it cannot fit, its top left wins.
 */
export function nudge(vp: Viewport, b: Box, w: number, h: number, margin = 40): Viewport {
  const z = vp.zoom;
  const over = (s: number, size: number, room: number): number => {
    let d = 0;
    if (s + size > room - margin) d = room - margin - (s + size);
    if (s + d < margin) d = margin - s;
    return d;
  };
  return { x: vp.x + over(b.x * z + vp.x, b.w * z, w), y: vp.y + over(b.y * z + vp.y, b.h * z, h), zoom: z };
}

/** `follow`, then `nudge` the moved box into view. */
export const anchorView = (vp: Viewport, was: Box, now: Box, w: number, h: number, margin = 40): Viewport =>
  nudge(follow(vp, was, now), now, w, h, margin);

/** True when the box is at least partly inside the `w`×`h` area under `vp`. */
export const onScreen = (b: Box, vp: Viewport, w: number, h: number): boolean => {
  const sx = b.x * vp.zoom + vp.x; const sy = b.y * vp.zoom + vp.y;
  return sx < w && sy < h && sx + b.w * vp.zoom > 0 && sy + b.h * vp.zoom > 0;
};

/** True when `outer` holds `inner` entirely. */
export const contains = (outer: Box, inner: Box): boolean =>
  outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.w >= inner.x + inner.w && outer.y + outer.h >= inner.y + inner.h;
