import { expect, test } from 'vitest';
import { effectiveLayers } from '../../web/layers.ts';

test('effectiveLayers', () => {
  expect(effectiveLayers('one:2', true)).toBe('upto:2');
  expect(effectiveLayers('one:2', false)).toBe('one:2');
  expect(effectiveLayers('stack', true)).toBe('stack');
  expect(effectiveLayers('upto:1', true)).toBe('upto:1');
});
