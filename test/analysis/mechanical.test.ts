import { expect, test } from 'vitest';
import { editSignature } from '../../src/analysis/mechanical.ts';

test('editSignature is the token multiset difference', () => {
  expect(editSignature(['x', '=', 'foo', '(', ')'], ['x', '=', 'bar', '(', ')'])).toBe('-foo +bar');
});

test('editSignature is empty for equal tokens', () => {
  expect(editSignature(['a', 'b'], ['a', 'b'])).toBe('');
});

test('editSignature respects multiplicity and sorts', () => {
  expect(editSignature(['a', 'a', 'z'], ['a', 'c', 'b'])).toBe('-a -z +b +c');
});
