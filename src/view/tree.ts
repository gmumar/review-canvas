import type { GraphSymbol, Trust } from '../graph/types.ts';
import type { ReviewSession } from '../session/session.ts';
import { strongest, TRUST_RANK, type LayerMode, type Tone } from './graph-view.ts';
import { makeModel, type Card } from './screen.ts';

/** The most nodes one tree response holds. */
export const MAX_NODES = 600;
const MAX_NAMES = 5;
const ROOT_LABEL = 'All changes';

export type TreeKind = 'root' | 'dir' | 'area' | 'files' | 'file' | 'symbol' | 'more';
export interface TreeNode {
  id: string; kind: TreeKind; label: string; parent: string | null;
  /** Its children are in the response. */
  open: boolean;
  /** In the keep set (not merely an ancestor of a kept node). */
  kept: boolean;
  tone: Tone; changes: number; steps: number; layers: number[];
  lines?: number; risk?: string; desc?: { text: string; stale: boolean };
  /** Lines added and removed inside it (see Card). */
  added?: number; removed?: number;
  /** How many children it has, shown or not. */
  childCount: number;
  /** A symbol: its first line in the file (head side, or base for a removed one), and how deeply it is nested (`A.b` is 1). */
  line?: number; nest?: number;
  /** Where it sits among its file's symbols, in head lines. A removed symbol (`gone`) sits just after the symbol that came
   *  before it in base and still exists, so it stays inside its old class instead of jumping by its old line number. */
  order?: number; gone?: boolean;
}
export type LinkKind = 'calls' | 'references' | 'imports';
export interface TreeLink {
  src: string; dst: string; count: number; kinds: Record<LinkKind, number>; trust: Trust;
  /** Up to 5 labels of the functions or files the link points at. */
  names: string[];
  /** A trace is shown (`flow`) and both ends of at least one edge are in the keep set. */
  flow: boolean;
}
export interface Tree { nodes: TreeNode[]; links: TreeLink[] }

/** Room kept free for the children of an opened `+N more` node. */
const MORE_ROOM = 100;

/**
 * The visible part of the whole tree: the root's children, plus the children of every open node.
 * A node is open when it is in `open` or is an ancestor of a `keep` id. Ids that do not exist are ignored.
 */
