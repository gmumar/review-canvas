import { expect, test } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

const run = promisify(execFile);
const bin = resolve('bin/review-canvas.mjs');

test('analyze, paths and trace commands', async () => {
  const { repo } = await makeThreeLayerStack();
  const home = mkdtempSync(join(tmpdir(), 'rc-home-'));
  const env = { ...process.env, REVIEW_CANVAS_HOME: home, REVIEW_CANVAS_GH: '/usr/bin/false' };
  try {
    const a = await run(process.execPath, [bin, 'analyze', 'feat-3', '--no-fetch', '--repo', repo.dir], { env });
    const out = JSON.parse(a.stdout);
    expect(Array.isArray(out.readingPath)).toBe(true);
    expect(out.readingPath.length).toBeGreaterThan(0);

    const id = 'sym:f1.py#one:function';
    const p = await run(process.execPath, [bin, 'paths', id, '--rev', 'feat-3', '--repo', repo.dir], { env });
    expect(Array.isArray(JSON.parse(p.stdout))).toBe(true);

    const l = await run(process.execPath, [bin, 'local', id, '--rev', 'feat-3', '--repo', repo.dir], { env });
    expect(JSON.parse(l.stdout).symbolId).toBe(id);

    const t = await run(process.execPath, [bin, 'trace', id, '--rev', 'feat-3', '--before', 'feat-1', '--repo', repo.dir], { env });
    const tr = JSON.parse(t.stdout);
    expect(tr.before.start).toBe(id);
    expect(tr.after.start).toBe(id);
    expect(tr.diff.nodes.length).toBeGreaterThan(0);

    const err = await run(process.execPath, [bin, 'trace', 'sym:nope', '--rev', 'feat-3', '--repo', repo.dir], { env })
      .then(() => null, e => e as { code: number; stderr: string });
    expect(err!.code).toBe(1);
    expect(err!.stderr.trim()).toMatch(/^error: .+/);
    expect(err!.stderr.trim().split('\n')).toHaveLength(1);
  } finally {
    await repo.cleanup();
    rmSync(home, { recursive: true, force: true });
  }
}, 90000);
