import type { TreeDto, TreeLink, TreeNode } from '../api.ts';
import type { EdgeLook } from './edge-focus.ts';

/**
 * `hidden`: `collapsed` for a hidden box drawn as a closed stub, `kept` for a hidden box left open because it holds
 * something the current step or trace is about. `hiddenLinks`: how many links of a visible box lead to hidden boxes.
 */
export type ShownNode = TreeNode & { hidden?: 'collapsed' | 'kept'; hiddenLinks?: number; inHidden?: boolean };
/** `hiddenEnd`: which end of the link is hidden; the canvas draws only a short stub from the visible end. */
export type ShownLink = TreeLink & { hiddenEnd?: 'src' | 'dst' };
export interface ShownTree { nodes: ShownNode[]; links: ShownLink[] }

/**
 * The tree as the canvas draws it with some boxes hidden. A hidden box stays as a closed stub and everything inside
 * it goes; links to or from it (or anything inside it) end at the stub, one per pair, marked with the hidden end, and
 * their count is added to the visible end. A hidden box that holds a kept id (or is kept) stays open so a step or
 * trace never loses code: trace links stay whole, other links touching it become stubs.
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
  const stubs = new Map<string, ShownLink>();
  const addStub = (l: TreeLink, src: string, dst: string, hiddenEnd: 'src' | 'dst'): void => {
    const visible = hiddenEnd === 'dst' ? src : dst;
    counts.set(visible, (counts.get(visible) ?? 0) + l.count);
    const key = `${src}\0${dst}`;
    const prev = stubs.get(key);
    if (prev) { prev.count += l.count; return; }
    const stub: ShownLink = { ...l, src, dst, hiddenEnd, flow: false };
    stubs.set(key, stub);
    links.push(stub);
  };
  for (const l of tree.links) {
    const s = stubOf(l.src); const d = stubOf(l.dst);
    if (s !== null && d !== null) continue;
    if (s !== null) { addStub(l, s, l.dst, 'src'); continue; }
    if (d !== null) { addStub(l, l.src, d, 'dst'); continue; }
    // Kept-open hidden boxes: the trace stays whole; other links touching them become stubs, and links within them go.
    const ks = inKept(l.src); const kd = inKept(l.dst);
    if (l.flow || (!ks && !kd)) links.push(l);
    else if (ks && kd) continue;
    else addStub(l, l.src, l.dst, ks ? 'src' : 'dst');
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

/**
 * Whether a link is drawn bright. A link to a hidden card lights up only for the pointer (its box or itself hovered),
 * not because it touches the clicked or kept boxes: otherwise it looks like any other unlit link.
 */
export function linkBright(look: EdgeLook | undefined, toHidden: boolean): boolean {
  if (look === undefined || !look.bright) return false;
  return !toHidden || look.force;
}
