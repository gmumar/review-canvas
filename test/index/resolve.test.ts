import { expect, test } from 'vitest';
import type { FileFacts, LanguageId } from '../../src/graph/types.ts';
import { extractFile } from '../../src/index/extract.ts';
import { resolveGraph } from '../../src/index/resolve.ts';
import { languageForPath, loadLanguage } from '../../src/lang/registry.ts';

async function mk(path: string, src: string) {
  const lang = languageForPath(path) as LanguageId;
  const facts: FileFacts = extractFile(await loadLanguage(lang), src);
  return { path, lang, facts };
}
const has = (r: { edges: any[] }, src: string, dst: string, kind: string, trust?: string) =>
  r.edges.some((e) => e.src === src && e.dst === dst && e.kind === kind && (!trust || e.trust === trust));

test('same-file call is certain', async () => {
  const r = resolveGraph([await mk('m.py', 'def a():\n    b()\n\ndef b():\n    pass\n')]);
  expect(r.edges).toContainEqual({ src: 'sym:m.py#a:function', dst: 'sym:m.py#b:function', kind: 'calls', trust: 'certain', source: 'ast' });
});

test('cross-file call via import is likely', async () => {
  const r = resolveGraph([
    await mk('src/a.ts', "import { helper } from './b';\nfunction main() { helper(); }\n"),
    await mk('src/b.ts', 'export function helper() {}\n'),
  ]);
  expect(has(r, 'sym:src/a.ts#main:function', 'sym:src/b.ts#helper:function', 'calls', 'likely')).toBe(true);
  expect(has(r, 'file:src/a.ts', 'file:src/b.ts', 'imports', 'certain')).toBe(true);
});

test('ambiguous same-file calls are likely', async () => {
  const r = resolveGraph([await mk('m.ts', 'class A { run() {} }\nclass B { run() {} }\nfunction f() { run(); }\n')]);
  const calls = r.edges.filter((e) => e.kind === 'calls' && e.src === 'sym:m.ts#f:function');
  expect(calls.map((e) => [e.dst, e.trust]).sort()).toEqual([
    ['sym:m.ts#A.run:method', 'likely'],
    ['sym:m.ts#B.run:method', 'likely'],
  ]);
});

test('unknown call is unresolved', async () => {
  const r = resolveGraph([await mk('m.py', 'def a():\n    missing()\n')]);
  expect(r.unresolved).toEqual([{ src: 'sym:m.py#a:function', name: 'missing', kind: 'call', path: 'm.py', line: 2, member: false, receiver: null }]);
});

test('whole-commit unique match is likely', async () => {
  const r = resolveGraph([
    await mk('x/a.py', 'def a():\n    far()\n'),
    await mk('y/b.py', 'def far():\n    pass\n'),
  ]);
  expect(has(r, 'sym:x/a.py#a:function', 'sym:y/b.py#far:function', 'calls', 'likely')).toBe(true);
});

test('contains edges build the tree', async () => {
  const r = resolveGraph([await mk('src/a.ts', 'class A { m() {} }\n')]);
  expect(has(r, 'dir:.', 'dir:src', 'contains', 'certain')).toBe(true);
  expect(has(r, 'dir:src', 'file:src/a.ts', 'contains')).toBe(true);
  expect(has(r, 'file:src/a.ts', 'sym:src/a.ts#A:class', 'contains')).toBe(true);
  expect(has(r, 'sym:src/a.ts#A:class', 'sym:src/a.ts#A.m:method', 'contains')).toBe(true);
});

test('no cross-family edges', async () => {
  const r = resolveGraph([await mk('a.py', 'def f():\n    run()\n'), await mk('b.go', 'package b\nfunc run() {}\n')]);
  expect(r.edges.filter((e) => e.kind === 'calls')).toEqual([]);
  expect(r.unresolved).toHaveLength(1);
});

test('no self edges and no duplicates', async () => {
  const r = resolveGraph([await mk('m.py', 'def a():\n    a()\n\ndef c():\n    b()\n    b()\n\ndef b():\n    pass\n')]);
  expect(r.edges.some((e) => e.src === e.dst)).toBe(false);
  expect(r.unresolved).toEqual([]);
  const keys = r.edges.map((e) => `${e.src}|${e.dst}|${e.kind}`);
  expect(new Set(keys).size).toBe(keys.length);
});

