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
  const stepGroups = new Set(a.steps.map(s => s.group));
  for (const g of live) expect(stepGroups.has(g.id)).toBe(true);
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
