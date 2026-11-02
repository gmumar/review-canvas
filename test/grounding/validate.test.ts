import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRepo } from '../../src/git/repo.ts';
import { indexCommit } from '../../src/index/indexer.ts';
import { loadGraph } from '../../src/graph/load.ts';
import { openStore } from '../../src/store/store.ts';
import { openAnnotations } from '../../src/annotations/store.ts';
import { suggest, validateWrite, type GroundingContext, type WriteRequest } from '../../src/grounding/validate.ts';
import { makeRepo } from '../helpers/repo.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

const TOKEN = 'export function refreshToken(t: string): string {\n  return t;\n}\n';
const OTHER = 'export function helper(): number {\n  return 1;\n}\n';

async function setup(): Promise<GroundingContext> {
  const fx = await makeRepo();
  const tmp = mkdtempSync(join(tmpdir(), 'rc-ground-'));
  const store = openStore(join(tmp, 'g.sqlite'));
  cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
  await fx.write('auth/token.ts', TOKEN);
  await fx.write('other/x.ts', OTHER);
  const sha = await fx.commit('one');
  const res = await indexCommit(await openRepo(fx.dir), store, sha);
  const g = loadGraph(store, res.commit);
  const lineCounts = new Map([['auth/token.ts', TOKEN.split('\n').length - 1], ['other/x.ts', OTHER.split('\n').length - 1]]);
  return { g, specItems: new Set(['S1']), validTargets: new Set(['area:auth']), annotations: openAnnotations(store.db), lineCounts };
}

const RT = 'sym:auth/token.ts#refreshToken:function';
const desc = (text: string, over: Partial<WriteRequest> = {}): WriteRequest =>
  ({ kind: 'description', target: RT, text, citations: [{ node: RT }], ...over });

test('grounded description is ok', async () => {
  expect(validateWrite(await setup(), desc('uses `refreshToken`'))).toEqual({ ok: true });
});

test('typo suggests the real symbol', async () => {
  expect(validateWrite(await setup(), desc('calls `refreshTokn`'))).toEqual({
    ok: false, reason: '`refreshTokn` not found; did you mean `refreshToken` in auth/token.ts?',
  });
});

test('symbol outside the cited code is rejected', async () => {
  expect(validateWrite(await setup(), desc('uses `helper`'))).toEqual({
    ok: false, reason: '`helper` is in other/x.ts, outside the cited code; cite it',
  });
});

test('prose and external names pass', async () => {
  expect(validateWrite(await setup(), desc('returns `null` over `HTTP`'))).toEqual({ ok: true });
});

test('citation range past end of file is rejected', async () => {
  const v = validateWrite(await setup(), desc('x', { citations: [{ path: 'auth/token.ts', startLine: 1, endLine: 999 }] }));
  expect(v.ok).toBe(false);
  expect(!v.ok && v.reason).toContain('not found at');
});

test('valid path citation and missing citations', async () => {
  const ctx = await setup();
  expect(validateWrite(ctx, desc('x', { citations: [{ path: 'auth/token.ts', startLine: 1, endLine: 3 }] }))).toEqual({ ok: true });
  expect(validateWrite(ctx, desc('x', { citations: [] })).ok).toBe(false);
  expect(validateWrite(ctx, { kind: 'narration', target: 'area:auth', text: 'x', citations: [] })).toEqual({ ok: true });
});

test('unknown target', async () => {
  expect(validateWrite(await setup(), desc('x', { target: 'sym:nope' }))).toEqual({ ok: false, reason: 'target sym:nope not found' });
});

test('spec-link: missing item, then reviewer rejection', async () => {
  const ctx = await setup();
  const link = (from: string): WriteRequest => ({
    kind: 'spec-link', target: RT, text: 'implements', citations: [{ node: RT }], link: { from, to: RT }, data: { item: from },
  });
  expect(validateWrite(ctx, link('S9'))).toEqual({ ok: false, reason: 'spec item S9 not found' });
  expect(validateWrite(ctx, link('S1'))).toEqual({ ok: true });
  const a = ctx.annotations.add({ kind: 'spec-link', target: RT, commit: 'c', contentHash: 'h', text: 't', data: { item: 'S1' }, citations: [], author: 'agent' });
  ctx.annotations.setStatus(a.id, 'rejected');
  expect(validateWrite(ctx, link('S1'))).toEqual({ ok: false, reason: 'previously rejected by the reviewer' });
});

