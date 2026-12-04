import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { registerApi, lastExpand } from '../../src/server/api.ts';
import { startServer } from '../../src/server/http.ts';
import { openSession } from '../../src/session/session.ts';
import { makeRepo } from '../helpers/repo.ts';

registerApi();
const offlineGh = async (): Promise<string> => { throw new Error('offline'); };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  delete process.env.REVIEW_CANVAS_HOME;
});

const KEEP = 'sym:m.py#keep:function';
const GONE = 'sym:m.py#gone:function';
const AUTH = (token: string) => ({ Authorization: `Bearer ${token}` });

async function setup(extra = '', other: Record<string, string> = {}) {
  const r = await makeRepo();
  await r.write('m.py', 'def keep():\n    return 1\n\n\ndef gone():\n    return 9\n\n\ndef caller():\n    return keep()\n');
  await r.commit('base');
  await r.git('checkout', '-q', '-b', 'feat-1');
  await r.write('m.py', 'def keep():\n    x = 2\n    return x\n\n\ndef caller():\n    return keep()\n\n\ndef fresh():\n    return keep()\n' + extra);
  for (const [f, c] of Object.entries(other)) await r.write(f, c);
  await r.commit('change');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-api-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const session = await openSession({ repoDir: r.dir, top: 'feat-1', fetch: false, gh: offlineGh });
  const server = await startServer(session);
  cleanups.push(async () => { await server.close(); session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  const get = (p: string, token: string | null = server.token) =>
    fetch(`${server.url}${p}`, { headers: token === null ? {} : { Authorization: `Bearer ${token}` } });
  const json = async (p: string): Promise<Record<string, any>> => { const res = await get(p); expect(res.status).toBe(200); return (await res.json()) as Record<string, any>; };
  return { session, server, get, json };
}

test('every route needs the token', async () => {
  const { get, server } = await setup();
  for (const p of ['/api/stack', '/api/view', `/api/node/${encodeURIComponent(KEEP)}`, '/api/spec', '/api/groups', '/api/screen', '/api/reading', '/api/events']) {
    expect((await get(p, null)).status).toBe(401);
  }
  for (const [p, body] of [['/api/select', { nodes: [] }], ['/api/review', { id: 1, status: 'accepted' }]] as const) {
    const res = await fetch(`${server.url}${p}`, { method: 'POST', body: JSON.stringify(body) });
    expect(res.status).toBe(401);
  }
}, 60000);

test('read routes return their top-level keys', async () => {
  const { json } = await setup();
  const enc = encodeURIComponent(KEEP);
  const stack = await json('/api/stack');
  expect(Object.keys(stack)).toEqual(expect.arrayContaining(['base', 'source', 'notes', 'layers', 'steps']));
  expect(typeof stack.steps).toBe('number');
  expect(stack.layers[0]).toMatchObject({ index: 0, branch: 'feat-1' });
  expect(Object.keys(await json('/api/view?layers=one:0'))).toEqual(expect.arrayContaining(['nodes', 'edges', 'truncated']));
  const node = await json(`/api/node/${enc}`);
  expect(node).toMatchObject({ id: KEEP, at: 'head', tone: 'changed' });
  expect(Object.keys(node)).toEqual(expect.arrayContaining(['facts', 'descriptions', 'risks', 'testedBy', 'spec', 'groups', 'steps', 'questions']));
  expect((await json(`/api/node/${encodeURIComponent(GONE)}`)).at).toBe('base');
  const groups = await json('/api/groups');
  expect(Object.keys(groups)).toEqual(['groups', 'stories', 'steps']);
  for (const st of groups.steps) expect(st).toMatchObject({ at: expect.any(String), lit: expect.any(Array) });
  const root = await json('/api/screen');
  // The fixture has one file, so the one-card levels are skipped; the crumbs keep them.
  expect(root).toMatchObject({ kind: 'cards', at: 'file:m.py', page: { index: 0, total: 1 } });
  expect(root.crumbs[0]).toMatchObject({ id: 'root', skipped: true });
  expect((await json('/api/screen?order=by-pr')).kind).toBe('cards');
  expect(root.cards.length).toBeGreaterThan(0);
  const focus = await json(`/api/screen?at=${enc}&layers=stack`);
  expect(focus).toMatchObject({ kind: 'focus', at: KEEP });
  expect(focus.callers.map((c: { id: string }) => c.id)).toContain('sym:m.py#caller:function');
  expect(Array.isArray((await json('/api/reading?order=by-pr')).steps)).toBe(true);
  expect(Object.keys(await json(`/api/paths/${enc}`))).toContain('paths');
  expect(await json(`/api/tests/${enc}`)).toMatchObject({ id: KEEP, trust: 'likely' });
  const trace = await json(`/api/trace?id=${encodeURIComponent('sym:m.py#caller:function')}&dir=forward`);
  expect(trace).toMatchObject({ direction: 'forward' });
  expect(trace.nodes).toContain(KEEP);
}, 60000);

test('unknown ids give 404; bad params give 400', async () => {
  const { get } = await setup();
  const res = await get(`/api/node/${encodeURIComponent('sym:x.py#y:function')}`);
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: 'not found: sym:x.py#y:function' });
  expect((await get(`/api/diff/${encodeURIComponent('sym:x.py#y:function')}`)).status).toBe(404);
  expect((await get('/api/trace?id=sym:nope')).status).toBe(404);
  expect((await get('/api/view?layers=bogus')).status).toBe(400);
  expect((await get('/api/screen?at=area:nope')).status).toBe(404);
  expect((await get(`/api/screen?at=${encodeURIComponent('sym:x.py#y:function')}`)).status).toBe(404);
  expect((await get('/api/screen?page=-1')).status).toBe(400);
  expect((await get('/api/reading?order=bogus')).status).toBe(400);
  expect((await get('/api/screen?order=bogus')).status).toBe(400);
}, 60000);

