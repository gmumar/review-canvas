# Review Canvas — Plan 1: Core Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A headless CLI that finds a PR stack in a local git repo (from git history, upgraded with GitHub data when online), indexes every commit it needs with tree-sitter into SQLite, builds the call/reference/import graph with trust levels, and prints each layer's symbol-level changes as JSON.

**Architecture:** One TypeScript package run directly by Node 24 (built-in type stripping, no build step). The git layer shells out to `git` and `gh`. Parsing uses `web-tree-sitter` with prebuilt WASM grammars and vendored tree-sitter query files, so adding a language means adding a config entry plus query files, not code. Parse results are cached per git blob SHA, so a file is never parsed twice across commits. Graph edges are resolved per commit by a pure function and stored in SQLite (`node:sqlite`).

**Tech Stack:**
- Node 24.16 (type stripping, `node:sqlite`), TypeScript 5.9.3 (typecheck only)
- vitest 3.2.7, commander 14.0.3
- web-tree-sitter **0.22.6** with tree-sitter-wasms **0.1.13**. These exact versions are required: web-tree-sitter 0.27 cannot load these WASM files. This was verified on 2026-10-30.

**Spec:** `docs/superpowers/specs/2026-10-30-visual-review-canvas-design.md` (roadmap: `docs/superpowers/plans/2026-10-30-roadmap.md`)

## Global Constraints

- **Fully offline at runtime.** The only network calls are `git fetch` and `gh`, and both are optional. If either fails, the tool continues with local data and records a note; it never errors out.
- **The tool never calls an AI service.**
- **Language-agnostic.** No language-specific code paths outside `src/lang/registry.ts` (the extension → language table) and `src/index/imports.ts` (import path rules). Everything else comes from query files.
- **Trust levels:** `'certain' | 'likely' | 'ai'`. Plan 1 only produces `certain` (same-file AST, or an exact relative import) and `likely` (rules and name matching).
- **Node ID formats:**
  - `dir:<path>` (root is `dir:.`)
  - `file:<path>`
  - `sym:<path>#<qualifiedName>:<kind>`, with `~<n>` appended when the same qualified name and kind occur n ≥ 2 times in a file
- **Line numbers are 1-based.** Never slice source text with tree-sitter `startIndex`/`endIndex`: web-tree-sitter indexes are not UTF-8 byte offsets. Use `node.text` and `node.startPosition.row`.
- **Stack design target:** up to about 10 PRs.
- **Default skip rules:** files over 1,000,000 bytes, files containing a NUL byte, and paths with a segment of `node_modules`, `vendor`, `dist`, `build`, `.git`, or ending in `.min.js`. Skipped files are recorded as files, with no symbols.
- **Store location:** `${REVIEW_CANVAS_HOME ?? ~/.cache/review-canvas}/<first 16 hex chars of sha1(realpath(repo))>/graph.sqlite`, outside the working tree.
- **Imports use explicit `.ts` extensions.** tsconfig sets `erasableSyntaxOnly`, so: no `enum`, no parameter properties, no namespaces.

## Review Focus

1. **Files the tool can't parse:** binary, huge, unsupported language, or a grammar error. Indexing must continue and count them, not crash. → Task 6, `keeps going past bad files`
2. **Multibyte UTF-8 and CRLF line endings:** symbol line numbers must still be correct. → Task 4, `line numbers survive multibyte and CRLF`
3. **Same-named symbols in one file** (overloads, same method name in two classes): IDs must be distinct and stable. → Task 4, `same-named symbols get distinct ids`, and Task 5, `ambiguous same-file calls are likely`
4. **`gh` missing, logged out or offline:** must fall back to git history and add a note. → Task 9, `returns null when gh fails` and `uses ancestry and notes when prs are null`
5. **Branch names with slashes, branches only on the remote, and top == base:** must be detected correctly, or give a clear error. → Task 8, `handles slashed and remote-only branches` and `rejects top equal to base`

---

## File Structure

```
package.json, tsconfig.json, vitest.config.ts, .gitignore (exists)
bin/review-canvas.mjs            # shebang launcher → src/cli/main.ts
scripts/vendor-queries.sh        # reproducible copy of upstream tags.scm files
queries/<lang>/tags.scm          # vendored upstream (MIT); LICENSES in queries/README.md
queries/<lang>/extra-tags.scm    # ours: captures upstream lacks (C calls)
queries/<lang>/imports.scm       # ours: @import.source captures
src/graph/types.ts               # shared types (no logic)
src/git/repo.ts                  # Repo: all git CLI access
src/store/store.ts               # Store: SQLite persistence
src/store/location.ts            # storePathFor(repoDir)
src/lang/registry.ts             # extensions → language, grammar + query loading
src/index/extract.ts             # tree → FileFacts (symbols, refs, imports, hashes)
src/index/ids.ts                 # node id builders
src/index/imports.ts             # import source → repo path (per-language rules)
src/index/resolve.ts             # FileFacts of a commit → edges + unresolved refs
src/index/skip.ts                # default skip rules
src/index/indexer.ts             # indexCommit(): orchestrates the above
src/diff/symbols.ts              # diffSymbols(base, head)
src/stack/ancestry.ts            # detectStackFromAncestry()
src/stack/github.ts              # GhRunner, fetchOpenPrs(), fetchBranches()
src/stack/resolve.ts             # resolveStack()
src/cli/main.ts                  # commander: `index`, `stack`
test/helpers/repo.ts             # makeRepo() fixture builder
test/**                          # mirrors src/
```

## Shared types (`src/graph/types.ts`, created in Task 2, used everywhere)

