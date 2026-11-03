export interface Rect { x: number; y: number; w: number; h: number }
export interface Pt { x: number; y: number }

export const centre = (b: Rect): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
export const intersects = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** True when at least half of `a`'s area is inside `view`: a box mostly cut off counts as out of sight. */
export const mostlyIn = (a: Rect, view: Rect): boolean => {
  const w = Math.min(a.x + a.w, view.x + view.w) - Math.max(a.x, view.x);
  const h = Math.min(a.y + a.h, view.y + view.h) - Math.max(a.y, view.y);
  return w > 0 && h > 0 && w * h >= (a.w * a.h) / 2;
};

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

export interface PillIn {
  key: string;
  text: string;
  /** Where the pill would like to sit (the line to the far box leaves the view here), in view pixels. */
  want: Pt;
}
export interface PillOut { key: string; text: string; x: number; y: number; w: number; h: number }
export const PILL_H = 22;
export const PILL_GAP = 4;
export const pillWidth = (text: string): number => text.length * 7.6 + 22; // 11 px Atkinson Hyperlegible Mono, plus padding

/**
 * Pills in a view of `w`×`h` pixels (top left at 0,0), each fully inside it, at least `margin` from the edge.
 * Each pill goes at its wanted point, moved along its side to clear the others. Pills on one side stack
 * without overlapping; a pill that cannot fit anywhere is left out. Input order is priority.
 */
export function placePills(ins: PillIn[], w: number, h: number, margin = 8): PillOut[] {
  const boxes = ins.map((p) => ({ p, w: Math.min(pillWidth(p.text), Math.max(0, w - 2 * margin)), h: PILL_H }));
  const clampX = (x: number, bw: number): number => Math.min(Math.max(x, margin), Math.max(margin, w - margin - bw));
  const clampY = (y: number): number => Math.min(Math.max(y, margin), Math.max(margin, h - margin - PILL_H));
  // The side each wanted point is nearest to.
  const side = (p: Pt): 'l' | 'r' | 't' | 'b' => {
    const d = { l: p.x, r: w - p.x, t: p.y, b: h - p.y };
    return (Object.keys(d) as (keyof typeof d)[]).reduce((a, k) => (d[k] < d[a] ? k : a));
  };
  const out = new Map<string, PillOut>();
  for (const s of ['l', 'r', 't', 'b'] as const) {
    const mine = boxes.filter((b) => side(b.p.want) === s);
    const vertical = s === 'l' || s === 'r';
    const size = (b: { w: number; h: number }): number => (vertical ? b.h : b.w);
    const lo = margin; const hi = (vertical ? h : w) - margin;
    const sorted = [...mine].sort((a, b) => (vertical ? a.p.want.y - b.p.want.y : a.p.want.x - b.p.want.x));
    // Place in order; drop from the end of the priority list until the stack fits.
    let kept = sorted;
    while (kept.reduce((n, b) => n + size(b) + PILL_GAP, -PILL_GAP) > hi - lo) {
      const worst = kept.reduce((a, b) => (ins.indexOf(b.p) > ins.indexOf(a.p) ? b : a));
      kept = kept.filter((b) => b !== worst);
    }
    const pos: number[] = [];
    kept.forEach((b, i) => {
      const want = (vertical ? b.p.want.y - b.h / 2 : b.p.want.x - b.w / 2);
      pos[i] = Math.max(want, i === 0 ? lo : pos[i - 1]! + size(kept[i - 1]!) + PILL_GAP);
    });
    // Push back from the far end where the stack ran past it.
    for (let i = kept.length - 1; i >= 0; i--) {
      const limit = i === kept.length - 1 ? hi - size(kept[i]!) : pos[i + 1]! - PILL_GAP - size(kept[i]!);
      pos[i] = Math.min(pos[i]!, limit);
    }
    kept.forEach((b, i) => {
      const x = vertical ? (s === 'l' ? margin : w - margin - b.w) : pos[i]!;
      const y = vertical ? pos[i]! : (s === 't' ? margin : h - margin - PILL_H);
      out.set(b.p.key, { key: b.p.key, text: b.p.text, x: clampX(x, b.w), y: clampY(y), w: b.w, h: b.h });
    });
  }
  // Corners: a pill that lands on one already placed (by priority) is left out.
  const placed: PillOut[] = [];
  for (const p of ins) {
    const o = out.get(p.key);
    if (o === undefined) continue;
    const box = { x: o.x - PILL_GAP / 2, y: o.y - PILL_GAP / 2, w: o.w + PILL_GAP, h: o.h + PILL_GAP };
    if (placed.some((q) => intersects(q, box))) continue;
    placed.push(o);
  }
  return placed;
}

export interface FarLink { far: string; farLabel: string; /** `from`: the arrow comes from the far box; `to`: it goes there. */ dir: 'from' | 'to'; near: Pt; farAt: Pt }
/** One pill per far box: its label, a count when several links go there, and an arrow (↔ when links go both ways). */
export function mergeFar(links: FarLink[]): { far: string; text: string; near: Pt; farAt: Pt }[] {
  const by = new Map<string, { first: FarLink; n: number; dirs: Set<string> }>();
  for (const l of links) {
    const e = by.get(l.far) ?? by.set(l.far, { first: l, n: 0, dirs: new Set() }).get(l.far)!;
    e.n++; e.dirs.add(l.dir);
  }
  return [...by.values()].map(({ first, n, dirs }) => ({
    far: first.far, near: first.near, farAt: first.farAt,
    text: `${dirs.size > 1 ? '↔' : first.dir === 'from' ? '← from' : '→ to'} ${first.farLabel}${n > 1 ? ` (${n})` : ''}`,
  }));
}
