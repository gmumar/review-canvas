import { expect, test } from 'vitest';
import { nearestContainer, edgeStyle, LAYER_COLOURS, levelForZoom, litToDim, toFlow, visibleEdges } from '../../web/canvas/elements.ts';
import type { GraphView, ViewEdge, ViewNode } from '../../web/api.ts';

const node = (id: string, tone: ViewNode['tone'], over: Partial<ViewNode> = {}): ViewNode =>
  ({ id, kind: 'symbol', label: id, parent: null, tone, layers: [], risks: 0, childCount: 0, expanded: false, ...over });
const edge = (src: string, dst: string, over: Partial<ViewEdge> = {}): ViewEdge =>
  ({ id: `${src}->${dst}:calls`, src, dst, kind: 'calls', trust: 'certain', count: 1, ...over });
const pos = (ids: string[]) => new Map(ids.map((id, i) => [id, { x: i * 100, y: i * 10, w: 50, h: 20 }]));

test('levelForZoom boundaries', () => {
  expect([0.34, 0.35, 0.89, 0.9].map(levelForZoom)).toEqual([1, 2, 2, 3]);
});

test('edgeStyle per trust', () => {
  expect(edgeStyle('certain')).toEqual({});
  expect(edgeStyle('likely')).toEqual({ strokeDasharray: '6 4' });
  expect(edgeStyle('ai')).toEqual({ strokeDasharray: '2 3', badge: 'AI' });
});

test('10 distinct layer colours', () => {
  expect(new Set(LAYER_COLOURS).size).toBe(10);
});

test('visibleEdges at level 2 keeps changed and focus edges, hides faded-faded', () => {
  const view: GraphView = {
    nodes: [node('c', 'changed'), node('n', 'neighbour'), node('f1', 'faded'), node('f2', 'faded'), node('f3', 'faded')],
    edges: [edge('c', 'n'), edge('f1', 'f2'), edge('f2', 'f3')], truncated: false,
  };
  expect(visibleEdges(view, 2, new Set()).map((e) => e.id)).toEqual(['c->n:calls']);
  expect(visibleEdges(view, 2, new Set(['f3'])).map((e) => e.id)).toEqual(['c->n:calls', 'f2->f3:calls']);
  expect(visibleEdges(view, 3, new Set())).toHaveLength(3);
});

test('visibleEdges at level 1 keeps only area-to-area edges', () => {
  const view: GraphView = {
    nodes: [node('a', 'changed', { kind: 'area' }), node('b', 'faded', { kind: 'area' }), node('s', 'changed')],
    edges: [edge('a', 'b'), edge('a', 's')], truncated: false,
  };
  expect(visibleEdges(view, 1, new Set()).map((e) => e.id)).toEqual(['a->b:calls']);
});

test('toFlow sets opacity, parents and relative positions', () => {
  const view: GraphView = {
    nodes: [
      node('area', 'changed', { kind: 'area', childCount: 1, expanded: true }),
      node('file:x', 'faded', { kind: 'file', parent: 'area' }),
      node('s1', 'faded'), node('s2', 'neighbour'),
    ],
    edges: [edge('s1', 's2', { trust: 'ai' })], truncated: false,
  };
  const p = pos(['area', 'file:x', 's1', 's2']);
  const { nodes, edges } = toFlow(view, p, { level: 3, focus: new Set(), dim: new Set(['s2']) });
  const by = new Map(nodes.map((n) => [n.id, n]));
  expect(by.get('file:x')!.parentId).toBe('area');
  expect(by.get('file:x')!.position).toEqual({ x: 100 - 0, y: 10 - 0 });
  expect(by.get('area')!.parentId).toBeUndefined();
  expect(by.get('file:x')!.style?.opacity).toBe(0.35);
  expect(by.get('s2')!.style?.opacity).toBe(0.15);
  expect(by.get('area')!.style?.opacity).toBe(1);
  expect(nodes.map((n) => n.id).indexOf('area')).toBeLessThan(nodes.map((n) => n.id).indexOf('file:x'));
  expect(edges).toHaveLength(1);
  expect(edges[0]!.data?.badge).toBe('AI');
});

