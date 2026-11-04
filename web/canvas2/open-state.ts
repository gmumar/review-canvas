import { MAX_IDS, type Route } from '../router.ts';

/** The part of a tree node the click rules need. */
export interface OpenNode { id: string; parent: string | null; open: boolean }

const uniq = (ids: string[]): string[] => [...new Set(ids)];
const parents = (nodes: OpenNode[]): Map<string, string | null> => new Map(nodes.map((n) => [n.id, n.parent]));

/** Ids from the root's child down to `id`, not counting the root. */
function path(by: Map<string, string | null>, id: string): string[] {
  const out: string[] = [];
  for (let at: string | null | undefined = id; at != null && at !== 'root'; at = by.get(at)) out.push(at);
  return out.reverse();
}

/** `id` and everything below it in the tree. */
function subtree(nodes: OpenNode[], id: string): Set<string> {
  const out = new Set([id]);
  // Nodes arrive parent-first, but do not rely on it.
  for (let grew = true; grew;) {
    grew = false;
    for (const n of nodes) if (n.parent !== null && out.has(n.parent) && !out.has(n.id)) { out.add(n.id); grew = true; }
  }
  return out;
}

const close = (v: Route, nodes: OpenNode[], id: string, parent: string | null): Route => {
  const gone = subtree(nodes, id);
  return { open: v.open.filter((o) => !gone.has(o)), keep: v.keep.filter((k) => !gone.has(k)), at: parent === 'root' ? null : parent };
};

/**
 * A click on a box. A closed box opens, its siblings (and their subtrees) close, and the path to it stays open.
 * Kept boxes stay open because their ancestors are open by the keep rule. An open box closes.
 * A `+N more` box only opens: it is not a box to switch between.
 */
export function clickBox(v: Route, nodes: OpenNode[], id: string): Route {
  const node = nodes.find((n) => n.id === id);
  if (node === undefined || node.id === 'root') return v;
  if (node.open) return close(v, nodes, id, node.parent);
  const by = parents(nodes);
  const sibs = node.id.startsWith('more:') ? new Set<string>() : new Set(nodes.filter((n) => n.parent === node.parent && n.id !== id).flatMap((n) => [...subtree(nodes, n.id)]));
  return { open: uniq([...v.open.filter((o) => !sibs.has(o)), ...path(by, id)]), keep: v.keep, at: id, ...(v.trace === true ? { trace: true } : {}) };
}

/** A crumb click: everything below `id` collapses, kept boxes included. The root crumb collapses everything. */
export function collapseTo(v: Route, nodes: OpenNode[], id: string): Route {
  if (id === 'root') return { open: [], keep: [], at: null };
  const below = subtree(nodes, id);
  below.delete(id);
  return { open: v.open.filter((o) => !below.has(o)), keep: v.keep.filter((k) => !below.has(k)), at: id };
}

/**
 * A click on a function: the keep set becomes it and its direct callers and callees (at most `MAX_IDS`, the function
 * first). What earlier clicks kept is let go, so only the function now in view is lit.
 */
export function keepFunction(v: Route, id: string, neighbours: string[]): Route {
  return { ...v, keep: uniq([id, ...neighbours]).slice(0, MAX_IDS), at: id, trace: false };
}

/** Replaces the keep set (a step, or with `trace` a trace, whose links then animate). */
export const setKeep = (v: Route, ids: string[], trace = false): Route => ({ ...v, keep: uniq(ids).slice(0, MAX_IDS), trace });

/** Esc with no drawer open: the keep set clears first, then the deepest open box closes. Null when there is nothing to do. */
export function escape(v: Route, nodes: OpenNode[]): Route | null {
  if (v.keep.length > 0) return { ...v, keep: [], trace: false };
  const by = parents(nodes);
  const open = nodes.filter((n) => n.open && n.id !== 'root' && v.open.includes(n.id));
  if (open.length === 0) return null;
  const depth = (id: string): number => path(by, id).length;
  const deepest = open.reduce((a, b) => (depth(b.id) > depth(a.id) ? b : a));
  return close(v, nodes, deepest.id, deepest.parent);
}
