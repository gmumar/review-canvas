import type { Edge, Node } from '@xyflow/react';
import type { GraphView, Trust, ViewEdge, ViewNode } from '../api.ts';
import { overlayClass } from '../flow/flow-state.ts';

/** Ten distinct layer colours (Okabe-Ito first, so the first eight stay colour-blind-safe). */
export const LAYER_COLOURS: string[] = [
  '#0072B2', '#E69F00', '#009E73', '#CC79A7', '#56B4E9', '#D55E00', '#F0E442', '#882255', '#44AA99', '#332288',
];

export type Level = 1 | 2 | 3;
export interface Box { x: number; y: number; w: number; h: number }
export interface FlowNodeData extends Record<string, unknown> { node: ViewNode; level: Level; colour: string | null }
export interface FlowEdgeData extends Record<string, unknown> { edge: ViewEdge; badge?: 'AI'; dasharray?: string }
/** Before/after overlay (§8.8 aid 1): the diff state of nodes and edges, keyed by node id and `ViewEdge` id. */
export interface Overlay { nodes: Map<string, 'added' | 'removed' | 'same'>; edges: Map<string, 'added' | 'removed' | 'same'> }
const OVERLAY_STROKE = { added: '#1a7f37', removed: '#cf222e' } as const;
export type FlowNode = Node<FlowNodeData>;
export type FlowEdge = Edge<FlowEdgeData>;

export const FADED_OPACITY = 0.35;
export const DIMMED_OPACITY = 0.15;

export function levelForZoom(zoom: number): Level {
  return zoom < 0.35 ? 1 : zoom < 0.9 ? 2 : 3;
}

/** Trust style (§5.1): certain solid, likely dashed, ai dotted with an "AI" badge. */
export function edgeStyle(trust: Trust): { strokeDasharray?: string; badge?: 'AI' } {
  if (trust === 'likely') return { strokeDasharray: '6 4' };
  if (trust === 'ai') return { strokeDasharray: '2 3', badge: 'AI' };
  return {};
}

/** §8.3: level 1 shows area-to-area edges, level 2 edges touching a changed node or the focus, level 3 all. */
export function visibleEdges(view: GraphView, level: Level, focus: Set<string>): ViewEdge[] {
  if (level === 3) return view.edges;
  const nodes = new Map(view.nodes.map((n) => [n.id, n]));
  if (level === 1) return view.edges.filter((e) => nodes.get(e.src)?.kind === 'area' && nodes.get(e.dst)?.kind === 'area');
  const hot = (id: string): boolean => focus.has(id) || nodes.get(id)?.tone === 'changed';
  return view.edges.filter((e) => hot(e.src) || hot(e.dst));
}

