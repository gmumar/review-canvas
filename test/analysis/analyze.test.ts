import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { analyzeStack } from '../../src/analysis/analyze.ts';
import { DEFAULT_CONFIG } from '../../src/config/config.ts';
import { openRepo } from '../../src/git/repo.ts';
import { openStore } from '../../src/store/store.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

const offlineGh = async (): Promise<string> => { throw new Error('offline'); };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0)) await c(); });

async function setup() {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-analyze-'));
  const store = openStore(path.join(tmp, 'g.sqlite'));
  cleanups.push(async () => { store.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  const repo = await openRepo(r.dir);
  const opts = { top: 'feat-3', fetch: false, gh: offlineGh, cfg: DEFAULT_CONFIG, order: 'steps' as const };
  return { repo, store, tmp, opts };
}

test('analyzes a stack without spec or tests', async () => {
  const { repo, store, opts } = await setup();
  const a = await analyzeStack(repo, store, opts);
  expect(a.spec).toBeUndefined();
  expect(a.report.layers).toHaveLength(3);
  const fns = a.changed.filter(id => id.endsWith(':function'));
  expect(fns.length).toBe(3);
  for (const id of fns) expect(a.risks[id].map(r => r.kind)).toContain('untested');
  expect(a.readingPath.length).toBeGreaterThan(0);
  for (const s of a.readingPath) { expect(s.spec).toBeNull(); expect(s.step).toBeTruthy(); }
  const live = a.groups.filter(g => g.class !== 'cosmetic');
  // Every item of a live group is told in some step (stories pool items across groups).
  const stepItems = new Set(a.steps.flatMap(s => s.items));
  for (const g of live) for (const i of g.items) expect(stepItems.has(i.id)).toBe(true);
  const grouped = new Set(live.flatMap(g => g.items.map(i => i.id)));
  for (const id of a.changed) expect(grouped.has(id)).toBe(true);
}, 60000);

test('spec file links to changed symbols', async () => {
  const { repo, store, tmp, opts } = await setup();
  const specPath = path.join(tmp, 'spec.md');
  await fs.writeFile(specPath, '# Plan\n- add `two` to f2\n- something unrelated\n');
  const a = await analyzeStack(repo, store, { ...opts, specPath });
  expect(a.spec).toBeDefined();
  expect(Object.values(a.spec!.status)).toContain('covered');
}, 60000);

test('collapsed paths feed no changed, risk, notInSpec or step output', async () => {
  const { makeRepo } = await import('../helpers/repo.ts');
  const r = await makeRepo();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-analyze-'));
  const store = openStore(path.join(tmp, 'g.sqlite'));
  cleanups.push(async () => { store.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  await r.write('src/a.py', 'def a():\n    return 1\n');
  await r.write('gen/lib_pb2.py', 'def lib():\n    return 1\n');
  await r.commit('base');
  await r.git('checkout', '-q', '-b', 'feat');
  await r.write('src/a.py', 'def a():\n    return 2\n');
  await r.write('gen/lib_pb2.py', 'def lib():\n    return 2\n\ndef lib2():\n    return a()\n');
  await r.write('gen/data.generated.json', '{}\n');
  await r.commit('change');
  const specPath = path.join(tmp, 'spec.md');
  await fs.writeFile(specPath, '# Plan\n- change `a`\n');
  const a = await analyzeStack(await openRepo(r.dir), store, {
    top: 'feat', base: 'main', fetch: false, gh: offlineGh, cfg: DEFAULT_CONFIG, order: 'steps', specPath,
  });
  expect(a.collapsed).toEqual(['gen/data.generated.json', 'gen/lib_pb2.py']);
  const mentions = (v: unknown): boolean => JSON.stringify(v).includes('gen/');
  expect(a.changed.some(id => id.includes('gen/'))).toBe(false);
  expect(a.changed).toHaveLength(1);
  expect(mentions(a.risks)).toBe(false);
  expect(mentions(a.spec!.notInSpec)).toBe(false);
  expect(mentions(a.steps)).toBe(false);
  expect(mentions(a.groups)).toBe(false);
  expect(mentions(a.readingPath)).toBe(false);
  expect(Object.keys(a.neighbours).some(id => id.includes('gen/'))).toBe(false);
}, 60000);

test('tests and entries cover only what the change touches', async () => {
  const { makeRepo } = await import('../helpers/repo.ts');
  const r = await makeRepo();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-analyze-'));
  const store = openStore(path.join(tmp, 'g.sqlite'));
  cleanups.push(async () => { store.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  const lib = (n: number) => Array.from({ length: n }, (_, i) => `def unrelated${i}():\n    return ${i}\n`).join('\n');
  await r.write('lib/big.py', lib(20));
  await r.write('lib/use.py', 'from big import unrelated0\n\ndef run_all():\n    unrelated0()\n');
  await r.write('src/core.py', 'def core():\n    return 1\n\ndef entry():\n    return core()\n');
  await r.write('tests/test_all.py', 'from lib.big import unrelated0\nfrom src.core import core\n\ndef test_core():\n    core()\n\ndef test_big():\n    unrelated0()\n');
  await r.commit('base');
  await r.git('checkout', '-q', '-b', 'feat');
  await r.write('src/core.py', 'def core():\n    return 2\n\ndef entry():\n    return core()\n');
  await r.commit('change core');
  const a = await analyzeStack(await openRepo(r.dir), store, {
    top: 'feat', base: 'main', fetch: false, gh: offlineGh, cfg: DEFAULT_CONFIG, order: 'steps',
  });
  const allowed = new Set([...a.changed, ...Object.keys(a.neighbours)]);
  const keys = Object.keys(a.tests.testedBy);
  expect(keys.length).toBeGreaterThan(0);
  for (const k of keys) expect(allowed.has(k)).toBe(true);
  expect(a.tests.testedBy['sym:src/core.py#core:function']).toEqual({ tests: ['sym:tests/test_all.py#test_core:function'], trust: 'likely' });
  expect(keys.some(k => k.includes('unrelated'))).toBe(false);
  expect(a.tests.units).toBeGreaterThanOrEqual(2);
  expect(typeof a.tests.units).toBe('number');
  // entries: only those on a path to the changed symbol
  const entryIds = a.entries.map(e => e.id);
  expect(entryIds).toContain('sym:src/core.py#entry:function');
  expect(entryIds.some(id => id.includes('unrelated') || id.includes('run_all'))).toBe(false);
}, 60000);

test('a change under a collapsed path appears in no rewrites', async () => {
  const { makeRepo } = await import('../helpers/repo.ts');
  const r = await makeRepo();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-analyze-'));
  const store = openStore(path.join(tmp, 'g.sqlite'));
  cleanups.push(async () => { store.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  await r.write('base.txt', 'base\n');
  await r.commit('base');
  await r.git('checkout', '-q', '-b', 'feat-1');
  await r.write('src/a.py', 'def a():\n    return 1\n');
  await r.write('gen/lib_pb2.py', 'def lib():\n    return 1\n');
  await r.commit('one');
  await r.git('checkout', '-q', '-b', 'feat-2');
  await r.write('src/a.py', 'def a():\n    return 2\n');
  await r.write('gen/lib_pb2.py', 'def lib():\n    return 2\n');
  await r.commit('two');
  const a = await analyzeStack(await openRepo(r.dir), store, {
    top: 'feat-2', base: 'main', fetch: false, gh: offlineGh, cfg: DEFAULT_CONFIG, order: 'steps',
  });
  expect(a.rewrites.map(w => w.path)).toEqual(['src/a.py']);
}, 60000);

test('line numbers are kept per layer: one layer alone, and base up to a layer', async () => {
  const { repo, store, opts } = await setup();
  const a = await analyzeStack(repo, store, opts);
  const l = a.layerLineNos!;
  expect(l.one).toHaveLength(3);
  expect(l.upto).toHaveLength(3);
  // feat-1 adds f1.py (2 lines), feat-2 adds f2.py, feat-3 adds f3.py.
  expect(Object.keys(l.one[1]!.changed)).toContain('f2.py');
  expect(Object.keys(l.one[1]!.changed)).not.toContain('f1.py');
  expect(Object.keys(l.upto[1]!.changed).sort()).toEqual(expect.arrayContaining(['f1.py', 'f2.py']));
  expect(Object.keys(l.upto[1]!.changed)).not.toContain('f3.py');
  expect(l.upto[2]!.changed).toEqual(a.changedLineNos);
}, 60000);
