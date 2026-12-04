import { expect, test } from 'vitest';
import { extractFile } from '../../src/index/extract.ts';
import { loadLanguage } from '../../src/lang/registry.ts';
import type { LanguageId, SymbolFact } from '../../src/graph/types.ts';

/** Lines that are code, not comments, not import-like, and not inside any symbol. Empty means full coverage. */
function uncovered(source: string, symbols: SymbolFact[], skip: RegExp, comment: RegExp): string[] {
  const out: string[] = [];
  source.split('\n').forEach((text, i) => {
    const t = text.trim();
    if (t === '' || comment.test(t) || skip.test(t)) return;
    const n = i + 1;
    if (!symbols.some((s) => s.startLine <= n && n <= s.endLine)) out.push(`${n}: ${t}`);
  });
  return out;
}

async function check(lang: LanguageId, source: string, skip: RegExp, comment = /^(\/\/|\/\*|\*|#)/) {
  const f = extractFile(await loadLanguage(lang), source);
  expect(uncovered(source, f.symbols, skip, comment)).toEqual([]);
  return f;
}

test('python: every top-level construct is in a symbol', async () => {
  await check('python', `import os
from a import b

X = 1
Y: int = 2
Z: int
A, B = 1, 2
C = D = 3

@deco
def f(a):
    return a

async def g():
    pass

class K(Base):
    attr = 1
    typed: int = 2
    def m(self):
        pass

if __name__ == "__main__":
    f(1)
`, /^(import |from )|^(if __name__|f\(1\))/);
});

test('typescript: every top-level construct is in a symbol', async () => {
  await check('typescript', `import { a } from 'a';
export { a } from 'a';

const A = 1;
let B = 'x';
var C = {
  k: 1,
};
export const D = [1, 2];
const { E, F } = obj;
const [G, H] = arr;
const fn = () => 1;
function f() {}
export default function h() {}
class K<T> extends Base {
  x = 1;
  static y: number;
  declare z: string;
  constructor() { super(); }
  m() {}
}
abstract class AK { abstract q(): void; }
interface I { a: number }
type T = { a: number };
enum En { A, B }
namespace NS { export const a = 1; }
declare module 'm' { export const q: number; }
declare function df(a: number): void;
declare const dc: number;
declare let dl: string;
declare class DC { m(): void }
declare enum DE { A }
declare global { interface Window { w: number } }
function ov(a: string): void;
function ov(a: number): void;
function ov(a: any) {}
`, /^(import |export \{|export \* )/);
});

test('javascript: every top-level construct is in a symbol', async () => {
  await check('javascript', `import a from 'a';
export * from 'b';

const A = 1;
let B;
var C = {
  k: 1,
};
const { D } = obj;
export const E = 'x';
const fn = function () {};
function f() {}
class K {
  x = 1;
  static y = 2;
  #p = 3;
  m() {}
}
module.exports = { f };
`, /^(import |export \* |module\.exports)/);
});

test('go: every top-level construct is in a symbol', async () => {
  await check('go', `package main

import "fmt"
import (
	"os"
)

const A = 1
const (
	B = 2
	C = 3
)
var D int
var (
	E = "x"
	F string
)
type S struct {
	a int
}
type I interface {
	M()
}
type T = int
type (
	U int
	V string
)
func f() {}
func (s S) m() {}
func init() {}
`, /^(package |import |"|\)$|(const|var|type) \($)/);
});

test('rust: every top-level construct is in a symbol', async () => {
  await check('rust', `use std::io;
extern crate foo;

const A: i32 = 1;
static B: &str = "x";
static mut C: i32 = 0;
type T = i32;
struct S { a: i32 }
struct U(i32);
struct Unit;
enum E { A, B }
union Un { a: i32 }
trait Tr { fn m(&self); }
impl S { fn n(&self) {} }
impl Tr for S { fn m(&self) {} }
fn f() {}
mod md { pub fn g() {} }
mod ext;
macro_rules! mac { () => {}; }
extern "C" { fn ext_fn(); }
`, /^(use |extern crate)/);
});

test('java: every top-level construct is in a symbol', async () => {
  await check('java', `package p;

import java.util.List;

public class K {
  private int a = 1;
  static final String B = "x";
  int c;
  public K() {}
  public void m() {}
  enum Inner { X, Y }
}
interface I { void m(); }
enum E { A, B; void f() {} }
record R(int a, int b) {}
@interface An { String v(); }
`, /^(package |import )/);
});

test('c: every top-level construct is in a symbol', async () => {
  await check('c', `#include <stdio.h>
#include "x.h"

#define MAX 10
#define SQ(x) ((x) * (x))
#ifdef FOO
int guarded;
#endif

int g = 1;
static const char *name = "x";
int arr[3];
extern int ext;
struct S { int a; };
union U { int a; float b; };
enum E { A, B };
typedef struct { int a; } TS;
typedef int myint;
int proto(int a);
int f(int a) {
  return a;
}
static int *pf(void) { return 0; }
`, /^(#include|#ifdef|#endif|#if|#else)/);
});

test('kinds: values are constants, functions stay functions, #define is a macro', async () => {
  const kinds = async (lang: LanguageId, src: string) =>
    Object.fromEntries(extractFile(await loadLanguage(lang), src).symbols.map((s) => [s.name, s.kind]));
  expect(await kinds('typescript', 'const a = 1;\nconst f = () => 1;\nexport const g = function () {};\nclass K { x = 1 }\n')).toEqual({ a: 'constant', f: 'function', g: 'function', K: 'class', x: 'constant' });
  expect(await kinds('c', '#define MAX 10\nint g = 1;\n')).toEqual({ MAX: 'macro', g: 'constant' });
  expect(await kinds('rust', 'const A: i32 = 1;\ntype T = i32;\n')).toEqual({ A: 'constant', T: 'type' });
  expect(await kinds('java', 'enum E { A }\nrecord R(int a) {}\n')).toEqual({ E: 'class', R: 'class' });
  expect(await kinds('go', 'const A = 1\nvar B int\n')).toEqual({ A: 'constant', B: 'constant' });
});
