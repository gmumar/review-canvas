import { describe, expect, it } from 'vitest';
import { edgeEqual, edgeFocus, type EdgeInfo, type FocusCtx } from '../../web/canvas2/edge-focus.ts';

const e = (id: string, src: string, dst: string, o: Partial<EdgeInfo> = {}): EdgeInfo => ({ id, src, dst, flow: false, text: 'calls f', cx: 0, cy: 0, ...o });
const ctx = (o: Partial<FocusCtx> = {}): FocusCtx => ({ hoverBox: null, hoverEdge: null, at: null, kept: new Set(), ...o });

describe('edgeFocus', () => {
  it('leaves every edge faint and unlabelled by default', () => {
    const m = edgeFocus([e('1', 'a', 'b'), e('2', 'b', 'c', { cx: 500 })], ctx());
    for (const v of m.values()) expect(v).toEqual({ bright: false, label: false, force: false });
  });
  it('brightens and labels the edges of the hovered box', () => {
    const m = edgeFocus([e('1', 'a', 'b'), e('2', 'b', 'c', { cx: 500 }), e('3', 'c', 'd', { cx: 900 })], ctx({ hoverBox: 'b' }));
    expect(m.get('1')).toEqual({ bright: true, label: true, force: true });
    expect(m.get('2')!.bright).toBe(true);
    expect(m.get('3')!.bright).toBe(false);
  });
  it('labels the hovered edge', () => {
    expect(edgeFocus([e('1', 'a', 'b')], ctx({ hoverEdge: '1' })).get('1')).toEqual({ bright: true, label: true, force: true });
  });
  it('keeps flow edges, the clicked box and kept boxes bright and labelled', () => {
    const m = edgeFocus([e('f', 'a', 'b', { flow: true }), e('at', 'x', 'y', { cx: 400 }), e('k', 'p', 'q', { cx: 800 }), e('n', 'm', 'o', { cx: 1200 })], ctx({ at: 'y', kept: new Set(['p']) }));
    expect(m.get('f')!.label).toBe(true);
    expect(m.get('at')).toEqual({ bright: true, label: true, force: false });
    expect(m.get('k')!.label).toBe(true);
    expect(m.get('n')!.bright).toBe(false);
  });
  it('never labels two edges on top of each other: the more important one wins, the other stays bright', () => {
    const m = edgeFocus([e('kept', 'p', 'q'), e('flow', 'a', 'b', { flow: true })], ctx({ kept: new Set(['p']) }));
    expect(m.get('flow')!.label).toBe(true);
    expect(m.get('kept')).toEqual({ bright: true, label: false, force: false });
  });
  it('a hovered box beats flow edges for the room', () => {
    const m = edgeFocus([e('flow', 'a', 'b', { flow: true }), e('h', 'h', 'z')], ctx({ hoverBox: 'h' }));
    expect(m.get('h')!.label).toBe(true);
    expect(m.get('flow')!.label).toBe(false);
  });
});

describe('edgeFocus with a clicked function', () => {
  it('lights only the function\'s own links, not the links among its kept neighbours', () => {
    const m = edgeFocus([e('own', 'f', 'g'), e('among', 'g', 'h', { cx: 800 })], ctx({ at: 'f', kept: new Set(['f', 'g', 'h']), only: 'f' }));
    expect(m.get('own')?.bright).toBe(true);
    expect(m.get('among')?.bright).toBe(false);
  });
});

describe('edgeFocus and boxes', () => {
  it('keeps a label off when it would cover a closed box, leaving the edge bright', () => {
    const m = edgeFocus([e('over', 'f', 'g', { cx: 100, cy: 100 }), e('clear', 'f', 'h', { cx: 600, cy: 100 })], ctx({ at: 'f', blocks: [{ x: 80, y: 80, w: 150, h: 44 }] }));
    expect(m.get('over')).toEqual({ bright: true, label: false, force: false });
    expect(m.get('clear')?.label).toBe(true);
  });
});

describe('edgeEqual memoization', () => {
  it('returns true when edge data and styles are unchanged, even if node coordinates change during animation', () => {
    const data = { link: { src: 'a', dst: 'b', count: 1, kinds: { calls: 1, references: 0, imports: 0 }, trust: 'certain' as const, names: [], flow: false }, route: [{ x: 0, y: 0 }], label: false, force: false };
    const prev = { id: 'e1', data, style: { stroke: '#fff', strokeWidth: 1, opacity: 0.5 }, markerEnd: { color: '#fff' }, sourceX: 10, sourceY: 20 } as any;
    const next = { id: 'e1', data, style: { stroke: '#fff', strokeWidth: 1, opacity: 0.5 }, markerEnd: { color: '#fff' }, sourceX: 30, sourceY: 40 } as any;
    expect(edgeEqual(prev, next)).toBe(true);
  });
  it('returns false when data, label or appearance changes', () => {
    const d1 = { link: { src: 'a', dst: 'b', count: 1, kinds: { calls: 1, references: 0, imports: 0 }, trust: 'certain' as const, names: [], flow: false }, route: [], label: false, force: false };
    const d2 = { ...d1, label: true };
    const p1 = { id: 'e1', data: d1, style: { stroke: '#fff', strokeWidth: 1, opacity: 0.5 } } as any;
    const p2 = { id: 'e1', data: d2, style: { stroke: '#fff', strokeWidth: 1, opacity: 0.5 } } as any;
    expect(edgeEqual(p1, p2)).toBe(false);
  });
});
