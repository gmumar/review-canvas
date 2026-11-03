import type { FlowPathDto, Trust } from '../api.ts';
import { pathOfSymbol } from '../flow/flow-state.ts';

/** `from` is the node this one was reached from (null for the start). */
export interface ChainNode { id: string; label: string; file: string; changed: boolean; trust: Trust; from: string | null }

const FLOW_PREFIX = 'flow:';
/** The symbol id of a `flow:<sym id>` route target, or null for any other target. */
export const flowId = (at: string): string | null => (at.startsWith(FLOW_PREFIX) ? at.slice(FLOW_PREFIX.length) : null);

/** `parse_document()` for `sym:<path>#parse_document:function`; classes and the like keep the bare name. */
export function labelOfSymbol(id: string): string {
  const rest = id.replace(/^sym:/, '');
  const hash = rest.indexOf('#');
  const tail = hash < 0 ? rest : rest.slice(hash + 1);
  const colon = tail.lastIndexOf(':');
  const kind = colon < 0 ? '' : tail.slice(colon + 1).replace(/~\d+$/, '');
  const name = colon < 0 ? tail : tail.slice(0, colon);
  return kind === 'function' || kind === 'method' ? `${name}()` : name;
}

/**
 * The path's nodes in reading order: the main chain first (from `start`, always taking the first unseen neighbour in
 * the trace's direction), then the nodes that branched off it, in breadth-first order. Nodes no edge reaches come last.
 * `changed` holds the ids to mark as changed; a node's trust is that of the edge it was first reached by.
 */
export function chainOf(path: FlowPathDto, changed: ReadonlySet<string> = new Set()): ChainNode[] {
  const fwd = path.direction === 'forward';
  const next = new Map<string, { to: string; trust: Trust }[]>();
  for (const e of path.edges) {
    const [from, to] = fwd ? [e.src, e.dst] : [e.dst, e.src];
    const list = next.get(from) ?? [];
    list.push({ to, trust: e.trust });
    next.set(from, list);
  }
  const trustOf = new Map<string, Trust>([[path.start, 'certain']]);
  const parent = new Map<string, string>();
  const order: string[] = [];
  const seen = new Set<string>();
  const take = (id: string, trust: Trust, from?: string): void => {
    seen.add(id); order.push(id); trustOf.set(id, trustOf.get(id) ?? trust);
    if (from !== undefined) parent.set(id, from);
  };

  take(path.start, 'certain');
  for (let at = path.start, step = next.get(at)?.find((n) => !seen.has(n.to)); step; step = next.get(at)?.find((n) => !seen.has(n.to))) {
    take(step.to, step.trust, at);
    at = step.to;
  }
  for (let i = 0; i < order.length; i++) {
    for (const n of next.get(order[i]!) ?? []) if (!seen.has(n.to)) take(n.to, n.trust, order[i]!);
  }
  for (const id of path.nodes) if (!seen.has(id)) take(id, 'certain');

  return order.map((id) => ({ id, label: labelOfSymbol(id), file: pathOfSymbol(id), changed: changed.has(id), trust: trustOf.get(id) ?? 'certain', from: parent.get(id) ?? null }));
}

/** Which version the flow screen opens on: Before when After has nothing past the start but Before has more (a removed function). */
export function defaultView(cmp: { before: FlowPathDto; after: FlowPathDto }): 'before' | 'after' {
  return cmp.after.nodes.length <= 1 && cmp.before.nodes.length > 1 ? 'before' : 'after';
}

export interface ShownNode extends ChainNode {
  /** The id to open and to highlight (a head id), or null when the function no longer exists. */
  head: string | null;
}
/** The chain with each node's head id: the Before view holds base ids, which `headIds` maps (renames, moves). */
export function withHeadIds(chain: ChainNode[], headIds: Record<string, string> | null): ShownNode[] {
  return chain.map((n) => ({ ...n, head: headIds === null ? n.id : headIds[n.id] ?? null }));
}
