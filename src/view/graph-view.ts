import { isCollapsed } from '../config/config.ts';
import type { ChangeKind } from '../diff/symbols.ts';
import { neighbours } from '../graph/load.ts';
import type { Trust } from '../graph/types.ts';
import type { ReviewSession } from '../session/session.ts';

export type LayerMode = { kind: 'stack' } | { kind: 'one'; layer: number } | { kind: 'upTo'; layer: number };
export type Tone = 'changed' | 'neighbour' | 'faded';
export interface ViewNode {
  id: string; kind: 'area' | 'file' | 'symbol'; label: string; parent: string | null; // area for files, file for symbols
  tone: Tone; layers: number[]; changeKind?: ChangeKind;
  description?: { text: string; stale: boolean }; risks: number; childCount: number; expanded: boolean;
}
export interface ViewEdge { id: string; src: string; dst: string; kind: 'calls' | 'references' | 'imports'; trust: Trust; count: number; label?: string }
export interface GraphView { nodes: ViewNode[]; edges: ViewEdge[]; truncated: boolean }

/** nodes + edges above this are cut down (spec §7.7, §10). */
export const ELEMENT_CAP = 2000;

type EdgeKind = ViewEdge['kind'];
const KINDS: EdgeKind[] = ['calls', 'references', 'imports'];
const TONE_RANK: Record<Tone, number> = { faded: 0, neighbour: 1, changed: 2 };
export const TRUST_RANK: Record<Trust, number> = { ai: 0, likely: 1, certain: 2 };
export const strongest = (a: Tone, b: Tone): Tone => (TONE_RANK[a] >= TONE_RANK[b] ? a : b);
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const collapsedId = (area: string): string => `collapsed:${area}`;

/** What a render pass hides, in the order the element cap applies them. */
interface Cut {
  fadedExpansions: boolean; // expanded faded files and faded areas
  neighbourAreas: boolean; // expanded areas without a changed node
  fadedEdges: boolean; // edges touching a faded node
  fadedNodes: boolean; // faded files and symbols, last resort
}
const CUTS: Cut[] = [
  { fadedExpansions: false, neighbourAreas: false, fadedEdges: false, fadedNodes: false },
  { fadedExpansions: true, neighbourAreas: false, fadedEdges: false, fadedNodes: false },
  { fadedExpansions: true, neighbourAreas: true, fadedEdges: false, fadedNodes: false },
  { fadedExpansions: true, neighbourAreas: true, fadedEdges: true, fadedNodes: false },
  { fadedExpansions: true, neighbourAreas: true, fadedEdges: true, fadedNodes: true },
];

