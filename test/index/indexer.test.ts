import { afterEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRepo } from '../../src/git/repo.ts';
import { getSymbols, indexCommit } from '../../src/index/indexer.ts';
import * as extract from '../../src/index/extract.ts';
import { openStore, type Store } from '../../src/store/store.ts';
import { makeRepo, type FixtureRepo } from '../helpers/repo.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of cleanups.splice(0)) await c();
});

async function setup(): Promise<{ fx: FixtureRepo; store: Store; repo: Awaited<ReturnType<typeof openRepo>> }> {
  const fx = await makeRepo();
  const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
  const store = openStore(join(tmp, 'g.sqlite'));
  cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
  return { fx, store, repo: await openRepo(fx.dir) };
}

test('indexes a small repo', async () => {
  const { fx, store, repo } = await setup();
  await fx.write('a.py', 'def helper():\n    pass\n');
  await fx.write('b.ts', "import { helper } from './a';\nexport function main() { helper(); }\n");
  await fx.write('c.ts', 'export function main2() { main2(); }\n');
  await fx.commit('one');
  const r = await indexCommit(repo, store, 'HEAD');
  expect(r.parsed).toBe(3);
  expect(r.symbols).toBeGreaterThan(0);
  expect(r.edges).toBeGreaterThan(0);
  const ids = getSymbols(store, r.commit).map((s) => s.id);
  expect(ids).toContain('sym:a.py#helper:function');
  expect(ids).toContain('sym:b.ts#main:function');
});

test('reuses blobs across commits', async () => {
  const { fx, store, repo } = await setup();
  await fx.write('a.py', 'def a():\n    pass\n');
  await fx.write('b.py', 'def b():\n    pass\n');
  await fx.write('c.py', 'def c():\n    pass\n');
  await fx.commit('one');
  await indexCommit(repo, store, 'HEAD');
  await fx.write('b.py', 'def b2():\n    pass\n');
  await fx.commit('two');
  const r = await indexCommit(repo, store, 'HEAD');
  expect(r.parsed).toBe(1);
  expect(r.reused).toBe(2);
});

test('re-indexing a commit is a no-op', async () => {
  const { fx, store, repo } = await setup();
  await fx.write('a.py', 'def a():\n    pass\n');
  await fx.commit('one');
  const first = await indexCommit(repo, store, 'HEAD');
  const r = await indexCommit(repo, store, 'HEAD');
  expect(r.parsed).toBe(0);
  expect(r.reused).toBe(1);
  expect(r.symbols).toBe(first.symbols);
});

test('keeps going past bad files', async () => {
  const { fx, store, repo } = await setup();
  await fx.write('big.py', 'x' + '#'.repeat(1_000_000));
  await fx.write('bin.py', 'a = 1\0\n');
  await fx.write('node_modules/x/i.js', 'function f() {}\n');
  await fx.write('notes.md', '# hi\n');
  await fx.write('broken.py', 'def (:\n');
  await fx.commit('one');
  const r = await indexCommit(repo, store, 'HEAD');
  expect(r).toMatchObject({ files: 5, skipped: 3, unsupported: 1, parsed: 1 });
});

test('counts a throwing extractFile as failed', async () => {
  const { fx, store, repo } = await setup();
  await fx.write('a.py', 'def a():\n    pass\n');
  await fx.commit('one');
  vi.spyOn(extract, 'extractFile').mockImplementation(() => { throw new Error('boom'); });
  const r = await indexCommit(repo, store, 'HEAD');
  expect(r).toMatchObject({ files: 1, failed: 1, parsed: 0 });
  expect(store.getCommitFiles(r.commit)[0]!.status).toBe('failed');
});
