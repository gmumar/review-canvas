import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG } from '../../src/config/config.ts';
import { openRepo } from '../../src/git/repo.ts';
import { indexCommit } from '../../src/index/indexer.ts';
import { loadGraph } from '../../src/graph/load.ts';
import { openStore } from '../../src/store/store.ts';
import { entryPaths, findEntries } from '../../src/analysis/entries.ts';
import { makeRepo } from '../helpers/repo.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

const A = 'sym:src/a.ts#';
async function fixture() {
  const fx = await makeRepo();
  const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
  const store = openStore(join(tmp, 'g.sqlite'));
  cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
  await fx.write(
    'src/a.ts',
    [
      'function main(){ a() }',
      'function a(){ b() }',
      'function b(){ a() }',
      'function handler(){ b() }',
      "app.get('/x', handler);",
      '',
    ].join('\n'),
  );
  await fx.write('src/other.ts', 'function handler(){}\n');
  const sha = await fx.commit('one');
  const res = await indexCommit(await openRepo(fx.dir), store, sha);
  return { store, g: loadGraph(store, res.commit) };
}

test('findEntries: main, registered, no-callers', async () => {
  const { store, g } = await fixture();
  const e = findEntries(store, g, DEFAULT_CONFIG);
  const kind = (id: string) => e.find((x) => x.id === id)?.kind;
  expect(kind(`${A}main:function`)).toBe('main');
  expect(kind(`${A}handler:function`)).toBe('registered');
  expect(kind('sym:src/other.ts#handler:function')).toBe('no-callers');
  expect(kind(`${A}a:function`)).toBeUndefined();
  expect(kind(`${A}b:function`)).toBeUndefined();
});

test('entryPaths: shortest, one per entry, cycle-safe', async () => {
  const { store, g } = await fixture();
  const e = findEntries(store, g, DEFAULT_CONFIG);
  const paths = entryPaths(g, `${A}b:function`, e, 5);
  expect(paths.map((p) => p.nodes)).toEqual([
    [`${A}handler:function`, `${A}b:function`],
    [`${A}main:function`, `${A}a:function`, `${A}b:function`],
  ]);
  expect(paths[0].trust).toMatch(/certain|likely/);
  expect(entryPaths(g, `${A}main:function`, e, 5).map((p) => p.nodes)).toEqual([[`${A}main:function`]]);
  expect(entryPaths(g, `${A}b:function`, e, 1)).toHaveLength(1);
});
