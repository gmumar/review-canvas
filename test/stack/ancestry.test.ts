import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { openRepo } from '../../src/git/repo.ts';
import { defaultBase, detectStackFromAncestry, baseFor, resolveRef } from '../../src/stack/ancestry.ts';
import { makeRepo } from '../helpers/repo.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

const run = promisify(execFile);

test('finds a three-layer stack', async () => {
  const { repo: r, shas } = await makeThreeLayerStack();
  try {
    const layers = await detectStackFromAncestry(await openRepo(r.dir), 'feat-3', 'main');
    expect(layers.map(l => l.branch)).toEqual(['feat-1', 'feat-2', 'feat-3']);
    expect(layers.map(l => l.commits.length)).toEqual([2, 1, 1]);
    expect(layers.map(l => l.headSha)).toEqual([shas.feat1, shas.feat2, shas.feat3]);
  } finally { await r.cleanup(); }
});

test('handles slashed and remote-only branches', async () => {
  const r = await makeRepo();
  const dir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-clone-'));
  try {
    await r.write('a', '0'); await r.commit('base');
    await r.git('checkout', '-q', '-b', 'feat/a'); await r.write('a', '1'); await r.commit('a');
    await r.git('checkout', '-q', '-b', 'feat/b'); await r.write('a', '2'); await r.commit('b');
    await r.checkout('main');
    await run('git', ['clone', '-q', r.dir, dir2]);
    const layers = await detectStackFromAncestry(await openRepo(dir2), 'feat/b', 'main');
    expect(layers.map(l => l.branch)).toEqual(['feat/a', 'feat/b']);
  } finally { await r.cleanup(); await fs.rm(dir2, { recursive: true, force: true }); }
});

test('ignores unrelated branches', async () => {
  const { repo: r } = await makeThreeLayerStack();
  try {
    await r.git('checkout', '-q', '-b', 'other', 'main');
    await r.write('o.txt', 'o'); await r.commit('other');
    const layers = await detectStackFromAncestry(await openRepo(r.dir), 'feat-3', 'main');
    expect(layers.map(l => l.branch)).toEqual(['feat-1', 'feat-2', 'feat-3']);
  } finally { await r.cleanup(); }
});

test('top equal to base has no layers (nothing to review: explore it)', async () => {
  const { repo: r } = await makeThreeLayerStack();
  try {
    expect(await detectStackFromAncestry(await openRepo(r.dir), 'main', 'main')).toEqual([]);
  } finally { await r.cleanup(); }
});

test('reviews a local branch against its own origin copy (same name, different commits)', async () => {
  const r = await makeRepo();
  try {
    await r.write('a', '0'); await r.commit('base');
    await r.git('checkout', '-q', '-b', 'feat');
    await r.write('a', '1'); const pushed = await r.commit('pushed');
    await r.git('update-ref', 'refs/remotes/origin/feat', pushed);
    await r.write('a', '2'); await r.commit('local 1');
    await r.write('a', '3'); await r.commit('local 2');
    const layers = await detectStackFromAncestry(await openRepo(r.dir), 'feat', 'origin/feat');
    expect(layers.map(l => l.branch)).toEqual(['feat']);
    expect(layers[0]!.commits).toHaveLength(2);
    // Naming the branch itself as base means its origin copy.
    expect(await baseFor(await openRepo(r.dir), 'feat', 'feat')).toBe('origin/feat');
    expect(await baseFor(await openRepo(r.dir), 'feat', 'main')).toBe('main');
  } finally { await r.cleanup(); }
});

test('defaultBase falls back to master', async () => {
  const r = await makeRepo();
  try {
    await r.write('a', '0'); await r.commit('base');
    await r.git('branch', '-m', 'main', 'master');
    expect(await defaultBase(await openRepo(r.dir))).toBe('master');
  } finally { await r.cleanup(); }
});

test('a repo with no commits says so, not "branch not found"', async () => {
  const r = await makeRepo();
  try {
    await expect(resolveRef(await openRepo(r.dir), 'main')).rejects.toThrow('main has no commits yet');
  } finally { await r.cleanup(); }
});