```ts
export type LanguageId = 'python' | 'javascript' | 'typescript' | 'tsx' | 'go' | 'rust' | 'java' | 'c';
export type Trust = 'certain' | 'likely' | 'ai';
export type EdgeKind = 'contains' | 'calls' | 'references' | 'imports';
export type EdgeSource = 'ast' | 'rule';
export type SymbolKind = 'function' | 'method' | 'class' | 'interface' | 'type' | 'module' | 'constant' | 'macro';

export interface SymbolFact {
  name: string; qualifiedName: string; kind: SymbolKind; ordinal: number;
  startLine: number; endLine: number; hasChildren: boolean;
  textHash: string;   // sha1(node.text)
  tokensHash: string; // sha1 of own leaf tokens incl. comments, joined by ' '
  codeHash: string;   // sha1 of own leaf tokens excl. comments
}
export interface RefFact { name: string; kind: 'call' | 'type' | 'class' | 'implementation'; line: number; enclosing: number | null } // index into symbols
export interface ImportFact { source: string; line: number } // quotes and <> stripped
export interface FileFacts { symbols: SymbolFact[]; refs: RefFact[]; imports: ImportFact[] }

export interface CommitFile { path: string; blobSha: string; lang: LanguageId | null; status: 'parsed' | 'skipped' | 'unsupported' | 'failed' }
export interface GraphSymbol extends SymbolFact { id: string; path: string }
export interface Edge { src: string; dst: string; kind: EdgeKind; trust: Trust; source: EdgeSource }
export interface UnresolvedRef { src: string; name: string; kind: RefFact['kind']; path: string; line: number }

export interface PrMeta { number: number; title: string; body: string; url: string; headRefName: string; baseRefName: string }
```

---

### Task 1: Project scaffold and git layer

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `bin/review-canvas.mjs`, `src/git/repo.ts`, `test/helpers/repo.ts`
- Test: `test/git/repo.test.ts`

**Interfaces:**
- Produces:
  - `openRepo(dir: string): Promise<Repo>`. Throws `Error('not a git repository: <dir>')`.
  - `interface Repo`:
    - `dir: string`
    - `revParse(rev: string): Promise<string>`
    - `mergeBase(a: string, b: string): Promise<string>`
    - `listTree(commit: string): Promise<TreeEntry[]>`
    - `readBlobs(shas: string[]): AsyncIterable<{ sha: string; content: Buffer }>`
    - `firstParentRange(from: string, to: string): Promise<string[]>`
    - `listRefs(): Promise<RefInfo[]>`
    - `refExists(ref: string): Promise<boolean>`
    - `fetch(remote: string, branches: string[]): Promise<boolean>`
  - `TreeEntry = { path: string; blobSha: string; size: number }`
  - `RefInfo = { name: string; sha: string; remote: boolean }`. `name` is the short name, e.g. `feat/a` or `origin/feat/a`.
  - Test helper `makeRepo(): Promise<FixtureRepo>`, with methods:
    - `dir`
    - `write(path, content)`
    - `commit(msg): Promise<string>`
    - `branch(name, from?)`
    - `checkout(name)`
    - `git(...args): Promise<string>`
    - `cleanup()`

- [ ] **Step 1: Scaffold**
  - **`package.json`:**
    - `"type": "module"`, `"engines": { "node": ">=24" }`, `"bin": { "review-canvas": "bin/review-canvas.mjs" }`
    - scripts: `"test": "vitest run"`, `"typecheck": "tsc"`
    - dependencies (exact versions): `web-tree-sitter@0.22.6`, `tree-sitter-wasms@0.1.13`, `commander@14.0.3`
    - devDependencies: `typescript@5.9.3`, `vitest@3.2.7`, `@types/node@24.19.2`
  - **`tsconfig.json`:** `strict`, `noEmit`, `module`/`moduleResolution` `nodenext`, `target` `es2023`, `allowImportingTsExtensions`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `include` `["src","test"]`.
  - **`bin/review-canvas.mjs`:** `#!/usr/bin/env node`, then `await import('../src/cli/main.ts')`.
  - Run `npm install`.

- [ ] **Step 2: Write `test/helpers/repo.ts`**
  - `makeRepo()` creates a temp dir under `os.tmpdir()`.
  - It runs `git init -b main`, sets `user.name`/`user.email`, and sets `commit.gpgsign false`.
  - `commit()` runs `git add -A && git commit -m`, then returns `rev-parse HEAD`.
  - `branch(name, from)` runs `git branch name [from]`.

- [ ] **Step 3: Write failing tests** in `test/git/repo.test.ts`

```ts
test('revParse and listTree', async () => {
  const r = await makeRepo(); await r.write('a/b.py', 'x = 1\n'); const c = await r.commit('c1');
  const repo = await openRepo(r.dir);
  expect(await repo.revParse('HEAD')).toBe(c);
  expect(await repo.listTree(c)).toEqual([{ path: 'a/b.py', blobSha: expect.stringMatching(/^[0-9a-f]{40}$/), size: 6 }]);
});
test('readBlobs streams many blobs through one process', async () => {
  const r = await makeRepo(); for (let i = 0; i < 50; i++) await r.write(`f${i}.txt`, `n${i}\n`);
  const c = await r.commit('c'); const repo = await openRepo(r.dir);
  const tree = await repo.listTree(c); const got = new Map<string, string>();
  for await (const b of repo.readBlobs(tree.map(t => t.blobSha))) got.set(b.sha, b.content.toString());
  expect(got.size).toBe(50); expect(got.get(tree.find(t => t.path === 'f7.txt')!.blobSha)).toBe('n7\n');
});
test('firstParentRange returns commits oldest first, excluding from', async () => {
  const r = await makeRepo(); await r.write('a', '1'); const c1 = await r.commit('1');
  await r.write('a', '2'); const c2 = await r.commit('2'); await r.write('a', '3'); const c3 = await r.commit('3');
  expect(await (await openRepo(r.dir)).firstParentRange(c1, c3)).toEqual([c2, c3]);
});
test('listRefs marks remote refs', async () => {
  const r = await makeRepo(); await r.write('a', '1'); const c = await r.commit('1');
  const dir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-')); await promisify(execFile)('git', ['clone', '-q', r.dir, dir2]);
  const refs = await (await openRepo(dir2)).listRefs();
  expect(refs).toEqual(expect.arrayContaining([{ name: 'main', sha: c, remote: false }, { name: 'origin/main', sha: c, remote: true }]));
  expect(refs.some(x => x.name.endsWith('/HEAD'))).toBe(false);
});
test('openRepo rejects a non-repo', async () => {
  await expect(openRepo(os.tmpdir())).rejects.toThrow('not a git repository');
});
```

