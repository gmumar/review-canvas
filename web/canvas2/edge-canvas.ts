import type { Pt } from './tree-layout.ts';

export interface RouteBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface BoundedRoute {
  id: string;
  route: Pt[];
  bounds: RouteBounds;
}

/** Computes the axis-aligned bounding box of a route. */
export function routeBounds(route: Pt[]): RouteBounds {
  if (route.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let minX = route[0]!.x;
  let maxX = route[0]!.x;
  let minY = route[0]!.y;
  let maxY = route[0]!.y;
  for (let i = 1; i < route.length; i++) {
    const p = route[i]!;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Traces an orthogonal rounded route onto a 2D canvas path.
 * Matches `routePath` from `route.ts` identically (quadratic curves at corners with radius up to `r`).
 */
export function drawRoutePath(ctx: CanvasPath, route: Pt[], r = 8): void {
  if (route.length === 0) return;
  ctx.moveTo(route[0]!.x, route[0]!.y);
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]!;
    const b = route[i]!;
    const c = route[i + 1];
    if (c === undefined) {
      ctx.lineTo(b.x, b.y);
      break;
    }
    const l1 = Math.hypot(b.x - a.x, b.y - a.y);
    const l2 = Math.hypot(c.x - b.x, c.y - b.y);
    const k = Math.min(r, l1 / 2, l2 / 2);
    if (k <= 0 || l1 === 0 || l2 === 0) {
      ctx.lineTo(b.x, b.y);
      continue;
    }
    ctx.lineTo(b.x + ((a.x - b.x) / l1) * k, b.y + ((a.y - b.y) / l1) * k);
    ctx.quadraticCurveTo(b.x, b.y, b.x + ((c.x - b.x) / l2) * k, b.y + ((c.y - b.y) / l2) * k);
  }
}

/** Draws a closed arrowhead triangle pointing at `b` originating along vector `a -> b`. */
export function drawArrowhead(ctx: CanvasPath, a: Pt, b: Pt, len = 9, halfW = 5.5): void {
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  ctx.moveTo(b.x, b.y);
  ctx.lineTo(b.x - len * cos + halfW * sin, b.y - len * sin - halfW * cos);
  ctx.lineTo(b.x - len * cos - halfW * sin, b.y - len * sin + halfW * cos);
  ctx.closePath();
}

/** Distance from point `(px, py)` to line segment `(ax, ay) -> (bx, by)`. */
export function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Checks whether a point `(px, py)` hits a route within distance `threshold`. */
export function hitTestRoute(route: Pt[], px: number, py: number, threshold: number): boolean {
  if (route.length < 2) return false;
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]!;
    const b = route[i]!;
    if (distToSegment(px, py, a.x, a.y, b.x, b.y) <= threshold) {
      return true;
    }
  }
  return false;
}

/**
 * Finds the edge hit by pointer at `(px, py)`.
 * Uses axis-aligned bounding boxes to reject ~99% of edges before segment distance math.
 */
export function findHitEdge(items: BoundedRoute[], px: number, py: number, threshold: number): string | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    const b = item.bounds;
    if (px < b.minX - threshold || px > b.maxX + threshold || py < b.minY - threshold || py > b.maxY + threshold) {
      continue;
    }
    if (hitTestRoute(item.route, px, py, threshold)) {
      return item.id;
    }
  }
  return null;
}

/**
 * The visible part of a link whose other end is hidden: from the visible end of the route (the end away from
 * `hiddenAt`) to `gap` short of the hidden end, and at least 40% of the route. The break goes near the hidden card
 * because the start of a route is often shared with other links leaving the same box. `cut` is where it stops and
 * `dir` the unit direction it was heading there, for the break mark.
 */
export function hiddenStub(route: Pt[], hiddenAt: 'start' | 'end', gap: number): { path: Pt[]; cut: Pt; dir: Pt } {
  const pts = hiddenAt === 'end' ? route : [...route].reverse();
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  let left = Math.max(total * 0.4, total - gap);
  const path: Pt[] = [pts[0]!];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!; const b = pts[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len === 0) continue;
    const dir = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    if (len >= left) {
      const cut = { x: a.x + dir.x * left, y: a.y + dir.y * left };
      path.push(cut);
      return { path, cut, dir };
    }
    path.push(b);
    left -= len;
  }
  const a = pts[pts.length - 2] ?? pts[0]!; const b = pts[pts.length - 1]!;
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return { path, cut: b, dir: { x: (b.x - a.x) / len, y: (b.y - a.y) / len } };
}

/** Which end of a route touches `box`: the end nearer to it. Layout may route an edge from its target to its source. */
export function routeEndAt(route: Pt[], box: { x: number; y: number; w: number; h: number }): 'start' | 'end' {
  const d = (p: Pt): number => Math.hypot(Math.max(box.x - p.x, 0, p.x - (box.x + box.w)), Math.max(box.y - p.y, 0, p.y - (box.y + box.h)));
  return d(route[0]!) <= d(route[route.length - 1]!) ? 'start' : 'end';
}

/**
 * A link to a hidden card is drawn like any other link but stops `gap` short of the hidden card, with a `//` break. Never dashed: there can be hundreds of these, redrawn every frame while a trace animates, and
 * dashes are slow.
 */
export const HIDDEN_STUB_STYLE: { gap: number; dash?: number[] } = { gap: 20 };
