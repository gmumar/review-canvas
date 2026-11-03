import { describe, expect, it } from 'vitest';
import { chainOf, flowId, labelOfSymbol } from '../../web/screens/flow-chain.ts';
import type { FlowPathDto } from '../../web/api.ts';

const id = (name: string, file = 'src/a.py'): string => `sym:${file}#${name}:function`;
const path = (p: Partial<FlowPathDto>): FlowPathDto => ({ start: '', direction: 'forward', nodes: [], edges: [], gaps: [], ...p });

describe('chainOf', () => {
  it('lists a linear path in order with labels, files and trust', () => {
    const [a, b, c] = [id('a'), id('b', 'src/b.py'), id('c', 'src/c.py')];
    const out = chainOf(path({ start: a, nodes: [c, a, b], edges: [{ src: a, dst: b, trust: 'likely' }, { src: b, dst: c, trust: 'ai' }] }));
    expect(out).toEqual([
      { id: a, label: 'a()', file: 'src/a.py', changed: false, trust: 'certain' },
      { id: b, label: 'b()', file: 'src/b.py', changed: false, trust: 'likely' },
      { id: c, label: 'c()', file: 'src/c.py', changed: false, trust: 'ai' },
    ]);
  });
  it('puts branches after the main chain', () => {
    const [a, b, c, d] = [id('a'), id('b'), id('c'), id('d')];
    // a -> b -> d is the main chain (first edge each time); a -> c is a branch.
    const out = chainOf(path({ start: a, nodes: [a, b, c, d], edges: [
      { src: a, dst: b, trust: 'certain' }, { src: a, dst: c, trust: 'certain' }, { src: b, dst: d, trust: 'certain' },
    ] }));
    expect(out.map((n) => n.id)).toEqual([a, b, d, c]);
  });
  it('follows edges backwards for a backward trace', () => {
    const [a, b, c] = [id('a'), id('b'), id('c')];
    const out = chainOf(path({ start: c, direction: 'backward', nodes: [c, b, a], edges: [{ src: a, dst: b, trust: 'certain' }, { src: b, dst: c, trust: 'likely' }] }));
    expect(out.map((n) => n.id)).toEqual([c, b, a]);
    expect(out[1]!.trust).toBe('likely');
  });
  it('does not loop on a cycle and keeps nodes no edge reaches', () => {
    const [a, b, z] = [id('a'), id('b'), id('z')];
    const out = chainOf(path({ start: a, nodes: [a, b, z], edges: [{ src: a, dst: b, trust: 'certain' }, { src: b, dst: a, trust: 'certain' }] }));
    expect(out.map((n) => n.id)).toEqual([a, b, z]);
  });
  it('marks changed nodes from the given set', () => {
    const a = id('a');
    expect(chainOf(path({ start: a, nodes: [a] }), new Set([a]))[0]!.changed).toBe(true);
  });
  it('is just the start for a gap-only path; gaps do not add nodes', () => {
    const a = id('a');
    const out = chainOf(path({ start: a, nodes: [a], gaps: [{ at: a, kind: 'unresolved-call', name: 'x', path: 'src/a.py', line: 3, clues: [], key: 'k', filled: null }] }));
    expect(out).toHaveLength(1);
  });
});

describe('labels and ids', () => {
  it('labels a symbol by its name', () => {
    expect(labelOfSymbol(id('Foo.bar'))).toBe('Foo.bar()');
    expect(labelOfSymbol('sym:a.ts#K:class')).toBe('K');
  });
  it('flowId strips the flow: prefix', () => {
    expect(flowId('flow:sym:a#b:function')).toBe('sym:a#b:function');
    expect(flowId('sym:a#b:function')).toBeNull();
  });
});
