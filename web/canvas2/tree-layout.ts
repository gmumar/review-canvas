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
  const perLine = Math.floor((MAX_W - 122) / CHAR_W);
  const lines = Math.max(1, Math.ceil(label.length / perLine));
  return { w: Math.round(Math.min(MAX_W, Math.max(MIN_W, label.length * CHAR_W + 122))), h: CLOSED_H + (lines - 1) * 18 };
}
/** An open box is at least as wide as its header. */
const headerWidth = (label: string): number => Math.round(Math.max(220, label.length * 8.2 + 400));

const elk = new (ElkModule as unknown as new () => ELK)();

const GAP = 20;
const LAYER_GAP = 140; // room for a 130 px edge label plus the arrow
const ASPECT = 16 / 9;
const ORIGIN = 24;

const LAYERED = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.layered.thoroughness': '1',
  'elk.layered.spacing.nodeNodeBetweenLayers': String(LAYER_GAP),
  'elk.spacing.nodeNode': String(GAP),
  'elk.spacing.componentComponent': '24',
  'elk.padding': '[top=0,left=0,bottom=0,right=0]',
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.json.edgeCoords': 'ROOT',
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

export interface Pt { x: number; y: number }
export interface Layout {
  boxes: Map<string, Box>;
  /** Each drawn link's route (start, bends, end; absolute), keyed by `linkKey`. The route runs from `dst` (what is used) to `src` (its user). */
  routes: Map<string, Pt[]>;
}
export const linkKey = (l: LayoutLink): string => `${l.src}>${l.dst}`;

/**
 * Positions every box, children inside their parent's box, and routes every link, as absolute coordinates.
 * The root node is not a box: its children are the top level.
 * One ELK layered layout covers every box that has a link anywhere inside it (compound boxes, links between any depths).
 * Boxes with no link touching anything inside them are fixed-size blocks, laid out as wrapped grids; unlinked siblings
 * are packed into one grid block so they do not form a tall column.
 * Links between a box and its own descendant have no route. Pure and deterministic for the same input.
 */