- [ ] **Step 4: Run** `npx vitest run test/git/repo.test.ts`. Expected: FAIL (`openRepo` not defined).
- [ ] **Step 5: Implement `src/git/repo.ts`**
  - Run commands with `execFile('git', ['-C', dir, ...args], { maxBuffer: 256 MiB })`.
  - `listTree`: `git ls-tree -r -l -z <commit>`. Keep only `blob` entries.
  - `readBlobs`: spawn one `git cat-file --batch` process, write one SHA per line, and parse each `<sha> <type> <size>\n<content>\n` frame from stdout as a Buffer.
  - `firstParentRange`: `git rev-list --first-parent --reverse from..to`.
  - `listRefs`: `git for-each-ref --format=%(refname)%00%(objectname) refs/heads refs/remotes`. Drop `*/HEAD`.
  - `fetch`: `git fetch --quiet <remote> <branches...>`. Return `false` on any failure; never throw.
- [ ] **Step 6: Run the tests** (expected: PASS), then `npx tsc` (expected: no errors).
- [ ] **Step 7: Commit:** `git add -A && git commit -m "feat: scaffold project and git layer"`

---

### Task 2: Store

**Files:**
- Create: `src/graph/types.ts` (exactly as in "Shared types" above), `src/store/store.ts`, `src/store/location.ts`
- Test: `test/store/store.test.ts`

**Interfaces:**
- Produces:
  - `openStore(dbPath: string): Store`. Creates parent directories and the schema, and turns on WAL mode.
  - `storePathFor(repoDir: string): Promise<string>`
  - `interface Store`:
    - blob facts: `hasBlob(sha): boolean`, `putBlob(sha, lang: LanguageId | null, facts: FileFacts | null, status: CommitFile['status']): void`, `getBlobFacts(sha): FileFacts | null`
    - commits and files: `hasCommit(sha): boolean`, `putCommit(sha, files: CommitFile[]): void`, `getCommitFiles(sha): CommitFile[]`
    - edges and unresolved refs: `replaceGraph(commit, edges: Edge[], unresolved: UnresolvedRef[]): void`, `getEdges(commit, filter?: { kind?: EdgeKind; src?: string; dst?: string }): Edge[]`, `getUnresolved(commit): UnresolvedRef[]`
    - PR cache: `putPrCache(prs: PrMeta[]): void`, `getPrCache(): PrMeta[]`
    - `close(): void`
- **Schema (my call):**
  - `blobs(sha PK, lang, status, facts_json)`
  - `commits(sha PK, indexed_at)`
  - `commit_files(commit, path, blob_sha, lang, status, PK(commit,path))`
  - `edges(commit, src, dst, kind, trust, source)`, with indexes on `(commit,src)` and `(commit,dst)`
  - `unresolved(commit, src, name, kind, path, line)`
  - `pr_cache(head_ref PK, json, fetched_at)`

- [ ] **Step 1: Write failing tests**
  - `round-trips blob facts`: put facts with one symbol → `getBlobFacts` returns a deep-equal copy; `hasBlob` is true.
  - `commit files and graph are per commit`: `putCommit('c1', [...])`, then `replaceGraph('c1', [edge], [unres])`. `getEdges('c1', { kind: 'calls' })` returns `[edge]`, and `getEdges('c2')` returns `[]`. Calling `replaceGraph` again replaces the data rather than appending to it.
  - `pr cache upserts by head ref`
  - `storePathFor uses REVIEW_CANVAS_HOME`: set the env var to a temp dir; the result starts with it, ends with `/graph.sqlite`, and has a 16-hex-char folder.
- [ ] **Step 2: Run** `npx vitest run test/store`. Expected: FAIL.
- [ ] **Step 3: Implement** with `DatabaseSync` from `node:sqlite`. Each `put*`/`replace*` runs inside `BEGIN`/`COMMIT`.
- [ ] **Step 4: Run** the store tests (expected: PASS) and `npx tsc` (expected: clean).
- [ ] **Step 5: Commit:** `feat: sqlite store`

---

### Task 3: Language registry and vendored queries

**Files:**
- Create: `scripts/vendor-queries.sh`, `queries/README.md`, `queries/{python,javascript,typescript,go,rust,java,c}/tags.scm`, `queries/c/extra-tags.scm`, `queries/{python,javascript,go,rust,java,c}/imports.scm`, `src/lang/registry.ts`
- Test: `test/lang/registry.test.ts`

**Interfaces:**
- Produces:
  - `languageForPath(path: string): LanguageId | null`
  - `loadLanguage(id: LanguageId): Promise<LoadedLanguage>`. Memoized; calls `Parser.init()` once.
  - `interface LoadedLanguage { id: LanguageId; parser: Parser; tags: Parser.Query; imports: Parser.Query | null }`
  - `const LANGUAGES: Record<LanguageId, { extensions: string[]; wasm: string; queryDirs: string[] }>`

**Values:**
- **Extensions:**
  - python: `.py .pyi`
  - javascript: `.js .mjs .cjs .jsx`
  - typescript: `.ts .mts .cts`
  - tsx: `.tsx`
  - go: `.go`
  - rust: `.rs`
  - java: `.java`
  - c: `.c .h`
