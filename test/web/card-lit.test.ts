import { describe, expect, it } from 'vitest';
import type { Card } from '../../web/api.ts';
import { cardLit } from '../../web/screens/card-lit.ts';

const card = (id: string, kind: Card['kind'], path?: string): Card =>
  ({ id, kind, label: id, tone: 'changed', changes: 1, steps: 1, layers: [0], drill: true, ...(path !== undefined ? { path } : {}) });
const lit = (...ids: string[]): Set<string> => new Set(ids);

describe('cardLit', () => {
  it('lights everything when nothing is lit, and never fades the more card', () => {
    expect(cardLit(card('area:a', 'area', 'a'), null)).toBe(true);
    expect(cardLit(card('more:dir:a:1', 'more'), lit('area:z'))).toBe(true);
  });
  it('lights a card whose id is lit', () => {
    expect(cardLit(card('area:a', 'area', 'a'), lit('area:a'))).toBe(true);
    expect(cardLit(card('area:b', 'area', 'b'), lit('area:a'))).toBe(false);
  });
  it('after a drill-in, the files of a lit area stay lit and the others fade (the step highlight, ruling BC)', () => {
    const l = lit('area:backend');
    expect(cardLit(card('dir:backend/api', 'dir', 'backend/api'), l)).toBe(true);
    expect(cardLit(card('file:backend/x.py', 'file', 'backend/x.py'), l)).toBe(true);
    expect(cardLit(card('sym:backend/x.py#f:function', 'symbol', 'backend/x.py'), l)).toBe(true);
    expect(cardLit(card('dir:web/ui', 'dir', 'web/ui'), l)).toBe(false);
    expect(cardLit(card('area:backend-tools', 'area', 'backend-tools'), l)).toBe(false);
  });
  it('a spec pick of a symbol or file lights the card that holds it', () => {
    const l = lit('sym:svc/a/m.py#f:function', 'file:web/b.py');
    expect(cardLit(card('area:svc/a', 'area', 'svc/a'), l)).toBe(true);
    expect(cardLit(card('dir:svc', 'dir', 'svc'), l)).toBe(true);
    expect(cardLit(card('file:web/b.py', 'file', 'web/b.py'), l)).toBe(true);
    expect(cardLit(card('area:svc/c', 'area', 'svc/c'), l)).toBe(false);
  });
  it('the top-level area holds only the loose top-level files', () => {
    const top = card('area:.', 'area', '');
    expect(cardLit(top, lit('file:main.py'))).toBe(true);
    expect(cardLit(top, lit('sym:main.py#main:function'))).toBe(true);
    expect(cardLit(top, lit('file:svc/a.py'))).toBe(false);
    expect(cardLit(card('dir:svc', 'dir', 'svc'), lit('area:.'))).toBe(false);
    expect(cardLit(card('file:main.py', 'file', 'main.py'), lit('area:.'))).toBe(true);
    expect(cardLit(card('file:svc/a.py', 'file', 'svc/a.py'), lit('area:.'))).toBe(false);
  });
  it('ignores ids that name no place, and cards with no path', () => {
    expect(cardLit(card('area:a', 'area', 'a'), lit('flow:x'))).toBe(false);
    expect(cardLit(card('area:a', 'area'), lit('area:b'))).toBe(false);
  });
});
