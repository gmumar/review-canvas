import type { GraphSymbol, Trust } from '../graph/types.ts';
import type { ReviewSession } from '../session/session.ts';
import { strongest, TRUST_RANK, type LayerMode, type Tone } from './graph-view.ts';
import { languageForPath, loadLanguage } from '../lang/registry.ts';
import { fileOutline, type Outline } from '../index/outline.ts';
import type { LanguageId } from '../graph/types.ts';
import { makeModel, type Card, type Scope } from './screen.ts';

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

const outlines = new Map<string, Promise<Outline>>();
/** The outline of one blob, cached by its sha (a blob's outline never changes). */
function outlineOf(s: ReviewSession, lang: LanguageId, sha: string, syms: { startLine: number; endLine: number }[]): Promise<Outline> {
  let p = outlines.get(sha);
  if (!p) {
    p = (async () => {
      let text = '';
      for await (const b of s.repo.readBlobs([sha])) text = b.content.toString('utf8');
      return fileOutline(await loadLanguage(lang), text, syms);
    })();
    outlines.set(sha, p);
    p.catch(() => { outlines.delete(sha); });
  }
  return p;
}

/** Sorts after any line number: where "other lines" sits among a file's rows. */
export const OTHER_LAST = 1e9;

export interface RestSets { head: number[]; base: number[] }
/**
 * The lines of a file's `imports` row and `other lines` row, on each side (1-based, sorted). Lines changed inside no
 * symbol (comments, blank lines too) are never lost: they count as other lines. Null for a file we cannot outline.
 */
export async function restSets(s: ReviewSession, path: string, changed: { added: number[]; removed: number[] }): Promise<Record<'imports' | 'other', RestSets> | null> {
  const lang = languageForPath(path);
  if (lang === null || s.repo === undefined) return null;
  const headFile = s.head.files.find((f) => f.path === path);
  const baseFile = s.base.files.find((f) => f.path === path);
  const symsOf = (g: typeof s.head): { startLine: number; endLine: number }[] => [...g.symbols.values()].filter((x) => x.path === path);
  // Only files the indexer parsed: one it skipped (too large, binary) must not be parsed here instead.
  const head = headFile?.status === 'parsed' ? await outlineOf(s, lang, headFile.blobSha, symsOf(s.head)) : null;
  const base = baseFile?.status === 'parsed' ? await outlineOf(s, lang, baseFile.blobSha, symsOf(s.base)) : null;
  const side = (o: Outline | null, nos: number[], syms: typeof s.head): Record<'imports' | 'other', number[]> => {
    if (o === null) return { imports: [], other: [] };
    const imp = new Set(o.imports);
    const sym = symsOf(syms);
    const inSym = (n: number): boolean => sym.some((x) => n >= x.startLine && n <= x.endLine);
    const sort = (xs: number[]): number[] => [...new Set(xs)].sort((x, y) => x - y);
    return {
      imports: sort([...o.imports, ...nos.filter((n) => imp.has(n))]),
      other: sort([...o.other, ...nos.filter((n) => !imp.has(n) && !inSym(n))]),
    };
  };
  const h = side(head, changed.added, s.head);
  const b = side(base, changed.removed, s.base);
  return { imports: { head: h.imports, base: b.imports }, other: { head: h.other, base: b.other } };
}

/** Room kept free for the children of an opened `+N more` node. */
const MORE_ROOM = 100;

/**
 * The visible part of the whole tree: the root's children, plus the children of every open node.
 * A node is open when it is in `open` or is an ancestor of a `keep` id, or when it is the only folder or file in an
 * open box (one card alone is nothing to choose between). Ids that do not exist are ignored.
 * `scope` 'changes' (the default) leaves out folders and files nothing changed in; 'all' shows every one.
 */
