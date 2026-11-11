import { expect, test } from 'vitest';
import { blastRadius } from '../../src/analysis/blast.ts';
import type { CommitGraph } from '../../src/graph/load.ts';
import type { Edge, GraphSymbol } from '../../src/graph/types.ts';

const sym = (name: string, path = 'a.ts'): GraphSymbol => ({
  id: `sym:${path}#${name}:function`, path, name, qualifiedName: name, kind: 'function', ordinal: 0, startLine: 1, endLine: 2,
  hasChildren: false, textHash: '', tokensHash: '', codeHash: '', codeTokens: 0,
});
/** `calls` is caller -> callee names. */
function graph(names: string[], calls: [string, string][], kind: Edge['kind'] = 'calls', likely: string[] = []): CommitGraph {
  const symbols = new Map(names.map((n) => { const s = sym(n, n.startsWith('t_') ? 'test/a.test.ts' : 'a.ts'); return [s.id, s]; }));
  const id = (n: string): string => [...symbols.values()].find((s) => s.name === n)!.id;
  const out = new Map<string, Edge[]>(); const into = new Map<string, Edge[]>();
  for (const [a, b] of calls) {
    const e: Edge = { src: id(a), dst: id(b), kind, trust: likely.includes(a) ? 'likely' : 'certain', source: 'ast' };
    out.set(e.src, [...(out.get(e.src) ?? []), e]); into.set(e.dst, [...(into.get(e.dst) ?? []), e]);
  }
  return { commit: 'x', files: [], symbols, out, in: into, unresolved: [] };
}
const ID = (n: string, path = 'a.ts'): string => `sym:${path}#${n}:function`;

test('lists unchanged callers nearest first, walking through changed ones', () => {
  // f <- g (changed) <- h ; f <- k ; h <- top
  const g = graph(['f', 'g', 'h', 'k', 'top'], [['g', 'f'], ['h', 'g'], ['k', 'f'], ['top', 'h']]);
  const r = blastRadius(g, ID('f'), new Set([ID('f'), ID('g')]));
  expect(r.hits.map((h) => [h.name, h.depth, h.via])).toEqual([['k', 1, ID('f')], ['h', 2, ID('g')], ['top', 3, ID('h')]]);
  expect(r.more).toBe(0);
});

test('stops at the depth limit, skips tests, ignores imports and cycles', () => {
  const g = graph(['f', 'a', 'b', 'c', 'd', 't_f'], [['a', 'f'], ['b', 'a'], ['c', 'b'], ['d', 'c'], ['t_f', 'f'], ['f', 'a']]);
  const r = blastRadius(g, ID('f'), new Set([ID('f')]), (s) => s.path.startsWith('test/'));
  expect(r.hits.map((h) => h.name)).toEqual(['a', 'b', 'c']);
  expect(blastRadius(graph(['f', 'a'], [['a', 'f']], 'imports'), ID('f'), new Set()).hits).toEqual([]);
});

test('caps the list and counts the rest; unknown ids are empty', () => {
  const names = ['f', ...Array.from({ length: 5 }, (_, i) => `c${i}`)];
  const g = graph(names, names.slice(1).map((n) => [n, 'f'] as [string, string]));
  expect(blastRadius(g, ID('f'), new Set(), undefined, 3, 2)).toMatchObject({ more: 3 });
  expect(blastRadius(g, 'sym:nope', new Set())).toEqual({ hits: [], more: 0 });
});

test('a name-only link makes it and everything past it likely; certain ones list first', () => {
  // f <- m (likely) <- top ; f <- z
  const g = graph(['f', 'm', 'top', 'z'], [['m', 'f'], ['top', 'm'], ['z', 'f']], 'calls', ['m']);
  const r = blastRadius(g, ID('f'), new Set([ID('f')]));
  expect(r.hits.map((h) => [h.name, h.trust])).toEqual([['z', 'certain'], ['m', 'likely'], ['top', 'likely']]);
});
