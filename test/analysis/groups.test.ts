import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG } from '../../src/config/config.ts';
import { openRepo } from '../../src/git/repo.ts';
import { getSymbols, indexCommit } from '../../src/index/indexer.ts';
import { loadGraph } from '../../src/graph/load.ts';
import { openStore } from '../../src/store/store.ts';
import { diffSymbols } from '../../src/diff/symbols.ts';
import { changeGroups } from '../../src/analysis/groups.ts';
import { editSignatures } from '../../src/analysis/mechanical.ts';
import { makeRepo } from '../helpers/repo.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

async function fixture() {
  const fx = await makeRepo();
  const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
  const store = openStore(join(tmp, 'g.sqlite'));
  cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
  await fx.write('lib/lib.ts', 'export function foo(){ return 1 }\nexport function bar(){ return 2 }\n');
  for (let i = 1; i <= 4; i++) await fx.write(`src/f${i}.ts`, `export function f${i}(){ foo() }\n`);
  await fx.write('src/pq.ts', 'export function p(){ q() }\nexport function q(){ return 1 }\n');
  await fx.write('config.yaml', 'a: 1\n');
  await fx.write('package-lock.json', '{"v":1}\n');
  const base = await fx.commit('base');
  for (let i = 1; i <= 4; i++) await fx.write(`src/f${i}.ts`, `export function f${i}(){ bar() }\n`);
  await fx.write('src/pq.ts', 'export function p(){ q(); q() }\nexport function q(){ return 2 }\n');
  await fx.write('test/p.test.ts', "import {p} from '../src/pq'; it('p', () => p())\n");
  await fx.write('config.yaml', 'a: 2\n');
  await fx.write('package-lock.json', '{"v":2}\n');
  const head = await fx.commit('head');
  const repo = await openRepo(fx.dir);
  await indexCommit(repo, store, base);
  await indexCommit(repo, store, head);
  const changes = diffSymbols(getSymbols(store, base), getSymbols(store, head));
  const layers = [{ index: 0, diffBaseSha: base, headSha: head, changes, changedPaths: store.getChangedPaths(base, head) }];
  const signatures = await editSignatures(repo, store, layers);
  return { layers, signatures, base: loadGraph(store, base), head: loadGraph(store, head) };
}

test('groups the fixture stack', async () => {
  const f = await fixture();
  const { groups, collapsed } = changeGroups({ ...f, cfg: DEFAULT_CONFIG });
  expect(collapsed).toEqual(['package-lock.json']);
  const mech = groups.filter((g) => g.mechanical);
  expect(mech).toHaveLength(1);
  expect(mech[0].class).toBe('rename-move');
  expect(mech[0].mechanical).toEqual({ count: 4, removed: ['foo'], added: ['bar'] });
  const behaviour = groups.filter((g) => g.class === 'behaviour');
  expect(behaviour).toHaveLength(1);
  expect(behaviour[0].items.map((i) => i.name).sort()).toEqual(['p', 'q']);
  expect(groups.filter((g) => g.class === 'tests')).toHaveLength(1);
  const wiring = groups.filter((g) => g.class === 'wiring');
  expect(wiring).toHaveLength(1);
  expect(wiring[0].items.map((i) => i.id)).toEqual(['file:config.yaml']);
  expect(groups[0].class).toBe('behaviour');
  expect(groups.map((g) => g.id)).toEqual(groups.map((_, i) => `g${i + 1}`));
});

// ---- unit tests on hand-built graphs ----
import type { CommitGraph } from '../../src/graph/load.ts';
import type { Edge, GraphSymbol } from '../../src/graph/types.ts';
import type { ChangeKind, SymbolChange } from '../../src/diff/symbols.ts';

const symId = (path: string, name: string, kind = 'function'): string => `sym:${path}#${name}:${kind}`;
const gsym = (path: string, name: string, kind = 'function'): GraphSymbol => ({
  id: symId(path, name, kind), path, name, qualifiedName: name, kind: kind as GraphSymbol['kind'], ordinal: 1,
  startLine: 1, endLine: 1, hasChildren: false, textHash: '', tokensHash: '', codeHash: '', codeTokens: 0,
});
const edge = (src: string, dst: string, kind: Edge['kind'] = 'calls'): Edge => ({ src, dst, kind, trust: 'likely', source: 'rule' });
function mkGraph(syms: GraphSymbol[], edges: Edge[]): CommitGraph {
  const g: CommitGraph = { commit: 'x', files: [], symbols: new Map(syms.map((s) => [s.id, s])), out: new Map(), in: new Map(), unresolved: [] };
  for (const e of edges) {
    g.out.set(e.src, [...(g.out.get(e.src) ?? []), e]);
    g.in.set(e.dst, [...(g.in.get(e.dst) ?? []), e]);
  }
  return g;
}
const chg = (s: GraphSymbol, kind: ChangeKind, extra: Partial<SymbolChange> = {}): SymbolChange => ({
  kind, id: s.id, path: s.path, name: s.name, qualifiedName: s.qualifiedName, startLine: 1, endLine: 1, ...extra,
});
const layer = (index: number, changes: SymbolChange[]) => ({ index, diffBaseSha: 'b', headSha: 'h', changes, changedPaths: [...new Set(changes.map((c) => c.path))] });
const run = (layers: ReturnType<typeof layer>[], syms: GraphSymbol[], headEdges: Edge[], baseEdges: Edge[] = [], signatures = new Map<string, string>(), cfg = DEFAULT_CONFIG) =>
  changeGroups({ layers, head: mkGraph(syms, headEdges), base: mkGraph(syms, baseEdges), signatures, cfg });
