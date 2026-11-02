import { expect, test } from 'vitest';
import { areaEdges, areaOf, buildAreas } from '../../src/analysis/areas.ts';
import type { CommitGraph } from '../../src/graph/load.ts';

const many = (dir: string, n: number) => Array.from({ length: n }, (_, i) => `${dir}/f${i}.ts`);

test('buildAreas splits big dirs and groups small ones', () => {
  const paths = [...many('src/a', 200), ...many('src/b', 200), ...many('src/c', 3), 'README.md'];
  const areas = buildAreas(paths);
  expect(areas.map((a) => a.id)).toEqual(['area:.', 'area:src', 'area:src/a', 'area:src/b']);
  expect(areas.find((a) => a.id === 'area:src')!.files.sort()).toEqual(many('src/c', 3).sort());
  expect(areas.find((a) => a.id === 'area:.')!.files).toEqual(['README.md']);
});

test('buildAreas keeps small repo as one area', () => {
  const areas = buildAreas(['a/x.ts', 'b/y.ts']);
  expect(areas).toEqual([{ id: 'area:.', dir: '.', files: ['a/x.ts', 'b/y.ts'] }]);
});

test('areaOf maps file to area id', () => {
  const m = areaOf(buildAreas(['a/x.ts']));
  expect(m.get('a/x.ts')).toBe('area:.');
});

test('areaEdges counts only cross-area edges', () => {
  const e = (src: string, dst: string, kind: 'calls' | 'imports') => ({ src, dst, kind, trust: 'certain' as const, source: 'ast' as const });
  const calls = e('sym:src/a/x.ts#f:function', 'sym:src/b/y.ts#g:function', 'calls');
  const same = e('sym:src/a/x.ts#f:function', 'sym:src/a/z.ts#h:function', 'calls');
  const g: CommitGraph = {
    commit: 'x', files: [], unresolved: [], in: new Map(), out: new Map([[calls.src, [calls, same]]]),
    symbols: new Map([
      ['sym:src/a/x.ts#f:function', { path: 'src/a/x.ts' }],
      ['sym:src/b/y.ts#g:function', { path: 'src/b/y.ts' }],
      ['sym:src/a/z.ts#h:function', { path: 'src/a/z.ts' }],
    ] as never),
  };
  const fa = new Map([['src/a/x.ts', 'area:src/a'], ['src/a/z.ts', 'area:src/a'], ['src/b/y.ts', 'area:src/b']]);
  expect(areaEdges(g, fa)).toEqual([{ src: 'area:src/a', dst: 'area:src/b', calls: 1, references: 0, imports: 0 }]);
});

test('buildAreas splits a small root one level when subdirectories are big enough', () => {
  const areas = buildAreas([...many('a', 10), ...many('b', 10), ...many('c', 10)]);
  expect(areas.map((a) => a.id)).toEqual(['area:a', 'area:b', 'area:c']);
});
