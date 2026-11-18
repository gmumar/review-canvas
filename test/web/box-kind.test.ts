import { describe, expect, it } from 'vitest';
import { boxKind } from '../../web/canvas2/box-kind.ts';

describe('boxKind', () => {
  it('tells folders, file groups, files and each kind of symbol apart', () => {
    expect(boxKind({ kind: 'dir', id: 'dir:src' })).toBe('folder');
    expect(boxKind({ kind: 'area', id: 'area:backend' })).toBe('folder');
    expect(boxKind({ kind: 'area', id: 'area:.' })).toBe('group'); // root files: not a real folder
    expect(boxKind({ kind: 'files', id: 'files:src' })).toBe('group');
    expect(boxKind({ kind: 'file', id: 'file:src/a.ts' })).toBe('file');
    expect(boxKind({ kind: 'more', id: 'more:dir:src' })).toBe('more');
    expect(boxKind({ kind: 'symbol', id: 'sym:a.ts#A.cell:function~3' })).toBe('function');
    expect(boxKind({ kind: 'symbol', id: 'sym:a.py#C.m:method' })).toBe('function');
    expect(boxKind({ kind: 'symbol', id: 'sym:a.py#C:class' })).toBe('class');
    expect(boxKind({ kind: 'symbol', id: 'sym:a.ts#Entry:interface' })).toBe('type');
    expect(boxKind({ kind: 'symbol', id: 'sym:a.ts#MAX:constant' })).toBe('value');
  });
});
