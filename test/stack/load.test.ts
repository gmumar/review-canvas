import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { openRepo } from '../../src/git/repo.ts';
import { getSymbols } from '../../src/index/indexer.ts';
import { diffSymbols } from '../../src/diff/symbols.ts';
import { vi } from 'vitest';
import { openStore } from '../../src/store/store.ts';
import { loadStack } from '../../src/stack/load.ts';
import type { PrMeta } from '../../src/graph/types.ts';
import { makeRepo } from '../helpers/repo.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

const run = promisify(execFile);
const pr = (number: number, head: string, base: string): PrMeta =>
  ({ number, title: `t${number}`, body: '', url: `u${number}`, headRefName: head, baseRefName: base });
const failingGh = async (): Promise<string> => { throw new Error('offline'); };

test('falls back to cached PRs with a note carrying the fetch time', async () => {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-load-'));
  const store = openStore(path.join(tmp, 'g.sqlite'));
  try {
    store.putPrCache([pr(1, 'feat-1', 'main'), pr(2, 'feat-2', 'feat-1'), pr(3, 'feat-3', 'feat-2')]);
    const time = store.getPrCacheTime()!;
    const report = await loadStack(await openRepo(r.dir), store, { top: 'feat-3', fetch: false, gh: failingGh });
    expect(report.notes).toContain(`PR data from cache (fetched ${time})`);
    expect(report.layers.map(l => l.pr?.number)).toEqual([1, 2, 3]);
  } finally { store.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); }
}, 60000);

test('fetch refreshes the stack from origin and notes the divergence', async () => {
  const r = await makeRepo();
  const clone = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-clone-'));
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-load-'));
  const store = openStore(path.join(tmp, 'g.sqlite'));
  try {
    await r.write('base.txt', 'base\n'); await r.commit('base');
    await r.git('checkout', '-q', '-b', 'feat-1'); await r.write('a.py', 'def a(): pass\n'); await r.commit('f1');
    await r.git('checkout', '-q', '-b', 'feat-2'); await r.write('b.py', 'def b(): pass\n'); await r.commit('f2');
    await r.checkout('main');
    await run('git', ['clone', '-q', r.dir, clone]);
    for (const b of ['feat-1', 'feat-2']) await run('git', ['-C', clone, 'branch', b, `origin/${b}`]);

    await r.checkout('feat-2');
    await r.write('b.py', 'def b(): return 2\n');
    const remoteSha = await r.commit('f2 advanced');

    const prs = [pr(1, 'feat-1', 'main'), pr(2, 'feat-2', 'feat-1')];
    const gh = async (): Promise<string> => JSON.stringify(prs);
    const report = await loadStack(await openRepo(clone), store, { top: 'feat-2', fetch: true, gh });
    expect(report.layers.map(l => l.branch)).toEqual(['feat-1', 'feat-2']);
    expect(report.layers[1].headSha).toBe(remoteSha);
    expect(report.notes).toContain('local feat-2 differs from origin; using origin');
    expect(report.notes).not.toContain('fetch failed; using local branches');
  } finally {
    store.close(); await r.cleanup();
    await fs.rm(clone, { recursive: true, force: true }); await fs.rm(tmp, { recursive: true, force: true });
  }
}, 60000);

test('diff reads only changed paths', async () => {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-load-'));
  const store = openStore(path.join(tmp, 'g.sqlite'));
  try {
    const repo = await openRepo(r.dir);
    const opts = { top: 'feat-3', fetch: false, gh: failingGh };
    await loadStack(repo, store, opts); // index everything
    const spy = vi.spyOn(store, 'getBlobFacts');
    const report = await loadStack(repo, store, opts);
    const allowed = new Set<string>();
    for (const l of report.layers) {
      const changed = new Set(store.getChangedPaths(l.diffBaseSha, l.headSha));
      for (const sha of [l.diffBaseSha, l.headSha]) {
        for (const f of store.getCommitFiles(sha)) if (changed.has(f.path)) allowed.add(f.blobSha);
      }
    }
    expect(spy.mock.calls.length).toBeGreaterThan(0);
    for (const [blob] of spy.mock.calls) expect(allowed.has(blob)).toBe(true);
    spy.mockRestore();
    for (const l of report.layers) {
      expect(l.changes.length).toBeGreaterThan(0);
      expect(l.changes).toEqual(diffSymbols(getSymbols(store, l.diffBaseSha), getSymbols(store, l.headSha)));
    }
  } finally { store.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); }
}, 60000);

