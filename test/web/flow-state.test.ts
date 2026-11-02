import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { openSession } from '../../src/session/session.ts';
import { buildView } from '../../src/view/graph-view.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';
import { toFlow, visibleEdges } from '../../web/canvas/elements.ts';
import { addExpand, keepTrace, areaOfPath, collapsePath, edgeId, expansionFor, flowHighlight, overlayClass, pathOfSymbol } from '../../web/flow/flow-state.ts';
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
      gaps: [{ key: 'k1', at: 'b', kind: 'unresolved-call', name: 'x', path: 'p.ts', line: 1, clues: [], filled: null }],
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

describe('flow edge ids and lit edges', () => {
  it('edgeId matches a real ViewEdge id', async () => {
    const { repo: r } = await makeThreeLayerStack();
    await r.write('f4.py', 'from f1 import one\n\n\ndef four():\n    return one()\n');
    await r.commit('feat-3 calls');
    const tmp = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'rc-flow-'));
    process.env.REVIEW_CANVAS_HOME = nodePath.join(tmp, 'home');
    const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: async () => { throw new Error('offline'); } });
    try {
      const v = buildView(session, { expand: session.analysis.areas.flatMap((a) => [a.id, ...a.files.map((f) => `file:${f}`)]), layers: { kind: 'stack' } });
      const calls = v.edges.filter((e) => e.kind === 'calls' && e.src.startsWith('sym:') && e.dst.startsWith('sym:'));
      expect(calls.length).toBeGreaterThan(0);
      for (const e of calls) expect(edgeId(e.src, e.dst)).toBe(e.id);
    } finally { session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); delete process.env.REVIEW_CANVAS_HOME; }
  }, 60000);

  const sym = (id: string, parent: string): ViewNode => ({ ...node(id, 'symbol', id, parent), tone: 'faded' });
  const v2: GraphView = {
    truncated: false,
    nodes: [node('area:a', 'area', 'a', null), node('file:a/x.ts', 'file', 'x.ts', 'area:a'), sym('s1', 'file:a/x.ts'), sym('s2', 'file:a/x.ts')],
    edges: [{ id: 's1->s2:calls', src: 's1', dst: 's2', kind: 'calls', trust: 'certain', count: 1 }],
  };
  const pos = new Map(v2.nodes.map((n, i) => [n.id, { x: i * 10, y: 0, w: 5, h: 5 }] as const));

  it('lit edges survive the zoom-level filter and take the traced trust', () => {
    expect(visibleEdges(v2, 1, new Set())).toHaveLength(0);
    const hidden = toFlow(v2, pos, { level: 1, focus: new Set(), dim: null });
    expect(hidden.edges).toHaveLength(0);
    const lit = toFlow(v2, pos, { level: 1, focus: new Set(), dim: null, litEdges: new Set(['s1->s2:calls']), litTrust: new Map([['s1->s2:calls', 'ai']]) });
    expect(lit.edges).toHaveLength(1);
    expect(lit.edges[0]!.data).toMatchObject({ badge: 'AI', dasharray: '2 3' });
  });

  it('overlay classes come from overlayClass', () => {
    const f = toFlow(v2, pos, { level: 3, focus: new Set(), dim: null, overlay: { nodes: new Map([['s1', 'removed']]), edges: new Map() } });
    expect(f.nodes.find((n) => n.id === 's1')!.className).toBe('rc-ov-removed');
  });

  it('flowHighlight exposes edge trust by edge id', () => {
    const h = flowHighlight({ start: 'a', direction: 'forward', nodes: ['a', 'b'], edges: [{ src: 'a', dst: 'b', trust: 'ai' }], gaps: [] });
    expect(h.trust.get(edgeId('a', 'b'))).toBe('ai');
  });
});

describe('addExpand and keepTrace', () => {
  it('keeps only the most recent ids', () => {
    const cur = new Set(Array.from({ length: 50 }, (_, i) => `e${i}`));
    const next = addExpand(cur, ['n1', 'n2']);
    expect(next.size).toBe(50);
    expect(next.has('e0')).toBe(false);
    expect(next.has('e2')).toBe(true);
    expect([...next].slice(-2)).toEqual(['n1', 'n2']);
    expect([...addExpand(new Set(['a', 'b']), ['a'])]).toEqual(['b', 'a']);
  });
  it('keeps the trace only for a node on it', () => {
    expect(keepTrace(new Set(['a', 'b']), 'b')).toBe(true);
    expect(keepTrace(new Set(['a', 'b']), 'z')).toBe(false);
    expect(keepTrace(null, 'a')).toBe(false);
  });
});
