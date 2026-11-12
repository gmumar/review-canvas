import type { TreeDto, TreeLink, TreeNode } from '../api.ts';

/**
 * `hidden`: `collapsed` for a hidden box drawn as a closed stub, `kept` for a hidden box left open because it holds
 * something the current step or trace is about. `hiddenLinks`: how many links of a visible box lead to hidden boxes.
 */
export type ShownNode = TreeNode & { hidden?: 'collapsed' | 'kept'; hiddenLinks?: number; inHidden?: boolean };
/** `toHidden`: a link that stays only because its hidden end holds the current step or trace; drawn faint and dotted. */
export type ShownLink = TreeLink & { toHidden?: boolean };
export interface ShownTree { nodes: ShownNode[]; links: ShownLink[] }

/**
 * The tree as the canvas draws it with some boxes hidden. A hidden box stays as a closed stub and everything inside
 * it goes; links to or from it (or anything inside it) are dropped, and their count is added to the visible end.
 * A hidden box that holds a kept id (or is kept) stays open with its links, so a step or trace never loses code.
 */
export function applyHidden(tree: TreeDto, hidden: ReadonlySet<string>, keep: readonly string[]): ShownTree {
  const byId = new Map(tree.nodes.map((n) => [n.id, n]));
  const hid = [...hidden].filter((id) => byId.has(id));
  if (hid.length === 0) return tree;
  const parentOf = (id: string): string | null => byId.get(id)?.parent ?? null;

  const holdsKept = new Set<string>();
  for (const k of keep) for (let a: string | null = k; a !== null; a = parentOf(a)) if (byId.has(a)) holdsKept.add(a);
  const collapsed = new Set(hid.filter((id) => !holdsKept.has(id)));
  const kept = new Set(hid.filter((id) => holdsKept.has(id)));

  /** The outermost collapsed box holding `id` (itself included), or null. */
  const stubOf = (id: string): string | null => {
    let found: string | null = null;
    for (let a: string | null = id; a !== null; a = parentOf(a)) if (collapsed.has(a)) found = a;
    return found;
  };

  /** Inside (or itself) a hidden box kept open for the current step or trace. */
  const inKept = (id: string): boolean => { for (let a: string | null = id; a !== null; a = parentOf(a)) if (kept.has(a)) return true; return false; };

  const counts = new Map<string, number>();
  const links: ShownLink[] = [];
  for (const l of tree.links) {
    const s = stubOf(l.src); const d = stubOf(l.dst);
    if (s === null && d === null) { links.push(inKept(l.src) || inKept(l.dst) ? { ...l, toHidden: true } : l); continue; }
    if (s === null) counts.set(l.src, (counts.get(l.src) ?? 0) + l.count);
    if (d === null) counts.set(l.dst, (counts.get(l.dst) ?? 0) + l.count);
  }

  const nodes: ShownNode[] = [];
  for (const n of tree.nodes) {
    const stub = stubOf(n.id);
    if (stub !== null && stub !== n.id) continue;
    const extra: Partial<ShownNode> = {};
    if (stub === n.id) Object.assign(extra, { open: false, hidden: 'collapsed' });
    else if (kept.has(n.id)) extra.hidden = 'kept';
    else if (inKept(n.id)) extra.inHidden = true;
    const c = counts.get(n.id);
    if (c !== undefined) extra.hiddenLinks = c;
    nodes.push(Object.keys(extra).length === 0 ? n : { ...n, ...extra });
  }
  return { nodes, links };
}