- **`queryDirs`:** these are concatenated in order. typescript and tsx use `['typescript', 'javascript']`; every other language uses its own directory.
- **WASM files:** `tree-sitter-wasms/out/tree-sitter-<id>.wasm`, resolved with `createRequire(import.meta.url).resolve(...)`.
- **The tags query** for a language is the concatenation of `tags.scm` + `extra-tags.scm` (when present) across its `queryDirs`. The imports query is the first `imports.scm` found along `queryDirs`.

- [ ] **Step 1: Write `scripts/vendor-queries.sh`**
  - For each upstream package, `npm pack <pkg> --ignore-scripts` into a temp dir and copy `package/queries/tags.scm` to `queries/<lang>/tags.scm`.
  - Packages: `tree-sitter-python@0.21.0`, `tree-sitter-javascript@0.20.3`, `tree-sitter-typescript@0.20.5`, `tree-sitter-go@0.20.0`, `tree-sitter-rust@0.20.4`, `tree-sitter-java@0.20.2`, `tree-sitter-c@0.20.7`.
  - Run the script and commit its output. Add the MIT attribution to `queries/README.md`.
- [ ] **Step 2: Write the extra query files.** Each of these was verified against the pinned grammars on 2026-10-30.
  - `queries/c/extra-tags.scm`: `(call_expression function: (identifier) @name) @reference.call`
  - `queries/python/imports.scm`:
    ```
    (import_statement name: (dotted_name) @import.source)
    (import_statement name: (aliased_import name: (dotted_name) @import.source))
    (import_from_statement module_name: (dotted_name) @import.source)
    (import_from_statement module_name: (relative_import) @import.source)
    ```
  - `queries/javascript/imports.scm`:
    ```
    (import_statement source: (string) @import.source)
    (export_statement source: (string) @import.source)
    (call_expression function: (identifier) @_f arguments: (arguments (string) @import.source) (#eq? @_f "require"))
    ```
  - `queries/go/imports.scm`: `(import_spec path: (interpreted_string_literal) @import.source)`
  - `queries/rust/imports.scm`: `(use_declaration argument: (_) @import.source)` and `(mod_item name: (identifier) @import.source)`
  - `queries/java/imports.scm`: `(import_declaration (scoped_identifier) @import.source)`
  - `queries/c/imports.scm`: `(preproc_include path: (string_literal) @import.source)` and `(preproc_include path: (system_lib_string) @import.source)`
- [ ] **Step 3: Write failing tests**
  - `maps extensions`: `languageForPath('src/a.tsx')` → `'tsx'`, `'x/y.h'` → `'c'`, `'README.md'` → `null`.
  - `every language loads and its queries compile`: for each `LanguageId`, `loadLanguage` resolves and `tags.captureNames` includes `'name'`.
  - `tags find a definition and a call in every language`: one-line sample per language, e.g. python `def foo(x):\n    return bar(x)\n`, c `int foo(int x) { return bar(x); }`. Captures include `name=foo` with a `definition.*` capture, and `name=bar` with `reference.call`.
- [ ] **Step 4: Run** `npx vitest run test/lang`. Expected: FAIL.
- [ ] **Step 5: Implement `src/lang/registry.ts`.** Use `import Parser from 'web-tree-sitter'` and `Parser.Language.load(path)`. Compile queries with `language.query(text)`.
- [ ] **Step 6: Run** the tests (expected: PASS) and `npx tsc`.
- [ ] **Step 7: Commit:** `feat: language registry and vendored queries`

---

### Task 4: Extraction

**Files:**
- Create: `src/index/extract.ts`, `src/index/ids.ts`
- Test: `test/index/extract.test.ts`, `test/index/ids.test.ts`

**Interfaces:**
- Consumes: `LoadedLanguage` (Task 3), and the types `FileFacts`, `SymbolFact`, `SymbolKind`.
- Produces:
  - `extractFile(lang: LoadedLanguage, source: string): FileFacts`
  - `symbolId(path: string, s: Pick<SymbolFact, 'qualifiedName' | 'kind' | 'ordinal'>): string`
  - `fileId(path: string): string`
  - `dirId(path: string): string`. Root is `'.'` → `dir:.`.

**Rules:**
- **Use `query.matches()`, not `captures()`.** Each match pairs `@name` with a `@definition.<k>` or `@reference.<k>` capture. Ignore `doc` captures and captures starting with `_`.
- **Map `definition.<k>` to a kind:** k ∈ {function, method, class, interface, type, module, constant, macro} maps to the same `SymbolKind`. Drop any other k.
- **Deduplicate definitions** by the definition node's start and end positions. Upstream query sets can match the same node twice.
- **Nesting:** sort definitions by start position, then use a stack and range containment (comparing `startIndex`/`endIndex` within one tree is fine). This gives each definition its parent, `qualifiedName = parent.qualifiedName + '.' + name`, and `hasChildren`.
- **`ordinal`:** 1 plus the number of earlier definitions in the file with the same `qualifiedName` and `kind`.
- **Own leaf tokens:** walk the definition node with a `TreeCursor`, skip subtrees that are child definition nodes, and collect leaves (`childCount === 0`).
  - Drop leaves whose text is whitespace-only. Go's grammar emits `"\n"` statement terminators as leaves; this was verified, and without the drop a reformat counts as a change.
  - A leaf is a comment when its type contains `'comment'`.
  - `tokensHash` = sha1 of all own leaves joined with `' '`
  - `codeHash` = sha1 of own non-comment leaves
  - `textHash` = sha1 of `node.text`
- **References:** `reference.<k>` with k ∈ {call, type, class, implementation}. `enclosing` = index of the innermost definition containing the reference node, or `null`.
- **Imports:** `@import.source` text with surrounding `"`, `'`, `<`, `>` stripped.

- [ ] **Step 1: Write failing tests**