export async function layoutTree(nodes: LayoutNode[], allLinks: LayoutLink[]): Promise<Layout> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const kids = new Map<string, LayoutNode[]>();
  for (const n of nodes) if (n.parent !== null) (kids.get(n.parent) ?? kids.set(n.parent, []).get(n.parent)!).push(n);
  /** `id` and its ancestors, nearest first. */
  const chain = (id: string): string[] => { const out: string[] = []; for (let c: string | null | undefined = id; c != null; c = byId.get(c)?.parent) out.push(c); return out; };

  // The links that get a route: both ends drawn, different, and neither inside the other.
  const seen = new Set<string>();
  const links: { l: LayoutLink; lca: string }[] = [];
  for (const l of allLinks) {
    if (!byId.has(l.src) || !byId.has(l.dst) || l.src === l.dst || seen.has(linkKey(l))) continue;
    const a = chain(l.src); const b = chain(l.dst);
    if (a.includes(l.dst) || b.includes(l.src)) continue;
    seen.add(linkKey(l));
    links.push({ l, lca: a.find((x) => b.includes(x))! });
  }
  const touched = new Set<string>(); // an end of a link, or holds one
  const holds = new Set<string>(); // holds an end of a link inside it
  for (const { l } of links) for (const id of [l.src, l.dst]) {
    touched.add(id);
    for (const p of chain(id).slice(1)) { touched.add(p); holds.add(p); }
  }

  const rel = new Map<string, Placed>(); // grid-laid boxes: position inside the parent, and size
  /** A box with nothing linked inside it: a fixed size, its children in a grid (recursively). */
  const block = (c: LayoutNode): Size => {
    const sub = kids.get(c.id) ?? [];
    if (!c.open) return closedSize(c.label);
    if (sub.length === 0) return { w: Math.max(closedSize(c.label).w, headerWidth(c.label)), h: HEADER + PAD };
    const sizes = sub.map(block);
    const g = gridLayout(sizes);
    sub.forEach((s, i) => rel.set(s.id, { x: g.at[i]!.x + PAD, y: g.at[i]!.y + HEADER, ...sizes[i]! }));
    return { w: Math.max(g.w + 2 * PAD, headerWidth(c.label)), h: g.h + HEADER + PAD };
  };

  const packs = new Map<string, { members: LayoutNode[]; at: Pt[]; sizes: Size[] }>();
  const elkNodes = new Map<string, ElkNode>();
  const children = (container: string): ElkNode[] => {
    const inside = kids.get(container) ?? [];
    const loose = inside.filter((c) => !touched.has(c.id));
    const out: ElkNode[] = [];
    if (loose.length >= 2) {
      const sizes = loose.map(block);
      const g = gridLayout(sizes);
      const id = `pack:${container}`;
      packs.set(id, { members: loose, at: g.at, sizes });
      out.push({ id, width: g.w, height: g.h });
    }
    for (const c of inside) {
      if (loose.length >= 2 && !touched.has(c.id)) continue;
      let n: ElkNode;
      if (holds.has(c.id)) {
        const mw = headerWidth(c.label);
        n = {
          id: c.id, layoutOptions: { 'elk.padding': `[top=${HEADER},left=${PAD},bottom=${PAD},right=${PAD}]`, 'elk.nodeSize.constraints': 'MINIMUM_SIZE', 'elk.nodeSize.minimum': `(${mw},${HEADER + PAD})` },
          children: children(c.id), edges: [],
        };
      } else { const s = block(c); n = { id: c.id, width: s.w, height: s.h }; }
      elkNodes.set(c.id, n);
      out.push(n);
    }
    return out;
  };
  const root: ElkNode = { id: 'root', layoutOptions: LAYERED, children: children('root'), edges: [] };
  elkNodes.set('root', root);
  const keys: string[] = [];
  links.forEach(({ l, lca }, i) => {
    // Laid out from what is used to its user, the way the arrows are drawn.
    (elkNodes.get(lca)!.edges ??= []).push({ id: `e${i}`, sources: [l.dst], targets: [l.src] });
    keys.push(linkKey(l));
  });
  const laid: ElkNode = await elk.layout(root);

  const boxes = new Map<string, Box>();
  const emit = (id: string, box: Box): void => {
    boxes.set(id, box);
    for (const c of kids.get(id) ?? []) {
      const r = rel.get(c.id);
      if (r !== undefined) emit(c.id, { x: box.x + r.x, y: box.y + r.y, w: r.w, h: r.h });
    }
  };
  const walk = (n: ElkNode, ox: number, oy: number): void => {
    for (const c of n.children ?? []) {
      const box = { x: ox + (c.x ?? 0), y: oy + (c.y ?? 0), w: c.width ?? 0, h: c.height ?? 0 };
      const pack = packs.get(c.id);
      if (pack !== undefined) pack.members.forEach((m, i) => emit(m.id, { x: box.x + pack.at[i]!.x, y: box.y + pack.at[i]!.y, w: pack.sizes[i]!.w, h: pack.sizes[i]!.h }));
      else if (holds.has(c.id)) { boxes.set(c.id, box); walk(c, box.x, box.y); }
      else emit(c.id, box);
    }
  };
  walk(laid, ORIGIN, ORIGIN);

  const routes = new Map<string, Pt[]>();
  const collect = (n: ElkNode): void => {
    for (const e of n.edges ?? []) {
      const sec = (e as ElkExtendedEdge).sections?.[0];
      if (sec === undefined) continue;
      routes.set(keys[Number(e.id.slice(1))]!, [sec.startPoint, ...(sec.bendPoints ?? []), sec.endPoint].map((p) => ({ x: p.x + ORIGIN, y: p.y + ORIGIN })));
    }
    for (const c of n.children ?? []) collect(c);
  };
  collect(laid);
  return { boxes, routes };
}

/** The smallest box holding all of `boxes`, or null when there are none. */
export function union(boxes: Box[]): Box | null {
  if (boxes.length === 0) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}
