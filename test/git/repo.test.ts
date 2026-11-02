import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { openRepo } from '../../src/git/repo.ts';
import { makeRepo } from '../helpers/repo.ts';

test('revParse and listTree', async () => {
  const r = await makeRepo(); await r.write('a/b.py', 'x = 1\n'); const c = await r.commit('c1');
  const repo = await openRepo(r.dir);
  expect(await repo.revParse('HEAD')).toBe(c);
  expect(await repo.listTree(c)).toEqual([{ path: 'a/b.py', blobSha: expect.stringMatching(/^[0-9a-f]{40}$/), size: 6 }]);
});
test('readBlobs streams many blobs through one process', async () => {
  const r = await makeRepo(); for (let i = 0; i < 50; i++) await r.write(`f${i}.txt`, `n${i}\n`);
  const c = await r.commit('c'); const repo = await openRepo(r.dir);
  const tree = await repo.listTree(c); const got = new Map<string, string>();
  for await (const b of repo.readBlobs(tree.map(t => t.blobSha))) got.set(b.sha, b.content.toString());
  expect(got.size).toBe(50); expect(got.get(tree.find(t => t.path === 'f7.txt')!.blobSha)).toBe('n7\n');
});
test('firstParentRange returns commits oldest first, excluding from', async () => {
  const r = await makeRepo(); await r.write('a', '1'); const c1 = await r.commit('1');
  await r.write('a', '2'); const c2 = await r.commit('2'); await r.write('a', '3'); const c3 = await r.commit('3');
  expect(await (await openRepo(r.dir)).firstParentRange(c1, c3)).toEqual([c2, c3]);
});
test('listRefs marks remote refs', async () => {
  const r = await makeRepo(); await r.write('a', '1'); const c = await r.commit('1');
  const dir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-')); await promisify(execFile)('git', ['clone', '-q', r.dir, dir2]);
  const refs = await (await openRepo(dir2)).listRefs();
  expect(refs).toEqual(expect.arrayContaining([{ name: 'main', sha: c, remote: false }, { name: 'origin/main', sha: c, remote: true }]));
  expect(refs.some(x => x.name.endsWith('/HEAD'))).toBe(false);
});
test('openRepo rejects a non-repo', async () => {
  await expect(openRepo(os.tmpdir())).rejects.toThrow('not a git repository');
});

test('openRepo from a subdirectory uses the repo root', async () => {
  const r = await makeRepo(); await r.write('sub/deep/a.py', 'x = 1\n'); await r.write('top.py', 'y = 2\n');
  const c = await r.commit('c1');
  const repo = await openRepo(path.join(r.dir, 'sub'));
  expect(repo.dir).toBe(await fs.realpath(r.dir));
  expect((await repo.listTree(c)).map(t => t.path).sort()).toEqual(['sub/deep/a.py', 'top.py']);
});

test('remoteHeads lists existing heads, null on a bad remote', async () => {
  const r = await makeRepo(); await r.write('a', '1'); await r.commit('1'); await r.branch('a');
  const clone = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-'));
  try {
    await promisify(execFile)('git', ['clone', '-q', r.dir, clone]);
    const repo = await openRepo(clone);
    expect(await repo.remoteHeads('origin', ['a', 'gone'])).toEqual(new Set(['a']));
    expect(await repo.remoteHeads('nope', ['a'])).toBeNull();
  } finally { await r.cleanup(); await fs.rm(clone, { recursive: true, force: true }); }
});

test('grep returns path and line, handles ":" in paths, empty on no match', async () => {
  const r = await makeRepo();
  try {
    await r.write('x/a:b.txt', 'one\nneedle here\n'); await r.write('c.txt', 'needle\n');
    const c = await r.commit('c'); const repo = await openRepo(r.dir);
    expect((await repo.grep(c, 'needle', 10)).sort((p, q) => p.path.localeCompare(q.path)))
      .toEqual([{ path: 'c.txt', line: 1 }, { path: 'x/a:b.txt', line: 2 }]);
    expect(await repo.grep(c, 'needle', 1)).toHaveLength(1);
    expect(await repo.grep(c, 'absent', 10)).toEqual([]);
  } finally { await r.cleanup(); }
});
test('commitMessages returns full messages in input order', async () => {
  const r = await makeRepo(); await r.write('a', '1'); const c1 = await r.commit('first\n\nbody one');
  await r.write('a', '2'); const c2 = await r.commit('second');
  const repo = await openRepo(r.dir);
  expect(await repo.commitMessages([c2, c1])).toEqual(['second', 'first\n\nbody one']);
  expect(await repo.commitMessages([])).toEqual([]);
  await r.cleanup();
});