```ts
test('qualified names, kinds and nesting (python)', async () => {
  const f = extractFile(await loadLanguage('python'),
    'class Queue:\n    def push(self, x):\n        helper(x)\n\ndef helper(x):\n    return x\n');
  expect(f.symbols.map(s => [s.qualifiedName, s.kind, s.startLine, s.endLine, s.hasChildren])).toEqual([
    ['Queue', 'class', 1, 3, true], ['Queue.push', 'function', 2, 3, false], ['helper', 'function', 5, 6, false]]);
  expect(f.refs).toEqual([{ name: 'helper', kind: 'call', line: 3, enclosing: 1 }]);
});
test('same-named symbols get distinct ids', async () => {
  const f = extractFile(await loadLanguage('typescript'),
    'class A { run() {} }\nclass B { run() {} }\nfunction f(){}\nfunction f(){}\n');
  const ids = f.symbols.map(s => symbolId('m.ts', s));
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toContain('sym:m.ts#A.run:method'); expect(ids).toContain('sym:m.ts#f:function~2');
});
test('line numbers survive multibyte and CRLF', async () => {
  const f = extractFile(await loadLanguage('javascript'), '// héllo 🚀\r\nconst s = "ü";\r\nfunction g() {\r\n  return 1;\r\n}\r\n');
  expect(f.symbols.find(s => s.name === 'g')).toMatchObject({ startLine: 3, endLine: 5 });
});
test('format-only and comment-only edits keep codeHash', async () => {
  const L = await loadLanguage('go'); const h = (src: string) => extractFile(L, src).symbols[0];
  const a = h('package m\nfunc F(x int) int { return x+1 }\n');
  const b = h('package m\nfunc F(x int) int {\n\treturn x + 1\n}\n');
  const c = h('package m\nfunc F(x int) int { // inc\n return x+1 }\n');
  expect(b.codeHash).toBe(a.codeHash); expect(b.tokensHash).toBe(a.tokensHash); expect(b.textHash).not.toBe(a.textHash);
  expect(c.codeHash).toBe(a.codeHash); expect(c.tokensHash).not.toBe(a.tokensHash);
});
test('container hashes ignore child bodies', async () => { /* python: change only Queue.push body → Queue.codeHash unchanged, Queue.push.codeHash changed */ });
test('imports are stripped of quotes', async () => {
  const f = extractFile(await loadLanguage('c'), '#include "util.h"\n#include <stdio.h>\n');
  expect(f.imports).toEqual([{ source: 'util.h', line: 1 }, { source: 'stdio.h', line: 2 }]);
});
```

Also add `ids.test.ts`: `dirId('')` → `'dir:.'`, `fileId('a/b.go')` → `'file:a/b.go'`.

- [ ] **Step 2: Run** `npx vitest run test/index/extract.test.ts test/index/ids.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `extractFile` and the id builders following the rules above.
- [ ] **Step 4: Run** the tests (expected: PASS) and `npx tsc`.
- [ ] **Step 5: Commit:** `feat: symbol, reference and import extraction`

---

### Task 5: Import resolution and graph resolution

**Files:**
- Create: `src/index/imports.ts`, `src/index/resolve.ts`
- Test: `test/index/imports.test.ts`, `test/index/resolve.test.ts`

**Interfaces:**
- Consumes: `FileFacts`, the id builders (Task 4), `Edge`, `UnresolvedRef`, `LanguageId`.
- Produces:
  - `resolveImport(fromPath: string, lang: LanguageId, source: string, paths: ReadonlySet<string>): { target: string; trust: Trust } | null`. `target` is a `file:` or `dir:` id.
  - `resolveGraph(files: { path: string; lang: LanguageId | null; facts: FileFacts | null }[]): { edges: Edge[]; unresolved: UnresolvedRef[] }`. This is a pure function.

**Import rules** (exact relative hit → `certain`; anything found by suffix or directory search → `likely`; no hit → `null`):
- **javascript / typescript / tsx:**
  - Only sources starting with `.` resolve. Join with `dirname(fromPath)`.
  - Try the path as is, then with each of `.ts .tsx .js .jsx .mjs .cjs .d.ts`, then `/index` plus each of those extensions.
- **python:**
  - Relative imports: n leading dots → go up n−1 directories from `dirname(fromPath)`; the rest of the dotted path becomes path segments.
  - Absolute imports: dotted path → segments.
  - Try `<p>.py`, then `<p>/__init__.py`, exact first. Otherwise, a unique path ending in `/<p>.py`.
- **go:** the longest suffix of the import path that equals a directory containing `.go` files → `dir:<D>`.
- **rust:**
  - `crate::a::b::c` → try `src/a/b/c.rs`, `src/a/b.rs`, `src/a/b/mod.rs`, `src/a.rs`, in that order.
  - `mod x` → `<dir>/x.rs` or `<dir>/x/mod.rs`.
  - `std::`/external crates → `null`.
- **java:** dots → `/`, plus `.java`. Must be a unique path ending with that.
- **c:** quoted includes resolve relative to `dirname(fromPath)` first, then by unique suffix. `<...>` includes (stored stripped, with no way to tell them apart) are just tried the same way and naturally miss.

**Graph rules:**
- **`contains` edges** (`certain`, `ast`): `dir → child dir`, `dir → file`, `file → top-level symbol`, `symbol → child symbol`. A symbol's parent is the symbol in the same file whose `qualifiedName` is its own with the last segment removed.
- **`imports` edges:** `file → target`, with the trust from `resolveImport`.
- **`calls` edges** (ref kind `call`) and **`references` edges** (other ref kinds). The source is the enclosing symbol's id, or `fileId` when there is none. Candidates are symbols whose `name` equals the ref name, within the same language family (javascript/typescript/tsx are one family; every other language is its own). Try these in order:
  1. Same file, exactly one candidate → `certain`. Same file, 2 or more → `likely` to each (at most 3).
  2. Files this file imports (resolved files, or files inside resolved dirs): 1 or more candidates → `likely` to each (at most 3).
  3. The whole commit, exactly one candidate → `likely`.
  4. Otherwise → an `UnresolvedRef`. Plan 2 turns these into gaps.
- **Never create a self-edge,** and **deduplicate** edges on `(src, dst, kind)`, keeping the highest trust.

- [ ] **Step 1: Write failing tests**
  - `imports.test.ts`, one test per language. Examples:
    - `resolveImport('src/a.ts', 'typescript', './b', {'src/b.ts'})` → `{ target: 'file:src/b.ts', trust: 'certain' }`
    - python `from .util import x` in `pkg/m.py` with `pkg/util.py` → certain
    - go `example.com/m/util` with `util/u.go` → `{ target: 'dir:util', trust: 'likely' }`
    - rust `crate::net::tcp` with `src/net/tcp.rs`
    - java `com.acme.Helper` with `src/main/java/com/acme/Helper.java`
    - js `'react'` → `null`
  - `resolve.test.ts`:
    - `same-file call is certain`: python `def a(): b()` / `def b(): pass` → edge `sym:m.py#a:function → sym:m.py#b:function`, `calls`, `certain`.
    - `cross-file call via import is likely`: `src/a.ts` imports `./b` and calls `helper`, which `src/b.ts` defines.
    - `ambiguous same-file calls are likely`: two classes each have `run`, and a top-level function calls `run()` → two `likely` edges.
    - `unknown call is unresolved`: a call to `missing()` → `unresolved` contains `{ name: 'missing', kind: 'call', path, line }`.
    - `contains edges build the tree`: the edge set includes `dir:. → dir:src`, `dir:src → file:src/a.ts`, and `file:src/a.ts → sym:src/a.ts#A:class`.
    - `no cross-family edges`: a `.py` call `run()` must not link to a `.go` `run`.
