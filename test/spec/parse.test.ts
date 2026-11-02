import { describe, expect, it } from 'vitest';
import { parseSpec } from '../../src/spec/parse.ts';

const SPEC = (intro: string) => [
  '# Title',
  intro,
  '## Goals',
  '- Fast `indexCommit`',
  '- [ ] Supports `src/a.ts`',
  '  - nested',
  '```',
  '## not a heading',
  '- not an item',
  '```',
  '## Non-goals',
  '### Detail',
].join('\n');

describe('parseSpec', () => {
  it('assigns stable ids, kinds and parents', () => {
    const items = parseSpec(SPEC('Intro.'));
    expect(items.map((i) => i.id)).toEqual(['S0', 'S1', 'S1:1', 'S1:2', 'S1:2.1', 'S2', 'S2.1']);
    const task = items.find((i) => i.id === 'S1:2')!;
    expect(task.kind).toBe('task');
    expect(task.done).toBe(false);
    expect(items.find((i) => i.id === 'S1:2.1')!.parent).toBe('S1:2');
    expect(items.find((i) => i.id === 'S1:1')!.parent).toBe('S1');
    expect(items.find((i) => i.id === 'S2.1')!.parent).toBe('S2');
  });
  it('is unaffected by prose edits', () => {
    const a = parseSpec(SPEC('Intro.'));
    const b = parseSpec(SPEC('Something else entirely.'));
    expect(b.map((i) => [i.id, i.hash])).toEqual(a.map((i) => [i.id, i.hash]));
  });
  it('numbers from level 1 when there is no lone H1 title', () => {
    const items = parseSpec('- early\n## A\n- x [x]\n- [x] done\n## B');
    expect(items.map((i) => i.id)).toEqual(['S0:1', 'S1', 'S1:1', 'S1:2', 'S2']);
    expect(items[3].done).toBe(true);
  });
});

describe('parseSpec fences', () => {
  it('skips an indented fence inside a list item', () => {
    const items = parseSpec('# T\n## Setup\n1. Install\n\n    ```yaml\n    - name: not an item\n    ```\n2. Run\n');
    expect(items.map((i) => i.text)).toEqual(['T', 'Setup', 'Install', 'Run']);
  });
  it('closes only on the same character and at least the same length', () => {
    const md = '# T\n## A\n````md\n```\n- inside\n```\n- still inside\n````\n- real item\n~~~\n```\n- tilde inside\n~~~\n- after tilde\n';
    expect(parseSpec(md).map((i) => i.text)).toEqual(['T', 'A', 'real item', 'after tilde']);
  });
});
