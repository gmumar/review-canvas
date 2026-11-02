import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRepo } from '../../src/git/repo.ts';
import { indexCommit } from '../../src/index/indexer.ts';
import { loadGraph } from '../../src/graph/load.ts';
import { openStore } from '../../src/store/store.ts';
import { contentHash, isStale } from '../../src/annotations/hash.ts';
import { makeRepo } from '../helpers/repo.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

const SYM = 'sym:a.py#helper:function';

async function twoGraphs() {
  const fx = await makeRepo();
  const tmp = mkdtempSync(join(tmpdir(), 'rc-ann-'));
  const store = openStore(join(tmp, 'g.sqlite'));
  cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
  const repo = await openRepo(fx.dir);
  await fx.write('a.py', 'def helper():\n    pass\n\ndef main():\n    helper()\n');
  await fx.write('b.py', 'x = 1\n');
  const c1 = await indexCommit(repo, store, await fx.commit('one'));
  await fx.write('a.py', 'def helper():\n    return 2\n\ndef main():\n    helper()\n');
  const c2 = await indexCommit(repo, store, await fx.commit('two'));
  return { g1: loadGraph(store, c1.commit), g2: loadGraph(store, c2.commit) };
}

test('contentHash per target kind', async () => {
  const { g1 } = await twoGraphs();
  expect(contentHash(g1, SYM)).toBe(g1.symbols.get(SYM)!.textHash);
  expect(contentHash(g1, 'edge:sym:a.py#main:function->sym:a.py#helper:function')).toBe(g1.symbols.get('sym:a.py#main:function')!.textHash);
  expect(contentHash(g1, 'file:b.py')).toBe(g1.files.find((f) => f.path === 'b.py')!.blobSha);
  expect(contentHash(g1, 'file:nope.py')).toBeNull();
  expect(contentHash(g1, 'sym:nope')).toBeNull();
  expect(contentHash(g1, 'group:abc')).toBe('group:abc');
  expect(contentHash(g1, 'weird:thing')).toBeNull();
  const all = contentHash(g1, 'area:.')!;
  expect(all).toMatch(/^[0-9a-f]{40}$/);
  expect(contentHash(g1, 'area:.')).toBe(all);
  expect(contentHash(g1, 'area:nodir')).toBeNull();
});

test('area hash changes when a file under it changes', async () => {
  const { g1, g2 } = await twoGraphs();
  expect(contentHash(g1, 'area:.')).not.toBe(contentHash(g2, 'area:.'));
});

test('isStale', async () => {
  const { g1, g2 } = await twoGraphs();
  const a = { target: SYM, contentHash: contentHash(g1, SYM)! };
  expect(isStale(g1, a)).toBe(false);
  expect(isStale(g2, a)).toBe(true);
  expect(isStale(g1, { target: 'sym:gone', contentHash: 'x' })).toBe(true);
});

test('a parent area hash ignores files of its sub-areas; dir: hashes everything under it', async () => {
  const fx = await makeRepo();
  const tmp = mkdtempSync(join(tmpdir(), 'rc-ann-'));
  const store = openStore(join(tmp, 'g.sqlite'));
  cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
  const repo = await openRepo(fx.dir);
  for (let i = 0; i < 150; i++) await fx.write(`p/f${i}.py`, `x${i} = 1\n`);
  for (let i = 0; i < 6; i++) await fx.write(`p/sub/s${i}.py`, `y${i} = 1\n`);
  const g1 = loadGraph(store, (await indexCommit(repo, store, await fx.commit('one'))).commit);
  await fx.write('p/sub/s0.py', 'y0 = 2\n');
  const g2 = loadGraph(store, (await indexCommit(repo, store, await fx.commit('two'))).commit);
  expect(contentHash(g1, 'area:p/sub')).not.toBe(contentHash(g2, 'area:p/sub'));
  expect(contentHash(g1, 'area:p')).not.toBeNull();
  expect(contentHash(g1, 'area:p')).toBe(contentHash(g2, 'area:p'));
  expect(contentHash(g1, 'dir:p')).not.toBe(contentHash(g2, 'dir:p'));
  expect(contentHash(g1, 'dir:p/sub')).toMatch(/^[0-9a-f]{40}$/);
  expect(contentHash(g1, 'dir:nope')).toBeNull();
}, 60000);