/** Tones, layers, risks and per-file symbols of the session under a layer selection; shared by the graph and screen views. */
export function rollup(s: ReviewSession, layers: LayerMode) {
  const { head, cfg, analysis } = s;
  const fileArea = new Map<string, string>();
  for (const a of analysis.areas) for (const f of a.files) fileArea.set(f, a.id);

  // Changed symbols in the selected layers.
  const selected = (i: number): boolean => layers.kind === 'stack' || (layers.kind === 'one' ? i === layers.layer : i <= layers.layer);
  const changedInfo = new Map<string, { layers: number[]; kind: ChangeKind }>();
  for (const layer of analysis.report.layers) {
    if (!selected(layer.index)) continue;
    for (const c of layer.changes) {
      if (!head.symbols.has(c.id) || isCollapsed(c.path, cfg)) continue;
      const info = changedInfo.get(c.id);
      if (info) { info.layers.push(layer.index); info.kind = c.kind; } else changedInfo.set(c.id, { layers: [layer.index], kind: c.kind });
    }
  }
  const near: Iterable<string> = layers.kind === 'stack'
    ? Object.keys(analysis.neighbours)
    : [...neighbours(head, changedInfo.keys(), cfg.neighbourHops).keys()].filter((id) => {
      const sym = head.symbols.get(id);
      return !sym || !isCollapsed(sym.path, cfg);
    });
  const nearSet = new Set(near);

  // Per-path symbols, tones, layers and risks, rolled up to files and areas.
  const symbolsOf = new Map<string, string[]>();
  const toneOf = new Map<string, Tone>();
  const layersOf = new Map<string, Set<number>>();
  const riskOf = new Map<string, number>();
  const liveFiles = new Map<string, string[]>(); // area -> live paths
  const collapsedCount = new Map<string, number>();
  for (const [path, area] of fileArea) {
    if (isCollapsed(path, cfg)) collapsedCount.set(area, (collapsedCount.get(area) ?? 0) + 1);
    else (liveFiles.get(area) ?? liveFiles.set(area, []).get(area)!).push(path);
  }
  for (const list of liveFiles.values()) list.sort(byText);
  const bump = (m: Map<string, Tone>, k: string, t: Tone): void => { m.set(k, strongest(m.get(k) ?? 'faded', t)); };
  const addLayers = (k: string, ls: number[]): void => { const set = layersOf.get(k) ?? new Set(); ls.forEach((l) => set.add(l)); layersOf.set(k, set); };
  for (const sym of head.symbols.values()) {
    const area = fileArea.get(sym.path);
    if (area === undefined || isCollapsed(sym.path, cfg)) continue;
    (symbolsOf.get(sym.path) ?? symbolsOf.set(sym.path, []).get(sym.path)!).push(sym.id);
    const tone: Tone = changedInfo.has(sym.id) ? 'changed' : nearSet.has(sym.id) ? 'neighbour' : 'faded';
    toneOf.set(sym.id, tone);
    bump(toneOf, `file:${sym.path}`, tone);
    bump(toneOf, area, tone);
    const info = changedInfo.get(sym.id);
    if (info) { for (const k of [sym.id, `file:${sym.path}`, area]) addLayers(k, info.layers); }
  }
  for (const list of symbolsOf.values()) list.sort((a, b) => head.symbols.get(a)!.startLine - head.symbols.get(b)!.startLine || byText(a, b));
  for (const [id, signals] of Object.entries(analysis.risks)) {
    const path = id.startsWith('file:') ? id.slice(5) : head.symbols.get(id)?.path;
    const area = path === undefined ? undefined : fileArea.get(path);
    if (path === undefined || area === undefined || signals.length === 0) continue;
    for (const k of new Set([id, `file:${path}`, area])) riskOf.set(k, (riskOf.get(k) ?? 0) + signals.length);
  }
  const tone = (id: string): Tone => toneOf.get(id) ?? 'faded';
  return { fileArea, changedInfo, symbolsOf, toneOf, layersOf, riskOf, liveFiles, collapsedCount, tone };
}

