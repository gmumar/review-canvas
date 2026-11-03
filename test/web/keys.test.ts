import { describe, expect, it } from 'vitest';
import { escAction, shouldHandleKey } from '../../web/keys.ts';
import { clampWidth, DEFAULT_WIDTH } from '../../web/shell/drawer-width.ts';

describe('shouldHandleKey', () => {
  it('ignores fields', () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) expect(shouldHandleKey({ tagName })).toBe(false);
    expect(shouldHandleKey({ tagName: 'DIV', isContentEditable: true })).toBe(false);
  });
  it('handles everything else', () => {
    expect(shouldHandleKey({ tagName: 'BUTTON' })).toBe(true);
    expect(shouldHandleKey(null)).toBe(true);
  });
});

describe('escAction', () => {
  it('closes the drawer, then the rail drawer, then goes up', () => {
    expect(escAction({ detail: true, rail: true, canGoUp: true })).toBe('drawer');
    expect(escAction({ detail: false, rail: true, canGoUp: true })).toBe('rail');
    expect(escAction({ detail: false, rail: false, canGoUp: true })).toBe('up');
    expect(escAction({ detail: false, rail: false, canGoUp: false })).toBeNull();
  });
});

describe('clampWidth', () => {
  it('keeps 320 to 900 and rounds', () => {
    expect(clampWidth(100)).toBe(320);
    expect(clampWidth(5000)).toBe(900);
    expect(clampWidth(500.4)).toBe(500);
    expect(DEFAULT_WIDTH).toBe(420);
  });
});
