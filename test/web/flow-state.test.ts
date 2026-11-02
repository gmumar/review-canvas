import { describe, expect, it } from 'vitest';
import { areaOfPath, collapsePath, expansionFor, flowHighlight, overlayClass, pathOfSymbol } from '../../web/flow/flow-state.ts';
import type { FlowPathDto, GraphView, ViewNode } from '../../web/api.ts';

const node = (id: string, kind: ViewNode['kind'], label: string, parent: string | null, expanded = false): ViewNode =>
  ({ id, kind, label, parent, tone: 'faded', layers: [], risks: 0, childCount: 1, expanded });
const view: GraphView = { truncated: false, edges: [], nodes: [node('area:src', 'area', 'src', null), node('area:src/lib', 'area', 'src/lib', null), node('area:.', 'area', '.', null)] };
const s = { fileOf: pathOfSymbol, areaOf: (p: string) => areaOfPath(view, p) };

describe('flow-state', () => {
  it('expansionFor returns the area and file for a hidden symbol', () => {
    expect(expansionFor(view, ['sym:src/lib/a.ts#f:function'], s)).toEqual(['area:src/lib', 'file:src/lib/a.ts']);
  });
  it('expansionFor skips visible ids and already-expanded nodes, and dedupes', () => {
    const v: GraphView = { ...view, nodes: [...view.nodes.slice(0, 1), node('area:src/lib', 'area', 'src/lib', null, true), node('sym:src/x.ts#g:function', 'symbol', 'g', 'file:src/x.ts')] };
    const ids = ['sym:src/x.ts#g:function', 'sym:src/lib/a.ts#f:function', 'sym:src/lib/a.ts#h:function'];
    expect(expansionFor(v, ids, { fileOf: pathOfSymbol, areaOf: (p) => areaOfPath(v, p) })).toEqual(['file:src/lib/a.ts']);
  });
  it('areaOfPath picks the longest matching dir, root as fallback', () => {
    expect(areaOfPath(view, 'src/lib/a.ts')).toBe('area:src/lib');
    expect(areaOfPath(view, 'src/b.ts')).toBe('area:src');
    expect(areaOfPath(view, 'README.md')).toBe('area:.');
  });
  it('flowHighlight edge keys match ViewEdge ids', () => {
    const p: FlowPathDto = {
      start: 'a', direction: 'forward', nodes: ['a', 'b'],
      edges: [{ src: 'a', dst: 'b', trust: 'certain' }],
      gaps: [{ key: 'k1', at: 'b', kind: 'unresolved-call', name: 'x', path: 'p.ts', line: 1, clues: [] }],
    };
    const h = flowHighlight(p);
    expect([...h.nodes]).toEqual(['a', 'b']);
    expect([...h.edges]).toEqual(['a->b:calls']);
    expect(h.gaps).toEqual([{ at: 'b', key: 'k1' }]);
  });
  it('overlayClass maps states', () => {
    expect(overlayClass('removed')).toBe('rc-ov-removed');
    expect(overlayClass('added')).toBe('rc-ov-added');
    expect(overlayClass('same')).toBe('rc-ov-same');
  });
  it('collapsePath folds runs of hidden nodes into their area once', () => {
    const areaOf = (id: string) => (id.startsWith('x') ? 'area:x' : 'area:y');
    expect(collapsePath(['a', 'x1', 'x2', 'b'], new Set(['a', 'b']), areaOf)).toEqual(['a', 'area:x', 'b']);
    expect(collapsePath(['x1', 'y1', 'a'], new Set(['a']), areaOf)).toEqual(['area:x', 'area:y', 'a']);
    expect(collapsePath(['x1', 'x2'], new Set(), areaOf)).toEqual(['area:x']);
  });
});