const names = (g: { items: { name: string }[] }): string[] => g.items.map((i) => i.name).sort();

test('shared type groups non-test users even when a test user comes first', () => {
  const K = gsym('src/k.ts', 'K', 'class');
  const T = gsym('test/t.test.ts', 'testFoo');
  const A = gsym('src/a.ts', 'A');
  const B = gsym('src/b.ts', 'B');
  const { groups } = run([layer(0, [chg(T, 'modified'), chg(A, 'modified'), chg(B, 'modified')])], [K, T, A, B],
    [edge(T.id, K.id, 'references'), edge(A.id, K.id, 'references'), edge(B.id, K.id, 'references')]);
  expect(groups.map((g) => [g.class, names(g)])).toEqual([['behaviour', ['A', 'B']], ['tests', ['testFoo']]]);
});

test('a base-graph edge mapped through renames connects items', () => {
  const oldA = gsym('src/a.ts', 'oldA');
  const newA = gsym('src/a.ts', 'newA');
  const B = gsym('src/b.ts', 'B');
  const { groups } = run([layer(0, [chg(newA, 'renamed', { baseId: oldA.id }), chg(B, 'modified')])], [newA, B], [], [edge(oldA.id, B.id)]);
  expect(groups).toHaveLength(1);
  expect(names(groups[0])).toEqual(['B', 'newA']);
  expect(groups[0].class).toBe('behaviour');
});

test('a test calling a changed non-test item stays in its own group', () => {
  const T = gsym('test/t.test.ts', 'testP');
  const P = gsym('src/p.ts', 'P');
  const { groups } = run([layer(0, [chg(T, 'added'), chg(P, 'modified')])], [T, P], [edge(T.id, P.id)]);
  expect(groups.map((g) => [g.class, names(g)])).toEqual([['behaviour', ['P']], ['tests', ['testP']]]);
});

test('cosmetic-only and moved-only groups are classified', () => {
  const f1 = gsym('src/f1.ts', 'f1');
  const f2 = gsym('src/f2.ts', 'f2');
  const m = gsym('src/m.ts', 'm');
  const { groups } = run([layer(0, [chg(f1, 'format-only'), chg(f2, 'comment-only'), chg(m, 'moved', { baseId: 'sym:old/m.ts#m:function' })])],
    [f1, f2, m], [edge(f1.id, f2.id)]);
  expect(groups.map((g) => [g.class, names(g)])).toEqual([['rename-move', ['m']], ['cosmetic', ['f1', 'f2']]]);
});

test('mechanicalMin is a threshold', () => {
  const a = gsym('src/a.ts', 'a');
  const b = gsym('src/b.ts', 'b');
  const sigs = new Map([[a.id, '-foo +bar'], [b.id, '-foo +bar']]);
  const layers = [layer(0, [chg(a, 'modified'), chg(b, 'modified')])];
  const cfg3 = { ...DEFAULT_CONFIG, mechanicalMin: 3 };
  expect(run(layers, [a, b], [], [], sigs, cfg3).groups.some((g) => g.mechanical)).toBe(false);
  expect(run(layers, [a, b], [], [], sigs, { ...DEFAULT_CONFIG, mechanicalMin: 2 }).groups.filter((g) => g.mechanical)).toHaveLength(1);
});

test('a symbol changed in two layers is one item', () => {
  const a = gsym('src/a.ts', 'a');
  const { groups } = run([layer(0, [chg(a, 'modified')]), layer(1, [chg(a, 'modified')])], [a], []);
  expect(groups).toHaveLength(1);
  expect(groups[0].items).toHaveLength(1);
  expect(groups[0].items[0].layers).toEqual([0, 1]);
});

test('a reformatted function that a modified function calls stays in the cosmetic group', () => {
  const caller = gsym('src/a.ts', 'caller');
  const fmt = gsym('src/b.ts', 'fmt');
  const cmt = gsym('src/c.ts', 'cmt');
  const { groups } = run([layer(0, [chg(caller, 'modified'), chg(fmt, 'format-only'), chg(cmt, 'comment-only')])], [caller, fmt, cmt],
    [edge(caller.id, fmt.id)]);
  expect(groups.map((g) => [g.class, names(g)])).toEqual([['behaviour', ['caller']], ['cosmetic', ['cmt', 'fmt']]]);
});
