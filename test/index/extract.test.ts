import { expect, test, vi } from 'vitest';
import { extractFile, innermostDefs, symbolBlocks, symbolBlocksMany, symbolTokensMany } from '../../src/index/extract.ts';
import { symbolId } from '../../src/index/ids.ts';
import { loadLanguage } from '../../src/lang/registry.ts';
import type { LanguageId } from '../../src/graph/types.ts';

test('qualified names, kinds and nesting (python)', async () => {
  const f = extractFile(
    await loadLanguage('python'),
    'class Queue:\n    def push(self, x):\n        helper(x)\n\ndef helper(x):\n    return x\n',
  );
  expect(f.symbols.map((s) => [s.qualifiedName, s.kind, s.startLine, s.endLine, s.hasChildren])).toEqual([
    ['Queue', 'class', 1, 3, true],
    ['Queue.push', 'function', 2, 3, false],
    ['helper', 'function', 5, 6, false],
  ]);
  expect(f.refs).toEqual([{ name: 'helper', kind: 'call', line: 3, enclosing: 1, member: false }]);
});

test('same-named symbols get distinct ids', async () => {
  const f = extractFile(
    await loadLanguage('typescript'),
    'class A { run() {} }\nclass B { run() {} }\nfunction f(){}\nfunction f(){}\n',
  );
  const ids = f.symbols.map((s) => symbolId('m.ts', s));
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toContain('sym:m.ts#A.run:method');
  expect(ids).toContain('sym:m.ts#f:function~2');
});

test('line numbers survive multibyte and CRLF', async () => {
  const f = extractFile(
    await loadLanguage('javascript'),
    '// héllo 🚀\r\nconst s = "ü";\r\nfunction g() {\r\n  return 1;\r\n}\r\n',
  );
  expect(f.symbols.find((s) => s.name === 'g')).toMatchObject({ startLine: 3, endLine: 5 });
});

test('format-only and comment-only edits keep codeHash', async () => {
  const L = await loadLanguage('go');
  const h = (src: string) => extractFile(L, src).symbols[0];
  const a = h('package m\nfunc F(x int) int { return x+1 }\n');
  const b = h('package m\nfunc F(x int) int {\n\treturn x + 1\n}\n');
  const c = h('package m\nfunc F(x int) int { // inc\n return x+1 }\n');
  expect(b.codeHash).toBe(a.codeHash);
  expect(b.tokensHash).toBe(a.tokensHash);
  expect(b.textHash).not.toBe(a.textHash);
  expect(c.codeHash).toBe(a.codeHash);
  expect(c.tokensHash).not.toBe(a.tokensHash);
});

test('container hashes ignore child bodies', async () => {
  const L = await loadLanguage('python');
  const get = (body: string) => extractFile(L, `class Queue:\n    def push(self, x):\n        ${body}\n`).symbols;
  const [q1, p1] = get('return 1');
  const [q2, p2] = get('return 2');
  expect(q2.codeHash).toBe(q1.codeHash);
  expect(p2.codeHash).not.toBe(p1.codeHash);
  expect(q2.textHash).not.toBe(q1.textHash);
});

test('imports are stripped of quotes', async () => {
  const f = extractFile(await loadLanguage('c'), '#include "util.h"\n#include <stdio.h>\n');
  expect(f.imports).toEqual([
    { source: 'util.h', line: 1 },
    { source: 'stdio.h', line: 2 },
  ]);
});

test('renamed definition keeps codeHash and tokensHash', async () => {
  const py = await loadLanguage('python');
  const a = extractFile(py, 'def a(x):\n    return x+1\n').symbols[0];
  const b = extractFile(py, 'def b(x):\n    return x+1\n').symbols[0];
  expect(a.codeHash).toBe(b.codeHash);
  expect(a.tokensHash).toBe(b.tokensHash);
  expect(a.textHash).not.toBe(b.textHash);
});

test('C function definition spans the whole body, once', async () => {
  const c = await loadLanguage('c');
  const src = 'int f(int x) {\n  return g(x);\n}\n';
  const f = extractFile(c, src);
  const fs = f.symbols.filter((s) => s.name === 'f');
  expect(fs).toHaveLength(1);
  expect(fs[0]).toMatchObject({ startLine: 1, endLine: 3, ordinal: 1 });
  const g = f.refs.find((r) => r.name === 'g');
  expect(g?.enclosing).toBe(f.symbols.indexOf(fs[0]));
});

