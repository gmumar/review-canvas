import type { Pt } from './tree-layout.ts';

const ARROW_CLEAR = 140;

/** The middle of the route's longest segment (the arrowhead's segment only when long): where the label goes. */
export function labelPoint(route: Pt[]): Pt {
  let best = -Infinity; let at = { x: route[0]?.x ?? 0, y: route[0]?.y ?? 0 };
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]!; const b = route[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    // The last piece ends in the arrowhead: it wins only when long enough to keep the label clear of the arrow.
    const score = i === route.length - 1 && route.length > 2 ? len - ARROW_CLEAR : len;
    if (score > best) { best = score; at = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
  }
  return at;
}

/** An SVG path through the points, each corner rounded with radius up to `r` (less when the segments are short). */
export function routePath(route: Pt[], r = 8): string {
  if (route.length === 0) return '';
  const f = (n: number): string => String(Math.round(n * 10) / 10);
  let d = `M${f(route[0]!.x)} ${f(route[0]!.y)}`;
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]!; const b = route[i]!; const c = route[i + 1];
    if (c === undefined) { d += `L${f(b.x)} ${f(b.y)}`; break; }
    const l1 = Math.hypot(b.x - a.x, b.y - a.y); const l2 = Math.hypot(c.x - b.x, c.y - b.y);
    const k = Math.min(r, l1 / 2, l2 / 2);
    if (k <= 0 || l1 === 0 || l2 === 0) { d += `L${f(b.x)} ${f(b.y)}`; continue; }
    d += `L${f(b.x + ((a.x - b.x) / l1) * k)} ${f(b.y + ((a.y - b.y) / l1) * k)}Q${f(b.x)} ${f(b.y)} ${f(b.x + ((c.x - b.x) / l2) * k)} ${f(b.y + ((c.y - b.y) / l2) * k)}`;
  }
  return d;
}
