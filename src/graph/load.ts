import { getSymbols } from '../index/indexer.ts';
import type { Store } from '../store/store.ts';
import type { CommitFile, Edge, GraphSymbol, UnresolvedRef } from './types.ts';

export interface CommitGraph {
  commit: string;
  files: CommitFile[];
  symbols: Map<string, GraphSymbol>;
  out: Map<string, Edge[]>;
  in: Map<string, Edge[]>;
  unresolved: UnresolvedRef[];
}

export function loadGraph(store: Store, commit: string): CommitGraph {
  if (!store.hasCommit(commit)) throw new Error(`commit not indexed: ${commit}`);
  const symbols = new Map<string, GraphSymbol>();
  for (const s of getSymbols(store, commit)) symbols.set(s.id, s);
  const out = new Map<string, Edge[]>();
  const into = new Map<string, Edge[]>();
  const push = (m: Map<string, Edge[]>, k: string, e: Edge): void => {
    const list = m.get(k);
    if (list) list.push(e);
    else m.set(k, [e]);
  };
  for (const e of store.getEdges(commit)) {
    push(out, e.src, e);
    push(into, e.dst, e);
  }
  return { commit, files: store.getCommitFiles(commit), symbols, out, in: into, unresolved: store.getUnresolved(commit) };
}

/** Nodes within `hops` of the seeds over calls/references edges (either direction), id -> hop. Seeds excluded. */
export function neighbours(g: CommitGraph, seeds: Iterable<string>, hops: number): Map<string, number> {
  const seen = new Set<string>(seeds);
  const result = new Map<string, number>();
  let frontier = [...seen];
  for (let hop = 1; hop <= hops && frontier.length > 0; hop++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const e of g.out.get(id) ?? []) visit(e, e.dst);
      for (const e of g.in.get(id) ?? []) visit(e, e.src);
    }
    frontier = next;

    function visit(e: Edge, other: string): void {
      if ((e.kind !== 'calls' && e.kind !== 'references') || seen.has(other)) return;
      seen.add(other);
      result.set(other, hop);
      next.push(other);
    }
  }
  return result;
}
