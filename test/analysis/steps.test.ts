import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/config/config.ts';
import type { CommitGraph } from '../../src/graph/load.ts';
import type { Edge, GraphSymbol } from '../../src/graph/types.ts';
import type { ChangeGroup, ChangeItem } from '../../src/analysis/groups.ts';
import { flowOrder, largeSymbolRanges, splitGroups } from '../../src/analysis/steps.ts';
import { symbolBlocks } from '../../src/index/extract.ts';
import { afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRepo } from '../../src/git/repo.ts';
import { indexCommit } from '../../src/index/indexer.ts';
import { loadGraph } from '../../src/graph/load.ts';
import { openStore } from '../../src/store/store.ts';
import { makeRepo } from '../helpers/repo.ts';
import { loadLanguage } from '../../src/lang/registry.ts';

type Spec = { id: string; path?: string; start: number; size: number };

function graph(specs: Spec[], calls: [string, string][], kind: 'calls' | 'references' = 'calls'): CommitGraph {
  const symbols = new Map<string, GraphSymbol>();
  for (const s of specs) {
    symbols.set(s.id, {
      id: s.id, path: s.path ?? 'a.ts', name: s.id, qualifiedName: s.id, kind: 'function', ordinal: 1,
      startLine: s.start, endLine: s.start + s.size - 1, hasChildren: false, textHash: '', tokensHash: '', codeHash: '', codeTokens: 0,
    });
  }
  const out = new Map<string, Edge[]>();
  const into = new Map<string, Edge[]>();
  for (const [src, dst] of calls) {
    const e: Edge = { src, dst, kind, trust: 'certain', source: 'ast' };
    out.set(src, [...(out.get(src) ?? []), e]);
    into.set(dst, [...(into.get(dst) ?? []), e]);
  }
  return { commit: 'c', files: [], symbols, out, in: into, unresolved: [] };
}
const empty = graph([], []);
const item = (id: string): ChangeItem => ({ id, layers: [1], kind: 'modified', path: 'a.ts', name: id });
const group = (id: string, ids: string[], cls: ChangeGroup['class'] = 'behaviour'): ChangeGroup => ({ id, class: cls, items: ids.map(item) });

describe('flowOrder', () => {
  it('walks calls from entries, handles cycles, appends unreached', () => {
    const g = graph(
      [{ id: 'main', start: 1, size: 5 }, { id: 'a', start: 10, size: 5 }, { id: 'b', start: 20, size: 5 }, { id: 'z', start: 30, size: 5 }],
      [['main', 'a'], ['a', 'b'], ['b', 'a']],
    );
    expect(flowOrder(['z', 'b', 'a', 'main'], g, new Set(['main']))).toEqual(['main', 'a', 'b', 'z']);
  });
});

