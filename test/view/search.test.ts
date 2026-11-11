import { expect, test } from 'vitest';
import type { CommitGraph } from '../../src/graph/load.ts';
import type { GraphSymbol } from '../../src/graph/types.ts';
import { matchRank, search } from '../../src/view/search.ts';

const sym = (qualifiedName: string, path: string, kind: GraphSymbol['kind'] = 'function'): GraphSymbol => {
  const name = qualifiedName.split('.').pop()!;
  return { id: `sym:${path}#${qualifiedName}:${kind}`, path, name, qualifiedName, kind, ordinal: 0, startLine: 3, endLine: 9,
    hasChildren: false, textHash: '', tokensHash: '', codeHash: '', codeTokens: 0 };
};
const graph = (syms: GraphSymbol[], files: string[]): CommitGraph => ({
  commit: 'x', symbols: new Map(syms.map((s) => [s.id, s])), out: new Map(), in: new Map(), unresolved: [],
  files: files.map((path) => ({ path, blobSha: '', lang: null, status: 'parsed' as const })),
});

test('matchRank: exact, prefix, word start, substring, fuzzy, none', () => {
  expect(matchRank('save', 'save')).toBe(0);
  expect(matchRank('saveAll', 'save')).toBe(1);
  expect(matchRank('handleSave', 'save')).toBe(2);
  expect(matchRank('on_save', 'save')).toBe(2);
  expect(matchRank('unsaved', 'save')).toBe(3);
  expect(matchRank('handleSave', 'hs')).toBe(4);
  expect(matchRank('load', 'save')).toBeNull();
});

test('ranks by match, then changed, then shorter name; files too', () => {
  const g = graph([sym('saveAll', 'a.ts'), sym('save', 'b.ts'), sym('Store.save', 'c.ts', 'method'), sym('unsaved', 'd.ts'), sym('mod', 'e.ts', 'module')],
    ['src/save.ts', 'src/other.ts']);
  const hits = search(g, 'Save', (id) => id.includes('c.ts'));
  expect(hits.map((h) => h.name)).toEqual(['Store.save', 'save', 'saveAll', 'save.ts', 'unsaved']);
  expect(hits.find((h) => h.kind === 'file')).toMatchObject({ id: 'file:src/save.ts', path: 'src/save.ts' });
  expect(search(g, '  ', () => false)).toEqual([]);
  expect(search(g, 'mod', () => false)).toEqual([]);
});

test('a path-like query matches paths and qualified names', () => {
  const g = graph([sym('Store.save', 'src/store.ts', 'method'), sym('save', 'lib/x.ts')], ['src/store.ts']);
  expect(search(g, 'store.save', () => false).map((h) => h.id)).toEqual(['sym:src/store.ts#Store.save:method']);
  expect(search(g, 'src/', () => false).map((h) => h.id).sort()).toEqual(['file:src/store.ts', 'sym:src/store.ts#Store.save:method']);
  expect(search(g, 'a', () => false, 1)).toHaveLength(1);
});
