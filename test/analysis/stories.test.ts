import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/config/config.ts';
import type { CommitGraph } from '../../src/graph/load.ts';
import type { Edge, GraphSymbol, SymbolKind } from '../../src/graph/types.ts';
import type { ChangeGroup, ChangeItem } from '../../src/analysis/groups.ts';
import type { EntryPoint } from '../../src/analysis/entries.ts';
import { buildStories } from '../../src/analysis/stories.ts';

type Spec = { id: string; start: number; size: number; kind?: SymbolKind };

function graph(specs: Spec[], calls: [string, string][], refs: [string, string][] = [], contains: [string, string][] = []): CommitGraph {
  const symbols = new Map<string, GraphSymbol>();
  for (const s of specs) {
    symbols.set(s.id, {
      id: s.id, path: 'a.ts', name: s.id, qualifiedName: s.id, kind: s.kind ?? 'function', ordinal: 1,
      startLine: s.start, endLine: s.start + s.size - 1, hasChildren: false, textHash: '', tokensHash: '', codeHash: '', codeTokens: 0,
    });
  }
  const out = new Map<string, Edge[]>();
  const into = new Map<string, Edge[]>();
  const add = (src: string, dst: string, kind: Edge['kind']): void => {
    const e: Edge = { src, dst, kind, trust: 'certain', source: 'ast' };
    out.set(src, [...(out.get(src) ?? []), e]);
    into.set(dst, [...(into.get(dst) ?? []), e]);
  };
  for (const [s, d] of calls) add(s, d, 'calls');
  for (const [s, d] of refs) add(s, d, 'references');
  for (const [s, d] of contains) add(s, d, 'contains');
  return { commit: 'c', files: [], symbols, out, in: into, unresolved: [] };
}
const empty = graph([], []);
const item = (id: string, kind: ChangeItem['kind'] = 'modified'): ChangeItem => ({ id, layers: [1], kind, path: 'a.ts', name: id });
const group = (id: string, ids: string[], cls: ChangeGroup['class'] = 'behaviour'): ChangeGroup => ({ id, class: cls, items: ids.map((x) => item(x)) });
const run = (groups: ChangeGroup[], head: CommitGraph, entries: EntryPoint[], opts: { ranges?: Map<string, { startLine: number; endLine: number }[]>; changedLines?: Map<string, number[]>; maxLines?: number } = {}) =>
  buildStories({
    groups, head, base: empty, entries, ranges: opts.ranges ?? new Map(), changedLines: opts.changedLines,
    cfg: { ...DEFAULT_CONFIG, steps: { ...DEFAULT_CONFIG.steps, maxLines: opts.maxLines ?? DEFAULT_CONFIG.steps.maxLines } },
  });

