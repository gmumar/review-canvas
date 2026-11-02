import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG } from '../../src/config/config.ts';
import { openRepo } from '../../src/git/repo.ts';
import { indexCommit } from '../../src/index/indexer.ts';
import { loadGraph } from '../../src/graph/load.ts';
import { openStore } from '../../src/store/store.ts';
import { isTestPath, isTestSymbol, testEvidence } from '../../src/analysis/tests.ts';
import { makeRepo } from '../helpers/repo.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

async function fixtureGraph() {
  const fx = await makeRepo();
  const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
  const store = openStore(join(tmp, 'g.sqlite'));
  cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
  await fx.write('src/a.ts', 'export function a(){ b() }\nfunction b(){ a() }\n');
  await fx.write('src/c.ts', 'export function c(){}\n');
  await fx.write('test/a.test.ts', "import {a} from '../src/a'; it('x', () => a())\n");
  await fx.write('src/lib.rs', 'mod tests { fn it_works(){} }\n');
  const sha = await fx.commit('one');
  const res = await indexCommit(await openRepo(fx.dir), store, sha);
  return loadGraph(store, res.commit);
}

test('isTestPath uses config globs', () => {
  expect(isTestPath('test/a.test.ts', DEFAULT_CONFIG)).toBe(true);
  expect(isTestPath('src/a.ts', DEFAULT_CONFIG)).toBe(false);
});

test('isTestSymbol accepts rust tests module members', async () => {
  const g = await fixtureGraph();
  const s = [...g.symbols.values()].find((x) => x.qualifiedName === 'tests.it_works')!;
  expect(s).toBeDefined();
  expect(isTestSymbol(s, DEFAULT_CONFIG)).toBe(true);
  expect(isTestSymbol(g.symbols.get('sym:src/c.ts#c:function')!, DEFAULT_CONFIG)).toBe(false);
});

test('testEvidence reaches a and b through the cycle, not c', async () => {
  const g = await fixtureGraph();
  const ev = testEvidence(g, DEFAULT_CONFIG);
  expect(ev.units).toContain('file:test/a.test.ts');
  expect(ev.testedBy.get('sym:src/a.ts#a:function')).toEqual(['file:test/a.test.ts']);
  expect(ev.testedBy.get('sym:src/a.ts#b:function')).toEqual(['file:test/a.test.ts']);
  expect(ev.testedBy.has('sym:src/c.ts#c:function')).toBe(false);
});

test('testEvidence with targets answers only those ids, same as the full walk', async () => {
  const g = await fixtureGraph();
  const full = testEvidence(g, DEFAULT_CONFIG);
  const some = testEvidence(g, DEFAULT_CONFIG, 8, ['sym:src/a.ts#b:function', 'sym:src/c.ts#c:function']);
  expect([...some.testedBy.keys()]).toEqual(['sym:src/a.ts#b:function']);
  expect(some.testedBy.get('sym:src/a.ts#b:function')).toEqual(full.testedBy.get('sym:src/a.ts#b:function'));
  expect(some.units).toEqual(full.units);
  // depth is honoured: b is two hops from the test file's call into a (test -> a -> b)
  expect(testEvidence(g, DEFAULT_CONFIG, 1, ['sym:src/a.ts#b:function']).testedBy.size).toBe(0);
});
