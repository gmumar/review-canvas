import { describe, expect, it } from 'vitest';
import { compareFlows, idMapFrom } from '../../src/flow/compare.ts';
import type { FlowPath } from '../../src/flow/trace.ts';
import type { SymbolChange } from '../../src/diff/symbols.ts';

const flow = (nodes: string[], edges: [string, string][]): FlowPath => ({
  start: nodes[0]!,
  direction: 'forward',
  nodes,
  edges: edges.map(([src, dst]) => ({ src, dst, trust: 'certain' as const })),
  gaps: [],
});

describe('compareFlows', () => {
  const before = flow(['a', 'b'], [['a', 'b']]);
  const after = flow(['a', 'c'], [['a', 'c']]);

  it('marks added, removed and same', () => {
    const d = compareFlows(before, after, new Map());
    expect(d.nodes).toEqual([
      { id: 'a', state: 'same' },
      { id: 'b', state: 'removed' },
      { id: 'c', state: 'added' },
    ]);
    expect(d.edges.map((e) => `${e.src}>${e.dst}:${e.state}`)).toEqual(['a>b:removed', 'a>c:added']);
  });

  it('maps before ids through idMap', () => {
    const d = compareFlows(before, after, new Map([['b', 'c']]));
    expect(d.nodes.map((n) => n.state)).toEqual(['same', 'same']);
    expect(d.edges).toEqual([{ src: 'a', dst: 'c', trust: 'certain', state: 'same' }]);
  });
});

describe('idMapFrom', () => {
  it('maps baseId to id for moved and renamed only', () => {
    const c = (kind: SymbolChange['kind'], id: string, baseId?: string): SymbolChange => ({
      kind, id, ...(baseId ? { baseId } : {}), path: 'p', name: 'n', qualifiedName: 'n', startLine: 1, endLine: 2,
    });
    const m = idMapFrom([c('moved', 'n1', 'o1'), c('renamed', 'n2', 'o2'), c('modified', 'm', 'm'), c('added', 'z')]);
    expect([...m]).toEqual([['o1', 'n1'], ['o2', 'n2']]);
  });
});
