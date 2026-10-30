import { expect, test } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { makeRepo } from '../helpers/repo.ts';

const run = promisify(execFile);

test('index command prints IndexResult JSON', async () => {
  const fx = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), 'rc-home-'));
  try {
    await fx.write('a.py', 'def a():\n    pass\n');
    await fx.write('b.ts', 'export function b() {}\n');
    await fx.commit('one');
    const { stdout } = await run(process.execPath, [resolve('bin/review-canvas.mjs'), 'index', '--repo', fx.dir], {
      env: { ...process.env, REVIEW_CANVAS_HOME: home },
    });
    expect(JSON.parse(stdout).files).toBe(2);
  } finally {
    await fx.cleanup();
    rmSync(home, { recursive: true, force: true });
  }
}, 30000);