export async function buildTree(s: ReviewSession, opts: { open: string[]; keep: string[]; layers: LayerMode; flow?: boolean; scope?: Scope }): Promise<Tree> {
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
  /** Folders and files that nothing changed in (tone faded, no changes, no steps), by id. */
  const idle = new Map<string, boolean>();
  let ends: Set<string> | undefined;
  /** Ids (and their folders) at either end of an edge that touches a changed symbol. */
  const linkEnds = (): Set<string> => {
    if (ends) return ends;
    ends = new Set();
    const changed = new Set(s.analysis.changed);
    m.walkEdges([s.head], true, (e) => {
      if (!changed.has(e.src) && !changed.has(e.dst)) return;
      for (const id of [e.src, e.dst]) {
        const l = m.loc(id);
        if (l) for (const x of m.chainOf(l.path)) ends!.add(x.id);
      }
    });
    return ends;
  };
  const childrenOf = (id: string): Child[] => {
    if (id.startsWith('more:')) return folded.get(id) ?? [];
    if (!exists(id)) return [];
    const node = m.parse(id);
    if (node.kind === 'sym') return [];
    const all = m.layout(node).cards.map((ent) => ({ id: ent.id, ent }));
    // Drop what nothing changed in, unless it is open, kept or at the end of a link. A folder that is itself unchanged
    // (opened on purpose) keeps all its children. Symbols inside a file stay: they give context.
    if (opts.scope === 'all' || idle.get(id) === true) return all;
    return all.filter((c) => {
      const card = m.cardOf(c.ent!);
      const isIdle = card.tone === 'faded' && card.changes === 0 && card.steps === 0;
      idle.set(c.id, isIdle);
      return c.ent!.kind === 'symbol' || !isIdle || mustShow(c.id) || linkEnds().has(c.id);
    });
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
  const restRows = async (path: string): Promise<Omit<TreeNode, 'parent'>[]> => {
    const sets = await restSets(s, path, m.changedLines(path));
    if (sets === null) return [];
    const { added, removed } = m.changedLines(path);
    const rows: Omit<TreeNode, 'parent'>[] = [];
    for (const part of ['imports', 'other'] as const) {
      const { head, base } = sets[part];
      const a = added.filter((n) => head.includes(n)).length;
      const r = removed.filter((n) => base.includes(n)).length;
      if (head.length === 0 && a + r === 0) continue;
      // Imports keep their first line. Other lines are scattered, so they show no line and sit after every symbol.
      rows.push({
        id: `rest:${part}:${path}`, kind: 'symbol', label: part === 'imports' ? 'imports' : 'other lines', open: false, kept: false,
        tone: a + r > 0 ? 'changed' : 'faded', changes: a + r > 0 ? 1 : 0, steps: 0, layers: [], added: a, removed: r, childCount: 0,
        order: part === 'imports' ? head[0] ?? 0 : OTHER_LAST, nest: 0, ...(part === 'imports' && head.length > 0 ? { line: head[0]! } : {}),
      });
    }
    return rows;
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
    id: 'root', kind: 'root', label: opts.scope === 'all' ? 'All code' : ROOT_LABEL, parent: null, open: true, kept: false,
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
    // A lone folder or file opens by itself: the reader lands on what is inside it.
    const lone = shown.length === 1 && hidden.length === 0 ? shown[0]! : null;
    // Not a file with no functions: it would open to an empty box (its diff is in the drawer instead).
    if (lone !== null && lone.ent !== undefined && lone.ent.kind !== 'symbol' && childrenOf(lone.id).length > 0) openSet.add(lone.id);
    for (const c of shown) {
      const childKids = c.ent ? childrenOf(c.id).length : 0;
      const node = fromCard(m.cardOf(c.ent!), parentId, childKids);
      add(node);
      visible.add(node.id);
      if (node.open) queue.push(node.id);
    }
    // An open file always gets a row for its imports and one for its other top-level code, so every line can be reached.
    // Each opens only its own lines in the drawer.
    if (parentId.startsWith('file:') && room > shown.length) for (const r of await restRows(parentId.slice(5))) add({ ...r, parent: parentId });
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
