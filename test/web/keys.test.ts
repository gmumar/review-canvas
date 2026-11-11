import { describe, expect, it } from 'vitest';
import { escAction, isSearchKey, moveSel, shouldHandleKey } from '../../web/keys.ts';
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
  it('closes the drawer, then the rail drawer, then clears the keep set, then closes a box', () => {
    expect(escAction({ detail: true, rail: true, keep: true, open: true })).toBe('drawer');
    expect(escAction({ detail: false, rail: true, keep: true, open: true })).toBe('rail');
    expect(escAction({ detail: false, rail: false, keep: true, open: true })).toBe('keep');
    expect(escAction({ detail: false, rail: false, keep: false, open: true })).toBe('close');
    expect(escAction({ detail: false, rail: false, keep: false, open: false })).toBeNull();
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

describe('isSearchKey / moveSel', () => {
  const k = (key: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}) =>
    ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
  it('Cmd-K and Ctrl-K only', () => {
    expect(isSearchKey(k('k', { metaKey: true }))).toBe(true);
    expect(isSearchKey(k('K', { ctrlKey: true }))).toBe(true);
    expect(isSearchKey(k('k'))).toBe(false);
    expect(isSearchKey(k('k', { metaKey: true, shiftKey: true }))).toBe(false);
  });
  it('wraps at both ends', () => {
    expect(moveSel(2, 1, 3)).toBe(0);
    expect(moveSel(0, -1, 3)).toBe(2);
    expect(moveSel(0, 1, 0)).toBe(-1);
  });
});