test('spec-link rejection cannot be bypassed through data.item', async () => {
  const ctx = await setup();
  ctx.specItems.add('S2');
  const a = ctx.annotations.add({ kind: 'spec-link', target: RT, commit: 'c', contentHash: 'h', text: 't', data: { item: 'S1' }, citations: [], author: 'agent' });
  ctx.annotations.setStatus(a.id, 'rejected');
  const sneaky: WriteRequest = { kind: 'spec-link', target: RT, text: 'x', citations: [{ node: RT }], link: { from: 'S1', to: RT }, data: { item: 'S2' } };
  expect(validateWrite(ctx, sneaky)).toEqual({ ok: false, reason: 'data.item S2 does not match link.from S1' });
  expect(validateWrite(ctx, { ...sneaky, data: {} })).toEqual({ ok: false, reason: 'previously rejected by the reviewer' });
});

test('backticked call forms are checked by their leading identifier', async () => {
  const ctx = await setup();
  expect(validateWrite(ctx, desc('calls `refreshTokn(t)`'))).toEqual({
    ok: false, reason: '`refreshTokn` not found; did you mean `refreshToken` in auth/token.ts?',
  });
  expect(validateWrite(ctx, desc('calls `refreshToken(t)`'))).toEqual({ ok: true });
  expect(validateWrite(ctx, desc('calls `obj.refreshTokn(x, y)`'))).toEqual({ ok: true });
  expect(validateWrite(ctx, desc('calls `helper(x, y)`')).ok).toBe(false);
});

test('a 1-hop neighbour in another file is allowed', async () => {
  const fx = await makeRepo();
  const tmp = mkdtempSync(join(tmpdir(), 'rc-ground-'));
  const store = openStore(join(tmp, 'g.sqlite'));
  cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
  await fx.write('b/util.ts', 'export function util(): number {\n  return 1;\n}\n');
  await fx.write('a/caller.ts', "import { util } from '../b/util';\nexport function caller(): number {\n  return util();\n}\n");
  await fx.write('c/far.ts', 'export function far(): number {\n  return 2;\n}\n');
  const sha = await fx.commit('one');
  const g = loadGraph(store, (await indexCommit(await openRepo(fx.dir), store, sha)).commit);
  const caller = 'sym:a/caller.ts#caller:function';
  expect(g.out.get(caller)?.some((e) => e.dst === 'sym:b/util.ts#util:function')).toBe(true);
  const ctx: GroundingContext = { g, specItems: new Set(), validTargets: new Set(), annotations: openAnnotations(store.db), lineCounts: new Map() };
  const w = (text: string): WriteRequest => ({ kind: 'description', target: caller, text, citations: [{ node: caller }] });
  expect(validateWrite(ctx, w('delegates to `util`'))).toEqual({ ok: true });
  expect(validateWrite(ctx, w('delegates to `far`'))).toEqual({ ok: false, reason: '`far` is in c/far.ts, outside the cited code; cite it' });
});

test('entry-point must be a function or method', async () => {
  const ctx = await setup();
  expect(validateWrite(ctx, { kind: 'entry-point', target: RT, text: 'x', citations: [{ node: RT }] })).toEqual({ ok: true });
  expect(validateWrite(ctx, { kind: 'entry-point', target: 'file:auth/token.ts', text: 'x', citations: [{ node: RT }] }).ok).toBe(false);
});

test('suggest orders by distance then name', async () => {
  const ctx = await setup();
  expect(suggest(ctx.g, 'refreshTokn')).toEqual(['refreshToken in auth/token.ts']);
  expect(suggest(ctx.g, 'zzzzzz')).toEqual([]);
});