test('tree: parses its comma lists and ignores unknown ids', async () => {
  const { json, get } = await setup();
  const closed = await json('/api/tree');
  expect(Object.keys(closed)).toEqual(['nodes', 'links']);
  expect(closed.nodes[0]).toMatchObject({ id: 'root', parent: null });
  const withKeep = await json(`/api/tree?open=${encodeURIComponent('area:nope,')}&keep=${encodeURIComponent(`${KEEP},sym:x.py#y:function`)}&layers=stack`);
  expect(withKeep.nodes.map((n: { id: string }) => n.id)).toContain(KEEP);
  expect(withKeep.nodes.find((n: { id: string }) => n.id === KEEP).kept).toBe(true);
  expect((await get('/api/tree?layers=bogus')).status).toBe(400);
  expect((await get('/api/tree', null)).status).toBe(401);
}, 60000);

test('node and diff answer for the imports and other-lines rows of a file', async () => {
  const { json } = await setup();
  const id = encodeURIComponent('rest:imports:m.py');
  expect(await json(`/api/node/${id}`)).toMatchObject({ id: 'rest:imports:m.py', facts: { kind: 'imports', path: 'm.py' }, questions: [] });
  expect(await json(`/api/diff/${id}`)).toMatchObject({ id: 'rest:imports:m.py', path: 'm.py', kind: 'imports', lines: [] });
  expect(await json(`/api/node/${encodeURIComponent('rest:other:m.py')}`)).toMatchObject({ facts: { kind: 'other lines' } });
}, 60000);

test('diff: modified has add and del, removed is all del', async () => {
  const { json } = await setup();
  const mod = await json(`/api/diff/${encodeURIComponent(KEEP)}`);
  expect(mod.lines.some((l: { kind: string }) => l.kind === 'add')).toBe(true);
  expect(mod.lines.some((l: { kind: string }) => l.kind === 'del')).toBe(true);
  const gone = await json(`/api/diff/${encodeURIComponent(GONE)}`);
  expect(gone.lines.length).toBeGreaterThan(0);
  expect(gone.lines.every((l: { kind: string }) => l.kind === 'del')).toBe(true);
}, 60000);

test('spec is null without a spec', async () => {
  const { json } = await setup();
  expect(await json('/api/spec')).toEqual({ spec: null });
}, 60000);

test('trace with before=1 returns before, after and diff', async () => {
  const { json } = await setup();
  const t = await json(`/api/trace?id=${encodeURIComponent('sym:m.py#caller:function')}&dir=forward&before=1`);
  expect(Object.keys(t).sort()).toEqual(['after', 'before', 'changed', 'diff', 'headIds']);
  expect(t.diff.nodes.length).toBeGreaterThan(0);
  expect(Array.isArray(t.changed)).toBe(true);
  for (const id of t.changed) expect(t.after.nodes.concat(t.before.nodes)).toContain(id);
}, 60000);

test('review sets status and returns the annotation', async () => {
  const { session, server } = await setup();
  const w = await session.write({ kind: 'description', target: KEEP, text: 'keeps', citations: [{ node: KEEP }] });
  expect(w.ok).toBe(true);
  const id = w.annotation!.id;
  const res = await fetch(`${server.url}/api/review`, {
    method: 'POST', headers: { Authorization: `Bearer ${server.token}` }, body: JSON.stringify({ id, status: 'accepted' }),
  });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ id, status: 'accepted' });
  const bad = await fetch(`${server.url}/api/review`, { method: 'POST', headers: { Authorization: `Bearer ${server.token}` }, body: JSON.stringify({ id, status: 'nope' }) });
  expect(bad.status).toBe(400);
}, 60000);

