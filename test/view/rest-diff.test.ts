import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { openSession } from '../../src/session/session.ts';
import { symbolDiff } from '../../src/view/diff.ts';
import { makeRepo } from '../helpers/repo.ts';

const offlineGh = async (): Promise<string> => { throw new Error('offline'); };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  delete process.env.REVIEW_CANVAS_HOME;
});

const BASE = 'import os\n\ndef a():\n    return 1\n\n\ndef b():\n    return 2\n\n\nrun()\n';
const HEAD = 'import os\nimport sys\n\ndef a():\n    return 1\n\n\ndef b():\n    return 2\n\n\nrun(1)\n';

async function restSession() {
  const r = await makeRepo();
  await r.write('m.py', BASE);
  await r.commit('base');
  await r.git('checkout', '-q', '-b', 'feat-1');
  await r.write('m.py', HEAD);
  await r.commit('change');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-rest-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const session = await openSession({ repoDir: r.dir, top: 'feat-1', fetch: false, gh: offlineGh });
  cleanups.push(async () => { session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  return session;
}

test('imports diff holds only the import lines, both sides', async () => {
  const d = await symbolDiff(await restSession(), 'rest:imports:m.py');
  expect(d).toMatchObject({ id: 'rest:imports:m.py', path: 'm.py', kind: 'imports', formatOnly: false });
  expect(d.lines.map((l) => [l.kind, l.text])).toEqual([['same', 'import os'], ['add', 'import sys']]);
}, 60000);

test('other lines diff holds only the top-level code, base and head, with a gap only between far lines', async () => {
  const d = await symbolDiff(await restSession(), 'rest:other:m.py');
  expect(d.lines.map((l) => [l.kind, l.text])).toEqual([['del', 'run()'], ['add', 'run(1)']]);
  expect(d.lines.find((l) => l.kind === 'del')).toMatchObject({ base: 11 });
  expect(d.lines.find((l) => l.kind === 'add')).toMatchObject({ head: 12 });
}, 60000);

test('a rest id of a file that does not exist is not found', async () => {
  await expect(symbolDiff(await restSession(), 'rest:other:nope.py')).rejects.toThrow('not found');
}, 60000);