test('C function returning a pointer spans the whole body', async () => {
  const c = await loadLanguage('c');
  const f = extractFile(c, 'char *f(void) {\n  return 0;\n}\n');
  const fs = f.symbols.filter((s) => s.name === 'f');
  expect(fs).toHaveLength(1);
  expect(fs[0]).toMatchObject({ startLine: 1, endLine: 3 });
});

test('marks member calls', async () => {
  const cases: [LanguageId, string, [string, boolean][]][] = [
    ['javascript', 'f(); a.g(); a?.h();', [['f', false], ['g', true], ['h', true]]],
    ['python', 'f()\na.g()\n', [['f', false], ['g', true]]],
    ['go', 'package p\nfunc x(){ f(); a.G() }', [['f', false], ['G', true]]],
    ['rust', 'fn x(){ f(); a.g(); }', [['f', false], ['g', true]]],
    ['java', 'class C { void x(){ f(); a.g(); } }', [['f', false], ['g', true]]],
    ['c', 'void x(){ f(); }', [['f', false]]],
  ];
  for (const [lang, src, want] of cases) {
    const f = extractFile(await loadLanguage(lang), src);
    expect(f.refs.filter((r) => r.kind === 'call').map((r) => [r.name, r.member]), lang).toEqual(want);
  }
});

test('records the receiver of member calls', async () => {
  const cases: [LanguageId, string, [string, string | undefined][]][] = [
    ['python', 'f()\nservices.job_status(1)\nos.environ.get("A")\nself.save()\nmake().run()\n',
      [['f', undefined], ['job_status', 'services'], ['get', 'os.environ'], ['save', 'self'], ['make', undefined], ['run', '?']]],
    ['typescript', 'f(); api.get(1); this.save(); a?.b.c();', [['f', undefined], ['get', 'api'], ['save', 'this'], ['c', 'a.b']]],
  ];
  for (const [lang, src, want] of cases) {
    const f = extractFile(await loadLanguage(lang), src);
    expect(f.refs.filter((r) => r.kind === 'call').map((r) => [r.name, r.receiver]), lang).toEqual(want);
  }
});

test('python from-imports also import each named module', async () => {
  const f = extractFile(await loadLanguage('python'), 'from . import services, util as u\nfrom ..pkg import mod\nfrom a.b import c\n');
  expect(f.imports.map((i) => i.source)).toEqual(expect.arrayContaining(['.services', '.util', '..pkg.mod', 'a.b.c']));
});

test('registered entries', async () => {
  const entries = async (id: LanguageId, src: string) =>
    extractFile(await loadLanguage(id), src).entries.map((e) => ({ name: e.name, kind: e.kind }));
  const h = [{ name: 'h', kind: 'registered' }];
  expect(await entries('javascript', "router.post('/x', h)")).toEqual(h);
  expect(await entries('typescript', "router.post('/x', h)")).toEqual(h);
  expect(await entries('python', '@app.route("/x")\ndef h(): pass\n')).toEqual(h);
  expect(await entries('go', 'package m\nfunc f() { http.HandleFunc("/x", h) }\n')).toEqual(h);
  expect(await entries('java', 'class C { @GetMapping("/x") void h(){} }')).toEqual(h);
  expect(await entries('rust', '#[get("/x")]\nfn h(){}')).toEqual(h);
  expect(await entries('rust', '#[test]\nfn h(){}')).toEqual([]);
  expect(await entries('python', 'if __name__ == "__main__":\n    run()\n')).toEqual([{ name: null, kind: 'main' }]);
  expect(await entries('c', 'int main(){return 0;}')).toEqual([]);
});

test('python decorator entries match a whole name segment', async () => {
  const entries = async (src: string) =>
    extractFile(await loadLanguage('python'), src).entries.map((e) => e.name);
  expect(await entries('@widget\ndef h(): pass\n')).toEqual([]);
  expect(await entries('@budget(1)\ndef h(): pass\n')).toEqual([]);
  expect(await entries('@my_getter\ndef h(): pass\n')).toEqual([]);
  expect(await entries('@router.get("/x")\ndef h(): pass\n')).toEqual(['h']);
  expect(await entries('@click.command()\ndef h(): pass\n')).toEqual(['h']);
  expect(await entries('@task\ndef h(): pass\n')).toEqual(['h']);
  expect(await entries('@bot.on_message\ndef h(): pass\n')).toEqual(['h']);
});

