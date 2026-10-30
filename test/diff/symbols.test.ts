import { expect, test } from 'vitest';
import { diffSymbols } from '../../src/diff/symbols.ts';
import { extractFile } from '../../src/index/extract.ts';
import { symbolId } from '../../src/index/ids.ts';
import { loadLanguage } from '../../src/lang/registry.ts';
import type { GraphSymbol } from '../../src/graph/types.ts';

async function syms(path: string, source: string): Promise<GraphSymbol[]> {
  const f = extractFile(await loadLanguage('python'), source);
  return f.symbols.map((s) => ({ ...s, id: symbolId(path, s), path }));
}

const kinds = (cs: ReturnType<typeof diffSymbols>) => cs.map((c) => [c.kind, c.name]);

test('modified: function body changed', async () => {
  const cs = diffSymbols(await syms('a.py', 'def f():\n    return 1\n'), await syms('a.py', 'def f():\n    return 2\n'));
  expect(kinds(cs)).toEqual([['modified', 'f']]);
});

test('format-only: whitespace only', async () => {
  const cs = diffSymbols(await syms('a.py', 'def f(a,b):\n    return a+b\n'), await syms('a.py', 'def f(a, b):\n    return a + b\n'));
  expect(kinds(cs)).toEqual([['format-only', 'f']]);
});

test('comment-only: comment added', async () => {
  const cs = diffSymbols(await syms('a.py', 'def f():\n    return 1\n'), await syms('a.py', 'def f():\n    # hi\n    return 1\n'));
  expect(kinds(cs)).toEqual([['comment-only', 'f']]);
});

test('renamed: same body, same file', async () => {
  const cs = diffSymbols(await syms('a.py', 'def a():\n    x = compute(1, 2)\n    return x + 1\n'), await syms('a.py', 'def b():\n    x = compute(1, 2)\n    return x + 1\n'));
  expect(cs).toHaveLength(1);
  expect(cs[0]).toMatchObject({ kind: 'renamed', name: 'b', path: 'a.py', baseId: 'sym:a.py#a:function' });
});

test('moved: same function in another file', async () => {
  const cs = diffSymbols(await syms('x.py', 'def f():\n    return 1\n'), await syms('y.py', 'def f():\n    return 1\n'));
  expect(cs).toHaveLength(1);
  expect(cs[0]).toMatchObject({ kind: 'moved', path: 'y.py', basePath: 'x.py', baseId: 'sym:x.py#f:function' });
});

test('added and removed', async () => {
  const base = await syms('a.py', 'def f():\n    return 1\n');
  const head = await syms('a.py', 'def g():\n    return "other"\n');
  expect(kinds(diffSymbols(base, head)).sort()).toEqual([['added', 'g'], ['removed', 'f']]);
});

test('container not modified when only a child changed', async () => {
  const cs = diffSymbols(
    await syms('a.py', 'class A:\n    def m(self):\n        return 1\n'),
    await syms('a.py', 'class A:\n    def m(self):\n        return 2\n'),
  );
  expect(kinds(cs)).toEqual([['modified', 'm']]);
  expect(cs[0].qualifiedName).toBe('A.m');
});

test('C body-only change is modified', async () => {
  const c = await loadLanguage('c');
  const mk = (src: string): GraphSymbol[] =>
    extractFile(c, src).symbols.map((s) => ({ ...s, id: symbolId('a.c', s), path: 'a.c' }));
  const cs = diffSymbols(mk('int f(int x) {\n  return x;\n}\n'), mk('int f(int x) {\n  return x + 1;\n}\n'));
  expect(kinds(cs)).toEqual([['modified', 'f']]);
});

test('unrelated classes in different files are removed + added, not moved', async () => {
  const cs = diffSymbols(await syms('a.py', 'class Invoice:\n    pass\n'), await syms('b.py', 'class Shipment:\n    pass\n'));
  expect(kinds(cs).sort()).toEqual([['added', 'Shipment'], ['removed', 'Invoice']]);
});

test('trivial same-file functions do not pair as renamed', async () => {
  const cs = diffSymbols(
    await syms('a.py', 'class A:\n    def a(self): pass\n'),
    await syms('a.py', 'class A:\n    def b(self): pass\n'),
  );
  expect(kinds(cs).sort()).toEqual([['added', 'b'], ['removed', 'a']]);
});

test('renamed container with the same children', async () => {
  const body = '    def m(self):\n        return 1\n    def n(self):\n        return 2\n';
  const cs = diffSymbols(await syms('a.py', `class Old:\n${body}`), await syms('a.py', `class New:\n${body}`));
  expect(cs.find((c) => c.name === 'New')).toMatchObject({ kind: 'renamed', baseId: 'sym:a.py#Old:class' });
});

test('container with different children is not a rename', async () => {
  const cs = diffSymbols(
    await syms('a.py', 'class Old:\n    def m(self):\n        return 1\n'),
    await syms('a.py', 'class New:\n    def z(self):\n        return 1\n'),
  );
  expect(cs.find((c) => c.name === 'New')?.kind).toBe('added');
  expect(cs.find((c) => c.name === 'Old')?.kind).toBe('removed');
});
