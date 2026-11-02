import { describe, expect, it } from 'vitest';
import { parseSpec } from '../../src/spec/parse.ts';
import { linkSpec, specCoverage } from '../../src/spec/link.ts';
import type { GraphSymbol } from '../../src/graph/types.ts';

function sym(path: string, name: string): GraphSymbol {
  return {
    id: `sym:${path}#${name}:function`, path, name, qualifiedName: name, kind: 'function', ordinal: 0,
    startLine: 1, endLine: 2, hasChildren: false, textHash: 'h', tokensHash: 'h', codeHash: 'h', codeTokens: 1,
  };
}

const items = parseSpec('# Title\n## Goals\n- Fast `indexCommit`\n- [ ] Supports `src/a.ts`\n## Non-goals\n- Use `main`\n');
const index = sym('src/i.ts', 'indexCommit');
const other = sym('src/z.ts', 'zed');
const mains = [1, 2, 3, 4, 5].map((n) => sym(`src/m${n}.ts`, 'main'));

describe('linkSpec', () => {
  const ctx = {
    paths: ['src/a.ts', 'src/i.ts'],
    symbols: [index, other, ...mains],
    changedIds: new Set([index.id, other.id]),
    texts: [{ layer: 0, text: 'implements S1:1' }],
  };
  const links = linkSpec(items, ctx);

  it('links symbols, paths and spec ids', () => {
    expect(links).toContainEqual(expect.objectContaining({ item: 'S1:1', target: index.id, via: 'symbol', trust: 'likely' }));
    expect(links).toContainEqual(expect.objectContaining({ item: 'S1:2', target: 'file:src/a.ts', via: 'path' }));
    expect(links).toContainEqual(expect.objectContaining({ item: 'S1:1', target: 'layer:0', via: 'spec-id' }));
  });
  it('skips ambiguous names', () => {
    expect(links.filter((l) => l.item === 'S2:1')).toEqual([]);
  });
  it('rolls coverage up and lists unlinked changes', () => {
    const cov = specCoverage(items, links, ctx.changedIds, new Set(['src/a.ts']));
    expect(cov.status['S1']).toBe('covered');
    expect(cov.status['S2']).toBe('not-touched');
    expect(cov.notInSpec).toEqual([other.id]);
  });
});

describe('bare spec ids in commit text', () => {
  const spec = parseSpec('# Title\n## Goals\n- one\n## More\n- two\n## Third\n');
  const idsLinked = (text: string, id: string): boolean =>
    linkSpec(spec, { paths: [], symbols: [], changedIds: new Set(), texts: [{ layer: 0, text }] })
      .some((l) => l.item === id && l.via === 'spec-id');
  it('matches a bare top-level id only in marked form', () => {
    expect(spec.map((i) => i.id)).toContain('S3');
    expect(idsLinked('fix S3 of the parser', 'S3')).toBe(false);
    expect(idsLinked('S3 is fine', 'S3')).toBe(false);
    expect(idsLinked('done [S3]', 'S3')).toBe(true);
    expect(idsLinked('done (S3)', 'S3')).toBe(true);
    expect(idsLinked('see §S3', 'S3')).toBe(true);
  });
  it('still matches ids with a dot or colon unmarked', () => {
    expect(idsLinked('implements S1:1 here', 'S1:1')).toBe(true);
  });
});