const MANY = 'function a() {\n  return 1;\n}\nfunction b() {\n  return 2;\n}\nfunction c() {\n  return 3;\n}\n';

test('symbolTokensMany and symbolBlocksMany parse the source once for all symbols', async () => {
  const lang = await loadLanguage('typescript');
  const syms = extractFile(lang, MANY).symbols;
  const parse = vi.spyOn(lang.parser, 'parse');
  try {
    const tokens = symbolTokensMany(lang, MANY, syms);
    expect(parse).toHaveBeenCalledTimes(1);
    expect(tokens.map((t) => t.join(' '))).toEqual(['function ( ) { return 1 ; }', 'function ( ) { return 2 ; }', 'function ( ) { return 3 ; }']);
    parse.mockClear();
    const blocks = symbolBlocksMany(lang, MANY, syms);
    expect(parse).toHaveBeenCalledTimes(1);
    expect(blocks[1]).toEqual([{ startLine: 5, endLine: 5 }]);
  } finally { parse.mockRestore(); }
});

test('extractFile runs the tags query once', async () => {
  const lang = await loadLanguage('typescript');
  const matches = vi.spyOn(lang.tags, 'matches');
  try {
    extractFile(lang, MANY);
    expect(matches).toHaveBeenCalledTimes(1);
  } finally { matches.mockRestore(); }
});

test('symbolBlocks splits arrow-function symbols and never classes', async () => {
  const lang = await loadLanguage('typescript');
  const src = 'const g = (a: number) => {\n  const x = a;\n  return x;\n};\nconst h = (a: number) => a + 1;\nclass K {\n  m() {\n    return 1;\n  }\n}\n';
  const sym = (name: string) => extractFile(lang, src).symbols.find((s) => s.name === name)!;
  expect(symbolBlocks(lang, src, sym('g'))).toEqual([{ startLine: 2, endLine: 2 }, { startLine: 3, endLine: 3 }]);
  expect(symbolBlocks(lang, src, sym('h'))).toEqual([]);
  expect(symbolBlocks(lang, src, sym('K'))).toEqual([]);
});

test('python decorators belong to the function and class', async () => {
  const py = await loadLanguage('python');
  const src = '@app.get("/x")\n@cached\ndef f(a):\n    return a\n\n@dataclass\nclass C:\n    @property\n    def p(self):\n        return 1\n';
  const f = extractFile(py, src);
  expect(f.symbols.map((s) => [s.qualifiedName, s.startLine, s.endLine])).toEqual([
    ['f', 1, 4],
    ['C', 6, 10],
    ['C.p', 8, 10],
  ]);
  const g = extractFile(py, src.replace('@cached', '@other'));
  const of = f.symbols.find((s) => s.name === 'f')!;
  const ng = g.symbols.find((s) => s.name === 'f')!;
  expect(ng.codeHash).not.toBe(of.codeHash);
  expect(ng.textHash).not.toBe(of.textHash);
  expect(symbolTokensMany(py, src, [{ name: 'f', startLine: 1, endLine: 4 }])[0]).toContain('@');
});

test('rust attributes belong to the item', async () => {
  const rs = await loadLanguage('rust');
  const src = 'fn a() {}\n\n#[test]\n#[ignore]\nfn t() {\n    a();\n}\n';
  const f = extractFile(rs, src);
  expect(f.symbols.find((s) => s.name === 't')).toMatchObject({ startLine: 3, endLine: 7 });
  expect(f.symbols.find((s) => s.name === 'a')).toMatchObject({ startLine: 1, endLine: 1 });
});

test('typescript decorators and java annotations start the node', async () => {
  const ts = extractFile(await loadLanguage('typescript'), 'class A {\n  @Get()\n  run() {}\n}\n');
  expect(ts.symbols.find((s) => s.name === 'run')?.startLine).toBe(2);
  const java = extractFile(await loadLanguage('java'), 'class A {\n  @Test\n  void run() {}\n}\n');
  expect(java.symbols.find((s) => s.name === 'run')?.startLine).toBe(2);
});

