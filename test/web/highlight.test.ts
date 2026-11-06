import { describe, expect, it } from 'vitest';
import { callName, highlightLine, languageFor, linkCalls } from '../../web/panels/highlight.ts';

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

describe('linkCalls', () => {
  const names = new Map([['load', 0], ['save', 1]]);
  it('names a symbol by its last part', () => {
    expect(callName('sym:a.ts#Store.load:method~2')).toBe('load');
    expect(callName('sym:a.py#save:function')).toBe('save');
    expect(callName('file:a.ts')).toBeNull();
  });
  it('wraps calls in code, not in comments or strings, and leaves entities whole', () => {
    const html = highlightLine("const x = load(a) && save('load'); // load", 'typescript');
    const out = linkCalls(html, names);
    expect(out.match(/data-hop="0"/g)?.length).toBe(1);
    expect(out.match(/data-hop="1"/g)?.length).toBe(1);
    expect(out).toContain('&amp;&amp;');
    expect(linkCalls('a &amp; b', new Map([['amp', 0]]))).toBe('a &amp; b');
  });
  it('does not touch tag attributes or partial words', () => {
    expect(linkCalls('<span class="load">reload loader</span>', names)).toBe('<span class="load">reload loader</span>');
  });
});
