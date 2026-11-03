import { describe, expect, it } from 'vitest';
import { parseSpec } from '../../src/spec/parse.ts';
import { itemsForNode, linkedNodes, specTree } from '../../web/panels/spec-state.ts';
import type { SpecViewDto } from '../../web/api.ts';

const MD = ['# Title', 'Intro.', '## Goals', '- Fast `indexCommit`', '- [ ] Supports `src/a.ts`', '  - nested', '## Non-goals', '### Detail'].join('\n');
const items = parseSpec(MD);
const link = (item: string, target: string) => ({ item, target, via: 'symbol' as const, trust: 'likely' as const, evidence: '' });
const spec: SpecViewDto = {
  items, status: {}, notInSpec: [],
  links: [link('S1:2', 'sym:a'), link('S1:2.1', 'sym:b'), link('S1:1', 'sym:c'), link('S2', 'sym:b')],
};

describe('spec-state', () => {
  it('specTree gives document order with depth', () => {
    const t = specTree(items);
    expect(t.map((x) => x.id)).toEqual(items.map((i) => i.id));
    const depth = Object.fromEntries(t.map((x) => [x.id, x.depth]));
    expect(depth).toMatchObject({ S0: 0, S1: 1, 'S1:1': 2, 'S1:2': 2, 'S1:2.1': 3, S2: 1, 'S2.1': 2 });
  });
  it('linkedNodes includes descendants links', () => {
    expect([...linkedNodes(spec, 'S1:2')].sort()).toEqual(['sym:a', 'sym:b']);
    expect([...linkedNodes(spec, 'S1')].sort()).toEqual(['sym:a', 'sym:b', 'sym:c']);
  });
  it('itemsForNode is the reverse direction', () => {
    expect(itemsForNode(spec, 'sym:b').sort()).toEqual(['S1:2.1', 'S2']);
    expect(itemsForNode({ spec: null }, 'sym:b')).toEqual([]);
  });
});
