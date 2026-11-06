import { expect, test } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { makeRepo } from '../helpers/repo.ts';

const run = promisify(execFile);
const bin = resolve('bin/review-canvas.mjs');

test('stack command resolves a stack from git history and diffs symbols', async () => {
  const fx = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), 'rc-home-'));
  try {
    await fx.write('app.py', 'def handle(): return load()\ndef load(): return 1\n');
    await fx.commit('base');
    await fx.branch('feat-1');
    await fx.checkout('feat-1');
    await fx.write('app.py', 'def handle(): return load()\ndef load(): return 2\n');
    await fx.commit('feat-1');
    await fx.branch('feat-2');
    await fx.checkout('feat-2');
    await fx.write('app.py', 'def handle(): return  load( )\ndef load(): return 2\ndef save(): pass\n');
    await fx.commit('feat-2');

    const { stdout } = await run(process.execPath, [bin, 'stack', 'feat-2', '--no-fetch', '--repo', fx.dir], {
      env: { ...process.env, REVIEW_CANVAS_HOME: home, REVIEW_CANVAS_GH: '/nonexistent/gh' },
    });
    const report = JSON.parse(stdout);
    expect(report.source).toBe('ancestry');
    expect(report.notes).toContain('GitHub not reachable; stack from git history');
    expect(report.layers).toHaveLength(2);
    const pick = (c: { kind: string; qualifiedName: string }[]) =>
      c.map(x => ({ kind: x.kind, qualifiedName: x.qualifiedName }));
    expect(pick(report.layers[0].changes)).toEqual([{ kind: 'modified', qualifiedName: 'load' }]);
    const l1 = [...report.layers[1].changes].sort((a, b) => a.startLine - b.startLine);
    expect(pick(l1)).toEqual([
      { kind: 'format-only', qualifiedName: 'handle' },
      { kind: 'added', qualifiedName: 'save' },
    ]);
  } finally {
    await fx.cleanup();
    rmSync(home, { recursive: true, force: true });
  }
}, 60000);

test('stack command prints a friendly error and exits non-zero for an unknown branch', async () => {
  const fx = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), 'rc-home-'));
  try {
    await fx.write('a.py', 'def a():\n    pass\n');
    await fx.commit('one');
    const err = await run(process.execPath, [bin, 'stack', 'nope', '--no-fetch', '--repo', fx.dir], {
      env: { ...process.env, REVIEW_CANVAS_HOME: home, REVIEW_CANVAS_GH: '/nonexistent/gh' },
    }).then(() => null, e => e as { code: number; stderr: string });
    expect(err).not.toBeNull();
    expect(err!.code).toBe(1);
    expect(err!.stderr.trim()).toMatch(/^error: branch not found: nope \(branches here: .*main.*\)$/);
  } finally {
    await fx.cleanup();
    rmSync(home, { recursive: true, force: true });
  }
}, 30000);
