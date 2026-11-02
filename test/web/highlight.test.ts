import { describe, expect, it } from 'vitest';
import { highlightLine, languageFor } from '../../web/panels/highlight.ts';

describe('highlight', () => {
  it('maps extensions', () => {
    expect(languageFor('a.rs')).toBe('rust');
    expect(languageFor('x/b.TSX')).toBe('typescript');
    expect(languageFor('c.h')).toBe('c');
    expect(languageFor('d.rb')).toBeNull();
    expect(languageFor('Makefile')).toBeNull();
  });
  it('escapes when there is no language', () => {
    expect(highlightLine('<b>', null)).toBe('&lt;b&gt;');
    expect(highlightLine('a & "b"', null)).toBe('a &amp; &quot;b&quot;');
  });
  it('never emits raw markup from source', () => {
    const out = highlightLine('const s = "<img src=x onerror=alert(1)>";', 'javascript');
    expect(out).not.toContain('<img');
    expect(out).toContain('hljs-');
  });
  it('escapes unknown language names', () => {
    expect(highlightLine('<i>', 'cobol')).toBe('&lt;i&gt;');
  });
});