test('fetches only heads that exist on origin', async () => {
  const r = await makeRepo();
  const clone = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-clone-'));
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-load-'));
  const store = openStore(path.join(tmp, 'g.sqlite'));
  try {
    await r.write('base.txt', 'base\n'); await r.commit('base');
    await r.git('checkout', '-q', '-b', 'feat-1'); await r.write('a.py', 'def a(): pass\n'); await r.commit('f1');
    await r.checkout('main');
    await run('git', ['clone', '-q', r.dir, clone]);
    await run('git', ['-C', clone, 'branch', 'feat-1', 'origin/feat-1']);
    const gh = async (): Promise<string> => JSON.stringify([pr(1, 'feat-1', 'main'), pr(2, 'gone', 'feat-1')]);
    const report = await loadStack(await openRepo(clone), store, { top: 'feat-1', fetch: true, gh });
    expect(report.notes.some(n => n.includes('fetch failed'))).toBe(false);
    expect(report.layers.map(l => l.branch)).toEqual(['feat-1']);
  } finally {
    store.close(); await r.cleanup();
    await fs.rm(clone, { recursive: true, force: true }); await fs.rm(tmp, { recursive: true, force: true });
  }
}, 60000);

test('notes when none of the PR heads exist on origin', async () => {
  const r = await makeRepo();
  const clone = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-clone-'));
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-load-'));
  const store = openStore(path.join(tmp, 'g.sqlite'));
  try {
    await r.write('base.txt', 'base\n'); await r.commit('base');
    await r.git('checkout', '-q', '-b', 'feat-1'); await r.write('a.py', 'def a(): pass\n'); await r.commit('f1');
    await r.checkout('main');
    await run('git', ['clone', '-q', r.dir, clone]);
    await run('git', ['-C', clone, 'branch', 'feat-1', 'origin/feat-1']);
    const gh = async (): Promise<string> => JSON.stringify([pr(7, 'gone-1', 'main'), pr(8, 'gone-2', 'gone-1')]);
    const report = await loadStack(await openRepo(clone), store, { top: 'feat-1', fetch: true, gh });
    expect(report.notes).toContain('no PR heads found on origin; using local branches');
    expect(report.notes.some(n => n.includes('fetch failed'))).toBe(false);
  } finally {
    store.close(); await r.cleanup();
    await fs.rm(clone, { recursive: true, force: true }); await fs.rm(tmp, { recursive: true, force: true });
  }
}, 60000);

test('merged top gets a note', async () => {
  const r = await makeRepo();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-load-'));
  const store = openStore(path.join(tmp, 'g.sqlite'));
  try {
    await r.write('base.txt', 'base\n'); await r.commit('base');
    await r.git('checkout', '-q', '-b', 'done'); await r.write('a.py', 'def a(): pass\n'); await r.commit('d1');
    await r.checkout('main'); await r.git('merge', '-q', '--no-ff', '-m', 'merge done', 'done');
    await r.write('m.txt', 'm\n'); await r.commit('more main');
    const report = await loadStack(await openRepo(r.dir), store, { top: 'done', fetch: false, gh: failingGh });
    expect(report.layers.length).toBe(0);
    expect(report.notes).toContain('top branch done is already merged into main');
    expect(report.explore).toBe('main');
  } finally { store.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); }
}, 60000);

test('a branch with no changes opens to explore', async () => {
  const r = await makeRepo();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-load-'));
  const store = openStore(path.join(tmp, 'g.sqlite'));
  try {
    await r.write('a.py', 'def a(): pass\n'); await r.commit('base');
    await r.git('checkout', '-q', '-b', 'fresh');
    const report = await loadStack(await openRepo(r.dir), store, { top: 'fresh', fetch: false, gh: failingGh });
    expect(report.layers).toEqual([]);
    expect(report.explore).toBe('fresh');
    const onMain = await loadStack(await openRepo(r.dir), store, { top: 'main', fetch: false, gh: failingGh });
    expect(onMain.explore).toBe('main');
  } finally { store.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); }
}, 60000);

test('report keeps commits and PR body', async () => {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-load-'));
  const store = openStore(path.join(tmp, 'g.sqlite'));
  try {
    const prs = [pr(1, 'feat-1', 'main'), pr(2, 'feat-2', 'feat-1'), pr(3, 'feat-3', 'feat-2')].map(p => ({ ...p, body: `body${p.number}` }));
    const gh = async (): Promise<string> => JSON.stringify(prs);
    const report = await loadStack(await openRepo(r.dir), store, { top: 'feat-3', fetch: true, gh });
    for (const l of report.layers) {
      expect(l.commits.length).toBeGreaterThan(0);
      expect(l.pr?.body).toBe(`body${l.pr!.number}`);
    }
  } finally { store.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); }
}, 60000);

test('with fetch off, gh is never run: only cached PR data is used', async () => {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-load-'));
  const store = openStore(path.join(tmp, 'g.sqlite'));
  try {
    let calls = 0;
    const gh = async (): Promise<string> => { calls++; return '[]'; };
    await loadStack(await openRepo(r.dir), store, { top: 'feat-3', fetch: false, gh });
    expect(calls).toBe(0);
  } finally { store.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); }
}, 60000);