export async function buildTree(s: ReviewSession, opts: { open: string[]; keep: string[]; layers: LayerMode; flow?: boolean }): Promise<Tree> {
  const m = makeModel(s, opts.layers, null, 'all');
  const exists = (id: string): boolean => { try { m.parse(id); return true; } catch { return false; } };

  /** Ids from the root down to the parent of `id` (null when `id` is not in the tree). */
  const ancestorsOf = (id: string): string[] | null => {
    if (!exists(id)) return null;
    const node = m.parse(id);
    if (node.kind === 'root') return [];
    if (node.kind === 'sym') return ['root', ...m.chainOf(m.loc(id)!.path).map((e) => e.id)];
    const first = m.layout(node).ents[0]?.paths[0];
    if (first === undefined) return null;
    const chain = m.chainOf(first).map((e) => e.id);
    const at = chain.indexOf(id);
    return at < 0 ? null : ['root', ...chain.slice(0, at)];
  };

  const keepSet = new Set<string>();
  const keptAncestors = new Set<string>(['root']);
  for (const id of opts.keep) {
    const anc = ancestorsOf(id);
    if (anc === null) continue;
    keepSet.add(id);
    anc.forEach((a) => keptAncestors.add(a));
  }
  const openSet = new Set<string>(keptAncestors);
  for (const id of opts.open) if (id.startsWith('more:') || (exists(id) && m.parse(id).kind !== 'sym')) openSet.add(id);
  const mustShow = (id: string): boolean => openSet.has(id) || keepSet.has(id);

  interface Child { id: string; ent?: Parameters<typeof m.cardOf>[0] }
  /** What each `+N more` node holds, filled in as its parent is laid out. */
  const folded = new Map<string, Child[]>();
  const childrenOf = (id: string): Child[] => {
    if (id.startsWith('more:')) return folded.get(id) ?? [];
    if (!exists(id)) return [];
    const node = m.parse(id);
    if (node.kind === 'sym') return [];
    return m.layout(node).cards.map((ent) => ({ id: ent.id, ent }));
  };

  const baseByPath = new Map<string, GraphSymbol[]>();
  const baseIn = (path: string): GraphSymbol[] => {
    let list = baseByPath.get(path);
    if (list === undefined) {
      list = [...s.base.symbols.values()].filter((x) => x.path === path).sort((a, b) => a.startLine - b.startLine);
      baseByPath.set(path, list);
    }
    return list;
  };
  const symbolPlace = (id: string): { line?: number; nest?: number; order?: number; gone?: boolean } => {
    if (!id.startsWith('sym:')) return {};
    const h = s.head.symbols.get(id);
    const nest = (x: GraphSymbol): number => x.qualifiedName.split('.').length - 1;
    if (h !== undefined) return { line: h.startLine, nest: nest(h), order: h.startLine };
    const b = s.base.symbols.get(id);
    if (b === undefined) return {};
    // The nearest symbol before it in base that is still in head: it goes just after that one.
    const before = baseIn(b.path).filter((x) => x.startLine <= b.startLine && x.id !== id && s.head.symbols.has(x.id)).at(-1);
    const order = before === undefined ? 0 : s.head.symbols.get(before.id)!.startLine + b.startLine / 1e6;
    return { line: b.startLine, nest: nest(b), order, gone: true };
  };
  const nodes: TreeNode[] = [];
  const add = (n: TreeNode): void => { nodes.push(n); };
  const fromCard = (c: Card, parent: string, kids: number): TreeNode => ({
    id: c.id, kind: c.kind === 'symbol' ? 'symbol' : c.kind, label: c.label, parent,
    open: c.kind !== 'symbol' && openSet.has(c.id), kept: keepSet.has(c.id),
    tone: c.tone, changes: c.changes, steps: c.steps, layers: c.layers,
    ...(c.lines !== undefined ? { lines: c.lines } : {}), ...(c.added !== undefined ? { added: c.added, removed: c.removed ?? 0 } : {}),
    ...(c.risk !== undefined ? { risk: c.risk } : {}),
    ...(c.desc !== undefined ? { desc: c.desc } : {}), childCount: kids, ...symbolPlace(c.id),
  });

  const rootKids = childrenOf('root');
  const rootCards = rootKids.map((c) => m.cardOf(c.ent!));
  add({
    id: 'root', kind: 'root', label: ROOT_LABEL, parent: null, open: true, kept: false,
    tone: rootCards.reduce<Tone>((t, c) => strongest(t, c.tone), 'faded'),
    changes: rootCards.reduce((n, c) => n + c.changes, 0), steps: m.viewSteps,
    layers: [...new Set(rootCards.flatMap((c) => c.layers))].sort((a, b) => a - b), childCount: rootKids.length,
  });

  // Breadth first, so a big level cannot starve the levels above it of room.
  const queue: string[] = ['root'];
  const visible = new Set<string>(['root']);
  for (let q = 0; q < queue.length; q++) {
    const parentId = queue[q]!;
    const kids = childrenOf(parentId);
    const room = MAX_NODES - nodes.length;
    let shown = kids;
    if (kids.length > room) {
      // Fold the tail into one `+N more` node, but never fold what is open or kept.
      const forced = kids.filter((c) => mustShow(c.id));
      // Keep room for the kept nodes deeper down and, if asked, for what a `+N more` node opens.
      const placed = new Set(forced.map((c) => c.id));
      const pending = [...keepSet].filter((id) => !visible.has(id) && !placed.has(id)).length;
      const k = Math.max(0, room - 1 - forced.length - pending - (openSet.has(`more:${parentId}`) ? MORE_ROOM : 0));
      const prefix = kids.slice(0, k);
      const inPrefix = new Set(prefix.map((c) => c.id));
      shown = room < 1 ? [] : [...prefix, ...forced.filter((c) => !inPrefix.has(c.id))];
    }
    const shownIds = new Set(shown.map((c) => c.id));
    const hidden = room < 1 ? [] : kids.filter((c) => !shownIds.has(c.id));
    for (const c of shown) {
      const childKids = c.ent ? childrenOf(c.id).length : 0;
      const node = fromCard(m.cardOf(c.ent!), parentId, childKids);
      add(node);
      visible.add(node.id);
      if (node.open) queue.push(node.id);
    }
    if (hidden.length > 0) {
      const id = `more:${parentId}`;
      folded.set(id, hidden);
      const cards = hidden.map((c) => m.cardOf(c.ent!));
      add({
        id, kind: 'more', label: `+${hidden.length} more`, parent: parentId, open: openSet.has(id), kept: false,
        tone: cards.reduce<Tone>((t, c) => strongest(t, c.tone), 'faded'), changes: cards.reduce((n, c) => n + c.changes, 0),
        steps: 0, layers: [...new Set(cards.flatMap((c) => c.layers))].sort((a, b) => a - b), childCount: hidden.length,
      });
      if (openSet.has(id)) queue.push(id);
    }
  }

  // Links: each end lifts to its deepest visible ancestor; pairs merge.
  const lifted = new Map<string, string | null>();
  const lift = (id: string): string | null => {
    const hit = lifted.get(id);
    if (hit !== undefined) return hit;
    const l = m.loc(id);
    let out: string | null = null;
    if (l) {
      const chain = m.chainOf(l.path).map((e) => e.id);
      if (l.sym !== undefined) chain.push(l.sym);
      for (let i = chain.length - 1; i >= 0 && out === null; i--) if (visible.has(chain[i]!)) out = chain[i]!;
    }
    lifted.set(id, out);
    return out;
  };
  interface Acc { src: string; dst: string; kinds: Record<LinkKind, number>; trust: Trust; names: Set<string>; flow: boolean }
  const acc = new Map<string, Acc>();
  m.walkEdges([s.head], true, (e) => {
    const src = lift(e.src);
    const dst = lift(e.dst);
    if (src === null || dst === null || src === dst) return;
    const k = `${src}\0${dst}`;
    let a = acc.get(k);
    if (!a) acc.set(k, a = { src, dst, kinds: { calls: 0, references: 0, imports: 0 }, trust: e.trust, names: new Set(), flow: false });
    a.kinds[e.kind]++;
    if (TRUST_RANK[e.trust] < TRUST_RANK[a.trust]) a.trust = e.trust;
    a.names.add(m.nameOf(e.dst));
    if (opts.flow === true && keepSet.has(e.src) && keepSet.has(e.dst)) a.flow = true;
  });
  const byText = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
  const links = [...acc.values()].map((a): TreeLink => ({
    src: a.src, dst: a.dst, count: a.kinds.calls + a.kinds.references + a.kinds.imports, kinds: a.kinds, trust: a.trust,
    names: [...a.names].sort(byText).slice(0, MAX_NAMES), flow: a.flow,
  })).sort((x, y) => byText(x.src, y.src) || byText(x.dst, y.dst));
  return { nodes, links };
}