test('select emits one selection event on the stream', async () => {
  const { server } = await setup();
  const ctl = new AbortController();
  const res = await fetch(`${server.url}/api/events`, { headers: { Authorization: `Bearer ${server.token}` }, signal: ctl.signal });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const post = await fetch(`${server.url}/api/select`, {
    method: 'POST', headers: { Authorization: `Bearer ${server.token}` }, body: JSON.stringify({ nodes: [KEEP] }),
  });
  expect(await post.json()).toEqual({ ok: true });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let text = '';
  while (!text.includes('event: selection') || !text.endsWith('\n\n')) {
    const { value, done } = await reader.read();
    if (done) break;
    text += dec.decode(value);
  }
  ctl.abort();
  expect(text).toContain(`event: selection\ndata: ${JSON.stringify({ nodes: [KEEP] })}\n\n`);
  expect(text.match(/event: selection/g)).toHaveLength(1);
}, 60000);

test('oversized body gets 413', async () => {
  const { server } = await setup();
  const res = await fetch(`${server.url}/api/select`, { method: 'POST', headers: AUTH(server.token), body: JSON.stringify({ nodes: ['x'.repeat(1024 * 1024 + 10)] }) });
  expect(res.status).toBe(413);
}, 60000);

test('select drops unknown ids and caps the count', async () => {
  const { server, session } = await setup();
  const post = (nodes: string[]) => fetch(`${server.url}/api/select`, { method: 'POST', headers: AUTH(server.token), body: JSON.stringify({ nodes }) });
  await post([KEEP, 'sym:nope.py#x:function']);
  expect(session.selection).toEqual({ nodes: [KEEP] });
  await post(Array.from({ length: 500 }, () => KEEP));
  expect(session.selection!.nodes).toHaveLength(200);
}, 60000);

test('trace before=1 on a symbol added in head returns an empty before', async () => {
  const { get } = await setup();
  const res = await get(`/api/trace?id=${encodeURIComponent('sym:m.py#fresh:function')}&dir=forward&before=1`);
  expect(res.status).toBe(200);
  const t = (await res.json()) as { before: { nodes: string[] }; after: { nodes: string[] } };
  expect(t.before.nodes).toEqual([]);
  expect(t.after.nodes).toContain(KEEP);
}, 60000);

test('lastExpand keeps the most recent 50 ids', () => {
  const ids = Array.from({ length: 60 }, (_, i) => `a${i}`);
  expect(lastExpand(ids)).toEqual(ids.slice(10));
  expect(lastExpand(['x'])).toEqual(['x']);
});

test('trace applies active gap-links as AI edges and marks the gap filled', async () => {
  const { session, json } = await setup('\n\ndef wiring():\n    return helper()\n', { 'h1.py': 'def helper():\n    return 1\n', 'h2.py': 'def helper():\n    return 2\n' });
  const WIRING = 'sym:m.py#wiring:function';
  const url = `/api/trace?id=${encodeURIComponent(WIRING)}&dir=forward`;
  const before = await json(url);
  expect(before.gaps.length).toBeGreaterThan(0);
  expect(before.gaps[0].filled).toBeNull();
  const gap = before.gaps[0].key as string;
  const w = await session.write({ kind: 'gap-link', target: gap, text: 'dispatches to keep', citations: [{ node: KEEP }], link: { from: gap, to: KEEP }, data: { to: KEEP } });
  expect(w.ok).toBe(true);
  const after = await json(url);
  expect(after.gaps[0].filled).toMatchObject({ to: KEEP });
  expect(after.edges).toContainEqual({ src: WIRING, dst: KEEP, trust: 'ai' });
  expect(after.nodes).toContain(KEEP);
  await session.review(w.annotation!.id, 'rejected');
  expect((await json(url)).gaps[0].filled).toBeNull();
}, 60000);

test('node tone for files and areas matches what the canvas shows', async () => {
  const { session, json } = await setup();
  const view = await json('/api/view');
  const rolled = view.nodes.filter((n: any) => n.kind !== 'symbol');
  expect(rolled.length).toBeGreaterThan(0);
  for (const n of rolled) {
    expect((await json(`/api/node/${encodeURIComponent(n.id)}`)).tone).toBe(n.tone);
  }
  expect(session.analysis.areas.length).toBeGreaterThan(0);
}, 60000);

test('node blast radius lists unchanged callers of a changed function; search finds symbols and files', async () => {
  const { json, get } = await setup();
  const node = await json(`/api/node/${encodeURIComponent(KEEP)}`);
  expect(node.blast).toEqual({ hits: [{ id: 'sym:m.py#caller:function', name: 'caller', path: 'm.py', depth: 1, via: KEEP, trust: 'certain' }], more: 0 });
  expect((await json(`/api/node/${encodeURIComponent('sym:m.py#caller:function')}`)).blast).toEqual({ hits: [], more: 0 });
  const r = await json('/api/search?q=kee');
  expect(r.hits[0]).toMatchObject({ id: KEEP, kind: 'function', changed: true });
  expect((await json('/api/search?q=m.py')).hits.map((h: { id: string }) => h.id)).toContain('file:m.py');
  expect((await json('/api/search')).hits).toEqual([]);
  expect((await get('/api/search?q=x', null)).status).toBe(401);
}, 60000);
