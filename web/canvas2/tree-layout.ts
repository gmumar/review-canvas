import ElkModule from 'elkjs/lib/elk.bundled.js';
import type { ELK, ElkExtendedEdge, ElkNode, ElkPort } from 'elkjs/lib/elk-api.js';
import { assignLanes, laneX, pageLayout, rowOrder } from './page-layout.ts';

export interface Box { x: number; y: number; w: number; h: number }
/** `hidden` and `hiddenLinks` come from hide.ts: a hidden marker or a `+N hidden` count widens a closed box. */
export interface LayoutNode { id: string; parent: string | null; label: string; open: boolean; kind?: string; line?: number; nest?: number; hidden?: string; hiddenLinks?: number }
export interface LayoutLink { src: string; dst: string }

export const PAD = 16;
export const HEADER = 56;
const MIN_W = 150;
const MAX_W = 300;
const CLOSED_H = 44;
const CHAR_W = 8.2;

/** A closed box is about 160×44, wider for a long name; a name too long for 300 px wraps and the box grows taller (no ellipsis). */
export function closedSize(label: string, extra = 0): { w: number; h: number } {
  const perLine = Math.floor((MAX_W - 122) / CHAR_W);
  const lines = Math.max(1, Math.ceil(label.length / perLine));
  return { w: Math.round(Math.min(MAX_W, Math.max(MIN_W, label.length * CHAR_W + 122)) + extra), h: CLOSED_H + (lines - 1) * 18 };
}
/** Room for the `+N hidden` link count and the `hidden` marker, which sit in a closed box's header. */
export const hiddenExtra = (n: LayoutNode): number => ((n.hiddenLinks ?? 0) > 0 ? 76 : 0) + (n.hidden === 'collapsed' ? 72 : 0);
/** An open box is at least as wide as its header. */
const headerWidth = (label: string): number => Math.round(Math.max(220, label.length * 8.2 + 400));
/** A page's header is a tab: icon, name, a risk mark and the line count. */
const pageHeaderWidth = (label: string): number => Math.round(Math.max(220, label.length * 8.2 + 190));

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
  // Keep siblings in the explorer order given, where the links allow it.
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
};

interface Size { w: number; h: number }
interface Placed extends Size { x: number; y: number }

/**
 * Children with no links between them go in a table, row by row in the order given, the whole about 16:9.
 * Each column is as wide as its widest box and each row as tall as its tallest, so boxes line up both ways.
 * Pure. Returns each child's position relative to the grid's top left, and the grid's size.
 */
export function gridLayout(sizes: Size[]): { at: { x: number; y: number }[]; w: number; h: number } {
  if (sizes.length === 0) return { at: [], w: 0, h: 0 };
  const table = (cols: number): { at: { x: number; y: number }[]; w: number; h: number } => {
    const colW: number[] = Array(cols).fill(0);
    const rowH: number[] = Array(Math.ceil(sizes.length / cols)).fill(0);
    sizes.forEach((s, i) => { colW[i % cols] = Math.max(colW[i % cols]!, s.w); rowH[Math.floor(i / cols)] = Math.max(rowH[Math.floor(i / cols)]!, s.h); });
    const colX = colW.map((_, j) => colW.slice(0, j).reduce((a, w) => a + w + GAP, 0));
    const rowY = rowH.map((_, r) => rowH.slice(0, r).reduce((a, h) => a + h + GAP, 0));
    const at = sizes.map((_, i) => ({ x: colX[i % cols]!, y: rowY[Math.floor(i / cols)]! }));
    return { at, w: colX.at(-1)! + colW.at(-1)!, h: rowY.at(-1)! + rowH.at(-1)! };
  };
  // Try 1..n columns and keep the table closest to 16:9.
  let best = table(1);
  let bestScore = Infinity;
  for (let cols = 1; cols <= sizes.length; cols++) {
    const g = table(cols);
    const score = Math.abs(Math.log(g.w / g.h / ASPECT));
    if (score < bestScore - 1e-9) { best = g; bestScore = score; }
  }
  return best;
}

