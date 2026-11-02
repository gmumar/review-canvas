import { expect, test } from 'vitest';
import { resolveImport } from '../../src/index/imports.ts';

const S = (...p: string[]) => new Set(p);

test('typescript relative exact', () => {
  expect(resolveImport('src/a.ts', 'typescript', './b', S('src/b.ts'))).toEqual({ target: 'file:src/b.ts', trust: 'certain' });
});
test('typescript index and parent dir', () => {
  expect(resolveImport('src/a.ts', 'tsx', '../lib', S('lib/index.ts'))).toEqual({ target: 'file:lib/index.ts', trust: 'certain' });
});
test('js bare specifier is null', () => {
  expect(resolveImport('src/a.js', 'javascript', 'react', S('src/react.js'))).toBeNull();
});
test('python relative', () => {
  expect(resolveImport('pkg/m.py', 'python', '.util', S('pkg/util.py'))).toEqual({ target: 'file:pkg/util.py', trust: 'certain' });
});
test('python parent relative', () => {
  expect(resolveImport('pkg/sub/m.py', 'python', '..util', S('pkg/util.py'))).toEqual({ target: 'file:pkg/util.py', trust: 'certain' });
});
test('python absolute exact and suffix', () => {
  expect(resolveImport('m.py', 'python', 'a.b', S('a/b.py'))).toEqual({ target: 'file:a/b.py', trust: 'likely' });
  expect(resolveImport('m.py', 'python', 'a.b', S('src/a/b.py'))).toEqual({ target: 'file:src/a/b.py', trust: 'likely' });
  expect(resolveImport('m.py', 'python', 'a.b', S('x/a/b.py', 'y/a/b.py'))).toBeNull();
  expect(resolveImport('m.py', 'python', 'os', S())).toBeNull();
});
test('go dir suffix', () => {
  expect(resolveImport('main.go', 'go', 'example.com/m/util', S('util/u.go', 'main.go'))).toEqual({ target: 'dir:util', trust: 'likely' });
  expect(resolveImport('main.go', 'go', 'fmt', S('util/u.go'))).toBeNull();
});
test('rust crate path', () => {
  expect(resolveImport('src/main.rs', 'rust', 'crate::net::tcp', S('src/net/tcp.rs'))).toEqual({ target: 'file:src/net/tcp.rs', trust: 'likely' });
  expect(resolveImport('src/main.rs', 'rust', 'crate::net::tcp::Conn', S('src/net/tcp.rs'))).toEqual({ target: 'file:src/net/tcp.rs', trust: 'likely' });
  expect(resolveImport('src/main.rs', 'rust', 'std::io', S('src/io.rs'))).toBeNull();
});
test('rust mod x', () => {
  expect(resolveImport('src/main.rs', 'rust', 'x', S('src/x.rs'))).toEqual({ target: 'file:src/x.rs', trust: 'certain' });
  expect(resolveImport('src/main.rs', 'rust', 'x', S('src/x/mod.rs'))).toEqual({ target: 'file:src/x/mod.rs', trust: 'certain' });
});
test('java unique suffix', () => {
  expect(resolveImport('A.java', 'java', 'com.acme.Helper', S('src/main/java/com/acme/Helper.java'))).toEqual({
    target: 'file:src/main/java/com/acme/Helper.java',
    trust: 'likely',
  });
  expect(resolveImport('A.java', 'java', 'com.acme.Helper', S('a/com/acme/Helper.java', 'b/com/acme/Helper.java'))).toBeNull();
});
test('c relative then suffix', () => {
  expect(resolveImport('src/a.c', 'c', 'a.h', S('src/a.h'))).toEqual({ target: 'file:src/a.h', trust: 'certain' });
  expect(resolveImport('src/a.c', 'c', 'util/u.h', S('include/util/u.h'))).toEqual({ target: 'file:include/util/u.h', trust: 'likely' });
  expect(resolveImport('src/a.c', 'c', 'stdio.h', S())).toBeNull();
});
test('ts ESM .js specifier maps to .ts/.tsx/.mts', () => {
  expect(resolveImport('src/a.ts', 'typescript', './b.js', S('src/b.ts'))).toEqual({ target: 'file:src/b.ts', trust: 'certain' });
  expect(resolveImport('src/a.ts', 'typescript', './b.jsx', S('src/b.tsx'))).toEqual({ target: 'file:src/b.tsx', trust: 'certain' });
  expect(resolveImport('src/a.ts', 'typescript', './b.mjs', S('src/b.mts'))).toEqual({ target: 'file:src/b.mts', trust: 'certain' });
  expect(resolveImport('src/a.ts', 'typescript', './b.js', S('src/c.ts'))).toBeNull();
});
test('python relative import above root is null', () => {
  expect(resolveImport('pkg/m.py', 'python', '...util', S('util.py'))).toBeNull();
  expect(resolveImport('pkg/m.py', 'python', '..util', S('util.py'))).toEqual({ target: 'file:util.py', trust: 'certain' });
});

test('relative imports stay certain, absolute python and rust crate paths are likely', () => {
  expect(resolveImport('src/a.ts', 'typescript', './a', S('src/a.ts'))?.trust).toBe('certain');
  expect(resolveImport('pkg/m.py', 'python', '.a', S('pkg/a.py'))?.trust).toBe('certain');
  expect(resolveImport('m.py', 'python', 'pkg.mod', S('pkg/mod.py'))?.trust).toBe('likely');
  expect(resolveImport('src/main.rs', 'rust', 'crate::util', S('src/util.rs'))).toEqual({ target: 'file:src/util.rs', trust: 'likely' });
});
