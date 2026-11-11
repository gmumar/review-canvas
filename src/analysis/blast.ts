import type { CommitGraph } from '../graph/load.ts';
import type { GraphSymbol, Trust } from '../graph/types.ts';

/**
 * An unchanged caller that may break: `depth` 1 calls the function directly; `via` is the caller one hop closer to it.
 * `trust` is the weakest link on the way (a name-only match such as `x.save()` is 'likely').
 */
export interface BlastHit { id: string; name: string; path: string; depth: number; via: string; trust: Trust }
export interface BlastRadius { hits: BlastHit[]; more: number }

const MAX_DEPTH = 3;
const MAX_HITS = 40;
const RANK: Record<Trust, number> = { ai: 0, likely: 1, certain: 2 };
const weaker = (a: Trust, b: Trust): Trust => (RANK[a] <= RANK[b] ? a : b);

/**
 * Code that calls or references `id`, up to `maxDepth` hops back, that the stack did not change: what a change to `id`
 * may break without the diff showing it. Changed callers are walked through but not listed (they are in the review).
 * Symbols `skip` says yes to (tests) are left out. Nearest first, then surer links, then by path and name.
 */
export function blastRadius(
  g: CommitGraph, id: string, changed: ReadonlySet<string>,
  skip: (s: GraphSymbol) => boolean = () => false, maxDepth = MAX_DEPTH, cap = MAX_HITS,
): BlastRadius {
  if (!g.symbols.has(id)) return { hits: [], more: 0 };
  const seen = new Set([id]);
  const trustOf = new Map<string, Trust>([[id, 'certain']]);
  const hits: BlastHit[] = [];
  let frontier = [id];
  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
    const next: string[] = [];
    const found: BlastHit[] = [];
    for (const at of frontier) {
      for (const e of g.in.get(at) ?? []) {
        if ((e.kind !== 'calls' && e.kind !== 'references') || seen.has(e.src)) continue;
        seen.add(e.src);
        const s = g.symbols.get(e.src);
        if (s === undefined || skip(s)) continue;
        const trust = weaker(trustOf.get(at) ?? 'certain', e.trust);
        trustOf.set(e.src, trust);
        next.push(e.src);
        if (!changed.has(e.src)) found.push({ id: e.src, name: s.qualifiedName, path: s.path, depth, via: at, trust });
      }
    }
    found.sort((a, b) => RANK[b.trust] - RANK[a.trust] || a.path.localeCompare(b.path) || a.name.localeCompare(b.name));
    hits.push(...found);
    frontier = next;
  }
  return { hits: hits.slice(0, cap), more: Math.max(0, hits.length - cap) };
}
