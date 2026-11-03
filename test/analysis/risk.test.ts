import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG } from '../../src/config/config.ts';
import { openRepo } from '../../src/git/repo.ts';
import { indexCommit } from '../../src/index/indexer.ts';
import { loadGraph } from '../../src/graph/load.ts';
import { openStore } from '../../src/store/store.ts';
import { testEvidence } from '../../src/analysis/tests.ts';
import { riskSignals } from '../../src/analysis/risk.ts';
import type { SymbolChange } from '../../src/diff/symbols.ts';
import { makeRepo } from '../helpers/repo.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

async function graph() {
  const fx = await makeRepo();
  const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
  const store = openStore(join(tmp, 'g.sqlite'));
  cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
  await fx.write('src/a.ts', 'export function a(){ b() }\nfunction b(){ a() }\n');
  await fx.write('src/c.ts', 'export function c(){}\n');
  await fx.write('src/auth/x.ts', 'export function x(){}\n');
  await fx.write('test/a.test.ts', "import {a} from '../src/a'; it('x', () => a())\n");
  const sha = await fx.commit('one');
  return loadGraph(store, (await indexCommit(await openRepo(fx.dir), store, sha)).commit);
}

const chg = (id: string, path: string, kind: SymbolChange['kind'] = 'modified', lines = 1): SymbolChange => ({
  kind, id, path, name: id, qualifiedName: id, startLine: 1, endLine: lines,
});

test('untested and sensitive-path signals', async () => {
  const g = await graph();
  const ev = testEvidence(g, DEFAULT_CONFIG);
  const r = riskSignals(g, [chg('sym:src/c.ts#c:function', 'src/c.ts'), chg('sym:src/auth/x.ts#x:function', 'src/auth/x.ts')], ev, DEFAULT_CONFIG);
  expect(r.get('sym:src/c.ts#c:function')).toContainEqual({ kind: 'untested', detail: 'Untested · no test reaches this' });
  expect(r.get('sym:src/auth/x.ts#x:function')).toContainEqual({ kind: 'sensitive-path', detail: 'Sensitive path · **/auth/**' });
  expect(r.get('sym:src/a.ts#a:function')).toBeUndefined();
});

test('callers signal honours minCallers', async () => {
  const g = await graph();
  const ev = testEvidence(g, DEFAULT_CONFIG);
  const cfg = { ...DEFAULT_CONFIG, risk: { ...DEFAULT_CONFIG.risk, minCallers: 2 } };
  const r = riskSignals(g, [chg('sym:src/a.ts#a:function', 'src/a.ts')], ev, cfg);
  expect(r.get('sym:src/a.ts#a:function')).toContainEqual({ kind: 'callers', detail: 'Widely used · 2 callers' });
  expect(r.get('sym:src/a.ts#a:function')!.some((s) => s.kind === 'untested')).toBe(false);
});

test('size signal and skipped change kinds', async () => {
  const g = await graph();
  const ev = testEvidence(g, DEFAULT_CONFIG);
  const id = 'sym:src/c.ts#c:function';
  expect(riskSignals(g, [chg(id, 'src/c.ts', 'modified', 81)], ev, DEFAULT_CONFIG).get(id)).toContainEqual({ kind: 'size', detail: 'Large change · 81 lines' });
  expect(riskSignals(g, [chg(id, 'src/c.ts', 'modified', 80)], ev, DEFAULT_CONFIG).get(id)!.some((s) => s.kind === 'size')).toBe(false);
  for (const k of ['removed', 'format-only', 'comment-only'] as const) {
    expect(riskSignals(g, [chg(id, 'src/c.ts', k, 500)], ev, DEFAULT_CONFIG).size).toBe(0);
  }
});
