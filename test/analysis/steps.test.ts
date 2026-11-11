import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/config/config.ts';
import type { CommitGraph } from '../../src/graph/load.ts';
import type { Edge, GraphSymbol } from '../../src/graph/types.ts';
import type { ChangeGroup, ChangeItem } from '../../src/analysis/groups.ts';
import { flowOrder, largeSymbolRanges } from '../../src/analysis/steps.ts';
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

describe('class items (I4)', () => {
  const cleanups2: (() => void | Promise<void>)[] = [];
  afterEach(async () => { for (const c of cleanups2.splice(0)) await c(); });

  it('a modified class (own edit plus two added methods) is small and has no sub-steps of its own', async () => {
    const { analyzeStack } = await import('../../src/analysis/analyze.ts');
    const fx = await makeRepo();
    const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
    const store = openStore(join(tmp, 'g.sqlite'));
    cleanups2.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
    await fx.write('k.ts', 'export class K {\n  a() {\n    return 1;\n  }\n}\n');
    await fx.commit('base');
    await fx.git('checkout', '-q', '-b', 'feat');
    const method = (n: string) => `  ${n}() {\n    const x = 1;\n    const y = 2;\n    const z = 3;\n    return x + y + z;\n  }\n`;
    await fx.write('k.ts', `export class K {\n  tag = 1;\n  a() {\n    return 1;\n  }\n${method('b')}${method('c')}}\n`);
    await fx.commit('add methods');
    const cfg = { ...DEFAULT_CONFIG, steps: { ...DEFAULT_CONFIG.steps, maxLines: 3 } };
    const a = await analyzeStack(await openRepo(fx.dir), store, {
      top: 'feat', base: 'main', fetch: false, gh: async () => { throw new Error('offline'); }, cfg, order: 'steps',
    });
    const classId = a.changed.find((id) => id.endsWith('#K:class'))!;
    expect(classId).toBeTruthy();
    const classSteps = a.steps.filter((s) => s.items.includes(classId));
    expect(classSteps).toHaveLength(1);
    expect(classSteps[0].range).toBeUndefined();
    expect(classSteps[0].lines).toBeLessThanOrEqual(2);
  }, 60000);

  it('never splits containers into blocks', async () => {
    const fx = await makeRepo();
    const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
    const store = openStore(join(tmp, 'g.sqlite'));
    cleanups2.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
    await fx.write('k.ts', `export class K {\n${Array.from({ length: 12 }, (_, i) => `  p${i} = ${i};`).join('\n')}\n}\n`);
    const sha = await fx.commit('c');
    const repo = await openRepo(fx.dir);
    await indexCommit(repo, store, sha);
    const g = loadGraph(store, sha);
    const r = await largeSymbolRanges(repo, g, [...g.symbols.keys()], 3);
    expect([...r.keys()].some((id) => id.endsWith(':class'))).toBe(false);
  });
});
