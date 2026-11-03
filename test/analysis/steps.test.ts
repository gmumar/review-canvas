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

describe('step sizes follow changed lines (I3)', () => {
  const cfgSmall = { ...DEFAULT_CONFIG, steps: { ...DEFAULT_CONFIG.steps, maxLines: 10 } };
  const modified = (id: string): ChangeGroup => ({ id: 'g1', class: 'behaviour', items: [{ id, layers: [1], kind: 'modified', path: 'a.ts', name: id }] });

  it('a one-line edit in a 200-line function is one step of about one line', () => {
    const g = graph([{ id: 'big', start: 1, size: 200 }], []);
    const ranges = new Map([['big', [{ startLine: 2, endLine: 199 }]]]);
    const steps = splitGroups({ groups: [modified('big')], head: g, base: empty, entries: new Set(), ranges, cfg: DEFAULT_CONFIG, changedLines: new Map([['big', [57]]]) });
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ items: ['big'], lines: 1 });
    expect(steps[0].range).toBeUndefined();
  });

  it('emits only the sub-steps that hold edits, and the ranges leave no gaps (M3)', () => {
    const g = graph([{ id: 'big', start: 1, size: 42 }], []);
    const blocks = [2, 12, 22, 32].map((s) => ({ startLine: s, endLine: s + 9 }));
    const changed = [3, 4, 5, 6, 7, 8, 33, 34, 35, 36, 37, 38];
    const run = (c?: number[]) => splitGroups({
      groups: [modified('big')], head: g, base: empty, entries: new Set(), ranges: new Map([['big', blocks]]), cfg: cfgSmall,
      changedLines: c ? new Map([['big', c]]) : undefined,
    });
    expect(run(changed).map((s) => [s.range, s.lines])).toEqual([
      [{ startLine: 1, endLine: 11 }, 6],
      [{ startLine: 32, endLine: 42 }, 6],
    ]);
    // Without change info every chunk is kept and together they cover the symbol exactly.
    const all = run().map((s) => s.range!);
    expect(all[0].startLine).toBe(1);
    expect(all[all.length - 1].endLine).toBe(42);
    for (let i = 1; i < all.length; i++) expect(all[i].startLine).toBe(all[i - 1].endLine + 1);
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

describe('step packing', () => {
  const tiny = (id: string, path: string, layer: number): ChangeItem => ({ id, layers: [layer], kind: 'modified', path, name: id });
  /** One tiny one-line group per entry: [id, path, layer]. */
  function pack(defs: [string, string, number][], areaOfPath: Record<string, string> = {}, ranges = new Map<string, { startLine: number; endLine: number }[]>(), extra: Spec[] = []) {
    const g = graph([...defs.map(([id], i) => ({ id, path: defs[i]![1], start: 1 + i * 10, size: 1 })), ...extra], []);
    const groups: ChangeGroup[] = defs.map(([id, path, layer], i) => ({ id: `g${i + 1}`, class: 'behaviour', items: [tiny(id, path, layer)] }));
    return splitGroups({
      groups, head: g, base: empty, entries: new Set(), ranges, cfg: DEFAULT_CONFIG,
      areaOf: new Map(defs.map(([, p]) => [p, areaOfPath[p] ?? 'area:.'])),
    });
  }

  it('20 tiny one-line groups in one area and one PR pack into steps of at most 8 symbols', () => {
    const steps = pack(Array.from({ length: 20 }, (_, i) => [`f${i}`, 'a.ts', 1] as [string, string, number]));
    expect(steps.map((s) => s.items.length)).toEqual([8, 8, 4]);
    expect(steps.map((s) => s.id)).toEqual(['g1.s1', 'g9.s1', 'g17.s1']);
    expect(steps.map((s) => s.lines)).toEqual([8, 8, 4]);
  });

  it('never merges different PRs', () => {
    const steps = pack([['a', 'a.ts', 1], ['b', 'a.ts', 2], ['c', 'a.ts', 2]]);
    expect(steps.map((s) => s.items)).toEqual([['a'], ['b', 'c']]);
  });

  it('never merges different areas', () => {
    const steps = pack([['a', 'x/a.ts', 1], ['b', 'y/b.ts', 1], ['c', 'y/c.ts', 1]], { 'x/a.ts': 'area:x', 'y/b.ts': 'area:y', 'y/c.ts': 'area:y' });
    expect(steps.map((s) => s.items)).toEqual([['a'], ['b', 'c']]);
  });

  it('never merges a ranged sub-step, in either direction', () => {
    const big = { id: 'big', path: 'a.ts', start: 100, size: 320 };
    const blocks = new Map([['big', [{ startLine: 100, endLine: 219 }, { startLine: 220, endLine: 419 }]]]);
    const defs: [string, string, number][] = [['a', 'a.ts', 1], ['big', 'a.ts', 1], ['z', 'a.ts', 1]];
    const steps = pack(defs, {}, blocks, [big]);
    expect(steps.filter((s) => s.range).map((s) => s.items)).toEqual([['big'], ['big']]);
    for (const s of steps.filter((x) => x.range)) expect(s.items).toEqual(['big']);
    expect(steps.some((s) => !s.range && s.items.includes('big'))).toBe(false);
  });

  it('respects the line budget', () => {
    const g = graph([{ id: 'a', start: 1, size: 100 }, { id: 'b', start: 200, size: 60 }, { id: 'c', start: 300, size: 40 }], []);
    const groups: ChangeGroup[] = ['a', 'b', 'c'].map((id, i) => ({ id: `g${i + 1}`, class: 'behaviour', items: [item(id)] }));
    const steps = splitGroups({ groups, head: g, base: empty, entries: new Set(), ranges: new Map(), cfg: DEFAULT_CONFIG, areaOf: new Map([['a.ts', 'area:.']]) });
    expect(steps.map((s) => [s.items, s.lines])).toEqual([[['a'], 100], [['b', 'c'], 100]]);
  });

  it('recomputes dependsOn for merged steps, without self-references', () => {
    // a (g1), b (g2) calls a, c (g3) is alone in layer 2 and calls b. a+b merge; c depends on the merged step.
    const g = graph([{ id: 'a', start: 1, size: 1 }, { id: 'b', start: 10, size: 1 }, { id: 'c', start: 20, size: 1 }], [['b', 'a'], ['c', 'b']]);
    const groups: ChangeGroup[] = [
      { id: 'g1', class: 'behaviour', items: [{ ...item('a'), layers: [1] }] },
      { id: 'g2', class: 'behaviour', items: [{ ...item('b'), layers: [1] }] },
      { id: 'g3', class: 'behaviour', items: [{ ...item('c'), layers: [2] }] },
    ];
    const steps = splitGroups({ groups, head: g, base: empty, entries: new Set(), ranges: new Map(), cfg: DEFAULT_CONFIG, areaOf: new Map([['a.ts', 'area:.']]) });
    expect(steps.map((s) => [s.id, s.items, s.dependsOn])).toEqual([['g1.s1', ['a', 'b'], []], ['g3.s1', ['c'], ['g1.s1']]]);
  });

  it('never merges across group classes, nor mechanical or cosmetic groups', () => {
    const g = graph([{ id: 'a', start: 1, size: 1 }, { id: 'b', start: 10, size: 1 }, { id: 'c', start: 20, size: 1 }, { id: 'd', start: 30, size: 1 }, { id: 'e', start: 40, size: 1 }], []);
    const areaOf = new Map([['a.ts', 'area:.']]);
    const mk = (id: string, cls: ChangeGroup['class'], mech = false): ChangeGroup =>
      ({ id: `g_${id}`, class: cls, items: [item(id)], ...(mech ? { mechanical: { count: 1, removed: [], added: [] } } : {}) });
    const run2 = (groups: ChangeGroup[]) => splitGroups({ groups, head: g, base: empty, entries: new Set(), ranges: new Map(), cfg: DEFAULT_CONFIG, areaOf });
    expect(run2([mk('a', 'behaviour'), mk('b', 'tests'), mk('c', 'tests')]).map((s) => s.items)).toEqual([['a'], ['b', 'c']]);
    expect(run2([mk('a', 'behaviour'), mk('b', 'cosmetic'), mk('c', 'cosmetic'), mk('d', 'behaviour')]).map((s) => s.items)).toEqual([['a'], ['b'], ['c'], ['d']]);
    expect(run2([mk('a', 'rename-move', true), mk('b', 'rename-move', true), mk('c', 'rename-move')]).map((s) => s.items)).toEqual([['a'], ['b'], ['c']]);
  });

  it('a step whose items span two PRs merges with nothing', () => {
    const g = graph([{ id: 'a', start: 1, size: 1 }, { id: 'm1', start: 10, size: 1 }, { id: 'm2', start: 20, size: 1 }, { id: 'z', start: 30, size: 1 }], []);
    const groups: ChangeGroup[] = [
      { id: 'g1', class: 'behaviour', items: [{ ...item('a'), layers: [1] }] },
      { id: 'g2', class: 'behaviour', items: [{ ...item('m1'), layers: [1] }, { ...item('m2'), layers: [2] }] },
      { id: 'g3', class: 'behaviour', items: [{ ...item('z'), layers: [2] }] },
    ];
    const steps = splitGroups({ groups, head: g, base: empty, entries: new Set(), ranges: new Map(), cfg: DEFAULT_CONFIG, areaOf: new Map([['a.ts', 'area:.']]) });
    expect(steps.map((s) => s.items)).toEqual([['a'], ['m1', 'm2'], ['z']]);
  });
});
