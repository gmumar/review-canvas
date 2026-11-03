import { describe, expect, it } from 'vitest';
import { seenKey } from '../../web/steps/step-state.ts';

describe('step-state', () => {
  it('keys seen ticks by head sha', () => expect(seenKey('abc')).toBe('rc-seen:abc'));
});
