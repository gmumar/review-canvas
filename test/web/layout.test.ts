import { expect, test } from 'vitest';
import { layout } from '../../web/canvas/layout.ts';
import type { GraphView, ViewEdge, ViewNode } from '../../web/api.ts';

const node = (id: string, kind: ViewNode['kind'], parent: string | null, over: Partial<ViewNode> = {}): ViewNode =>
  ({ id, kind, label: id, parent, tone: 'changed', layers: [0], risks: 0, childCount: 0, expanded: false, ...over });
const edge = (src: string, dst: string): ViewEdge => ({ id: `${src}->${dst}:calls`, src, dst, kind: 'calls', trust: 'certain', count: 1 });

test('layout positions every node and nests children in parents', async () => {
  const view: GraphView = {
    nodes: [
      node('a', 'area', null, { childCount: 1, expanded: true }),
      node('file:a/x.ts', 'file', 'a', { childCount: 2, expanded: true }),
      node('sym:1', 'symbol', 'file:a/x.ts'), node('sym:2', 'symbol', 'file:a/x.ts'),
      node('b', 'area', null), node('c', 'area', null),
    ],
    edges: [edge('sym:1', 'b'), edge('b', 'c'), edge('sym:2', 'sym:1')], truncated: false,
  };
  const pos = await layout(view);
  for (const n of view.nodes) {
    const p = pos.get(n.id)!;
    expect(p, n.id).toBeDefined();
    expect(p.w).toBeGreaterThan(0);
    expect(p.h).toBeGreaterThan(0);
  }
  const inside = (child: string, parent: string): void => {
    const c = pos.get(child)!, p = pos.get(parent)!;
    expect(c.x).toBeGreaterThanOrEqual(p.x);
    expect(c.y).toBeGreaterThanOrEqual(p.y);
    expect(c.x + c.w).toBeLessThanOrEqual(p.x + p.w);
    expect(c.y + c.h).toBeLessThanOrEqual(p.y + p.h);
  };
  inside('file:a/x.ts', 'a');
  inside('sym:1', 'file:a/x.ts');
  inside('sym:2', 'file:a/x.ts');
});

test('layout of an empty view is empty', async () => {
  expect((await layout({ nodes: [], edges: [], truncated: false })).size).toBe(0);
});