/** File-explorer order: folders, then grouped files, then files, then `+N more`; by name within each, numbers as numbers. */
const KIND_RANK: Record<string, number> = { area: 0, dir: 0, files: 1, file: 2, symbol: 3, more: 9 };
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export function explorerOrder<T extends { kind?: string; label: string; id: string }>(list: T[]): T[] {
  const rank = (n: T): number => KIND_RANK[n.kind ?? ''] ?? 5;
  return [...list].sort((a, b) => rank(a) - rank(b) || byName.compare(a.label, b.label) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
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
 * An open file is a page: its symbols are rows in source order (see page-layout.ts), the page is one block in the
 * layout, and a link to a row enters or leaves the page at that row's height. Links between rows of one page run
 * down lanes on the page's left.
 * Links between a box and its own descendant have no route. Pure and deterministic for the same input.
 */
export async function layoutTree(nodes: LayoutNode[], allLinks: LayoutLink[]): Promise<Layout> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const kids = new Map<string, LayoutNode[]>();
  for (const n of nodes) if (n.parent !== null) (kids.get(n.parent) ?? kids.set(n.parent, []).get(n.parent)!).push(n);
  for (const [id, list] of kids) kids.set(id, explorerOrder(list));
  /** `id` and its ancestors, nearest first. */
  const chain = (id: string): string[] => { const out: string[] = []; for (let c: string | null | undefined = id; c != null; c = byId.get(c)?.parent) out.push(c); return out; };

  const isPage = (n: LayoutNode | undefined): boolean => n !== undefined && n.kind === 'file' && n.open && (kids.get(n.id)?.length ?? 0) > 0;
  /** The page a row sits on, or null for anything that is not a row. */
  const pageOf = (id: string): string | null => { const p = byId.get(id)?.parent; return p != null && isPage(byId.get(p)) ? p : null; };
  /** What the layout sees of a link end: a row is its page. */
  const end = (id: string): string => pageOf(id) ?? id;

  // The links that get a route: both ends drawn, different, and neither inside the other.
  const seen = new Set<string>();
  const links: { l: LayoutLink; lca: string }[] = [];
  const inPage: { l: LayoutLink; page: string }[] = []; // between two rows of one page
  for (const l of allLinks) {
    if (!byId.has(l.src) || !byId.has(l.dst) || l.src === l.dst || seen.has(linkKey(l))) continue;
    const ea = end(l.src); const eb = end(l.dst);
    if (ea === eb) {
      if (pageOf(l.src) !== null && pageOf(l.dst) !== null) { seen.add(linkKey(l)); inPage.push({ l, page: ea }); }
      continue;
    }
    const a = chain(ea); const b = chain(eb);
    if (a.includes(eb) || b.includes(ea)) continue;
    seen.add(linkKey(l));
    links.push({ l, lca: a.find((x) => b.includes(x))! });
  }
  // Lanes per page, packed so nested links do not cross (see assignLanes).
  const lanes = new Map<string, number>();
  const laneOf = new Map<string, number>();
  for (const page of new Set(inPage.map((x) => x.page))) {
    const at = new Map(rowOrder(kids.get(page) ?? []).map((r, i) => [r.id, i]));
    const got = assignLanes(inPage.filter((x) => x.page === page).map(({ l }) => ({ key: linkKey(l), a: at.get(l.dst)!, b: at.get(l.src)! })));
    lanes.set(page, got.count);
    for (const [k, v] of got.lane) laneOf.set(k, v);
  }
  const touched = new Set<string>(); // an end of a link, or holds one
  const holds = new Set<string>(); // holds an end of a link inside it
  for (const { l } of links) for (const id of [end(l.src), end(l.dst)]) {
    touched.add(id);
    for (const p of chain(id).slice(1)) { touched.add(p); holds.add(p); }
  }
  // Where links meet a page: a row that uses something is entered from the left, a row that is used leaves on the right.
  const portId = (row: string, side: 'W' | 'E'): string => `port:${side}:${row}`;
  const ports = new Map<string, Map<string, { row: string; side: 'W' | 'E' }>>();
  const addPort = (row: string, side: 'W' | 'E'): string => {
    const page = pageOf(row)!; const id = portId(row, side);
    (ports.get(page) ?? ports.set(page, new Map()).get(page)!).set(id, { row, side });
    return id;
  };
  // Every other link end gets a port of its own: out of a box on its right side, into a box on its left side, so a
  // link that runs against the flow (a cycle, or a user laid out left of what it uses) loops round instead.
  const sidePorts = new Map<string, { id: string; side: 'W' | 'E' }[]>();
  const addSidePort = (box: string, side: 'W' | 'E', i: number): string => {
    const id = `port:${side}:${box}:${i}`;
    (sidePorts.get(box) ?? sidePorts.set(box, []).get(box)!).push({ id, side });
    return id;
  };
  const elkSide = (side: 'W' | 'E'): string => (side === 'W' ? 'WEST' : 'EAST');

  const rel = new Map<string, Placed>(); // grid-laid boxes: position inside the parent, and size
  /** A box with nothing linked inside it: a fixed size, its children in a grid (recursively). */
  const block = (c: LayoutNode): Size => {
    const sub = kids.get(c.id) ?? [];
    if (!c.open) return closedSize(c.label, hiddenExtra(c));
    if (isPage(c)) {
      const p = pageLayout(sub, lanes.get(c.id) ?? 0, pageHeaderWidth(c.label));
      for (const s of sub) rel.set(s.id, p.at.get(s.id)!);
      return { w: p.w, h: p.h };
    }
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
        const own = sidePorts.get(c.id);
        if (own !== undefined) {
          n.layoutOptions!['elk.portConstraints'] = 'FIXED_SIDE';
          n.ports = own.map(({ id, side }): ElkPort => ({ id, width: 1, height: 1, layoutOptions: { 'elk.port.side': elkSide(side) } }));
        }
      } else {
        const s = block(c); n = { id: c.id, width: s.w, height: s.h };
        const mine = ports.get(c.id); const own = sidePorts.get(c.id);
        if (mine !== undefined) {
          // A page's ports sit at its rows; a link to the page itself meets it halfway down.
          n.layoutOptions = { 'elk.portConstraints': 'FIXED_POS' };
          n.ports = [...mine].map(([id, { row, side }]): ElkPort => {
            const r = rel.get(row)!;
            return { id, width: 1, height: 1, x: side === 'W' ? -1 : s.w, y: r.y + r.h / 2 - 0.5, layoutOptions: { 'elk.port.side': elkSide(side) } };
          });
          for (const { id, side } of own ?? []) n.ports.push({ id, width: 1, height: 1, x: side === 'W' ? -1 : s.w, y: s.h / 2 - 0.5, layoutOptions: { 'elk.port.side': elkSide(side) } });
        } else if (own !== undefined) {
          n.layoutOptions = { 'elk.portConstraints': 'FIXED_SIDE' };
          n.ports = own.map(({ id, side }): ElkPort => ({ id, width: 1, height: 1, layoutOptions: { 'elk.port.side': elkSide(side) } }));
        }
      }
      elkNodes.set(c.id, n);
      out.push(n);
    }
    return out;
  };
  // Ports first: a page's ELK node is built with them.
  const ends = links.map(({ l }, i) => ({
    from: pageOf(l.dst) !== null ? addPort(l.dst, 'E') : addSidePort(l.dst, 'E', i),
    to: pageOf(l.src) !== null ? addPort(l.src, 'W') : addSidePort(l.src, 'W', i),
  }));
  const root: ElkNode = { id: 'root', layoutOptions: LAYERED, children: children('root'), edges: [] };
  elkNodes.set('root', root);
  const keys: string[] = [];
  links.forEach(({ l, lca }, i) => {
    // Laid out from what is used to its user, the way the arrows are drawn.
    (elkNodes.get(lca)!.edges ??= []).push({ id: `e${i}`, sources: [ends[i]!.from], targets: [ends[i]!.to] });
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
  // Links inside a page: out of the used row's left edge, down (or up) its lane, and into the user's row.
  for (const { l, page } of inPage) {
    const pb = boxes.get(page); const from = boxes.get(l.dst); const to = boxes.get(l.src);
    if (pb === undefined || from === undefined || to === undefined) continue;
    const x = pb.x + laneX(laneOf.get(linkKey(l)) ?? 0, lanes.get(page) ?? 1); const y0 = from.y + from.h / 2; const y1 = to.y + to.h / 2;
    routes.set(linkKey(l), [{ x: from.x, y: y0 }, { x, y: y0 }, { x, y: y1 }, { x: to.x, y: y1 }]);
  }
  return { boxes, routes };
}

/** The smallest box holding all of `boxes`, or null when there are none. */
export function union(boxes: Box[]): Box | null {
  if (boxes.length === 0) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}