export function toFlow(
  view: GraphView,
  positions: Map<string, Box>,
  state: { level: Level; focus: Set<string>; dim: Set<string> | null; litEdges?: Set<string> | null; litTrust?: Map<string, Trust> | null; overlay?: Overlay | null },
): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const opacityOf = new Map<string, number>();
  const nodes: FlowNode[] = [];
  const known = new Set(view.nodes.map((n) => n.id));
  // React Flow needs a parent before its children, whatever order the view lists them in.
  const byId = new Map(view.nodes.map((n) => [n.id, n]));
  const depth = (n: ViewNode): number => { let d = 0; for (let p = n.parent; p !== null && d <= byId.size; p = byId.get(p)?.parent ?? null) d++; return d; };
  const ordered = view.nodes.map((n, i) => ({ n, i, d: depth(n) })).sort((a, b) => a.d - b.d || a.i - b.i).map((x) => x.n);
  for (const n of ordered) {
    const abs = positions.get(n.id);
    if (!abs) continue;
    const parentBox = n.parent !== null ? positions.get(n.parent) : undefined;
    const opacity = state.dim?.has(n.id) ? DIMMED_OPACITY : n.tone === 'faded' && !state.focus.has(n.id) ? FADED_OPACITY : 1;
    opacityOf.set(n.id, opacity);
    const colour = n.tone === 'changed' && n.layers.length > 0 ? LAYER_COLOURS[n.layers[0]! % LAYER_COLOURS.length]! : null;
    nodes.push({
      id: n.id,
      type: n.kind,
      position: parentBox ? { x: abs.x - parentBox.x, y: abs.y - parentBox.y } : { x: abs.x, y: abs.y },
      ...(n.parent !== null && known.has(n.parent) ? { parentId: n.parent } : {}),
      width: abs.w,
      height: abs.h,
      style: { opacity, width: abs.w, height: abs.h },
      ...(state.overlay?.nodes.has(n.id) ? { className: overlayClass(state.overlay.nodes.get(n.id)!) } : {}),
      data: { node: n, level: state.level, colour },
    });
  }
  // Lit edges survive the zoom-level filter, so a traced path stays drawn at any zoom.
  const shown = visibleEdges(view, state.level, state.focus);
  const shownIds = new Set(shown.map((e) => e.id));
  const withLit = state.litEdges ? [...shown, ...view.edges.filter((e) => state.litEdges!.has(e.id) && !shownIds.has(e.id))] : shown;
  const edges: FlowEdge[] = withLit
    .filter((e) => opacityOf.has(e.src) && opacityOf.has(e.dst))
    .map((e) => {
      const { strokeDasharray, badge } = edgeStyle(state.litTrust?.get(e.id) ?? e.trust);
      const ov = state.overlay?.edges.get(e.id);
      const opacity = state.litEdges ? (state.litEdges.has(e.id) ? 1 : DIMMED_OPACITY) : Math.min(opacityOf.get(e.src)!, opacityOf.get(e.dst)!);
      return {
        id: e.id,
        source: e.src,
        target: e.dst,
        type: 'trust',
        style: { opacity, ...(ov && ov !== 'same' ? { stroke: OVERLAY_STROKE[ov] } : {}) },
        data: {
          edge: state.litTrust?.has(e.id) ? { ...e, trust: state.litTrust.get(e.id)! } : e,
          ...(badge ? { badge } : {}),
          ...(ov === 'removed' ? { dasharray: '6 4' } : ov === 'added' ? {} : strokeDasharray ? { dasharray: strokeDasharray } : {}),
        },
      };
    });
  return { nodes, edges };
}

/**
 * The view node that stands for `id`: the node itself, else the file that holds it (exact path match, so `a.ts`
 * never matches `a.tsx`), else the deepest area whose dir prefixes its path. The root area `.` holds everything.
 */
export function nearestContainer(view: GraphView, id: string): string | undefined {
  if (view.nodes.some((n) => n.id === id)) return id;
  const path = id.replace(/^[a-z]+:/, '').split('#')[0]!;
  let best: ViewNode | undefined;
  let bestLen = -1;
  for (const n of view.nodes) {
    if (n.kind === 'symbol') continue;
    if (n.kind === 'file') {
      if (!n.id.startsWith('file:') || n.id.slice(5) !== path) continue;
      return n.id; // an exact file beats any area
    }
    const dir = n.label;
    const ok = dir === '.' || dir === '' ? true : path.startsWith(dir.endsWith('/') ? dir : `${dir}/`);
    const len = dir === '.' || dir === '' ? 0 : dir.length;
    if (ok && len > bestLen) { best = n; bestLen = len; }
  }
  return best?.id;
}

/**
 * Ids to dim so that only `lit` stays bright (plus ancestors of lit nodes, and the symbols of a lit file).
 * A lit id that is not in the view lights its nearest container (see `nearestContainer`).
 * An empty `lit` dims nothing.
 */
export function litToDim(view: GraphView, lit: Set<string>): Set<string> {
  if (lit.size === 0) return new Set();
  const byId = new Map(view.nodes.map((n) => [n.id, n]));
  const keep = new Set<string>();
  const light = (id: string): void => {
    for (let c: string | null = id; c !== null && byId.has(c) && !keep.has(c); c = byId.get(c)!.parent) keep.add(c);
  };
  for (const id of lit) {
    const target = nearestContainer(view, id);
    if (target === undefined) continue;
    light(target);
    // A lit file is bright as a whole: its own symbols stay lit too.
    if (target === id && byId.get(id)!.kind === 'file') for (const n of view.nodes) if (n.parent === id) keep.add(n.id);
  }
  return new Set(view.nodes.filter((n) => !keep.has(n.id)).map((n) => n.id));
}
