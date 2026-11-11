import { afterEach, describe, expect, it, vi } from 'vitest';
import { readTicks, toggle, writeTicks } from '../../web/agent/job-ticks.ts';

const store = (items: Record<string, string>) => vi.stubGlobal('localStorage', {
  getItem: (k: string) => items[k] ?? null, setItem: (k: string, v: string) => { items[k] = v; },
});
afterEach(() => vi.unstubAllGlobals());

describe('job ticks', () => {
  it('reads none when storage throws or is missing', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); } });
    expect(readTicks()).toEqual([]);
    vi.unstubAllGlobals();
    store({});
    expect(readTicks()).toEqual([]);
  });
  it('drops unknown kinds and bad JSON', () => {
    store({ 'rc-agent-jobs': '["gaps","bogus","describe",7]' });
    expect(readTicks()).toEqual(['describe', 'gaps']);
    store({ 'rc-agent-jobs': '{oops' });
    expect(readTicks()).toEqual([]);
  });
  it('writes and reads back; a throwing write is ignored', () => {
    store({});
    writeTicks(['spec']);
    expect(readTicks()).toEqual(['spec']);
    vi.stubGlobal('localStorage', { setItem: () => { throw new Error('full'); } });
    expect(() => writeTicks(['spec'])).not.toThrow();
  });
  it('toggle adds and removes', () => {
    expect(toggle([], 'gaps')).toEqual(['gaps']);
    expect(toggle(['gaps'], 'describe')).toEqual(['describe', 'gaps']);
    expect(toggle(['describe', 'gaps'], 'gaps')).toEqual(['describe']);
  });
});
