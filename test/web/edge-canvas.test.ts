import { describe, expect, it } from 'vitest';
import { distToSegment, drawArrowhead, drawRoutePath, findHitEdge, hitTestRoute, routeBounds } from '../../web/canvas2/edge-canvas.ts';

describe('routeBounds', () => {
  it('returns zeroes for empty route', () => {
    expect(routeBounds([])).toEqual({ minX: 0, minY: 0, maxX: 0, maxY: 0 });
  });

  it('computes correct min and max for points', () => {
    const route = [
      { x: 10, y: 50 },
      { x: 100, y: 50 },
      { x: 100, y: 20 },
      { x: 200, y: 20 },
    ];
    expect(routeBounds(route)).toEqual({ minX: 10, minY: 20, maxX: 200, maxY: 50 });
  });
});

describe('distToSegment', () => {
  it('calculates perpendicular distance to segment', () => {
    // horizontal segment from (0, 10) to (100, 10)
    expect(distToSegment(50, 20, 0, 10, 100, 10)).toBeCloseTo(10);
  });

  it('calculates distance to endpoints when beyond segment', () => {
    // point before start
    expect(distToSegment(-10, 10, 0, 10, 100, 10)).toBeCloseTo(10);
    // point after end
    expect(distToSegment(110, 10, 0, 10, 100, 10)).toBeCloseTo(10);
  });
});

describe('hitTestRoute and findHitEdge', () => {
  const routes = [
    {
      id: 'edge-1',
      route: [{ x: 0, y: 100 }, { x: 50, y: 100 }, { x: 50, y: 200 }, { x: 100, y: 200 }],
      bounds: routeBounds([{ x: 0, y: 100 }, { x: 50, y: 100 }, { x: 50, y: 200 }, { x: 100, y: 200 }]),
    },
    {
      id: 'edge-2',
      route: [{ x: 300, y: 100 }, { x: 400, y: 100 }],
      bounds: routeBounds([{ x: 300, y: 100 }, { x: 400, y: 100 }]),
    },
  ];

  it('detects hits on segment within threshold', () => {
    expect(hitTestRoute(routes[0]!.route, 25, 103, 5)).toBe(true);
    expect(hitTestRoute(routes[0]!.route, 25, 110, 5)).toBe(false);
  });

  it('finds matching edge with bounding box rejection', () => {
    // Near edge-1
    expect(findHitEdge(routes, 50, 150, 6)).toBe('edge-1');
    // Near edge-2
    expect(findHitEdge(routes, 350, 102, 6)).toBe('edge-2');
    // Nowhere near
    expect(findHitEdge(routes, 800, 800, 6)).toBeNull();
  });
});

describe('drawRoutePath and drawArrowhead', () => {
  it('records canvas path commands matching route structure', () => {
    const ops: string[] = [];
    const mockCtx = {
      moveTo: (x: number, y: number) => ops.push(`M ${x} ${y}`),
      lineTo: (x: number, y: number) => ops.push(`L ${x} ${y}`),
      quadraticCurveTo: (cpx: number, cpy: number, x: number, y: number) => ops.push(`Q ${cpx} ${cpy} ${x} ${y}`),
      closePath: () => ops.push('Z'),
    } as unknown as CanvasPath;

    const route = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ];
    drawRoutePath(mockCtx, route, 8);
    expect(ops[0]).toBe('M 0 0');
    // First corner rounded with radius 8
    expect(ops[1]).toBe('L 92 0');
    expect(ops[2]).toBe('Q 100 0 100 8');
    expect(ops[3]).toBe('L 100 100');

    // Arrowhead
    ops.length = 0;
    drawArrowhead(mockCtx, { x: 100, y: 90 }, { x: 100, y: 100 }, 9, 5.5);
    expect(ops[0]).toBe('M 100 100');
    expect(ops[ops.length - 1]).toBe('Z');
  });
});

it('links to hidden cards are drawn plain and fainter than ordinary links, never dashed (dashes are slow to redraw every frame)', async () => {
  const { HIDDEN_LINK_STYLE } = await import('../../web/canvas2/edge-canvas.ts');
  expect(HIDDEN_LINK_STYLE.dash).toBeUndefined();
  expect(HIDDEN_LINK_STYLE.opacity).toBeLessThan(0.35);
});
