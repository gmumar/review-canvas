import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRepo } from '../../src/git/repo.ts';
import { loadGraph } from '../../src/graph/load.ts';
import type { LanguageId } from '../../src/graph/types.ts';
import { indexCommit } from '../../src/index/indexer.ts';
import { extractFile } from '../../src/index/extract.ts';
import { loadLanguage } from '../../src/lang/registry.ts';
import { localFlow, readLocalFlow } from '../../src/flow/local.ts';
import { openStore } from '../../src/store/store.ts';
import { makeRepo } from '../helpers/repo.ts';

const TS = 'function f(a: number) {\n  const b = a + 1;\n  const c = g(b);\n  return c;\n}';
const FIXTURES: [LanguageId, string, number][] = [
  ['javascript', 'function f(a) {\n  const b = a + 1;\n  const c = g(b);\n  return c;\n}', 3],
  ['typescript', TS, 3],
  ['tsx', TS, 3],
  ['python', 'def f(a):\n    b = a + 1\n    c = g(b)\n    return c\n', 3],
  ['go', 'package p\nfunc f(a int) int {\n\tb := a + 1\n\tc := g(b)\n\treturn c\n}', 4],
  ['rust', 'fn f(a: i32) -> i32 {\n    let b = a + 1;\n    let c = g(b);\n    return c;\n}', 3],
  ['java', 'class K {\n  int f(int a) {\n    int b = a + 1;\n    int c = g(b);\n    return c;\n  }\n}', 4],
  ['c', 'int f(int a) {\n  int b = a + 1;\n  int c = g(b);\n  return c;\n}', 3],
];

async function flowOf(id: LanguageId, src: string) {
  const lang = await loadLanguage(id);
  const sym = extractFile(lang, src).symbols.find((s) => s.name === 'f')!;
  return localFlow(lang, src, { id: 'x', startLine: sym.startLine, endLine: sym.endLine });
}

describe('localFlow', () => {
  for (const [id, src, L] of FIXTURES) {
    it(`tracks values, edges and exits in ${id}`, async () => {
      const flow = await flowOf(id, src);
      expect(flow.symbolId).toBe('x');
      expect(flow.values.map((v) => v.id).sort()).toEqual([`call:g@${L}`, 'local:b', 'local:c', 'param:a', 'return']);
      expect(flow.edges.map((e) => `${e.from}->${e.to}`)).toEqual(['param:a->local:b', `call:g@${L}->local:c`, 'local:c->return']);
      expect(flow.exits).toMatchObject([{ from: 'local:b', callee: 'g', argIndex: 0 }]);
      expect(flow.exits).toHaveLength(1);
    });
  }

  it('ignores names that are not values', async () => {
    const flow = await flowOf('javascript', 'function f(a){ return console.log(a) }');
    expect(flow.values.some((v) => v.id === 'local:console')).toBe(false);
    expect(flow.exits).toMatchObject([{ from: 'param:a', callee: 'log', argIndex: 0 }]);
    expect(flow.exits).toHaveLength(1);
  });

  it('numbers repeated calls on one line and keeps param ids on reassignment', async () => {
    const flow = await flowOf('javascript', 'function f(a){ a = g(g(a)); }');
    expect(flow.values.map((v) => v.id)).toEqual(['param:a', 'call:g@1', 'call:g@1#2']);
    expect(flow.edges.map((e) => `${e.from}->${e.to}`)).toEqual(['call:g@1->param:a']);
    expect(flow.exits.map((e) => `${e.from}:${e.callee}:${e.argIndex}`).sort()).toEqual(['call:g@1#2:g:0', 'param:a:g:0']);
  });
});

describe('multi-target assignments', () => {
  const pairs = (f: { edges: { from: string; to: string }[] }): string[] => f.edges.map((e) => `${e.from}->${e.to}`);

  it('pairs go targets with values by position', async () => {
    const flow = await flowOf('go', 'package p\nfunc f(x int, y int) {\n\ta, b := x, y\n}');
    expect(pairs(flow)).toEqual(['param:x->local:a', 'param:y->local:b']);
  });

  it('links a single go call to every target', async () => {
    const flow = await flowOf('go', 'package p\nfunc f(x int) {\n\ta, b := f2(x)\n}');
    expect(pairs(flow)).toEqual(['call:f2@3->local:a', 'call:f2@3->local:b']);
    expect(flow.exits).toMatchObject([{ from: 'param:x', callee: 'f2', argIndex: 0 }]);
  });

  it('skips the blank identifier', async () => {
    const flow = await flowOf('go', 'package p\nfunc f(x int, y int) {\n\ta, _ := x, y\n}');
    expect(flow.values.some((v) => v.name === '_')).toBe(false);
    expect(pairs(flow)).toEqual(['param:x->local:a']);
  });

  it('pairs go var specs', async () => {
    const flow = await flowOf('go', 'package p\nfunc f(x int, y int) {\n\tvar a, b = x, y\n}');
    expect(pairs(flow)).toEqual(['param:x->local:a', 'param:y->local:b']);
  });

  it('pairs python tuple targets', async () => {
    const flow = await flowOf('python', 'def f(x, y):\n    a, b = x, y\n');
    expect(pairs(flow)).toEqual(['param:x->local:a', 'param:y->local:b']);
  });
});

describe('readLocalFlow', () => {
  const cleanups: (() => void | Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of cleanups.splice(0)) await c();
  });

  it('reads the blob at the indexed commit and throws on unknown symbols', async () => {
    const fx = await makeRepo();
    const tmp = mkdtempSync(join(tmpdir(), 'rc-store-'));
    const store = openStore(join(tmp, 'g.sqlite'));
    cleanups.push(() => fx.cleanup(), () => store.close(), () => rmSync(tmp, { recursive: true, force: true }));
    await fx.write('a.py', 'def f(a):\n    b = a + 1\n    c = g(b)\n    return c\n');
    const sha = await fx.commit('one');
    const repo = await openRepo(fx.dir);
    const res = await indexCommit(repo, store, sha);
    const g = loadGraph(store, res.commit);
    const flow = await readLocalFlow(repo, g, 'sym:a.py#f:function');
    expect(flow.symbolId).toBe('sym:a.py#f:function');
    expect(flow.edges.map((e) => `${e.from}->${e.to}`)).toEqual(['param:a->local:b', 'call:g@3->local:c', 'local:c->return']);
    await expect(readLocalFlow(repo, g, 'sym:nope')).rejects.toThrow('unknown symbol: sym:nope');
  });
});
