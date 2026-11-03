export interface Rect { x: number; y: number; w: number; h: number }
export interface Pt { x: number; y: number }

export const centre = (b: Rect): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
export const intersects = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Where the straight line from `inside` (a point in `view`) to `outside` leaves `view`, pulled `inset` back in
 * so a pill drawn there is fully visible. If `outside` is in `view` it is returned as is.
 */
export function exitPoint(inside: Pt, outside: Pt, view: Rect, inset = 0): Pt {
  const x0 = view.x + inset; const y0 = view.y + inset; const x1 = view.x + view.w - inset; const y1 = view.y + view.h - inset;
  const dx = outside.x - inside.x; const dy = outside.y - inside.y;
  let t = 1;
  if (dx > 0) t = Math.min(t, (x1 - inside.x) / dx); else if (dx < 0) t = Math.min(t, (x0 - inside.x) / dx);
  if (dy > 0) t = Math.min(t, (y1 - inside.y) / dy); else if (dy < 0) t = Math.min(t, (y0 - inside.y) / dy);
  t = Math.max(0, t);
  return { x: inside.x + dx * t, y: inside.y + dy * t };
}
