import { afterEach, expect, test } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { makeRepo } from '../helpers/repo.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

const run = promisify(execFile);
const bin = resolve('bin/review-canvas.mjs');
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0)) await c(); });

function homeEnv() {
  const home = mkdtempSync(join(tmpdir(), 'rc-home-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  return { ...process.env, REVIEW_CANVAS_HOME: home, REVIEW_CANVAS_GH: '/usr/bin/false' };
}
const cli = (env: NodeJS.ProcessEnv, ...args: string[]) => run(process.execPath, [bin, ...args], { env });

test('trace --before works for a symbol that is new in the head revision', async () => {
  const { repo } = await makeThreeLayerStack();
  cleanups.push(() => repo.cleanup());
  const env = homeEnv();
  const id = 'sym:f2.py#two:function'; // added in feat-2
  const t = await cli(env, 'trace', id, '--rev', 'feat-3', '--before', 'feat-1', '--repo', repo.dir);
  const out = JSON.parse(t.stdout);
  expect(out.before.nodes).toEqual([]);
  expect(out.after.nodes).toEqual([id]);
  expect(out.diff.nodes).toEqual([{ id, state: 'added' }]);
});

test('trace --before follows a renamed symbol back to its old id', async () => {
  const r = await makeRepo();
  cleanups.push(() => r.cleanup());
  await r.write('m.py', 'def old_name(x):\n    return helper(x) + 1\n\ndef helper(x):\n    return x\n');
  await r.commit('base');
  await r.git('checkout', '-q', '-b', 'feat');
  await r.write('m.py', 'def new_name(x):\n    return helper(x) + 1\n\ndef helper(x):\n    return x\n');
  await r.commit('rename');
  const out = JSON.parse((await cli(homeEnv(), 'trace', 'sym:m.py#new_name:function', '--rev', 'feat', '--before', 'main', '--repo', r.dir)).stdout);
  expect(out.before.start).toBe('sym:m.py#old_name:function');
  expect(out.diff.nodes).toContainEqual({ id: 'sym:m.py#new_name:function', state: 'same' });
});

test('maxEntryPaths and maxTraceDepth come from --config', async () => {
  const r = await makeRepo();
  cleanups.push(() => r.cleanup());
  await r.write('m.py', 'def e1():\n    target()\n\ndef e2():\n    target()\n\ndef target():\n    a()\n\ndef a():\n    b()\n\ndef b():\n    return 1\n');
  await r.commit('c');
  const env = homeEnv();
  const target = 'sym:m.py#target:function';
  const base = ['--rev', 'HEAD', '--repo', r.dir];
  expect(JSON.parse((await cli(env, 'paths', target, ...base)).stdout)).toHaveLength(2);

  const cfg = join(mkdtempSync(join(tmpdir(), 'rc-cfg-')), 'c.json');
  cleanups.push(() => rmSync(join(cfg, '..'), { recursive: true, force: true }));
  writeFileSync(cfg, JSON.stringify({ maxEntryPaths: 1, maxTraceDepth: 1 }));
  expect(JSON.parse((await cli(env, 'paths', target, ...base, '--config', cfg)).stdout)).toHaveLength(1);
  expect(JSON.parse((await cli(env, 'paths', target, ...base, '--config', cfg, '--max', '2')).stdout)).toHaveLength(2);

  expect(JSON.parse((await cli(env, 'trace', target, ...base)).stdout).nodes).toHaveLength(3); // target, a, b
  expect(JSON.parse((await cli(env, 'trace', target, ...base, '--config', cfg)).stdout).nodes).toHaveLength(2);
  expect(JSON.parse((await cli(env, 'trace', target, ...base, '--config', cfg, '--depth', '2')).stdout).nodes).toHaveLength(3);
}, 60000);
