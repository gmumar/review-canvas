import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRepo } from '../../src/git/repo.ts';
import { loadGraph, type CommitGraph } from '../../src/graph/load.ts';
import { indexCommit } from '../../src/index/indexer.ts';
import { addClues, traceFlow } from '../../src/flow/trace.ts';
import { openStore } from '../../src/store/store.ts';
import { makeRepo } from '../helpers/repo.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const A = 'sym:a.ts#a:function';
const B = 'sym:a.ts#b:function';
const C = 'sym:a.ts#c:function';

async function fixture() {
  const fx = await makeRepo();
  const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
  const store = openStore(join(tmp, 'g.sqlite'));
  cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
  await fx.write('a.ts', [
    'export function a() {',
    '  b();',
    '}',
    'export function b() {',
    "  c();",
    "  unknownFn('user.created');",
    '}',
    'export function c() {',
    '  a();',
    '}',
    '',
  ].join('\n'));
  await fx.write('other.ts', "on('user.created', h);\nfunction h() {}\n");
  const sha = await fx.commit('one');
  const repo = await openRepo(fx.dir);
  const res = await indexCommit(repo, store, sha);
  const g: CommitGraph = loadGraph(store, res.commit);
  return { repo, g, sha };
}

describe('traceFlow', () => {
  it('forward from a visits a, b, c once despite the cycle and records the unresolved call', async () => {
    const { g } = await fixture();
    const p = traceFlow(g, A, 'forward', 10);
    expect(p.nodes).toEqual([A, B, C]);
    expect(p.edges).toHaveLength(3);
    expect(p.gaps).toHaveLength(1);
    expect(p.gaps[0]).toMatchObject({ kind: 'unresolved-call', name: 'unknownFn', at: B, path: 'a.ts' });
  });

  it('adds string-literal clues from git grep, excluding the gap line', async () => {
    const { g, repo } = await fixture();
    const p = await addClues(repo, g, traceFlow(g, A, 'forward', 10));
    expect(p.gaps[0]!.clues).toEqual([{ literal: 'user.created', hits: [{ path: 'other.ts', line: 1 }] }]);
  });

  it('backward from b with maxDepth 1 gives b, a', async () => {
    const { g } = await fixture();
    const p = traceFlow(g, B, 'backward', 1);
    expect(p.nodes).toEqual([B, A]);
    expect(p.gaps).toEqual([]);
  });

  it('backward records no-callers gaps', async () => {
    const { g } = await fixture();
    const p = traceFlow(g, 'sym:other.ts#h:function', 'backward', 3);
    expect(p.gaps).toMatchObject([{ kind: 'no-callers', name: 'h', path: 'other.ts', line: 2 }]);
  });
});