describe('splitGroups', () => {
  const run = (groups: ChangeGroup[], head: CommitGraph, ranges = new Map<string, { startLine: number; endLine: number }[]>()) =>
    splitGroups({ groups, head, base: empty, entries: new Set(), ranges, cfg: DEFAULT_CONFIG });

  it('keeps a small group as one step', () => {
    const g = graph([{ id: 'a', start: 1, size: 20 }, { id: 'b', start: 30, size: 20 }], []);
    const steps = run([group('g1', ['a', 'b'])], g);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ id: 'g1.s1', group: 'g1', items: ['a', 'b'], lines: 40, dependsOn: [] });
  });

  it('splits on the budget and records dependsOn', () => {
    const g = graph(
      [{ id: 'a', start: 1, size: 60 }, { id: 'b', start: 100, size: 60 }, { id: 'c', start: 200, size: 60 }, { id: 'd', start: 300, size: 60 }],
      [['a', 'b'], ['b', 'c'], ['c', 'd']],
    );
    const steps = run([group('g1', ['a', 'b', 'c', 'd'])], g);
    expect(steps.map((s) => [s.id, s.items])).toEqual([['g1.s1', ['a', 'b']], ['g1.s2', ['c', 'd']]]);
    expect(steps[0].dependsOn).toEqual([]);
    expect(steps[1].dependsOn).toEqual(['g1.s1']);
  });

  it('depends on earlier steps when this step calls into them', () => {
    // Walk order a, c, b, d: s1=[a,c]; b (in s2) calls c in s1, and nothing in s1 calls into s2.
    const g = graph(
      [{ id: 'a', start: 1, size: 70 }, { id: 'c', start: 100, size: 70 }, { id: 'b', start: 200, size: 70 }, { id: 'd', start: 300, size: 70 }],
      [['a', 'c'], ['b', 'c'], ['b', 'd']],
    );
    const steps = run([group('g1', ['a', 'c', 'b', 'd'])], g);
    expect(steps.map((s) => s.items)).toEqual([['a', 'c'], ['b', 'd']]);
    expect(steps[1].dependsOn).toEqual(['g1.s1']);
  });

  it('cuts at an unconnected item once the step is half full', () => {
    const g = graph([{ id: 'a', start: 1, size: 50 }, { id: 'b', start: 100, size: 30 }, { id: 'x', start: 200, size: 20 }], [['a', 'b']]);
    // 100 total fits the budget, so force a split with a second big item elsewhere
    const g2 = graph([{ id: 'a', start: 1, size: 50 }, { id: 'b', start: 100, size: 30 }, { id: 'x', start: 200, size: 20 }, { id: 'y', start: 300, size: 60 }], [['a', 'b']]);
    void g;
    const steps = run([group('g1', ['a', 'b', 'x', 'y'])], g2);
    expect(steps[0].items).toEqual(['a', 'b']);
    expect(steps[1].items).toEqual(['x', 'y']);
  });

  it('splits one large symbol along its blocks', () => {
    const g = graph([{ id: 'big', start: 1, size: 320 }], []);
    const ranges = new Map([['big', [{ startLine: 1, endLine: 100 }, { startLine: 101, endLine: 200 }, { startLine: 201, endLine: 320 }]]]);
    const steps = run([group('g1', ['big'])], g, ranges);
    expect(steps.map((s) => s.id)).toEqual(['g1.s1', 'g1.s2', 'g1.s3']);
    expect(steps.every((s) => s.items.length === 1 && s.items[0] === 'big')).toBe(true);
    expect(steps.map((s) => s.range)).toEqual(ranges.get('big'));
  });

  it('keeps mechanical and cosmetic groups whole', () => {
    const ids = Array.from({ length: 14 }, (_, i) => `m${i}`);
    const g = graph(ids.map((id, i) => ({ id, start: i * 100 + 1, size: 50 })), []);
    const mech: ChangeGroup = { ...group('g1', ids, 'rename-move'), mechanical: { count: 14, removed: [], added: [] } };
    const cos = group('g2', ids, 'cosmetic');
    const steps = run([mech, cos], g);
    expect(steps.map((s) => s.id)).toEqual(['g1.s1', 'g2.s1']);
  });
});

describe('symbolBlocks', () => {
  it('returns top-level statements of the body, skipping comments', async () => {
    const lang = await loadLanguage('javascript');
    const src = 'function f(){\n  a();\n  // c\n  b();\n}';
    expect(symbolBlocks(lang, src, { name: 'f', startLine: 1, endLine: 5 })).toEqual([
      { startLine: 2, endLine: 2 }, { startLine: 4, endLine: 4 },
    ]);
  });
});

describe('largeSymbolRanges', () => {
  const cleanups: (() => void | Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of cleanups.splice(0)) await c();
  });

  it('returns blocks only for symbols longer than maxLines', async () => {
    const fx = await makeRepo();
    const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
    const store = openStore(join(tmp, 'g.sqlite'));
    cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
    const body = Array.from({ length: 12 }, (_, i) => `  x${i}();`).join('\n');
    await fx.write('a.ts', `export function big(){\n${body}\n}\nexport function small(){ return 1 }\n`);
    const sha = await fx.commit('c');
    const repo = await openRepo(fx.dir);
    await indexCommit(repo, store, sha);
    const g = loadGraph(store, sha);
    const ids = [...g.symbols.keys()];
    const r = await largeSymbolRanges(repo, g, ids, 5);
    expect([...r.keys()]).toEqual(ids.filter((i) => i.includes('#big')));
    expect(r.get(ids.find((i) => i.includes('#big'))!)).toHaveLength(12);
    expect(r.get(ids.find((i) => i.includes('#big'))!)![0]).toEqual({ startLine: 2, endLine: 2 });
  });
});
