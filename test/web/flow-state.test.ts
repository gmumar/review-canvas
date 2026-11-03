import { describe, expect, it } from 'vitest';
import { pathOfSymbol } from '../../web/flow/flow-state.ts';

describe('pathOfSymbol', () => {
  it('takes the file path out of a symbol id', () => {
    expect(pathOfSymbol('sym:src/lib/a.ts#f:function')).toBe('src/lib/a.ts');
  });
  it('strips the prefix of other ids', () => {
    expect(pathOfSymbol('file:src/b.ts')).toBe('src/b.ts');
    expect(pathOfSymbol('area:src')).toBe('src');
  });
});
