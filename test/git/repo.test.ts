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

test('remoteHeads and fetch never prompt and bound ssh; ls-remote has a timeout and `--`', async () => {
  const r = await makeRepo(); await r.write('a', '1'); await r.commit('1');
  const bin = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-fakegit-'));
  const log = path.join(bin, 'log.txt');
  const realGit = (await promisify(execFile)('which', ['git'])).stdout.trim();
  await fs.writeFile(path.join(bin, 'git'),
    `#!/bin/sh\ncase " $* " in *" ls-remote "*|*" fetch "*) echo "$* | $GIT_TERMINAL_PROMPT | $GIT_SSH_COMMAND" >> "${log}"; exit 0;; esac\nexec "${realGit}" "$@"\n`,
    { mode: 0o755 });
  const oldPath = process.env.PATH; const oldSsh = process.env.GIT_SSH_COMMAND;
  try {
    const repo = await openRepo(r.dir);
    process.env.PATH = `${bin}:${oldPath}`; delete process.env.GIT_SSH_COMMAND;
    await repo.remoteHeads('origin', ['a']);
    await repo.fetch('origin', ['a']);
    process.env.GIT_SSH_COMMAND = 'ssh -i mine';
    await repo.remoteHeads('origin', ['a']);
    const rows = (await fs.readFile(log, 'utf8')).trim().split('\n');
    expect(rows[0]).toBe('-C ' + repo.dir + ' ls-remote --heads origin -- a | 0 | ssh -o BatchMode=yes -o ConnectTimeout=10');
    expect(rows[1]).toContain('| 0 | ssh -o BatchMode=yes -o ConnectTimeout=10');
    expect(rows[2]).toContain('| 0 | ssh -i mine');
  } finally {
    process.env.PATH = oldPath;
    if (oldSsh === undefined) delete process.env.GIT_SSH_COMMAND; else process.env.GIT_SSH_COMMAND = oldSsh;
    await r.cleanup(); await fs.rm(bin, { recursive: true, force: true });
  }
});

test('grepMany attributes hits to each literal with one git grep', async () => {
  const r = await makeRepo();
  try {
    await r.write('a.txt', 'alpha\nbeta alpha\n'); await r.write('b.txt', 'gamma\n');
    const c = await r.commit('c'); const repo = await openRepo(r.dir);
    const got = await repo.grepMany(c, ['alpha', 'gamma', 'zeta'], 10);
    expect(got.get('alpha')).toEqual([{ path: 'a.txt', line: 1 }, { path: 'a.txt', line: 2 }]);
    expect(got.get('gamma')).toEqual([{ path: 'b.txt', line: 1 }]);
    expect(got.get('zeta')).toEqual([]);
    expect((await repo.grepMany(c, ['alpha'], 1)).get('alpha')).toHaveLength(1);
  } finally { await r.cleanup(); }
});

test('changedLines returns new-side added/changed line numbers per path', async () => {
  const r = await makeRepo();
  try {
    await r.write('a.txt', '1\n2\n3\n4\n5\n6\n'); await r.write('b.txt', 'x\n');
    const c1 = await r.commit('c1');
    await r.write('a.txt', '1\nTWO\n3\n4\n5\n6\nseven\neight\n'); await r.write('b.txt', 'x\n'); await r.write('n.txt', 'new\nfile\n');
    const c2 = await r.commit('c2'); const repo = await openRepo(r.dir);
    const got = await repo.changedLines(c1, c2, ['a.txt', 'b.txt', 'n.txt']);
    expect(got.get('a.txt')).toEqual([2, 7, 8]);
    expect(got.get('n.txt')).toEqual([1, 2]);
    expect(got.has('b.txt')).toBe(false);
    const gone = await repo.removedLines(c1, c2, ['a.txt', 'b.txt', 'n.txt']);
    expect(gone.get('a.txt')).toEqual([2]);
    expect(gone.has('n.txt')).toBe(false);
    expect(gone.has('b.txt')).toBe(false);
  } finally { await r.cleanup(); }
});

test('currentBranch names the checked-out branch', async () => {
  const r = await makeRepo();
  try {
    await r.write('a.txt', '1\n'); await r.commit('c1');
    const repo = await openRepo(r.dir);
    expect(await repo.currentBranch()).toMatch(/^(main|master)$/);
  } finally { await r.cleanup(); }
});
