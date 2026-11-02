import type { SymbolChange } from '../diff/symbols.ts';
import type { FlowPath, TraceEdge } from './trace.ts';

export type DiffState = 'added' | 'removed' | 'same';
export interface FlowDiff { nodes: { id: string; state: DiffState }[]; edges: (TraceEdge & { state: DiffState })[] }

/** baseId -> id for symbols that moved or were renamed. */
export function idMapFrom(changes: SymbolChange[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const c of changes) {
    if ((c.kind === 'moved' || c.kind === 'renamed') && c.baseId) m.set(c.baseId, c.id);
  }
  return m;
}

const stateOf = (inBefore: boolean, inAfter: boolean): DiffState => (inBefore && inAfter ? 'same' : inAfter ? 'added' : 'removed');

export function compareFlows(before: FlowPath, after: FlowPath, idMap: Map<string, string>): FlowDiff {
  const map = (id: string): string => idMap.get(id) ?? id;
  const beforeNodes = new Set(before.nodes.map(map));
  const afterNodes = new Set(after.nodes);
  const nodes = [...new Set([...beforeNodes, ...afterNodes])]
    .sort()
    .map((id) => ({ id, state: stateOf(beforeNodes.has(id), afterNodes.has(id)) }));

  const key = (src: string, dst: string): string => `${src}\u0000${dst}`;
  const beforeEdges = new Map<string, TraceEdge>();
  for (const e of before.edges) beforeEdges.set(key(map(e.src), map(e.dst)), { ...e, src: map(e.src), dst: map(e.dst) });
  const afterEdges = new Map<string, TraceEdge>();
  for (const e of after.edges) afterEdges.set(key(e.src, e.dst), e);
  const edges = [...new Set([...beforeEdges.keys(), ...afterEdges.keys()])]
    .sort()
    .map((k) => ({ ...(afterEdges.get(k) ?? beforeEdges.get(k)!), state: stateOf(beforeEdges.has(k), afterEdges.has(k)) }));
  return { nodes, edges };
}