test('member call to a same-file symbol is likely', async () => {
  const r = resolveGraph([await mk('m.ts', 'class Stack { push(){} }\nfunction u(list){ list.push(1) }\n')]);
  expect(r.edges).toContainEqual({ src: 'sym:m.ts#u:function', dst: 'sym:m.ts#Stack.push:method', kind: 'calls', trust: 'likely', source: 'rule' });
});

test('same-file plain call stays certain', async () => {
  const r = resolveGraph([await mk('m.ts', 'function a(){ b() }\nfunction b(){}\n')]);
  expect(r.edges).toContainEqual({ src: 'sym:m.ts#a:function', dst: 'sym:m.ts#b:function', kind: 'calls', trust: 'certain', source: 'ast' });
});

test('a call on an imported module resolves in that module, not a same-named local function', async () => {
  const r = resolveGraph([
    await mk('api/mcp_app.py', 'from . import services\n\ndef create_comparison():\n    services.create_comparison(1)\n\ndef job_status():\n    services.job_status(1)\n'),
    await mk('api/services.py', 'def create_comparison(x):\n    pass\n\ndef job_status(x):\n    pass\n'),
    await mk('api/cloud_app.py', 'def job_status():\n    pass\n'),
  ]);
  const calls = r.edges.filter((e) => e.kind === 'calls');
  expect(calls).toContainEqual({ src: 'sym:api/mcp_app.py#create_comparison:function', dst: 'sym:api/services.py#create_comparison:function', kind: 'calls', trust: 'likely', source: 'rule' });
  expect(calls).toContainEqual({ src: 'sym:api/mcp_app.py#job_status:function', dst: 'sym:api/services.py#job_status:function', kind: 'calls', trust: 'likely', source: 'rule' });
  expect(calls.some((e) => e.dst === 'sym:api/cloud_app.py#job_status:function')).toBe(false);
  expect(r.unresolved).toEqual([]);
});

test('unresolved member calls keep their receiver', async () => {
  const r = resolveGraph([await mk('m.py', 'def f(d):\n    d.get(1)\n')]);
  expect(r.unresolved).toEqual([{ src: 'sym:m.py#f:function', name: 'get', kind: 'call', path: 'm.py', line: 2, member: true, receiver: 'd' }]);
});

test('a type named anywhere links as a reference, in every language', async () => {
  const cases: [string, string, string, string][] = [
    ['m.py', 'class Base:\n    pass\n\nclass Client(Base):\n    pass\n', 'sym:m.py#Client:class', 'sym:m.py#Base:class'],
    ['m.py', 'class Base:\n    pass\n\ndef f(x: Base):\n    pass\n', 'sym:m.py#f:function', 'sym:m.py#Base:class'],
    ['m.js', 'class Base {}\nclass Client extends Base {}\n', 'sym:m.js#Client:class', 'sym:m.js#Base:class'],
    ['m.ts', 'interface Base {}\nfunction f(x: Array<Base>) {}\n', 'sym:m.ts#f:function', 'sym:m.ts#Base:interface'],
    ['m.rs', 'struct Base {}\nfn f(x: Vec<Base>) {}\n', 'sym:m.rs#f:function', 'sym:m.rs#Base:class'],
    ['M.java', 'class Base<T> {}\nclass Client extends Base<String> {}\n', 'sym:M.java#Client:class', 'sym:M.java#Base:class'],
  ];
  for (const [path, src, from, to] of cases) {
    const r = resolveGraph([await mk(path, src)]);
    expect(has(r, from, to, 'references', 'certain'), `${path}: ${src}`).toBe(true);
  }
});

test('type uses skip imports, own containers, non-types and unknown names', async () => {
  const r = resolveGraph([
    await mk('a.py', 'from b import Base\n\nclass Client(Base):\n    def copy(self) -> Client:\n        Other = 1\n        return Other\n\ndef Helper():\n    pass\n\ndef g():\n    return Helper, Missing\n'),
    await mk('b.py', 'class Base:\n    pass\n'),
  ]);
  expect(has(r, 'sym:a.py#Client:class', 'sym:b.py#Base:class', 'references', 'likely')).toBe(true);
  expect(r.edges.some((e) => e.src === 'file:a.py' && e.kind === 'references')).toBe(false); // the import line
  expect(r.edges.some((e) => e.src === 'sym:a.py#Client.copy:function' && e.kind === 'references')).toBe(false); // own class
  expect(r.edges.some((e) => e.src === 'sym:a.py#g:function' && e.kind === 'references')).toBe(false); // a function, not a type
  expect(r.unresolved.filter((u) => u.kind === 'use')).toEqual([]);
});
