import { describe, expect, it } from 'vitest';
import { assignLanes, laneSpace, laneX, PAGE_HEADER, pageLayout, ROW_H, rowName, rowOrder } from '../../web/canvas2/page-layout.ts';

describe('pageLayout', () => {
  const rows = [
    { id: 'c', label: 'Chunker.split()', line: 40, nest: 1 },
    { id: 'a', label: 'main()', line: 5 },
    { id: 'b', label: 'Chunker', line: 20 },
    { id: 'm', label: '+3 more' },
  ];
  it('stacks rows in source order under the header, all one width, the fold last', () => {
    const p = pageLayout(rows, 0, 300);
    const y = (id: string) => p.at.get(id)!.y;
    expect(y('a')).toBe(PAGE_HEADER + 8);
    expect(y('a')).toBeLessThan(y('b'));
    expect(y('b')).toBeLessThan(y('c'));
    expect(y('c')).toBeLessThan(y('m'));
    const right = (id: string) => p.at.get(id)!.x + p.at.get(id)!.w;
    expect(new Set(['a', 'b', 'c', 'm'].map(right)).size).toBe(1);
    expect(p.at.get('c')!.x).toBe(p.at.get('b')!.x + 16);
    expect(p.w).toBeGreaterThanOrEqual(300);
    expect(p.at.get('a')!.h).toBe(ROW_H);
  });
  it('leaves lanes on the left for links inside the page', () => {
    expect(pageLayout(rows, 3, 300).at.get('a')!.x).toBe(laneSpace(3) + 10);
    expect(pageLayout(rows, 0, 300).at.get('a')!.x).toBe(10);
  });
  it('wraps a long name and grows its row', () => {
    const p = pageLayout([{ id: 'x', label: `${'x'.repeat(120)}()`, line: 1 }], 0, 300);
    expect(p.at.get('x')!.h).toBeGreaterThan(ROW_H);
  });
});

describe('rowName', () => {
  it('shows a nested symbol by its own name only', () => {
    expect(rowName({ label: 'Chunker.split()', nest: 1 })).toBe('split()');
    expect(rowName({ label: 'main()' })).toBe('main()');
  });
});

describe('assignLanes', () => {
  it('puts short links nearest the rows and a link inside another on an inner lane, so they do not cross', () => {
    const { lane, count } = assignLanes([{ key: 'long', a: 0, b: 9 }, { key: 'in', a: 2, b: 4 }, { key: 'apart', a: 6, b: 8 }]);
    expect(lane.get('in')).toBe(0);
    expect(lane.get('apart')).toBe(0);
    expect(lane.get('long')).toBe(1);
    expect(count).toBe(2);
  });
  it('gives links that share a row different lanes', () => {
    const { lane } = assignLanes([{ key: 'x', a: 0, b: 2 }, { key: 'y', a: 2, b: 4 }]);
    expect(lane.get('x')).not.toBe(lane.get('y'));
  });
  it('places lane 0 nearest the rows', () => {
    expect(laneX(0, 3)).toBeGreaterThan(laneX(2, 3));
    expect(laneX(0, 3)).toBeLessThan(laneSpace(3) + 10);
  });
});

describe('rowOrder', () => {
  it('sorts by place in the file when given, so a removed row sits where it was', () => {
    const rows = [{ id: 'cls', label: 'C', line: 92, order: 92 }, { id: 'init', label: 'C.__init__()', line: 93, order: 93 }, { id: 'gone', label: 'C.detect()', line: 33, order: 93.000033 }, { id: 'next', label: 'C.load()', line: 103, order: 103 }];
    expect(rowOrder(rows).map((r) => r.id)).toEqual(['cls', 'init', 'gone', 'next']);
  });
});
