import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRepo } from '../../src/git/repo.ts';
import { loadGraph, type CommitGraph } from '../../src/graph/load.ts';
import { indexCommit } from '../../src/index/indexer.ts';
import { vi } from 'vitest';
import { addClues, traceFlow, type FlowPath } from '../../src/flow/trace.ts';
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
  // `unknownFn` is defined twice elsewhere, so the call cannot be pinned to one definition.
  await fx.write('u1.ts', 'export function unknownFn() {}\n');
  await fx.write('u2.ts', 'export function unknownFn() {}\n');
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

describe('gap noise', () => {
  it('ignores calls to names defined nowhere in the commit and collapses duplicates', async () => {
    const fx = await makeRepo();
    const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
    const store = openStore(join(tmp, 'g.sqlite'));
    cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
    await fx.write('m.py', 'def run(xs):\n    print(len(xs))\n    print(len(xs))\n    helper()\n    helper()\n');
    await fx.write('h1.py', 'def helper():\n    pass\n');
    await fx.write('h2.py', 'def helper():\n    pass\n');
    const sha = await fx.commit('c');
    const repo = await openRepo(fx.dir);
    const g = loadGraph(store, (await indexCommit(repo, store, sha)).commit);
    expect(g.unresolved.some((u) => u.name === 'len')).toBe(true); // the index does record it
    const p = traceFlow(g, 'sym:m.py#run:function', 'forward', 5);
    expect(p.gaps.map((x) => [x.name, x.line])).toEqual([['helper', 4], ['helper', 5]]);
    const dup = traceFlow({ ...g, unresolved: [...g.unresolved, ...g.unresolved] }, 'sym:m.py#run:function', 'forward', 5);
    expect(dup.gaps).toHaveLength(2);
  });

  it('ignores names defined only in another language and member calls on values unless a method of that name exists', async () => {
    const fx = await makeRepo();
    const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
    const store = openStore(join(tmp, 'g.sqlite'));
    cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
    await fx.write('m.py', 'import os\n\ndef run(d, repo):\n    d.get(1)\n    os.environ.get("A")\n    repo.save()\n    self.helper()\n');
    await fx.write('client.ts', 'export function get() {}\n');
    await fx.write('r1.py', 'class A:\n    def save(self):\n        pass\n');
    await fx.write('r2.py', 'class B:\n    def save(self):\n        pass\n');
    await fx.write('h1.py', 'def helper():\n    pass\n');
    await fx.write('h2.py', 'def helper():\n    pass\n');
    const sha = await fx.commit('c');
    const repo = await openRepo(fx.dir);
    const g = loadGraph(store, (await indexCommit(repo, store, sha)).commit);
    const p = traceFlow(g, 'sym:m.py#run:function', 'forward', 5);
    expect(p.gaps.map((x) => [x.name, x.line])).toEqual([['save', 6], ['helper', 7]]);
  });

  it('greps all literals in one call, at most 20 distinct', async () => {
    const fx = await makeRepo();
    const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
    const store = openStore(join(tmp, 'g.sqlite'));
    cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
    const lits = Array.from({ length: 25 }, (_, i) => `'literal-${String(i).padStart(2, '0')}'`).join(', ');
    await fx.write('a.ts', `export function a() {\n  mystery(${lits});\n  mystery(${lits});\n}\n`);
    const sha = await fx.commit('c');
    const repo = await openRepo(fx.dir);
    const g = loadGraph(store, (await indexCommit(repo, store, sha)).commit);
    const gap = { at: A, kind: 'unresolved-call' as const, name: 'mystery', path: 'a.ts', clues: [] };
    const path: FlowPath = { start: A, direction: 'forward', nodes: [A], edges: [], gaps: [{ ...gap, line: 2 }, { ...gap, line: 3 }] };
    const many = vi.spyOn(repo, 'grepMany');
    const single = vi.spyOn(repo, 'grep');
    const out = await addClues(repo, g, path);
    expect(many).toHaveBeenCalledTimes(1);
    expect(single).not.toHaveBeenCalled();
    expect(many.mock.calls[0]![1]).toHaveLength(20);
    expect(out.gaps[0]!.clues).toHaveLength(20);
    // Each gap sees the other gap's hit but not its own line.
    expect(out.gaps[0]!.clues[0]!.hits).toEqual([{ path: 'a.ts', line: 3 }]);
    expect(out.gaps[1]!.clues[0]!.hits).toEqual([{ path: 'a.ts', line: 2 }]);
  });
});
