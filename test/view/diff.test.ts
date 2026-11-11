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

export async function diffSession() {
  const r = await makeRepo();
  await r.write('m.py', 'def keep():\n    return 1\n\n\ndef gone():\n    return 9\n\n\ndef fmt():\n    return 3\n');
  await r.write('notes.md', 'one\ntwo\n');
  await r.commit('base');
  await r.git('checkout', '-q', '-b', 'feat-1');
  await r.write('notes.md', 'one\nthree\n');
  await r.write('m.py', 'def keep():\n    x = 2\n    return x\n\n\ndef fmt():\n    return   3\n\n\ndef fresh():\n    return 5\n');
  await r.commit('change');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-diff-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const session = await openSession({ repoDir: r.dir, top: 'feat-1', fetch: false, gh: offlineGh });
  cleanups.push(async () => { session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  return session;
}

test('modified symbol has add and del lines with line numbers', async () => {
  const d = await symbolDiff(await diffSession(), 'sym:m.py#keep:function');
  expect(d.lines.some(l => l.kind === 'add')).toBe(true);
  expect(d.lines.some(l => l.kind === 'del' && l.text.includes('return 1') && l.base === 2)).toBe(true);
  expect(d.lines.find(l => l.kind === 'add')!.head).toBeGreaterThan(0);
  expect(d.formatOnly).toBe(false);
}, 60000);

test('added is all add, removed is all del and read from base', async () => {
  const s = await diffSession();
  const added = await symbolDiff(s, 'sym:m.py#fresh:function');
  expect(added.lines.length).toBeGreaterThan(0);
  expect(added.lines.every(l => l.kind === 'add')).toBe(true);
  const removed = await symbolDiff(s, 'sym:m.py#gone:function');
  expect(removed.lines.length).toBeGreaterThan(0);
  expect(removed.lines.every(l => l.kind === 'del')).toBe(true);
}, 60000);

test('whitespace-only change is formatOnly; unknown id throws', async () => {
  const s = await diffSession();
  expect((await symbolDiff(s, 'sym:m.py#fmt:function')).formatOnly).toBe(true);
  await expect(symbolDiff(s, 'sym:nope.py#x:function')).rejects.toThrow('not found: sym:nope.py#x:function');
}, 60000);

test('a file id diffs the whole file; a file with no symbols works too', async () => {
  const s = await diffSession();
  const d = await symbolDiff(s, 'file:m.py');
  expect(d.kind).toBe('file');
  expect(d.lines.some(l => l.kind === 'add' && l.text.includes('def fresh'))).toBe(true);
  expect(d.lines.some(l => l.kind === 'del' && l.text.includes('def gone'))).toBe(true);
  const md = await symbolDiff(s, 'file:notes.md');
  expect(md.lines.map(l => `${l.kind}:${l.text}`)).toEqual(['same:one', 'del:two', 'add:three']);
  await expect(symbolDiff(s, 'file:nope.txt')).rejects.toThrow('not found: file:nope.txt');
}, 60000);
