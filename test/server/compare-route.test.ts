import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { registerApi } from '../../src/server/api.ts';
import { registerCompareRoute } from '../../src/server/compare-route.ts';
import { startServer } from '../../src/server/http.ts';
import { isDirty, snapshotWorktree } from '../../src/git/compare.ts';
import { openSession } from '../../src/session/session.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

registerApi();
registerCompareRoute();
const offlineGh = async (): Promise<string> => { throw new Error('offline'); };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  delete process.env.REVIEW_CANVAS_HOME;
});

async function setup() {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-cmp-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const open = (a: { top: string; base?: string; label?: string }) =>
    openSession({ repoDir: r.dir, top: a.top, base: a.base, topLabel: a.label, fetch: false, gh: offlineGh });
  const session = await open({ top: 'feat-3' });
  const server = await startServer(session, {
    compare: { repoDir: r.dir, fetch: false, gh: offlineGh, initial: { base: 'main', head: { kind: 'branch', name: 'feat-3' } }, open: a => open({ ...a }) },
  });
  cleanups.push(async () => { await server.close(); server.session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  const call = (method: string, route: string, body?: unknown) => fetch(`${server.url}${route}`, {
    method, headers: { Authorization: `Bearer ${server.token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { r, server, call };
}

test('GET /api/compare lists branches (current first), dirty and no PRs offline', async () => {
  const { r, call } = await setup();
  const j = await (await call('GET', '/api/compare')).json() as { base: string; head: unknown; branches: { name: string; current: boolean }[]; dirty: boolean; prs: unknown; running: boolean };
  expect(j.base).toBe('main');
  expect(j.head).toEqual({ kind: 'branch', name: 'feat-3' });
  expect(j.branches[0]).toMatchObject({ name: 'feat-3', current: true });
  expect(j.branches.map(b => b.name).sort()).toEqual(['feat-1', 'feat-2', 'feat-3', 'main']);
  expect(j.dirty).toBe(false);
  expect(j.prs).toBeNull();
  expect(j.running).toBe(false);
  await r.write('new.txt', 'hi\n');
  expect(((await (await call('GET', '/api/compare')).json()) as { dirty: boolean }).dirty).toBe(true);
}, 60000);

test('POST validates: unknown base, branch, PR, clean work tree', async () => {
  const { call } = await setup();
  const post = async (body: unknown) => (await call('POST', '/api/compare', body)).status;
  expect(await post({ base: 'nope', head: { kind: 'branch', name: 'feat-1' } })).toBe(400);
  expect(await post({ base: 'main', head: { kind: 'branch', name: 'nope' } })).toBe(400);
  expect(await post({ base: 'main', head: { kind: 'branch', name: '--upload-pack=x' } })).toBe(400);
  expect(await post({ base: 'main', head: { kind: 'pr', number: 5 } })).toBe(400);
  expect(await post({ base: 'main', head: { kind: 'worktree' } })).toBe(400);
  expect(await post({ base: 'main' })).toBe(400);
}, 60000);

test('POST swaps the session: /api/stack shows the new comparison, old page is told', async () => {
  const { server, call } = await setup();
  const before = (await (await call('GET', '/api/stack')).json()) as { layers: { branch: string }[] };
  expect(before.layers.map(l => l.branch)).toEqual(['feat-1', 'feat-2', 'feat-3']);
  const seen: unknown[] = [];
  const old = server.session;
  old.events.on('compare', (e: unknown) => seen.push(e));
  const res = await call('POST', '/api/compare', { base: 'main', head: { kind: 'branch', name: 'feat-1' } });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  expect(seen).toEqual([{ state: 'running' }, { state: 'done' }]);
  expect(server.session).not.toBe(old);
  const after = (await (await call('GET', '/api/stack')).json()) as { layers: { branch: string }[] };
  expect(after.layers.map(l => l.branch)).toEqual(['feat-1']);
  const j = (await (await call('GET', '/api/compare')).json()) as { head: unknown };
  expect(j.head).toEqual({ kind: 'branch', name: 'feat-1' });
}, 60000);

test('a second POST while one runs gets 409; a failed open keeps the old session', async () => {
  const { r, server } = await setup();
  const state = { release: () => {} };
  let fail = false;
  const gate = new Promise<void>(res => { state.release = res; });
  const s2 = await startServer(server.session, {
    compare: {
      repoDir: r.dir, fetch: false, gh: offlineGh, initial: { base: 'main', head: { kind: 'branch', name: 'feat-3' } },
      open: async () => { await gate; if (fail) throw new Error('boom'); return openSession({ repoDir: r.dir, top: 'feat-1', fetch: false, gh: offlineGh }); },
    },
  });
  cleanups.push(() => s2.close());
  const post = () => fetch(`${s2.url}/api/compare`, {
    method: 'POST', headers: { Authorization: `Bearer ${s2.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ base: 'main', head: { kind: 'branch', name: 'feat-1' } }),
  });
  const events: unknown[] = [];
  s2.session.events.on('compare', (e: unknown) => events.push(e));
  fail = true;
  const first = post();
  await new Promise(res => setTimeout(res, 300));
  expect((await post()).status).toBe(409);
  state.release();
  const res = await first;
  expect(res.status).toBe(500);
  expect(events).toEqual([{ state: 'running' }, { state: 'failed', error: 'boom' }]);
  const still = await fetch(`${s2.url}/api/stack`, { headers: { Authorization: `Bearer ${s2.token}` } });
  expect(((await still.json()) as { layers: unknown[] }).layers).toHaveLength(3);
}, 60000);

test('worktree head: snapshot is the top layer, labelled; git status and index are untouched', async () => {
  const { r, call, server } = await setup();
  await r.write('f3.py', 'def three():\n    return 33\n'); // modified
  await r.write('brand-new.py', 'def fresh():\n    return 1\n'); // untracked
  const status = await r.git('status', '--porcelain');
  const indexBefore = await r.git('ls-files', '-s');
  expect(await isDirty(r.dir)).toBe(true);

  const res = await call('POST', '/api/compare', { base: 'main', head: { kind: 'worktree' } });
  expect(res.status).toBe(200);
  expect(await r.git('status', '--porcelain')).toBe(status);
  expect(await r.git('ls-files', '-s')).toBe(indexBefore);

  const stack = (await (await call('GET', '/api/stack')).json()) as { layers: { branch: string }[] };
  expect(stack.layers.at(-1)!.branch).toBe('current changes');
  const paths = server.session.head.files.map(f => f.path);
  expect(paths).toContain('brand-new.py');
  expect(server.session.head.symbols.has('sym:f3.py#three:function')).toBe(true);
}, 60000);

test('snapshotWorktree leaves no ref behind and is a child of HEAD', async () => {
  const { repo } = await makeThreeLayerStack();
  try {
    await repo.write('u.txt', 'u\n');
    const refsBefore = await repo.git('for-each-ref');
    const sha = await snapshotWorktree(repo.dir);
    expect(await repo.git('rev-parse', `${sha}^`)).toBe(await repo.git('rev-parse', 'HEAD'));
    expect(await repo.git('show', `${sha}:u.txt`)).toBe('u\n');
    expect(await repo.git('for-each-ref')).toBe(refsBefore);
  } finally { await repo.cleanup(); }
}, 60000);

test('snapshotWorktree writes no objects into the repo', async () => {
  const { repo } = await makeThreeLayerStack();
  try {
    await repo.write('secret.env', 'TOKEN=only-here\n');
    const objects = async () => (await repo.git('count-objects', '-v')).match(/^count: (\d+)$/m)![1];
    const before = await objects();
    const sha = await snapshotWorktree(repo.dir);
    expect(await objects()).toBe(before);
    // Still readable by this process, through the private object folder.
    expect(await repo.git('show', `${sha}:secret.env`)).toBe('TOKEN=only-here\n');
    const blob = (await repo.git('rev-parse', `${sha}:secret.env`)).trim();
    const { execFile } = await import('node:child_process');
    const plain = { ...process.env };
    delete plain.GIT_ALTERNATE_OBJECT_DIRECTORIES;
    // A git run outside this process (no alternates) does not have it.
    await expect(new Promise((res, rej) => execFile('git', ['-C', repo.dir, 'cat-file', '-e', blob], { env: plain }, e => (e ? rej(e) : res(null))))).rejects.toBeTruthy();
  } finally { await repo.cleanup(); }
}, 60000);
