import { expect, test } from 'vitest';
import { fileOutline } from '../../src/index/outline.ts';
import type { LanguageId } from '../../src/graph/types.ts';
import { loadLanguage } from '../../src/lang/registry.ts';

const run = async (id: LanguageId, src: string, syms: [number, number][]) =>
  fileOutline(await loadLanguage(id), src, syms.map(([startLine, endLine]) => ({ startLine, endLine })));

test('python: imports, and top-level code outside functions', async () => {
  const src = 'import os\nfrom a import b\n# note\ndef f():\n    pass\n\nif __name__ == "__main__":\n    f()\n';
  expect(await run('python', src, [[4, 5]])).toEqual({ imports: [1, 2], other: [7, 8] });
});

test('typescript: import and export-from are imports; export default is other', async () => {
  const src = "import a from 'a';\nexport * from './b';\nexport function f() {\n  return 1;\n}\nexport default f;\n";
  expect(await run('typescript', src, [[3, 5]])).toEqual({ imports: [1, 2], other: [6] });
});

test('go: package and import lines', async () => {
  const src = 'package main\n\nimport "fmt"\n\nfunc f() {\n\tfmt.Println()\n}\n';
  expect(await run('go', src, [[5, 7]])).toEqual({ imports: [1, 3], other: [] });
});

test('rust: use lines', async () => {
  const src = 'use std::io;\nextern crate foo;\nfn f() {}\n';
  expect(await run('rust', src, [[3, 3]])).toEqual({ imports: [1, 2], other: [] });
});

test('java: package and import lines', async () => {
  const src = 'package a;\nimport b.C;\nclass D {\n}\n';
  expect(await run('java', src, [[3, 4]])).toEqual({ imports: [1, 2], other: [] });
});

test('c: include lines', async () => {
  const src = '#include <stdio.h>\nint f() {\n  return 1;\n}\n';
  expect(await run('c', src, [[2, 4]])).toEqual({ imports: [1], other: [] });
});