export function buildView(s: ReviewSession, opts: { expand: string[]; layers: LayerMode }): GraphView {
  const { head, cfg, analysis } = s;
  const { fileArea, changedInfo, symbolsOf, layersOf, riskOf, liveFiles, collapsedCount, tone } = rollup(s, opts.layers);

  const labels = new Map<string, string>();
  for (const a of s.annotations.list({ kind: 'edge-label' })) if (a.status !== 'rejected') labels.set(a.target, a.text);

  const explicit = new Set(opts.expand);
  const areaIds = new Set(analysis.areas.map((a) => a.id));

  const render = (cut: Cut): GraphView => {
    const areaOpen = (a: string): boolean => {
      const t = tone(a);
      if (t === 'changed') return true;
      if (!explicit.has(a)) return false;
      return !(cut.fadedExpansions && t === 'faded') && !(cut.neighbourAreas && t === 'neighbour');
    };
    const fileShown = (path: string): boolean => {
      const area = fileArea.get(path);
      return area !== undefined && areaOpen(area) && !(cut.fadedNodes && tone(`file:${path}`) === 'faded');
    };
    /** 'all' symbols, only changed/neighbour ones, or none. */
    const fileMode = (path: string): 'all' | 'relevant' | 'none' => {
      const t = tone(`file:${path}`);
      if (t === 'faded' && cut.fadedExpansions) return 'none';
      if (explicit.has(`file:${path}`)) return 'all';
      return t === 'faded' ? 'none' : 'relevant';
    };
    const symbolShown = (id: string, path: string): boolean => {
      const mode = fileMode(path);
      if (mode === 'none' || !fileShown(path)) return false;
      return mode === 'all' ? !(cut.fadedNodes && tone(id) === 'faded') : tone(id) !== 'faded';
    };

    const nodes: ViewNode[] = [];
    const parentOf = new Map<string, string | null>();
    const make = (n: Omit<ViewNode, 'layers' | 'risks' | 'description'> & { layers?: number[]; risks?: number }): void => {
      const d = n.id.startsWith('collapsed:') ? null : s.describe(n.id);
      nodes.push({ ...n, layers: [...(layersOf.get(n.id) ?? [])].sort((a, b) => a - b), risks: riskOf.get(n.id) ?? 0, ...(d ? { description: { text: d.text, stale: d.stale } } : {}) });
      parentOf.set(n.id, n.parent);
    };
    for (const area of analysis.areas) {
      const open = areaOpen(area.id);
      const live = liveFiles.get(area.id) ?? [];
      const nCollapsed = collapsedCount.get(area.id) ?? 0;
      make({ id: area.id, kind: 'area', label: area.dir, parent: null, tone: tone(area.id), childCount: live.length + (nCollapsed > 0 ? 1 : 0), expanded: open });
      if (!open) continue;
      for (const path of live) {
        if (!fileShown(path)) continue;
        const fid = `file:${path}`;
        const mode = fileMode(path);
        make({ id: fid, kind: 'file', label: path.slice(path.lastIndexOf('/') + 1), parent: area.id, tone: tone(fid), childCount: symbolsOf.get(path)?.length ?? 0, expanded: mode !== 'none' });
        for (const sid of symbolsOf.get(path) ?? []) {
          if (!symbolShown(sid, path)) continue;
          const sym = head.symbols.get(sid)!;
          const info = changedInfo.get(sid);
          make({ id: sid, kind: 'symbol', label: sym.qualifiedName, parent: fid, tone: tone(sid), ...(info ? { changeKind: info.kind } : {}), childCount: 0, expanded: false });
        }
      }
      if (nCollapsed > 0) make({ id: collapsedId(area.id), kind: 'file', label: `${nCollapsed} generated/vendored files`, parent: area.id, tone: 'faded', childCount: 0, expanded: false });
    }

    /** Nearest visible node for a graph id. */
    const visibleOf = (id: string): string | null => {
      const sym = head.symbols.get(id);
      const path = sym ? sym.path : id.startsWith('file:') ? id.slice(5) : undefined;
      const area = path === undefined ? undefined : fileArea.get(path);
      if (path === undefined || area === undefined) return null;
      if (!areaOpen(area)) return area;
      if (isCollapsed(path, cfg)) return collapsedId(area);
      if (!fileShown(path)) return area;
      return sym && symbolShown(id, path) ? id : `file:${path}`;
    };
    const within = (inner: string, outer: string): boolean => {
      for (let p = parentOf.get(inner) ?? null; p !== null; p = parentOf.get(p) ?? null) if (p === outer) return true;
      return false;
    };

    interface Acc { src: string; dst: string; counts: Record<EdgeKind, number>; trust: Trust; first: EdgeKind }
    const acc = new Map<string, Acc>();
    for (const edges of head.out.values()) {
      for (const e of edges) {
        if (e.kind !== 'calls' && e.kind !== 'references' && e.kind !== 'imports') continue;
        const src = visibleOf(e.src);
        const dst = visibleOf(e.dst);
        if (src === null || dst === null || src === dst || within(src, dst) || within(dst, src)) continue;
        if (cut.fadedEdges && (tone(src) === 'faded' || tone(dst) === 'faded')) continue;
        const key = areaIds.has(src) && areaIds.has(dst) ? `${src}\0${dst}` : `${src}\0${dst}\0${e.kind}`;
        let a = acc.get(key);
        if (!a) acc.set(key, a = { src, dst, counts: { calls: 0, references: 0, imports: 0 }, trust: e.trust, first: e.kind });
        a.counts[e.kind]++;
        if (TRUST_RANK[e.trust] < TRUST_RANK[a.trust]) a.trust = e.trust;
      }
    }
    const edges: ViewEdge[] = [];
    for (const a of acc.values()) {
      const kind = KINDS.reduce((best, k) => (a.counts[k] > a.counts[best] ? k : best), a.first);
      const label = a.src.startsWith('sym:') && a.dst.startsWith('sym:') ? labels.get(`edge:${a.src}->${a.dst}`) : undefined;
      edges.push({ id: `${a.src}->${a.dst}:${kind}`, src: a.src, dst: a.dst, kind, trust: a.trust, count: a.counts.calls + a.counts.references + a.counts.imports, ...(label !== undefined ? { label } : {}) });
    }
    edges.sort((x, y) => byText(x.id, y.id));
    return { nodes, edges, truncated: false };
  };

  let view = render(CUTS[0]!);
  for (let i = 1; i < CUTS.length && view.nodes.length + view.edges.length > ELEMENT_CAP; i++) {
    view = { ...render(CUTS[i]!), truncated: true };
  }
  return view;
}