- [ ] **Step 2: Run** `npx vitest run test/index/imports.test.ts test/index/resolve.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `resolveImport` and `resolveGraph`. Build the `name → symbols` maps once per call.
- [ ] **Step 4: Run** the tests (expected: PASS) and `npx tsc`.
- [ ] **Step 5: Commit:** `feat: import and graph resolution with trust levels`

---

### Task 6: Indexer and `index` command

**Files:**
- Create: `src/index/skip.ts`, `src/index/indexer.ts`, `src/cli/main.ts`
- Test: `test/index/indexer.test.ts`, `test/cli/index-command.test.ts`

**Interfaces:**
- Consumes: `Repo` (Task 1), `Store` (Task 2), `languageForPath`/`loadLanguage` (Task 3), `extractFile`/`symbolId` (Task 4), `resolveGraph` (Task 5).
- Produces:
  - `skipReason(path: string, size: number, content?: Buffer): 'too-large' | 'binary' | 'ignored-path' | null`
  - `indexCommit(repo: Repo, store: Store, rev: string): Promise<IndexResult>`
  - `IndexResult = { commit: string; files: number; parsed: number; reused: number; skipped: number; unsupported: number; failed: number; symbols: number; edges: number }`
  - `getSymbols(store: Store, commit: string): GraphSymbol[]`. This joins `commit_files` with the blob facts and builds the ids.
  - CLI: `review-canvas index [--rev <rev>] [--repo <dir>]` prints the `IndexResult` as JSON. Defaults: `--rev HEAD`, `--repo` = the current directory.

**Behaviour:**
- Resolve `rev` to a SHA. If `store.hasCommit(sha)`, skip to returning counts: parsed 0, everything reused.
- Otherwise, `listTree`. For each entry:
  - Path skipped, or no language → `CommitFile` status `skipped` or `unsupported`.
  - Blob already in the store → reused.
  - Otherwise, read it with `readBlobs` (one batch) and check for size/binary skips.
  - Parse with `extractFile`. If parsing throws, `putBlob(sha, lang, null, 'failed')` and continue.
- Then `putCommit`, run `resolveGraph` over all files' facts, and call `replaceGraph`.
- Decode source as UTF-8.

- [ ] **Step 1: Write failing tests**
  - `indexes a small repo`: python + ts files, with one call between them → `parsed: 2`; `symbols` and `edges` are greater than 0. `getSymbols` returns the ids from Task 4's format.
  - `reuses blobs across commits`: commit 1 has 3 files; commit 2 changes 1 of them → `parsed: 1`, `reused: 2`.
  - `re-indexing a commit is a no-op`: the second `indexCommit` call → `parsed: 0`.
  - `keeps going past bad files`:
    - the repo contains `big.py` (1,000,001 bytes, too-large), `bin.py` containing a NUL byte (binary), `node_modules/x/i.js` (ignored-path), `notes.md` (unsupported), and `broken.py` containing `def (:`
    - result: `files: 5`, `skipped: 3`, `unsupported: 1`, `parsed: 1`
    - tree-sitter recovers from syntax errors, so `broken.py` parses
    - a separate unit test checks that an `extractFile` throw is caught and counted under `failed`; stub it with `vi.spyOn`
  - `index-command.test.ts`: run `node bin/review-canvas.mjs index --repo <fixture>` with `REVIEW_CANVAS_HOME` set to a temp dir. The parsed stdout JSON has `files` equal to the number of fixture files.
- [ ] **Step 2: Run** `npx vitest run test/index/indexer.test.ts test/cli`. Expected: FAIL.
- [ ] **Step 3: Implement** `skip.ts`, `indexer.ts`, and the `index` command in `src/cli/main.ts` (commander; open the store at `storePathFor(repo.dir)`).
- [ ] **Step 4: Run** the tests (expected: PASS) and `npx tsc`.
- [ ] **Step 5: Commit:** `feat: incremental indexer and index command`

---

### Task 7: Symbol-level diff

**Files:**
- Create: `src/diff/symbols.ts`
- Test: `test/diff/symbols.test.ts`

**Interfaces:**
- Consumes: `GraphSymbol`.
- Produces:
  - `type ChangeKind = 'added' | 'removed' | 'modified' | 'format-only' | 'comment-only' | 'moved' | 'renamed'`
  - `interface SymbolChange { kind: ChangeKind; id: string; baseId?: string; path: string; basePath?: string; name: string; qualifiedName: string; startLine: number; endLine: number }`. For `removed`, `id` is the base id and the lines are the base lines.
  - `diffSymbols(base: GraphSymbol[], head: GraphSymbol[]): SymbolChange[]`. Sorted by path, then start line.

**Algorithm:**
- Match symbols by `id`:
  - `codeHash` differs → `modified`
  - else `tokensHash` differs → `comment-only`
  - else `textHash` differs and `!hasChildren` → `format-only`
  - else unchanged (not emitted)
- Then pair unmatched base symbols with unmatched head symbols that have the same `codeHash` and `kind`, one to one, preferring the same path:
  - same path → `renamed`
  - different path → `moved`, with `baseId`/`basePath` set
- Remaining unmatched base symbols → `removed`; remaining head symbols → `added`.

- [ ] **Step 1: Write failing tests,** one per kind. Build the `GraphSymbol` arrays by running `extractFile` + `symbolId` on two versions of the source.
  - `modified`: function body changed
  - `format-only`: whitespace only
  - `comment-only`: comment added
  - `renamed`: `def a` → `def b`, same body, same file
  - `moved`: same function moved from `x.py` to `y.py`
  - `added` / `removed`
  - `container not modified when only a child changed`: python class with a method; only the method body changes → exactly one change, the method, as `modified`
- [ ] **Step 2: Run** `npx vitest run test/diff`. Expected: FAIL.
- [ ] **Step 3: Implement** `diffSymbols`.
- [ ] **Step 4: Run** the tests (expected: PASS) and `npx tsc`.
- [ ] **Step 5: Commit:** `feat: symbol-level AST diff`

---

### Task 8: Stack from git history

**Files:**
- Create: `src/stack/ancestry.ts`
- Test: `test/stack/ancestry.test.ts`

**Interfaces:**
- Consumes: `Repo` (Task 1).
- Produces:
  - `interface AncestryLayer { branch: string; headSha: string; commits: string[] }`. `branch` is the short name with any `origin/` prefix removed.
  - `detectStackFromAncestry(repo: Repo, top: string, base: string): Promise<AncestryLayer[]>`. Returns layers bottom first.
  - `defaultBase(repo: Repo): Promise<string>`. Returns `'main'` if it exists (local or `origin/`), else `'master'`, else throws `Error('no base branch found; pass --base')`.
  - `resolveRef(repo: Repo, branch: string): Promise<string>`. Returns the local ref if it exists, else `origin/<branch>`, else throws `Error('branch not found: <branch>')`.

**Algorithm:**
1. Let `topRef = resolveRef(top)` and `baseRef = resolveRef(base)`. If `revParse(topRef) === revParse(baseRef)` or `top === base`, throw `Error('top branch is the base branch')`.
2. `mb = mergeBase(topRef, baseRef)`; `chain = firstParentRange(mb, topRef)`.
3. Build a map of SHA → branch names from `listRefs()`. Normalize names by stripping `origin/`, and exclude `base` and `HEAD`.
4. Walk `chain`. Each commit whose SHA is a branch tip closes a layer containing the commits since the previous layer.
   - If several branches share a tip, pick `top` if it's one of them, otherwise the alphabetically first.
   - The final commit always closes a layer named `top`.

- [ ] **Step 1: Write failing tests**
  - `finds a three-layer stack`: `main` ← `feat-1` (2 commits) ← `feat-2` (1) ← `feat-3` (1). `detectStackFromAncestry(repo, 'feat-3', 'main')` → branches `['feat-1', 'feat-2', 'feat-3']` with commit counts `[2, 1, 1]`.
  - `handles slashed and remote-only branches`:
    - fixture `feat/a` ← `feat/b`, cloned into a second repo where only the `origin/*` refs exist
    - detecting from the clone with top `feat/b` → `['feat/a', 'feat/b']`
  - `ignores unrelated branches`: a branch off `main` that isn't in the chain doesn't appear.
  - `rejects top equal to base`: `detectStackFromAncestry(repo, 'main', 'main')` rejects with `'top branch is the base branch'`.
  - `defaultBase falls back to master`: a repo created with `-b master` → `'master'`.
- [ ] **Step 2: Run** `npx vitest run test/stack/ancestry.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `ancestry.ts`.
- [ ] **Step 4: Run** the tests (expected: PASS) and `npx tsc`.
- [ ] **Step 5: Commit:** `feat: stack detection from git history`

---

### Task 9: GitHub PRs and stack resolution

**Files:**
- Create: `src/stack/github.ts`, `src/stack/resolve.ts`
- Test: `test/stack/github.test.ts`, `test/stack/resolve.test.ts`

**Interfaces:**
- Consumes: `Repo`, `AncestryLayer`, `PrMeta`.
- Produces:
  - `type GhRunner = (args: string[]) => Promise<string>`
  - `defaultGh(repoDir: string): GhRunner`. Runs `gh` with `cwd = repoDir`.
  - `fetchOpenPrs(gh: GhRunner): Promise<PrMeta[] | null>`. Runs `gh pr list --state open --limit 200 --json number,title,body,url,headRefName,baseRefName`. Returns `null` on any error (gh missing, logged out, offline).
  - `githubChain(prs: PrMeta[], top: string, base: string): PrMeta[]`. Follows `baseRefName` from `top` down to `base`; returns PRs bottom first; guards against loops.
  - `type CommentMode = 'stacked' | 'against-base' | 'unknown'`
  - `interface StackLayer { index: number; branch: string; headSha: string; parentBranch: string; diffBaseSha: string; commits: string[]; pr: PrMeta | null; commentMode: CommentMode }`
  - `interface Stack { baseBranch: string; baseSha: string; source: 'github' | 'ancestry'; layers: StackLayer[]; notes: string[] }`
  - `resolveStack(repo: Repo, a: { top: string; base: string; ancestry: AncestryLayer[]; prs: PrMeta[] | null }): Promise<Stack>`

**`resolveStack` rules:**
- **When `prs` is `null`:** use ancestry order with `pr: null`, `commentMode: 'unknown'`, and add the note `'GitHub not reachable; stack from git history'`.
  - The caller passes cached PRs instead of `null` when the cache has any, so in that case PRs are still attached by branch name.
- **When `githubChain` has 2 or more PRs:** the order comes from the GitHub chain, and `source = 'github'`. If it differs from the ancestry order, add the note `'GitHub base order differs from git history; using GitHub'`.
- **Otherwise:** ancestry order, with PRs attached where `headRefName === branch`, and `source = 'ancestry'`.
- **For each layer:**
  - `parentBranch` = the previous layer's branch, or `base` for the bottom layer
  - `diffBaseSha = mergeBase(headSha, parent head SHA or base SHA)`
  - `commentMode`:
    - no PR → `'unknown'`
    - `pr.baseRefName === parentBranch` → `'stacked'`
    - otherwise → `'against-base'`

- [ ] **Step 1: Write failing tests**
  - `github.test.ts`:
    - `parses gh output`: a fake runner returns JSON for 2 PRs → `PrMeta[]` of length 2.
    - `returns null when gh fails`: the runner rejects → `null`.
    - `githubChain`: PRs `feat-3→feat-2`, `feat-2→feat-1`, `feat-1→main`, plus an unrelated `x→main` → numbers bottom first; a loop `a→b`, `b→a` terminates.
  - `resolve.test.ts` (uses Task 8's three-layer fixture):
    - `stacked PRs give stacked mode`: PR bases form a chain → every layer has `commentMode: 'stacked'` and `source: 'github'`.
    - `all-target-main gives against-base`: every PR's base is `main` → `source: 'ancestry'`; layers 2 and 3 have `'against-base'`; layer 1 has `'stacked'` (its parent *is* main).
    - `uses ancestry and notes when prs are null`: `pr` is null, mode is `'unknown'`, and the note is present.
    - `diffBaseSha is the parent head for a rebased stack`: layer 2's `diffBaseSha` equals layer 1's `headSha`.
- [ ] **Step 2: Run** `npx vitest run test/stack`. Expected: FAIL.
- [ ] **Step 3: Implement** `github.ts` and `resolve.ts`.
- [ ] **Step 4: Run** the tests (expected: PASS) and `npx tsc`.
- [ ] **Step 5: Commit:** `feat: github PR metadata and stack resolution`

---

### Task 10: `stack` command, end to end

**Files:**
- Modify: `src/cli/main.ts`
- Create: `src/stack/load.ts`
- Test: `test/cli/stack-command.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `loadStack(repo: Repo, store: Store, opts: { top: string; base?: string; fetch: boolean; gh: GhRunner }): Promise<StackReport>`
  - `interface StackReport { base: { branch: string; sha: string }; source: Stack['source']; notes: string[]; layers: (Omit<StackLayer, 'commits' | 'pr'> & { pr: { number: number; title: string; url: string } | null; changes: SymbolChange[] })[] }`
  - CLI: `review-canvas stack <top> [--base <b>] [--no-fetch] [--repo <dir>]` prints the `StackReport` as JSON.

**`loadStack` flow:**
1. `prs = await fetchOpenPrs(gh)`. If not null, `store.putPrCache(prs)`; else `prs = store.getPrCache()`, or `null` if the cache is empty.
2. If `fetch` is set and `prs` is not null: `repo.fetch('origin', githubChain(prs, top, base).map(p => p.headRefName))`. If that returns `false`, add the note `'fetch failed; using local branches'`.
3. `base ??= defaultBase(repo)`; `ancestry = detectStackFromAncestry(...)`; `stack = resolveStack(...)`.
4. Index the base SHA, then each layer's `headSha` and `diffBaseSha`, with `indexCommit`.
5. Each layer's `changes = diffSymbols(getSymbols(store, diffBaseSha), getSymbols(store, headSha))`.

- [ ] **Step 1: Write the failing test.** Fixture:
  - `main` has `app.py` with `def handle(): return load()` and `def load(): return 1`
  - `feat-1` changes `load`'s body
  - `feat-2` adds `def save(): pass`, and changes `handle` by whitespace only, to `def handle(): return  load( )`

  Run `node bin/review-canvas.mjs stack feat-2 --no-fetch --repo <dir>` with `REVIEW_CANVAS_HOME` set to a temp dir and `PATH` set so that `gh` isn't found. Expected:
  - `source: 'ancestry'`
  - notes include `'GitHub not reachable; stack from git history'`
  - layer 0 `changes`: `[{ kind: 'modified', qualifiedName: 'load' }]`
  - layer 1 `changes` (sorted by line): `format-only handle` and `added save`
- [ ] **Step 2: Run** `npx vitest run test/cli/stack-command.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `load.ts` and the `stack` command.
- [ ] **Step 4: Run the whole suite:** `npx vitest run && npx tsc`. Expected: all PASS, and tsc is clean.
- [ ] **Step 5: Manual check on a real repo.** Run `node bin/review-canvas.mjs index --repo <some real repo>` twice. The first run completes. The second run prints `parsed: 0` and finishes within about a second.
- [ ] **Step 6: Commit:** `feat: stack command end to end`
