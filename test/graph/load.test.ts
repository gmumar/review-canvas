import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRepo } from '../../src/git/repo.ts';
import { indexCommit } from '../../src/index/indexer.ts';
import { loadGraph, neighbours, type CommitGraph } from '../../src/graph/load.ts';
import type { Edge, EdgeKind } from '../../src/graph/types.ts';
import { openStore } from '../../src/store/store.ts';
import { makeRepo } from '../helpers/repo.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

function graphOf(edges: [string, string, EdgeKind][]): CommitGraph {
  const g: CommitGraph = { commit: 'x', files: [], symbols: new Map(), out: new Map(), in: new Map(), unresolved: [] };
  for (const [src, dst, kind] of edges) {
    const e: Edge = { src, dst, kind, trust: 'certain', source: 'ast' };
    g.out.set(src, [...(g.out.get(src) ?? []), e]);
    g.in.set(dst, [...(g.in.get(dst) ?? []), e]);
  }
  return g;
}

test('neighbours follows calls both ways by hop', () => {
  const g = graphOf([['a', 'b', 'calls'], ['b', 'c', 'calls'], ['c', 'd', 'calls']]);
  expect([...neighbours(g, ['b'], 1)]).toEqual(expect.arrayContaining([['a', 1], ['c', 1]]));
  expect(neighbours(g, ['b'], 1).size).toBe(2);
  const two = neighbours(g, ['b'], 2);
  expect(Object.fromEntries(two)).toEqual({ a: 1, c: 1, d: 2 });
});

test('neighbours ignores contains and imports, includes references', () => {
  const g = graphOf([['a', 'b', 'contains'], ['b', 'c', 'imports'], ['b', 'd', 'references']]);
  expect(Object.fromEntries(neighbours(g, ['b'], 3))).toEqual({ d: 1 });
});

test('loadGraph throws on unindexed commit', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
  const store = openStore(join(tmp, 'g.sqlite'));
  cleanups.push(() => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
  expect(() => loadGraph(store, 'deadbeef')).toThrow('commit not indexed: deadbeef');
});

test('loadGraph builds symbols and edge maps from an indexed commit', async () => {
  const fx = await makeRepo();
  const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
  const store = openStore(join(tmp, 'g.sqlite'));
  cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
  await fx.write('a.py', 'def helper():\n    pass\n\ndef main():\n    helper()\n');
  const sha = await fx.commit('one');
  const res = await indexCommit(await openRepo(fx.dir), store, sha);
  const g = loadGraph(store, res.commit);
  expect(g.commit).toBe(res.commit);
  expect(g.files.map((f) => f.path)).toEqual(['a.py']);
  const ids = [...g.symbols.keys()];
  expect(ids).toEqual(expect.arrayContaining(['sym:a.py#helper:function', 'sym:a.py#main:function']));
  expect(g.out.get('sym:a.py#main:function')?.some((e) => e.kind === 'calls' && e.dst === 'sym:a.py#helper:function')).toBe(true);
  expect(g.in.get('sym:a.py#helper:function')?.some((e) => e.src === 'sym:a.py#main:function')).toBe(true);
});
