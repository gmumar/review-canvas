import ElkModule from 'elkjs/lib/elk.bundled.js';
import type { ELK, ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api.js';

export interface Box { x: number; y: number; w: number; h: number }
export interface LayoutNode { id: string; parent: string | null; label: string; open: boolean }
export interface LayoutLink { src: string; dst: string }

export const PAD = 16;
export const HEADER = 56;
const MIN_W = 150;
const MAX_W = 300;
const CLOSED_H = 44;
const CHAR_W = 8.2;

/** A closed box is about 160×44, wider for a long name; a name too long for 300 px wraps and the box grows taller (no ellipsis). */
export function closedSize(label: string): { w: number; h: number } {
  const perLine = Math.floor((MAX_W - 76) / CHAR_W);
  const lines = Math.max(1, Math.ceil(label.length / perLine));
  return { w: Math.round(Math.min(MAX_W, Math.max(MIN_W, label.length * CHAR_W + 76))), h: CLOSED_H + (lines - 1) * 18 };
}
/** An open box is at least as wide as its header. */
const headerWidth = (label: string): number => Math.round(Math.max(220, label.length * 8.2 + 400));

const elk = new (ElkModule as unknown as new () => ELK)();

const GAP = 20;
const LAYER_GAP = 240; // room for a 180 px edge label plus the arrow
const ASPECT = 16 / 9;

const LAYERED = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.layered.thoroughness': '1',
  'elk.layered.spacing.nodeNodeBetweenLayers': String(LAYER_GAP),
  'elk.spacing.nodeNode': String(GAP),
  'elk.spacing.componentComponent': '24',
  'elk.padding': '[top=0,left=0,bottom=0,right=0]',
};

interface Size { w: number; h: number }
interface Placed extends Size { x: number; y: number }

/**
 * Children with no links between them go in wrapped rows, the whole about 16:9, in the order given.
 * Pure. Returns each child's position relative to the grid's top left, and the grid's size.
 */
export function gridLayout(sizes: Size[]): { at: { x: number; y: number }[]; w: number; h: number } {
  if (sizes.length === 0) return { at: [], w: 0, h: 0 };
  const widest = Math.max(...sizes.map((s) => s.w));
  const fill = (rowW: number): { at: { x: number; y: number }[]; w: number; h: number } => {
    const at: { x: number; y: number }[] = [];
    let x = 0; let y = 0; let rowH = 0; let width = 0;
    for (const s of sizes) {
      if (x > 0 && x + s.w > rowW) { y += rowH + GAP; x = 0; rowH = 0; }
      at.push({ x, y });
      x += s.w + GAP; rowH = Math.max(rowH, s.h); width = Math.max(width, x - GAP);
    }
    return { at, w: width, h: y + rowH };
  };
  // Try each row width that fits 1..n of the widest box across, and keep the one closest to 16:9.
  let best = fill(widest);
  let bestScore = Infinity;
  for (let cols = 1; cols <= sizes.length; cols++) {
    const g = fill(cols * widest + (cols - 1) * GAP);
    const score = Math.abs(Math.log(g.w / g.h / ASPECT));
    if (score < bestScore - 1e-9) { best = g; bestScore = score; }
  }
  return best;
}

/**
 * Positions every box, children inside their parent's box, as absolute coordinates.
 * The root node is not a box: its children are the top level.
 * Each container is laid out on its own, bottom up: children with links among them in ELK layers (links between
 * deeper boxes count as links between the children that hold them), the rest in a wrapped grid.
 * Pure and deterministic for the same input.
 */
export async function layoutTree(nodes: LayoutNode[], links: LayoutLink[]): Promise<Map<string, Box>> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const kids = new Map<string, LayoutNode[]>();
  for (const n of nodes) if (n.parent !== null) (kids.get(n.parent) ?? kids.set(n.parent, []).get(n.parent)!).push(n);
  /** `id` and its ancestors, nearest first. */
  const chain = (id: string): string[] => { const out: string[] = []; for (let c: string | null | undefined = id; c != null; c = byId.get(c)?.parent) out.push(c); return out; };

  const rel = new Map<string, Placed>(); // position inside the parent, and size
  const place = async (container: string): Promise<Size> => {
    const inside = kids.get(container) ?? [];
    const sizes = new Map<string, Size>();
    for (const c of inside) {
      const sub = kids.get(c.id) ?? [];
      sizes.set(c.id, c.open && sub.length > 0 ? await place(c.id) : c.open ? { w: Math.max(closedSize(c.label).w, headerWidth(c.label)), h: HEADER + PAD } : closedSize(c.label));
    }
    // Links between two different children, by the child that holds each end.
    const childOf = (id: string): string | null => { const ch = chain(id); const i = ch.indexOf(container); return i > 0 ? ch[i - 1]! : null; };
    const pairs = new Set<string>();
    const edges: ElkExtendedEdge[] = [];
    for (const l of links) {
      const a = childOf(l.src); const b = childOf(l.dst);
      if (a === null || b === null || a === b || pairs.has(`${a}>${b}`)) continue;
      pairs.add(`${a}>${b}`);
      // Laid out from what is used to its user, the way the arrows are drawn.
      edges.push({ id: `e${edges.length}`, sources: [b], targets: [a] });
    }
    let w: number; let h: number;
    if (edges.length === 0) {
      const g = gridLayout(inside.map((c) => sizes.get(c.id)!));
      inside.forEach((c, i) => rel.set(c.id, { ...g.at[i]!, ...sizes.get(c.id)! }));
      w = g.w; h = g.h;
    } else {
      const laid: ElkNode = await elk.layout({ id: container, layoutOptions: LAYERED, children: inside.map((c) => ({ id: c.id, width: sizes.get(c.id)!.w, height: sizes.get(c.id)!.h })), edges });
      for (const c of laid.children ?? []) rel.set(c.id, { x: c.x ?? 0, y: c.y ?? 0, w: c.width ?? 0, h: c.height ?? 0 });
      w = laid.width ?? 0; h = laid.height ?? 0;
    }
    if (container === 'root') return { w, h };
    const me = byId.get(container)!;
    // Shift the children by the padding; the box wraps them.
    for (const c of inside) { const r = rel.get(c.id)!; rel.set(c.id, { ...r, x: r.x + PAD, y: r.y + HEADER }); }
    return { w: Math.max(w + 2 * PAD, headerWidth(me.label)), h: h + HEADER + PAD };
  };
  await place('root');

  const out = new Map<string, Box>();
  const walk = (parent: string, ox: number, oy: number): void => {
    for (const c of kids.get(parent) ?? []) {
      const r = rel.get(c.id);
      if (r === undefined) continue;
      out.set(c.id, { x: ox + r.x, y: oy + r.y, w: r.w, h: r.h });
      walk(c.id, ox + r.x, oy + r.y);
    }
  };
  walk('root', 24, 24);
  return out;
}

/** The smallest box holding all of `boxes`, or null when there are none. */
export function union(boxes: Box[]): Box | null {
  if (boxes.length === 0) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}
