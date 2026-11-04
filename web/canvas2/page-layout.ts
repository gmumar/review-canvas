/** An open file is drawn as a page: its symbols are rows in source order, not boxes. */
export interface Row { id: string; label: string; line?: number; nest?: number; order?: number }
export interface RowBox { x: number; y: number; w: number; h: number }

export const PAGE_HEADER = 44;
export const ROW_H = 30;
const ROW_WRAP_H = 16; // each extra line of a wrapped name
const INDENT = 16;
const CHAR_W = 7.6; // 12.5 px Atkinson Hyperlegible Mono
const FIXED_W = 40 + 24 + 28 + 64 + 24; // line number, icon, risk mark, line count, gaps and padding
const ROW_MAX_W = 460;
const LANE_W = 10;
const MAX_LANES = 10;
const INSET = 10;
const ROW_GAP = 4;
const TOP = 8; // between the header and the first row

/** A row's name: a nested symbol shows only its own part (`A.b()` under `A` reads `b()`). */
export function rowName(r: { label: string; nest?: number }): string {
  const n = r.nest ?? 0;
  return n > 0 ? r.label.split('.').slice(n).join('.') || r.label : r.label;
}

/** Room on the left for `lanes` lanes of links between rows of the same page (at most ten). */
export const laneSpace = (lanes: number): number => (lanes > 0 ? 8 + Math.min(lanes, MAX_LANES) * LANE_W : 0);
/** The x of lane `i` of `lanes`, relative to the page. Lane 0 is nearest the rows; higher lanes sit further out. */
export const laneX = (i: number, lanes: number): number => laneSpace(lanes) + INSET - 8 - (Math.min(i, MAX_LANES - 1)) * LANE_W;

/** Rows in the order a page lists them: by place in the file (`order`, else first line), then name; rows with neither last. */
export function rowOrder<R extends Row>(rows: R[]): R[] {
  const at = (r: Row): number => r.order ?? r.line ?? Infinity;
  return [...rows].sort((a, b) => at(a) - at(b) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
}

/**
 * Lanes for links between rows, as in an arc diagram: the shortest links take the lanes nearest the rows and longer
 * ones go further out, so a link inside another's span never crosses it. A link gets the nearest lane that no other
 * link already uses over any part of its span (sharing an end row counts as overlapping). Pure.
 * `a` and `b` are the two rows' positions in `rowOrder`. Returns each key's lane and how many lanes are used.
 */
export function assignLanes(spans: { key: string; a: number; b: number }[]): { lane: Map<string, number>; count: number } {
  const order = [...spans].sort((x, y) => Math.abs(x.a - x.b) - Math.abs(y.a - y.b) || Math.min(x.a, x.b) - Math.min(y.a, y.b) || (x.key < y.key ? -1 : 1));
  const used: [number, number][][] = [];
  const lane = new Map<string, number>();
  for (const s of order) {
    const lo = Math.min(s.a, s.b); const hi = Math.max(s.a, s.b);
    let i = 0;
    while ((used[i] ?? []).some(([p, q]) => lo <= q && p <= hi)) i++;
    (used[i] ??= []).push([lo, hi]);
    lane.set(s.key, i);
  }
  return { lane, count: used.length };
}

/**
 * Rows in source order (by first line, then name; rows with no line last), one under another below the header.
 * A top-level row spans the page; a nested row is indented by 16 px per level and ends at the same right edge. A long name wraps and its row grows taller. Pure.
 * Returns each row's box relative to the page, and the page's size (at least `minW` wide).
 */
export function pageLayout(rows: Row[], lanes: number, minW: number): { at: Map<string, RowBox>; w: number; h: number } {
  const order = rowOrder(rows);
  const fixed = (r: Row): number => FIXED_W + (r.nest ?? 0) * INDENT;
  const want = Math.max(...order.map((r) => Math.min(ROW_MAX_W, fixed(r) + rowName(r).length * CHAR_W)), 0);
  const left = laneSpace(lanes) + INSET;
  const rowW = Math.max(want, minW - left - INSET);
  const at = new Map<string, RowBox>();
  let y = PAGE_HEADER + TOP;
  for (const r of order) {
    // A nested row is indented as a whole: it starts further in and is narrower; its text is not padded.
    const indent = (r.nest ?? 0) * INDENT;
    const w = rowW - indent;
    const perLine = Math.max(8, Math.floor((w - FIXED_W) / CHAR_W));
    const h = ROW_H + (Math.ceil(rowName(r).length / perLine) - 1) * ROW_WRAP_H;
    at.set(r.id, { x: left + indent, y, w, h });
    y += h + ROW_GAP;
  }
  return { at, w: Math.round(left + rowW + INSET), h: y - ROW_GAP + INSET };
}
