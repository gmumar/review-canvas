import { expect, test } from 'vitest';
import { dirId, fileId, symbolId } from '../../src/index/ids.ts';

test('id builders', () => {
  expect(dirId('')).toBe('dir:.');
  expect(dirId('a/b')).toBe('dir:a/b');
  expect(fileId('a/b.go')).toBe('file:a/b.go');
  expect(symbolId('m.ts', { qualifiedName: 'f', kind: 'function', ordinal: 1 })).toBe('sym:m.ts#f:function');
  expect(symbolId('m.ts', { qualifiedName: 'f', kind: 'function', ordinal: 2 })).toBe('sym:m.ts#f:function~2');
});
