/** An open file is drawn as a page: its symbols are rows in source order, not boxes. */
export interface Row { id: string; label: string; line?: number; nest?: number }
export interface RowBox { x: number; y: number; w: number; h: number }

export const PAGE_HEADER = 44;
export const ROW_H = 30;
const ROW_WRAP_H = 16; // each extra line of a wrapped name
const INDENT = 16;
const CHAR_W = 7.6; // 12.5 px Atkinson Hyperlegible Mono
const FIXED_W = 40 + 24 + 28 + 64 + 24; // line number, icon, risk mark, line count, gaps and padding
const ROW_MAX_W = 460;
const LANE_W = 7;
const MAX_LANES = 6;
const INSET = 10;
const ROW_GAP = 4;
const TOP = 8; // between the header and the first row

/** A row's name: a nested symbol shows only its own part (`A.b()` under `A` reads `b()`). */
export function rowName(r: { label: string; nest?: number }): string {
  const n = r.nest ?? 0;
  return n > 0 ? r.label.split('.').slice(n).join('.') || r.label : r.label;
}

/** Room on the left for links between rows of the same page, one lane each (at most six). */
export const laneSpace = (lanes: number): number => (lanes > 0 ? 8 + Math.min(lanes, MAX_LANES) * LANE_W : 0);
/** The x of lane `i` (wrapping after six), relative to the page. */
export const laneX = (i: number): number => 8 + (i % MAX_LANES) * LANE_W;

/**
 * Rows in source order (by first line, then name; rows with no line last), each the full width of the page,
 * one under another below the header. A long name wraps and its row grows taller. Pure.
 * Returns each row's box relative to the page, and the page's size (at least `minW` wide).
 */
export function pageLayout(rows: Row[], lanes: number, minW: number): { at: Map<string, RowBox>; w: number; h: number } {
  const order = [...rows].sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  const fixed = (r: Row): number => FIXED_W + (r.nest ?? 0) * INDENT;
  const want = Math.max(...order.map((r) => Math.min(ROW_MAX_W, fixed(r) + rowName(r).length * CHAR_W)), 0);
  const left = laneSpace(lanes) + INSET;
  const rowW = Math.max(want, minW - left - INSET);
  const at = new Map<string, RowBox>();
  let y = PAGE_HEADER + TOP;
  for (const r of order) {
    const perLine = Math.max(8, Math.floor((rowW - fixed(r)) / CHAR_W));
    const h = ROW_H + (Math.ceil(rowName(r).length / perLine) - 1) * ROW_WRAP_H;
    at.set(r.id, { x: left, y, w: rowW, h });
    y += h + ROW_GAP;
  }
  return { at, w: Math.round(left + rowW + INSET), h: y - ROW_GAP + INSET };
}
