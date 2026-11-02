import type { CommitGraph } from '../graph/load.ts';
import type { Trust } from '../graph/types.ts';
import type { Repo } from '../git/repo.ts';

export interface TraceEdge { src: string; dst: string; trust: Trust }
export interface Clue { literal: string; hits: { path: string; line: number }[] }
export interface Gap { at: string; kind: 'unresolved-call' | 'no-callers'; name: string; path: string; line: number; clues: Clue[] }
export interface FlowPath { start: string; direction: 'forward' | 'backward'; nodes: string[]; edges: TraceEdge[]; gaps: Gap[] }

export function traceFlow(g: CommitGraph, start: string, direction: 'forward' | 'backward', maxDepth: number): FlowPath {
  const adj = direction === 'forward' ? g.out : g.in;
  const nodes: string[] = [start];
  const seen = new Set<string>(nodes);
  const edges: TraceEdge[] = [];
  const seenEdges = new Set<string>();
  let frontier = [start];
  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const e of adj.get(id) ?? []) {
        if (e.kind !== 'calls') continue;
        const key = `${e.src}>${e.dst}`;
        if (!seenEdges.has(key)) {
          seenEdges.add(key);
          edges.push({ src: e.src, dst: e.dst, trust: e.trust });
        }
        const other = direction === 'forward' ? e.dst : e.src;
        if (seen.has(other)) continue;
        seen.add(other);
        nodes.push(other);
        next.push(other);
      }
    }
    frontier = next;
  }

  const gaps: Gap[] = [];
  if (direction === 'forward') {
    for (const u of g.unresolved) {
      if (u.kind === 'call' && seen.has(u.src)) gaps.push({ at: u.src, kind: 'unresolved-call', name: u.name, path: u.path, line: u.line, clues: [] });
    }
  } else {
    for (const id of nodes) {
      const sym = g.symbols.get(id);
      if (!sym || (sym.kind !== 'function' && sym.kind !== 'method')) continue;
      if ((g.in.get(id) ?? []).some((e) => e.kind === 'calls')) continue;
      gaps.push({ at: id, kind: 'no-callers', name: sym.name, path: sym.path, line: sym.startLine, clues: [] });
    }
  }
  return { start, direction, nodes, edges, gaps };
}

const LITERAL = /(["'`])((?:\\.|(?!\1).){3,80})\1/g;

export async function addClues(repo: Repo, g: CommitGraph, path: FlowPath, maxHits = 10): Promise<FlowPath> {
  const blobs = new Map<string, string[]>(); // path -> lines
  const lines = async (p: string): Promise<string[]> => {
    const cached = blobs.get(p);
    if (cached) return cached;
    const file = g.files.find((f) => f.path === p);
    let text = '';
    if (file) for await (const b of repo.readBlobs([file.blobSha])) text = b.content.toString('utf8');
    const split = text.split('\n');
    blobs.set(p, split);
    return split;
  };
  const gaps: Gap[] = [];
  for (const gap of path.gaps) {
    const src = (await lines(gap.path))[gap.line - 1] ?? '';
    const literals = [...new Set([...src.matchAll(LITERAL)].map((m) => m[2]!))];
    const clues: Clue[] = [];
    for (const literal of literals) {
      // Over-fetch by one hit so excluding the gap's own line still leaves up to maxHits.
      const hits = (await repo.grep(g.commit, literal, maxHits + 1))
        .filter((h) => !(h.path === gap.path && h.line === gap.line))
        .slice(0, maxHits);
      clues.push({ literal, hits });
    }
    gaps.push({ ...gap, clues });
  }
  return { ...path, gaps };
}
