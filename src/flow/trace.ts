import type { CommitGraph } from '../graph/load.ts';
import type { Trust, UnresolvedRef } from '../graph/types.ts';
import type { Repo } from '../git/repo.ts';
import { family, SELF_RECEIVERS } from '../index/resolve.ts';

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
    const { famOf, defined, methods, unresolvedBySrc } = gapIndex(g);
    const seenGaps = new Set<string>();
    for (const u of [...seen].flatMap((id) => unresolvedBySrc.get(id) ?? [])) {
      if (u.kind !== 'call') continue;
      const name = `${famOf.get(u.path) ?? ''}\0${u.name}`;
      if (!defined.has(name)) continue;
      const onValue = u.member && !SELF_RECEIVERS.has((u.receiver ?? '?').split('.')[0]!);
      if (onValue && !methods.has(name)) continue;
      const key = `${u.src}\0${u.name}\0${u.line}`;
      if (seenGaps.has(key)) continue;
      seenGaps.add(key);
      gaps.push({ at: u.src, kind: 'unresolved-call', name: u.name, path: u.path, line: u.line, clues: [] });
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
const MAX_LITERALS = 20;
type Hit = { path: string; line: number };

/** String-literal clues for each gap, from one batched `git grep` over at most 20 distinct literals. */
interface GapIndex { famOf: Map<string, string | null>; defined: Set<string>; methods: Set<string>; unresolvedBySrc: Map<string, UnresolvedRef[]> }
const gapIndexes = new WeakMap<CommitGraph, GapIndex>();

/**
 * Built once per graph. Only a name that is defined in this commit, in the same language, but could not be pinned
 * to one definition is a lost thread; calls into builtins and libraries are not. A member call on a value
 * (`resp.get()`) is a lost thread only when that language defines a method of that name: otherwise it is a library
 * or builtin method.
 */
function gapIndex(g: CommitGraph): GapIndex {
  const hit = gapIndexes.get(g);
  if (hit) return hit;
  const famOf = new Map(g.files.map((f) => [f.path, f.lang === null ? null : family(f.lang)]));
  const defined = new Set<string>();
  const methods = new Set<string>();
  for (const s of g.symbols.values()) {
    const fam = famOf.get(s.path);
    if (fam == null) continue;
    defined.add(`${fam}\0${s.name}`);
    if (s.kind === 'method' || (s.kind === 'function' && s.qualifiedName.includes('.'))) methods.add(`${fam}\0${s.name}`);
  }
  const unresolvedBySrc = new Map<string, UnresolvedRef[]>();
  for (const u of g.unresolved) {
    const list = unresolvedBySrc.get(u.src);
    if (list) list.push(u); else unresolvedBySrc.set(u.src, [u]);
  }
  const index = { famOf, defined, methods, unresolvedBySrc };
  gapIndexes.set(g, index);
  return index;
}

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
  const literalsOf = new Map<Gap, string[]>();
  const wanted: string[] = [];
  for (const gap of path.gaps) {
    const src = (await lines(gap.path))[gap.line - 1] ?? '';
    const found = [...new Set([...src.matchAll(LITERAL)].map((m) => m[2]!))];
    literalsOf.set(gap, found);
    for (const l of found) if (!wanted.includes(l) && wanted.length < MAX_LITERALS) wanted.push(l);
  }
  // Over-fetch so excluding each gap's own line still leaves up to maxHits.
  const hitsOf: Map<string, Hit[]> = wanted.length > 0 ? await repo.grepMany(g.commit, wanted, maxHits + path.gaps.length) : new Map();
  const gaps: Gap[] = path.gaps.map((gap) => ({
    ...gap,
    clues: (literalsOf.get(gap) ?? []).filter((l) => hitsOf.has(l)).map((literal) => ({
      literal,
      hits: (hitsOf.get(literal) ?? [])
        .filter((h) => !(h.path === gap.path && h.line === gap.line))
        .slice(0, maxHits),
    })),
  }));
  return { ...path, gaps };
}
