import { describe, expect, it } from 'vitest';
import { chainOf, defaultView, flowId, labelOfSymbol, withHeadIds } from '../../web/screens/flow-chain.ts';
import type { FlowPathDto } from '../../web/api.ts';

const id = (name: string, file = 'src/a.py'): string => `sym:${file}#${name}:function`;
const path = (p: Partial<FlowPathDto>): FlowPathDto => ({ start: '', direction: 'forward', nodes: [], edges: [], gaps: [], ...p });

describe('chainOf', () => {
  it('lists a linear path in order with labels, files and trust', () => {
    const [a, b, c] = [id('a'), id('b', 'src/b.py'), id('c', 'src/c.py')];
    const out = chainOf(path({ start: a, nodes: [c, a, b], edges: [{ src: a, dst: b, trust: 'likely' }, { src: b, dst: c, trust: 'ai' }] }));
    expect(out).toEqual([
      { id: a, label: 'a()', file: 'src/a.py', changed: false, trust: 'certain', from: null },
      { id: b, label: 'b()', file: 'src/b.py', changed: false, trust: 'likely', from: a },
      { id: c, label: 'c()', file: 'src/c.py', changed: false, trust: 'ai', from: b },
    ]);
  });
  it('puts branches after the main chain', () => {
    const [a, b, c, d] = [id('a'), id('b'), id('c'), id('d')];
    // a -> b -> d is the main chain (first edge each time); a -> c is a branch.
    const out = chainOf(path({ start: a, nodes: [a, b, c, d], edges: [
      { src: a, dst: b, trust: 'certain' }, { src: a, dst: c, trust: 'certain' }, { src: b, dst: d, trust: 'certain' },
    ] }));
    expect(out.map((n) => n.id)).toEqual([a, b, d, c]);
    expect(out.map((n) => n.from)).toEqual([null, a, b, a]); // c is a branch off a, not off d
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
  it('marks changed nodes from the given set, modified ones included', () => {
    const [a, b] = [id('a'), id('b')];
    const out = chainOf(path({ start: a, nodes: [a, b], edges: [{ src: a, dst: b, trust: 'certain' }] }), new Set([b]));
    expect(out.map((n) => n.changed)).toEqual([false, true]);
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

describe('defaultView', () => {
  const p = (nodes: string[]): FlowPathDto => path({ start: 'a', nodes });
  it('opens on Before when After is only the start and Before has more', () => {
    expect(defaultView({ before: p(['a', 'b']), after: p(['a']) })).toBe('before');
    expect(defaultView({ before: p(['a', 'b']), after: p([]) })).toBe('before');
  });
  it('opens on After otherwise', () => {
    expect(defaultView({ before: p(['a']), after: p(['a']) })).toBe('after');
    expect(defaultView({ before: p([]), after: p(['a', 'b']) })).toBe('after');
    expect(defaultView({ before: p(['a', 'b']), after: p(['a', 'c']) })).toBe('after');
  });
});

describe('withHeadIds', () => {
  const chain = chainOf(path({ start: 'sym:a#old:function', nodes: ['sym:a#old:function', 'sym:a#gone:function'], edges: [{ src: 'sym:a#old:function', dst: 'sym:a#gone:function', trust: 'certain' }] }));
  it('keeps ids as they are in the After view', () => {
    expect(withHeadIds(chain, null).map((n) => n.head)).toEqual(chain.map((n) => n.id));
  });
  it('maps base ids to head ids and leaves removed ones with no head id', () => {
    expect(withHeadIds(chain, { 'sym:a#old:function': 'sym:a#new:function' }).map((n) => n.head)).toEqual(['sym:a#new:function', null]);
  });
});