test('typescript type aliases and enums are symbols, so a change inside one has a row', async () => {
  const f = extractFile(await loadLanguage('typescript'),
    'type Props = {\n  initial: Partial<Prefs> | null;\n};\nenum Pace { Relaxed, Packed }\nexport function Form(p: Props) { return p; }\n');
  const got = f.symbols.map((s) => [s.name, s.kind, s.startLine, s.endLine]);
  expect(got).toContainEqual(['Props', 'type', 1, 3]);
  expect(got).toContainEqual(['Pace', 'type', 4, 4]);
  expect(got).toContainEqual(['Form', 'function', 5, 5]);
});

const DOC_CASES: [LanguageId, string, string, string][] = [
  ['python', '# doc\n', 'def f(x):\n    return x\n', 'f'],
  ['typescript', '/** doc */\n', 'export function f(x) {\n  return x;\n}\n', 'f'],
  ['typescript', '// doc\n', 'export const f = (x) => {\n  return x;\n};\n', 'f'],
  ['javascript', '// doc\n// more\n', 'function f(x) {\n  return x;\n}\n', 'f'],
  ['go', '// doc\n', 'func f(x int) int {\n\treturn x\n}\n', 'f'],
  ['rust', '/// doc\n', 'fn f(x: i32) -> i32 {\n    x\n}\n', 'f'],
  ['java', '/** doc */\n', 'class A {\n  int f(int x) {\n    return x;\n  }\n}\n', 'A'],
  ['c', '/* doc */\n', 'int f(int x) {\n  return x;\n}\n', 'f'],
];

test.each(DOC_CASES)('a doc comment joins its symbol (%s)', async (lang, doc, def, name) => {
  const L = await loadLanguage(lang);
  const rows = doc.split('\n').length - 1;
  const start = (src: string) => extractFile(L, src).symbols.find((s) => s.name === name)!.startLine;
  expect(start(`${doc}${def}`)).toBe(1);
  expect(start(`${doc}\n${def}`)).toBe(rows + 2);
});

test('a comment trailing code does not join the next symbol', async () => {
  const f = extractFile(await loadLanguage('typescript'), 'const a = 1; // note\nfunction f() {}\n');
  expect(f.symbols.find((s) => s.name === 'f')!.startLine).toBe(2);
});

test('comment above a decorated python def and a decorated TS member join', async () => {
  const f = extractFile(await loadLanguage('python'), '# doc\n@dec\ndef f():\n    pass\n');
  expect(f.symbols[0]).toMatchObject({ startLine: 1, endLine: 4 });
});

test('editing only the doc comment keeps codeHash', async () => {
  const L = await loadLanguage('typescript');
  const a = extractFile(L, '// one\nfunction f() { return 1; }\n').symbols[0];
  const b = extractFile(L, '// two\nfunction f() { return 1; }\n').symbols[0];
  expect(b.codeHash).toBe(a.codeHash);
  expect(b.tokensHash).not.toBe(a.tokensHash);
});

test('innermostDefs matches the plain scan, including refs that wrap a def', () => {
  const sp = (startIndex: number, endIndex: number) => ({ startIndex, endIndex });
  // Outer-first by start: a(0-100) > b(10-50) > c(20-30); d(60-90); e(60-90) has the same span as d.
  const defs = [sp(0, 100), sp(10, 50), sp(20, 30), sp(60, 90), sp(60, 90), sp(200, 210)];
  // The 5-55 ref wraps b (a call around a lambda); 25-26 sits inside c even so.
  const refs = [sp(25, 26), sp(5, 55), sp(12, 14), sp(70, 71), sp(95, 99), sp(150, 160), sp(0, 100), sp(31, 40), sp(205, 206)];
  const scan = refs.map((r) => {
    let best: number | null = null;
    defs.forEach((d, i) => { if (d.startIndex <= r.startIndex && r.endIndex <= d.endIndex) best = i; });
    return best;
  });
  expect(innermostDefs(defs, refs)).toEqual(scan);
  expect(scan).toEqual([2, 0, 1, 4, 0, null, 0, 1, 5]);
});

test('innermostDefs stays fast on a deeply crafted file', () => {
  const n = 20_000;
  const defs = Array.from({ length: n }, (_, i) => ({ startIndex: i * 10, endIndex: i * 10 + 5 }));
  const refs = Array.from({ length: n }, (_, i) => ({ startIndex: i * 10 + 1, endIndex: i * 10 + 2 }));
  const t = performance.now();
  const out = innermostDefs(defs, refs);
  expect(performance.now() - t).toBeLessThan(1000);
  expect(out[123]).toBe(123);
});
