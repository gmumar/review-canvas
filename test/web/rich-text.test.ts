import { expect, test } from 'vitest';
import { parseRich } from '../../web/text/rich.ts';

test('a single line is one paragraph with code and bold spans', () => {
  expect(parseRich('Builds `NotFound` for **every** miss.')).toEqual([
    { kind: 'p', spans: [{ t: 'text', v: 'Builds ' }, { t: 'code', v: 'NotFound' }, { t: 'text', v: ' for ' }, { t: 'bold', v: 'every' }, { t: 'text', v: ' miss.' }] },
  ]);
});

test('blank lines split paragraphs; dash or star lines become one list', () => {
  const b = parseRich('First.\n\nWhy:\n- one\n* two `x`\n\nLast.');
  expect(b.map((x) => x.kind)).toEqual(['p', 'p', 'ul', 'p']);
  expect(b[2]).toEqual({ kind: 'ul', items: [[{ t: 'text', v: 'one' }], [{ t: 'text', v: 'two ' }, { t: 'code', v: 'x' }]] });
});

test('single newlines inside a paragraph join with a space', () => {
  expect(parseRich('a\nb')).toEqual([{ kind: 'p', spans: [{ t: 'text', v: 'a b' }] }]);
});

test('unclosed markers stay as literal text, and markup-like text is never interpreted as HTML', () => {
  expect(parseRich('a `b and **c <img src=x>')).toEqual([{ kind: 'p', spans: [{ t: 'text', v: 'a `b and **c <img src=x>' }] }]);
});

test('empty text gives no blocks', () => {
  expect(parseRich('  \n\n ')).toEqual([]);
});
