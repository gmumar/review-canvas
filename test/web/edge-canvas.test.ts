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

it('links to hidden cards are drawn as plain stubs, never dashed (dashes are slow to redraw every frame)', async () => {
  const { HIDDEN_STUB_STYLE } = await import('../../web/canvas2/edge-canvas.ts');
  expect(HIDDEN_STUB_STYLE.dash).toBeUndefined();
  expect(HIDDEN_STUB_STYLE.length).toBeGreaterThan(0);
});

describe('hiddenStub', () => {
  it('keeps the part of the route next to the visible end, up to the given length', async () => {
    const { hiddenStub } = await import('../../web/canvas2/edge-canvas.ts');
    const route = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 300 }];
    // Hidden at the end: the stub starts at the visible start and stops 150 along.
    expect(hiddenStub(route, 'end', 150)).toEqual({ path: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }], cut: { x: 100, y: 50 }, dir: { x: 0, y: 1 } });
    // Hidden at the start: walk back from the visible end.
    expect(hiddenStub(route, 'start', 100)).toEqual({ path: [{ x: 100, y: 300 }, { x: 100, y: 200 }], cut: { x: 100, y: 200 }, dir: { x: 0, y: -1 } });
  });
  it('never goes past 60% of a short route, so the break sits clear of the hidden card', async () => {
    const { hiddenStub } = await import('../../web/canvas2/edge-canvas.ts');
    expect(hiddenStub([{ x: 0, y: 0 }, { x: 50, y: 0 }], 'end', 150).cut).toEqual({ x: 30, y: 0 });
  });
});

it('routeEndAt picks the route end next to a box, whichever way the route runs', async () => {
  const { routeEndAt } = await import('../../web/canvas2/edge-canvas.ts');
  const box = { x: 200, y: -10, w: 50, h: 20 };
  expect(routeEndAt([{ x: 0, y: 0 }, { x: 199, y: 0 }], box)).toBe('end');
  expect(routeEndAt([{ x: 199, y: 0 }, { x: 0, y: 0 }], box)).toBe('start');
});