test('toFlow without dim leaves neighbours opaque', () => {
  const view: GraphView = { nodes: [node('n', 'neighbour')], edges: [], truncated: false };
  const { nodes } = toFlow(view, pos(['n']), { level: 3, focus: new Set(), dim: null });
  expect(nodes[0]!.style?.opacity).toBe(1);
});

test('toFlow puts parents before children whatever the input order', () => {
  const view: GraphView = {
    nodes: [
      node('s1', 'changed', { parent: 'file:x' }),
      node('file:x', 'changed', { kind: 'file', parent: 'area' }),
      node('area', 'changed', { kind: 'area' }),
    ],
    edges: [], truncated: false,
  };
  const ids = toFlow(view, pos(['s1', 'file:x', 'area']), { level: 3, focus: new Set(), dim: null }).nodes.map((n) => n.id);
  expect(ids).toEqual(['area', 'file:x', 's1']);
});

test('litToDim dims all but lit nodes and their ancestors', () => {
  const view: GraphView = { truncated: false, edges: [], nodes: [
    node('area:a', 'changed', { kind: 'area', label: 'a' }), node('file:a/x.ts', 'changed', { kind: 'file', parent: 'area:a' }),
    node('sym:a/x.ts#f', 'changed', { parent: 'file:a/x.ts' }), node('sym:a/x.ts#g', 'changed', { parent: 'file:a/x.ts' }),
    node('area:b', 'changed', { kind: 'area', label: 'b' }),
  ] };
  expect([...litToDim(view, new Set(['sym:a/x.ts#f']))].sort()).toEqual(['area:b', 'sym:a/x.ts#g']);
});

test('litToDim lights the nearest visible ancestor of a hidden id', () => {
  const view: GraphView = { truncated: false, edges: [], nodes: [
    node('area:a', 'changed', { kind: 'area', label: 'a' }), node('file:a/x.ts', 'changed', { kind: 'file', parent: 'area:a' }),
    node('area:b', 'changed', { kind: 'area', label: 'b' }),
  ] };
  expect([...litToDim(view, new Set(['sym:a/x.ts#hidden']))]).toEqual(['area:b']);
  expect([...litToDim(view, new Set(['file:b/y.ts']))]).toEqual(['area:a', 'file:a/x.ts']);
});

test('litToDim with an empty set dims nothing', () => {
  const view: GraphView = { truncated: false, edges: [], nodes: [node('area:a', 'changed', { kind: 'area' })] };
  expect(litToDim(view, new Set()).size).toBe(0);
});

test('litToDim lights the root area for a hidden root-level id', () => {
  const view: GraphView = { truncated: false, edges: [], nodes: [
    node('area:.', 'changed', { kind: 'area', label: '.' }), node('area:a', 'changed', { kind: 'area', label: 'a' }),
  ] };
  expect([...litToDim(view, new Set(['sym:top.ts#f']))]).toEqual(['area:a']);
  expect([...litToDim(view, new Set(['sym:a/z.ts#f']))]).toEqual(['area:.']);
});

test('nearestContainer matches files exactly, so a.ts does not match a.tsx', () => {
  const view: GraphView = { truncated: false, edges: [], nodes: [
    node('area:src', 'changed', { kind: 'area', label: 'src' }), node('file:src/a.tsx', 'changed', { kind: 'file', parent: 'area:src' }),
  ] };
  expect(nearestContainer(view, 'sym:src/a.ts#f')).toBe('area:src');
  expect(nearestContainer(view, 'file:src/a.ts')).toBe('area:src');
  expect(nearestContainer(view, 'sym:src/a.tsx#f')).toBe('file:src/a.tsx');
  expect(nearestContainer(view, 'sym:other/q.ts#f')).toBeUndefined();
});

test('lighting a file keeps its own symbols bright', () => {
  const view: GraphView = { truncated: false, edges: [], nodes: [
    node('area:a', 'changed', { kind: 'area', label: 'a' }), node('file:a/x.ts', 'changed', { kind: 'file', parent: 'area:a' }),
    node('sym:a/x.ts#f', 'changed', { parent: 'file:a/x.ts' }), node('sym:a/y.ts#g', 'changed', { parent: 'area:a' }),
  ] };
  expect([...litToDim(view, new Set(['file:a/x.ts']))]).toEqual(['sym:a/y.ts#g']);
});
