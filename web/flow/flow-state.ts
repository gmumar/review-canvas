import type { FlowPathDto, GraphView, Trust } from '../api.ts';

export type OverlayState = 'added' | 'removed' | 'same';
/** Before/after overlay (§8.8 aid 1): the diff state of nodes and edges, keyed by node id and edge id. */
export interface Overlay { nodes: Map<string, OverlayState>; edges: Map<string, OverlayState> }

/** The file path inside a symbol id (`sym:<path>#<name>:<kind>`); other ids are returned without their prefix. */
export function pathOfSymbol(id: string): string {
  const rest = id.replace(/^[a-z]+:/, '');
  const hash = rest.indexOf('#');
  return hash < 0 ? rest : rest.slice(0, hash);
}

/** The area node that owns `path`: the longest area dir that prefixes it, else the root area. */
export function areaOfPath(view: GraphView, path: string): string {
  let best = '';
  let bestLen = -1;
  for (const n of view.nodes) {
    if (n.kind !== 'area') continue;
    const dir = n.label;
    const ok = dir === '.' || dir === '' || path.startsWith(dir.endsWith('/') ? dir : `${dir}/`);
    const len = dir === '.' ? 0 : dir.length;
    if (ok && len > bestLen) { best = n.id; bestLen = len; }
  }
  return best;
}

/** Ids to pass as `expand` so every hidden id in `ids` becomes visible: its area and its file, unless already open. */
export function expansionFor(view: GraphView, ids: string[], s: { fileOf(id: string): string; areaOf(path: string): string }): string[] {
  const byId = new Map(view.nodes.map((n) => [n.id, n]));
  const out = new Set<string>();
  for (const id of ids) {
    if (byId.has(id)) continue;
    const path = s.fileOf(id);
    for (const want of [s.areaOf(path), `file:${path}`]) {
      if (want !== '' && !byId.get(want)?.expanded) out.add(want);
    }
  }
  return [...out];
}

/** The `ViewEdge` id (`src->dst:kind`) of a traced edge; traces follow calls only. */
export const edgeId = (src: string, dst: string): string => `${src}->${dst}:calls`;

/** Node ids, edge ids, each edge's trust (so agent-filled gaps draw as dotted "AI" edges) and gaps of a traced path. */
export function flowHighlight(path: FlowPathDto): { nodes: Set<string>; edges: Set<string>; trust: Map<string, Trust>; gaps: { at: string; key: string }[] } {
  return {
    nodes: new Set(path.nodes),
    edges: new Set(path.edges.map((e) => edgeId(e.src, e.dst))),
    trust: new Map(path.edges.map((e) => [edgeId(e.src, e.dst), e.trust] as const)),
    gaps: path.gaps.map((g) => ({ at: g.at, key: g.key })),
  };
}

export function overlayClass(state: OverlayState): string {
  return `rc-ov-${state}`;
}

/** Each run of consecutive hidden nodes becomes its area id, once. */
export function collapsePath(nodes: string[], visible: Set<string>, areaOf: (id: string) => string): string[] {
  const out: string[] = [];
  let hidden: string | null = null; // area of the hidden run being folded
  for (const id of nodes) {
    if (visible.has(id)) { out.push(id); hidden = null; continue; }
    const area = areaOf(id);
    if (area !== hidden) out.push(area);
    hidden = area;
  }
  return out;
}

/** The server honours at most this many expand ids (the most recent ones). */
export const MAX_EXPAND = 50;

/** `current` plus `add`, keeping only the most recent `max` ids so the client matches what the server uses. */
export function addExpand(current: ReadonlySet<string>, add: Iterable<string>, max: number = MAX_EXPAND): Set<string> {
  const out = new Set(current);
  for (const id of add) { out.delete(id); out.add(id); }
  return new Set([...out].slice(-max));
}

/** Selecting a node that is on the traced path keeps the trace; any other node ends it. */
export function keepTrace(traced: ReadonlySet<string> | null, id: string): boolean {
  return traced !== null && traced.has(id);
}
