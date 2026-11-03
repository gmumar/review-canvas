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
