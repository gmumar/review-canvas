import { describe, expect, it } from 'vitest';
import { laneSpace, PAGE_HEADER, pageLayout, ROW_H, rowName } from '../../web/canvas2/page-layout.ts';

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
    expect(new Set([...p.at.values()].map((r) => r.w)).size).toBe(1);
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
