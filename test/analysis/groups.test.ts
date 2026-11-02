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
