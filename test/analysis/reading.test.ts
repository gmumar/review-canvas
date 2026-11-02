import { describe, expect, it } from 'vitest';
import type { ChangeGroup, ChangeItem } from '../../src/analysis/groups.ts';
import { readingPath } from '../../src/analysis/reading.ts';
import type { ReviewStep } from '../../src/analysis/steps.ts';
import type { CommitGraph } from '../../src/graph/load.ts';
import type { SpecItem } from '../../src/spec/parse.ts';
import type { SpecLink } from '../../src/spec/link.ts';

const head: CommitGraph = { commit: 'c', files: [], symbols: new Map(), out: new Map(), in: new Map(), unresolved: [] };
const item = (id: string, layers = [1]): ChangeItem => ({ id, layers, kind: 'modified', path: 'a.ts', name: id });
const group = (id: string, items: ChangeItem[], cls: ChangeGroup['class'] = 'behaviour'): ChangeGroup => ({ id, class: cls, items });
const spec = (id: string, line: number): SpecItem => ({ id, hash: id, kind: 'list', level: 1, text: id, line, parent: null });
const link = (item: string, target: string): SpecLink => ({ item, target, via: 'symbol', trust: 'likely', evidence: '' });
const step = (id: string, group: string, items: string[]): ReviewStep => ({ id, group, items, lines: 1, dependsOn: [] });
const base = { items: [] as SpecItem[], links: [] as SpecLink[], steps: [] as ReviewStep[], head, entries: new Set<string>() };

describe('readingPath', () => {
  it('spec order follows spec items, then unlinked', () => {
    const groups = [group('g1', [item('a'), item('b')]), group('g2', [item('c')])];
    const r = readingPath({ ...base, groups, items: [spec('S1', 1), spec('S2', 2)], links: [link('S1', 'b'), link('S2', 'a')] }, 'spec');
    expect(r.map((x) => [x.id, x.spec])).toEqual([['b', 'S1'], ['a', 'S2'], ['c', null]]);
  });
  it('a file: link covers the changed symbols in that file', () => {
    const items = [item('sym:src/a.ts#f:function'), item('sym:src/b.ts#g:function')].map((x) => ({ ...x, path: x.id.includes('a.ts') ? 'src/a.ts' : 'src/b.ts' }));
    const groups = [group('g1', items)];
    const steps = [step('g1.s1', 'g1', items.map((x) => x.id))];
    for (const o of ['steps', 'spec'] as const) {
      const r = readingPath({ ...base, groups, steps, items: [spec('S1', 1)], links: [link('S1', 'file:src/a.ts')] }, o);
      expect(r.map((x) => [x.id, x.spec])).toContainEqual(['sym:src/a.ts#f:function', 'S1']);
      expect(r.find((x) => x.id === 'sym:src/b.ts#g:function')!.spec).toBeNull();
    }
    const spec1 = readingPath({ ...base, groups, steps, items: [spec('S1', 1)], links: [link('S1', 'file:src/b.ts')] }, 'spec');
    expect(spec1.map((x) => x.id)[0]).toBe('sym:src/b.ts#g:function');
  });
  it('steps order carries step ids', () => {
    const groups = [group('g1', [item('a'), item('c')])];
    const steps = [step('g1.s1', 'g1', ['c']), step('g1.s2', 'g1', ['a'])];
    const r = readingPath({ ...base, groups, steps, items: [spec('S1', 1)], links: [link('S1', 'a')] }, 'steps');
    expect(r.map((x) => [x.id, x.step, x.spec])).toEqual([['c', 'g1.s1', null], ['a', 'g1.s2', 'S1']]);
  });
  it('split item appears once under its first sub-step', () => {
    const groups = [group('g1', [item('a')])];
    const steps = [step('g1.s1', 'g1', ['a']), step('g1.s2', 'g1', ['a'])];
    const r = readingPath({ ...base, groups, steps }, 'steps');
    expect(r.map((x) => [x.id, x.step])).toEqual([['a', 'g1.s1']]);
  });
  it('tests-first puts test items first', () => {
    const groups = [group('g1', [item('a')]), group('gt', [item('t')], 'tests')];
    const r = readingPath({ ...base, groups, steps: [step('g1.s1', 'g1', ['a']), step('gt.s1', 'gt', ['t'])] }, 'tests-first');
    expect(r.map((x) => x.id)).toEqual(['t', 'a']);
    expect(r[0].group).toBe('gt');
  });
  it('by-pr orders by lowest layer', () => {
    const groups = [group('g1', [item('x', [1]), item('y', [0, 1])]), group('g2', [item('z', [0])])];
    const r = readingPath({ ...base, groups }, 'by-pr');
    expect(r.map((x) => [x.id, x.layer])).toEqual([['y', 0], ['z', 0], ['x', 1]]);
  });
  it('omits cosmetic groups in every order', () => {
    const groups = [group('g1', [item('a')]), group('gc', [item('k')], 'cosmetic')];
    const steps = [step('g1.s1', 'g1', ['a']), step('gc.s1', 'gc', ['k'])];
    for (const o of ['steps', 'spec', 'tests-first', 'by-pr'] as const) {
      expect(readingPath({ ...base, groups, steps }, o).map((x) => x.id)).toEqual(['a']);
    }
  });
  it('file items link by file id', () => {
    const groups = [group('g1', [{ ...item('file:a.ts'), kind: 'file' }, { ...item('b'), path: 'b.ts' }])];
    const r = readingPath({ ...base, groups, items: [spec('S1', 1)], links: [link('S1', 'file:a.ts')] }, 'spec');
    expect(r.map((x) => [x.id, x.spec])).toEqual([['file:a.ts', 'S1'], ['b', null]]);
  });
});
