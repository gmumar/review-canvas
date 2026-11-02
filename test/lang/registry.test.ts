import { describe, expect, it, vi } from 'vitest';
import Parser from 'web-tree-sitter';
import { LANGUAGES, languageForPath, loadLanguage } from '../../src/lang/registry.ts';
import type { LanguageId } from '../../src/graph/types.ts';

const SAMPLES: Record<LanguageId, string> = {
  python: 'def foo(x):\n    return bar(x)\n',
  javascript: 'function foo(x) { return bar(x); }\n',
  typescript: 'function foo(x: number) { return bar(x); }\n',
  tsx: 'function foo(x: number) { return bar(x); }\n',
  go: 'package main\nfunc foo(x int) int { return bar(x) }\n',
  rust: 'fn foo(x: i32) -> i32 { bar(x) }\n',
  java: 'class A { int foo(int x) { return bar(x); } }\n',
  c: 'int foo(int x) { return bar(x); }\n',
};

describe('registry retry', () => {
  it('a failed load is retried', async () => {
    await loadLanguage('c'); // initialises web-tree-sitter; java stays unloaded
    const spy = vi.spyOn(Parser.Language, 'load').mockRejectedValueOnce(new Error('boom'));
    await expect(loadLanguage('java')).rejects.toThrow('boom');
    await expect(loadLanguage('java')).resolves.toBeDefined();
    spy.mockRestore();
  });
});

describe('registry', () => {
  it('maps extensions', () => {
    expect(languageForPath('src/a.tsx')).toBe('tsx');
    expect(languageForPath('x/y.h')).toBe('c');
    expect(languageForPath('README.md')).toBeNull();
  });

  const ids = Object.keys(LANGUAGES) as LanguageId[];

  it('every language loads and its queries compile', async () => {
    for (const id of ids) {
      const lang = await loadLanguage(id);
      expect(lang.tags.captureNames).toContain('name');
    }
    expect((await loadLanguage('python')).imports).not.toBeNull();
    expect((await loadLanguage('typescript')).imports).not.toBeNull();
    expect(await loadLanguage('python')).toBe(await loadLanguage('python'));
  });

  it('tags find a definition and a call in every language', async () => {
    for (const id of ids) {
      const lang = await loadLanguage(id);
      const tree = lang.parser.parse(SAMPLES[id]);
      const caps = lang.tags.matches(tree!.rootNode).flatMap((m) => m.captures);
      const nameOf = (n: string) => caps.some((c) => c.name === 'name' && c.node.text === n);
      expect(nameOf('foo'), `${id} foo`).toBe(true);
      expect(nameOf('bar'), `${id} bar`).toBe(true);
      expect(caps.some((c) => c.name.startsWith('definition.')), `${id} def`).toBe(true);
      expect(caps.some((c) => c.name === 'reference.call'), `${id} call`).toBe(true);
    }
  });
});