describe('buildStories', () => {
  it('starts at the entry and follows calls in code order, naming unchanged hops', () => {
    // route (unchanged entry) -> load (unchanged) -> parse (changed); route -> save (changed) -> write (changed)
    const g = graph(
      [{ id: 'route', start: 1, size: 5 }, { id: 'load', start: 10, size: 5 }, { id: 'parse', start: 20, size: 30 }, { id: 'save', start: 60, size: 30 }, { id: 'write', start: 100, size: 30 }],
      [['route', 'load'], ['load', 'parse'], ['route', 'save'], ['save', 'write']],
    );
    const { stories, steps } = run([group('g1', ['write', 'save', 'parse'])], g, [{ id: 'route', kind: 'registered' }]);
    expect(stories).toEqual([expect.objectContaining({ entry: 'route', entryKind: 'registered', title: 'From route (entry point)' })]);
    expect(steps.map((s) => [s.id, s.items, s.role])).toEqual([
      ['story1.s1', ['parse'], 'start'], ['story1.s2', ['save'], 'next'], ['story1.s3', ['write'], 'next'],
    ]);
    expect(steps[0]!.text).toBe('The flow starts at `route` (unchanged, an entry point), which calls `parse` through `load`.');
    expect(steps[1]!.text).toBe('Then `route` calls `save`.');
    expect(steps[2]!.text).toBe('Then `save` calls `write`.');
  });

  it('tells separate entry points as separate stories, biggest first', () => {
    const g = graph(
      [{ id: 'job', start: 1, size: 20 }, { id: 'tick', start: 30, size: 20 }, { id: 'api', start: 60, size: 20 }, { id: 'h1', start: 90, size: 20 }, { id: 'h2', start: 120, size: 20 }],
      [['job', 'tick'], ['api', 'h1'], ['h1', 'h2']],
    );
    const { stories, steps } = run([group('g1', ['job', 'tick', 'api', 'h1', 'h2'])], g, [{ id: 'job', kind: 'no-callers' }, { id: 'api', kind: 'registered' }]);
    expect(stories.map((s) => s.entry)).toEqual(['api', 'job']);
    expect(steps.map((s) => s.story)).toEqual([0, 0, 0, 1, 1]);
    expect(steps[0]!.text).toBe('The flow starts at `api` (changed), an entry point.');
  });

  it('puts a changed type a story function relies on right after it, as a detour', () => {
    const g = graph(
      [{ id: 'main', start: 1, size: 20 }, { id: 'Cfg', start: 30, size: 20, kind: 'interface' }, { id: 'run', start: 60, size: 20 }],
      [['main', 'run']], [['main', 'Cfg']],
    );
    const { steps } = run([group('g1', ['run', 'Cfg', 'main'])], g, [{ id: 'main', kind: 'main' }]);
    expect(steps.map((s) => [s.items, s.role])).toEqual([[['main'], 'start'], [['Cfg'], 'detour'], [['run'], 'next']]);
    expect(steps[1]!.text).toBe('`main` relies on `Cfg`, so `Cfg` changed too.');
  });

  it('merges a chain of tiny hops into one step', () => {
    const g = graph(
      [{ id: 'e', start: 1, size: 3 }, { id: 'a', start: 10, size: 3 }, { id: 'b', start: 20, size: 3 }],
      [['e', 'a'], ['a', 'b']],
    );
    const { steps } = run([group('g1', ['e', 'a', 'b'])], g, [{ id: 'e', kind: 'main' }]);
    expect(steps.map((s) => s.items)).toEqual([['e', 'a', 'b']]);
    expect(steps[0]!.text).toBe('The flow starts at `e` (changed), the program start. `e` calls `a`. `a` calls `b`.');
  });

  it('starts a story at the topmost change when no entry reaches it', () => {
    const g = graph([{ id: 'x', start: 1, size: 20 }, { id: 'y', start: 30, size: 20 }, { id: 'z', start: 60, size: 20 }], [['z', 'x'], ['x', 'y'], ['y', 'x']]);
    const { stories, steps } = run([group('g1', ['x', 'y', 'z'])], g, []);
    expect(stories.map((s) => s.entry)).toEqual(['z']);
    expect(steps.map((s) => s.items[0])).toEqual(['z', 'x', 'y']);
  });

  it('puts tests, repeated edits and formatting in the tail', () => {
    const g = graph([{ id: 'e', start: 1, size: 20 }, { id: 't', start: 30, size: 5 }, { id: 'k', start: 40, size: 5 }], []);
    const { steps } = run([group('g1', ['e']), group('gt', ['t'], 'tests'), group('gc', ['k'], 'cosmetic')], g, [{ id: 'e', kind: 'main' }]);
    expect(steps.map((s) => [s.id, s.role, s.text])).toEqual([
      ['story1.s1', 'start', 'The flow starts at `e` (changed), the program start.'],
      ['also.s1', 'also', 'Tests: `t`.'],
      ['also.s2', 'also', 'Formatting or comments only: `k`.'],
    ]);
  });

  it('tells a large function in parts, only those that hold edits', () => {
    const g = graph([{ id: 'big', start: 1, size: 42 }], []);
    const blocks = [2, 12, 22, 32].map((s) => ({ startLine: s, endLine: s + 9 }));
    const { steps } = run([group('g1', ['big'])], g, [{ id: 'big', kind: 'main' }], {
      ranges: new Map([['big', blocks]]), changedLines: new Map([['big', [3, 4, 5, 6, 7, 8, 33, 34, 35, 36, 37, 38]]]), maxLines: 10,
    });
    expect(steps.map((s) => [s.id, s.range, s.lines, s.part])).toEqual([
      ['story1.s1', { startLine: 1, endLine: 11 }, 6, { n: 1, of: 2 }],
      ['story1.s1.2', { startLine: 32, endLine: 42 }, 6, { n: 2, of: 2 }],
    ]);
    expect(steps[1]!.text).toMatch(/\(part 2 of 2\)$/);
  });

  it('records dependsOn from links to earlier steps', () => {
    const g = graph([{ id: 'e', start: 1, size: 40 }, { id: 'a', start: 50, size: 40 }], [['e', 'a']]);
    const { steps } = run([group('g1', ['e', 'a'])], g, [{ id: 'e', kind: 'main' }]);
    expect(steps[1]!.dependsOn).toEqual(['story1.s1']);
  });

  it('folds functions defined inside another into its story', () => {
    const g = graph([{ id: 'View', start: 1, size: 40 }, { id: 'onMove', start: 5, size: 20 }], [], [], [['View', 'onMove']]);
    const { stories, steps } = run([group('g1', ['View', 'onMove'])], g, [{ id: 'View', kind: 'no-callers' }, { id: 'onMove', kind: 'no-callers' }]);
    expect(stories.map((x) => x.entry)).toEqual(['View']);
    expect(steps[1]!.text).toBe('Then `View` defines `onMove` inside it.');
  });

  it('never starts a flow at removed code; the tail pools removed, files and tests', () => {
    const g = graph([{ id: 'e', start: 1, size: 20 }, { id: 'old', start: 30, size: 5 }, { id: 't1', start: 40, size: 5 }, { id: 't2', start: 50, size: 5 }], []);
    const groups: ChangeGroup[] = [
      { id: 'g1', class: 'behaviour', items: [item('e'), item('old', 'removed'), item('file:x.md', 'file')] },
      group('gt1', ['t1'], 'tests'), group('gt2', ['t2'], 'tests'),
    ];
    const { stories, steps } = run(groups, g, [{ id: 'e', kind: 'main' }, { id: 'old', kind: 'no-callers' }]);
    expect(stories.map((x) => x.entry)).toEqual(['e']);
    expect(steps.filter((x) => x.role === 'also').map((x) => x.text)).toEqual(['Removed: `old`.', 'Other changed files: `x.md`.', 'Tests: `t1`, `t2`.']);
  });
});
