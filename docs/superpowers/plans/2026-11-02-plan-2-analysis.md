# Plan 2: Analysis Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn Plan 1's graph and stack into the analysis the canvas needs: areas, neighbours, flows with gaps, spec links, change groups, bite-sized review steps, entry paths, tests as evidence, before/after flows, rewrites, risk signals and a reading path. Everything is exposed as library functions and CLI JSON.

**Architecture:** Pure functions over an in-memory `CommitGraph` loaded from the SQLite store. Facts that are needed for every file (registered entry points) are extracted at index time. Facts needed only for a few symbols (value flow inside a function, edit signatures) come from parsing blobs on demand. There is no AI and no network in analysis. The only network use is the existing `git fetch` and `gh` calls made while loading the stack.

**Tech Stack:** Node 24 (type stripping, `node:sqlite`), TypeScript 5.9 (typecheck only), web-tree-sitter 0.22.6 + tree-sitter-wasms 0.1.13, commander, vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-10-30-visual-review-canvas-design.md` (§5.2–5.4, §7.2, §8.2, §8.6, §8.8 aids 1, 2, 3 and 5, §8.9, §9, §10). Plan 1 deferred items: `docs/superpowers/plans/2026-10-30-plan-1-followups.md`.

**Not in this plan (ruling):** optional language-server resolution (§7.2). The spec makes it optional and the tool works without it. It is large, so it gets its own plan after Plan 5, and the roadmap is updated to match. Graph-based refinement of areas also waits for Plan 4's layout spike (§12).

## Global Constraints

- Prefix every shell command with `export PATH="$HOME/.nvm/versions/node/v24.16.0/bin:$PATH";`
- Source is run by Node type stripping. Use only erasable syntax: no `enum`, no `namespace`, no constructor parameter properties. Relative imports end in `.ts`. Type-only imports use `import type`.
- No new npm dependencies.
- Offline: analysis code never touches the network. Tests never call real `gh`. They pass a fake `GhRunner` or set `REVIEW_CANVAS_GH=/usr/bin/false`.
- Trust values are exactly `certain` | `likely` | `ai`. Edges inferred by a rule are `likely`. Nothing in this plan produces `ai`.
- Node IDs keep Plan 1's format: `dir:<path>` (root `dir:.`), `file:<path>`, `sym:<path>#<qualifiedName>:<kind>[~n]`. New IDs added here: `area:<dir>` (root `area:.`) and `layer:<index>`.
- Any change to extraction output or to the stored schema bumps `INDEX_VERSION` by 1.
- Fixture repos come from `test/helpers/repo.ts` (`makeRepo`) and `test/helpers/stack-fixture.ts` (`makeThreeLayerStack`). Tests clean up their temp dirs in `afterEach`/`afterAll`.
- `npm test` and `npm run typecheck` pass at the end of every task.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Work on branch `plan-2-analysis`, created from `main`.

## Review Focus

1. **No spec, or no tests in the repo.** `analyze` still returns a full result: `spec` is absent, and changed functions are marked "no test reaches this". Pinned in Task 14.
2. **Spec files with fenced code blocks** that contain `#` lines or list markers. These must not become items. Pinned in Task 9.
3. **Common names** (`main`, `handler`, `get`) spread across many files. These must not link a spec item, or an entry point, to everything with that name. Pinned in Tasks 9 and 11.
4. **Call cycles and recursion.** Trace, entry paths, test reachability and reading order must all finish. Pinned in Tasks 7, 10, 11 and 13 (`flowOrder`).
5. **Changed files that hold no symbols** (YAML config, lock files, unsupported languages). These appear as file items, or are collapsed, and never crash anything. Pinned in Task 12.

---

### Task 1: Trust and index fixes (follow-ups)

**Files:**
- Create: `src/index/version.ts`
- Modify: `src/graph/types.ts`, `src/index/extract.ts`, `src/index/resolve.ts`, `src/index/imports.ts`, `src/store/store.ts`, `src/lang/registry.ts`
- Test: `test/index/extract.test.ts`, `test/index/resolve.test.ts`, `test/index/imports.test.ts`, `test/store/store.test.ts`, `test/lang/registry.test.ts`

**Interfaces:**
- Produces:
  - `export const INDEX_VERSION = 4` in `src/index/version.ts`. It replaces `EXTRACTOR_VERSION`; update every importer. `openStore(path, opts?: { indexVersion?: number })`.
  - `RefFact` gains `member: boolean`.

- [ ] **Step 1: Write the failing tests**
  - `extract.test.ts` › `marks member calls`: for each case, `refs.filter(r => r.kind === 'call').map(r => [r.name, r.member])` must equal the expected list.
    - javascript `f(); a.g(); a?.h();` → `[['f',false],['g',true],['h',true]]`
    - python `f()\na.g()\n` → `[['f',false],['g',true]]`
    - go `package p\nfunc x(){ f(); a.G() }` → `[['f',false],['G',true]]`
    - rust `fn x(){ f(); a.g(); }` → `[['f',false],['g',true]]`
    - java `class C { void x(){ f(); a.g(); } }` → `[['f',false],['g',true]]`
    - c `void x(){ f(); }` → `[['f',false]]`
  - `resolve.test.ts` › `member call to a same-file symbol is likely`: one TS file with `class Stack { push(){} }` and `function u(list){ list.push(1) }`. The edge u→`Stack.push` has `trust: 'likely'` and `source: 'rule'`. The test `same-file plain call stays certain` keeps `trust: 'certain'` and `source: 'ast'`.
  - `imports.test.ts`:
    - A Python absolute import (`import pkg.mod` resolving to `pkg/mod.py`) has trust `likely`.
    - A Rust `use crate::util` resolving to `src/util.rs` has trust `likely`.
    - Relative JS `./a` and Python `.a` imports stay `certain`.
  - `store.test.ts` › `old schema is rebuilt on version change`:
    - Create a db by hand with `CREATE TABLE blobs (sha TEXT PRIMARY KEY, lang TEXT, status TEXT, facts_json TEXT)`, plus a `meta` table with `extractor_version = '3'`.
    - `openStore` it, then `putBlob('x','python',…)` and `putBlob('x','go',…)`. Both succeed, and `getBlobFacts('x','go')` returns the go facts.
  - `registry.test.ts` › `a failed load is retried`: `vi.spyOn(Parser.Language, 'load').mockRejectedValueOnce(new Error('boom'))`. The first `loadLanguage('java')` rejects with `boom`, and the second resolves.

- [ ] **Step 2: Run them and confirm they fail**
  Run `npx vitest run test/index test/store test/lang`. Expect the new tests to fail.

- [ ] **Step 3: Implement**
  - **extract:** `member` is `nameNode.previousSibling?.type` ∈ {`.`, `?.`, `optional_chain`, `->`, `::`}. This rule was checked against all 7 grammars.
  - **resolve:** in the same-file single-candidate branch, a member ref gets `likely`/`rule`.
  - **imports:** Python absolute imports and Rust `crate::`/`super::` paths return `likely`.
  - **store:**
    - The meta key is `index_version`; also read the legacy key `extractor_version`.
    - On a version mismatch, `DROP TABLE IF EXISTS` blobs, commits, commit_files, edges and unresolved. Re-run the schema, then write the new version. The PR cache is kept.
  - **registry:** on a rejected load, call `cache.delete(id)` before rethrowing.

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `fix: member calls are likely, import trust, INDEX_VERSION with schema rebuild, retry failed language loads`.

---

### Task 2: Fast re-open of an indexed stack

**Files:**
- Modify: `src/store/store.ts`, `src/index/indexer.ts`, `src/stack/load.ts`, `src/index/version.ts`
- Test: `test/index/indexer.test.ts`, `test/store/store.test.ts`, `test/stack/load.test.ts`

**Interfaces:**
- Produces:
  - **Store additions:**
    - `putCommit(sha, files, symbolCount: number)`
    - `getCommitSummary(sha): { files: number; parsed: number; skipped: number; unsupported: number; failed: number; symbols: number; edges: number } | null` (SQL counts only)
    - `getChangedPaths(a: string, b: string): string[]`: sorted paths whose blob differs or that exist in only one commit.
  - **Indexer:** `getSymbols(store, commit, paths?: Set<string>): GraphSymbol[]`.
  - Bump `INDEX_VERSION` to 5. The `commits` table gains a `symbols INTEGER NOT NULL` column.

- [ ] **Step 1: Write the failing tests**
  - `indexer.test.ts` › `re-indexing a known commit reads no facts`:
    - Index a fixture commit once.
    - Then `vi.spyOn(store, 'getBlobFacts')` and `vi.spyOn(store, 'getEdges')`, and call `indexCommit` again.
    - Both spies are called 0 times.
    - The result equals the first run's counts, except `parsed: 0` and `reused` equal to the first run's `parsed + reused`.
  - `store.test.ts` › `getChangedPaths`: commit A has `{a: x, b: y}` and B has `{a: x, b: z, c: w}`, giving `['b','c']`.
  - `load.test.ts` › `diff reads only changed paths`: on `makeThreeLayerStack`, spy `getBlobFacts`. Every call's blob belongs to a path in some layer's `getChangedPaths(diffBase, head)`. The layers' `changes` deep-equal the full-diff result computed with `diffSymbols(getSymbols(all))`.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**
  - `indexCommit`'s known-commit path returns from `getCommitSummary`.
  - `loadStack` indexes each distinct sha once. It diffs `getSymbols(store, diffBase, changed)` against `getSymbols(store, head, changed)`, where `changed = new Set(getChangedPaths(diffBase, head))`.

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `perf: SQL counts for indexed commits, diff only changed paths`.

---

### Task 3: Fork PRs, robust fetch, merged top, richer report

**Files:**
- Modify: `src/stack/github.ts`, `src/git/repo.ts`, `src/stack/load.ts`, `src/stack/ancestry.ts` or `src/stack/resolve.ts` (wherever the empty stack is produced)
- Test: `test/stack/github.test.ts`, `test/git/repo.test.ts`, `test/stack/load.test.ts`

**Interfaces:**
- Produces:
  - `Repo.remoteHeads(remote: string, names: string[]): Promise<Set<string> | null>`. It wraps `git ls-remote --heads`, and returns null on failure.
  - `StackReport` layers gain `commits: string[]`, and `pr` gains `body: string`.

- [ ] **Step 1: Write the failing tests**
  - `github.test.ts` › `drops cross-repository PRs`: the fake gh JSON has two PRs with `headRefName: 'patch-1'`, one with `isCrossRepository: true`. `fetchOpenPrs` returns only the other one. Assert that the gh args include `isCrossRepository` in the `--json` list.
  - `repo.test.ts` › `remoteHeads`: a clone of a fixture with branches `main`, `a` gives `remoteHeads('origin', ['a','gone'])` → `Set{'a'}`. A bad remote gives `null`.
  - `load.test.ts`:
    - `fetches only heads that exist on origin`: a PR list naming a missing branch `gone` still fetches, and the notes do not contain `fetch failed`.
    - `merged top gets a note`: top branch already merged into main gives `layers.length === 0`, and the notes contain `top branch <name> is already merged into main`.
    - `report keeps commits and PR body`.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**
  - Filter the fetch list through `remoteHeads`. A null result adds the note `fetch failed; using local branches` and skips the fetch.

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `fix: ignore fork PRs, fetch only existing heads, note merged top`.

---

### Task 4: Config and globs

**Files:**
- Create: `src/config/glob.ts`, `src/config/config.ts`
- Test: `test/config/config.test.ts`

**Interfaces:**
- Produces:
  - `matchGlob(path: string, glob: string): boolean`:
    - `**/` matches zero or more directories.
    - `*` matches within one path segment.
    - `?` matches one character.
    - Paths are repo-relative and POSIX.
  - The `Config` type:

```ts
export interface Config {
  collapsed: string[];                       // generated, lock and vendored files
  tests: { paths: string[]; names: string[] }; // names are RegExp sources tested against symbol names
  sensitivePaths: string[];
  risk: { maxLines: number; minCallers: number };
  neighbourHops: number; maxEntryPaths: number; maxTraceDepth: number; mechanicalMin: number;
}
export const DEFAULT_CONFIG: Config;
export function loadConfig(repoDir: string, file?: string): Promise<Config>;
```

**Defaults (verbatim):**
- **collapsed:** `**/package-lock.json`, `**/yarn.lock`, `**/pnpm-lock.yaml`, `**/Cargo.lock`, `**/go.sum`, `**/poetry.lock`, `**/vendor/**`, `**/node_modules/**`, `**/dist/**`, `**/*.min.js`, `**/*.generated.*`, `**/*_pb2.py`, `**/*.pb.go`
- **tests.paths:** `**/test/**`, `**/tests/**`, `**/__tests__/**`, `**/*.test.*`, `**/*.spec.*`, `**/*_test.go`, `**/test_*.py`, `**/*_test.py`, `**/src/test/**`
- **tests.names:** `^[Tt]est`, `^tests?$`
- **sensitivePaths:** `**/auth/**`, `**/*auth*.*`, `**/security/**`, `**/crypto/**`, `**/*crypto*.*`, `**/migrations/**`, `**/*.sql`, `**/payment*/**`, `**/billing/**`, `**/.github/workflows/**`, `**/Dockerfile`
- **Numbers:** `risk: { maxLines: 80, minCallers: 10 }`, `neighbourHops: 2`, `maxEntryPaths: 3`, `maxTraceDepth: 6`, `mechanicalMin: 3`

**Loading:**
- Use `file` if given. Otherwise use `<repoDir>/.review-canvas.json` if it exists. Otherwise use the defaults.
- Arrays in the file replace the default arrays, and objects merge one level deep.
- An unknown key throws `unknown config key: <key>`.

- [ ] **Step 1: Write the failing tests**
  - Glob table, where every row asserts `matchGlob(path, glob) === expected`:
    - `('a/b/c.lock','**/*.lock',true)`
    - `('c.lock','**/*.lock',true)`
    - `('a/vendor/x/y.go','**/vendor/**',true)`
    - `('src/a.ts','src/*.ts',true)`
    - `('src/x/a.ts','src/*.ts',false)`
    - `('a.test.ts','**/*.test.*',true)`
    - `('ab','a?',true)`
  - `loadConfig` returns `DEFAULT_CONFIG` when no file exists.
  - A file with `{"risk":{"minCallers":3},"collapsed":["x/**"]}` gives `risk.maxLines === 80`, `risk.minCallers === 3` and `collapsed` equal to `['x/**']`.
  - `{"nope":1}` rejects with `unknown config key: nope`.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement** (glob → RegExp, cached per glob)

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: config file with defaults and glob matching`.

---

### Task 5: Commit graph, neighbours, areas

**Files:**
- Create: `src/graph/load.ts`, `src/analysis/areas.ts`
- Test: `test/graph/load.test.ts`, `test/analysis/areas.test.ts`

**Interfaces:**
- Consumes: `getSymbols`, `store.getCommitFiles`, `store.getEdges` and `store.getUnresolved`.
- Produces:

```ts
export interface CommitGraph {
  commit: string; files: CommitFile[]; symbols: Map<string, GraphSymbol>;
  out: Map<string, Edge[]>; in: Map<string, Edge[]>; unresolved: UnresolvedRef[];
}
export function loadGraph(store: Store, commit: string): CommitGraph; // throws `commit not indexed: <sha>`
export function neighbours(g: CommitGraph, seeds: Iterable<string>, hops: number): Map<string, number>; // id -> hop 1..hops; seeds excluded; calls+references, both directions
export interface Area { id: string; dir: string; files: string[] }
export interface AreaEdge { src: string; dst: string; calls: number; references: number; imports: number }
export function buildAreas(paths: string[], opts?: { maxFiles?: number; minFiles?: number }): Area[]; // defaults 150, 5
export function areaOf(areas: Area[]): Map<string, string>; // file path -> area id
export function areaEdges(g: CommitGraph, fileArea: Map<string, string>): AreaEdge[]; // only cross-area, sorted by src,dst
```

**Area algorithm (my call, §11):**
- `split(dir)`: if `dir` holds at most `maxFiles` files (counting all subdirectories), or has no subdirectories, it is one area.
- Otherwise, every subdirectory with at least `minFiles` files is split again. The directory's own files and its small subdirectories form the area `area:<dir>`, if there are any.
- Areas are sorted by id.

- [ ] **Step 1: Write the failing tests**
  - `neighbours`: with the call chain a→b→c→d, seeds `[b]` and hops 1 give `{a:1,c:1}`. Hops 2 also include `d:2`.
  - `loadGraph` on an unindexed sha throws `commit not indexed`.
  - `buildAreas`: 200 files in `src/a/`, 200 in `src/b/`, 3 in `src/c/` and `README.md`.
    - The area ids are `['area:.','area:src','area:src/a','area:src/b']`.
    - `area:src` has exactly the 3 `src/c/*` files.
  - `areaEdges`: one call from `src/a/x.ts` to `src/b/y.ts` gives `[{src:'area:src/a',dst:'area:src/b',calls:1,references:0,imports:0}]`.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: in-memory commit graph, neighbours, directory areas`.

---

### Task 6: Value flow inside a function (§5.4 level 1)

**Files:**
- Create: `queries/{javascript,typescript,python,go,rust,java,c}/flow.scm`, `src/flow/local.ts`
- Modify: `src/lang/registry.ts` (`LoadedLanguage.flow: Query | null`, loaded from the first `flow.scm` found in `queryDirs`, like `imports.scm`), `queries/README.md` (our own files)
- Test: `test/flow/local.test.ts`

**Interfaces:**
- Produces:

```ts
export interface FlowValue { id: string; name: string; kind: 'param' | 'local' | 'return' | 'call-result'; line: number }
export interface FlowEdge { from: string; to: string; line: number }   // certain: same function, from the AST
export interface FlowExit { from: string; callee: string; argIndex: number; line: number } // a value passed into a call
export interface LocalFlow { symbolId: string; values: FlowValue[]; edges: FlowEdge[]; exits: FlowExit[] }
export function localFlow(lang: LoadedLanguage, source: string, sym: Pick<GraphSymbol, 'id' | 'startLine' | 'endLine'>): LocalFlow;
export function readLocalFlow(repo: Repo, g: CommitGraph, symbolId: string): Promise<LocalFlow>; // reads the blob, loads the language
```

**Capture names used by every `flow.scm`:**
- `@flow.param`: a parameter's identifier.
- `@flow.assign`: an assignment or declaration, containing `@flow.lhs` (the identifier) and `@flow.rhs` (the value).
- `@flow.return`: a return statement.
- `@flow.call`: a call, containing `@flow.callee` (the called name, the same name `tags.scm` would capture) and `@flow.args` (the argument list; its named children are the arguments, in order).
- `@flow.ref`: an identifier use.

**Value ids:**
- `param:<name>`, `local:<name>`, `return`, and `call:<callee>@<line>`.
- When the same callee is called twice on one line, add `#2`, `#3` and so on.
- Values are merged by name within the function; there is no SSA (ruling). Assigning to a parameter keeps the `param:` id.

**Algorithm:**
1. Run the query restricted to the symbol's rows.
2. Values are the params, then the lhs names.
3. A ref is used only if its name is a known value.
4. Edges:
   - Inside an assign's rhs, each known-value ref gives `value → lhs`, and each call gives `call → lhs`.
   - Inside a return, known-value refs and calls give an edge to `return`.
5. Exits: inside call argument *i*, each known-value ref, and each nested call value, gives an exit with `argIndex: i`.
6. Deduplicate everything.

- [ ] **Step 1: Write the failing test**
  - `local.test.ts` › one `it` per language. Each parses the fixture below, using the symbol from `extractFile` for `f`.
  - Every case expects the same result. `L` is the line of the call to `g`:
    - values (sorted ids) `['call:g@L','local:b','local:c','param:a','return']`
    - edges `[param:a→local:b, call:g@L→local:c, local:c→return]`
    - exits `[{from:'local:b',callee:'g',argIndex:0}]`
  - Fixtures:
    - javascript `function f(a) {\n  const b = a + 1;\n  const c = g(b);\n  return c;\n}`
    - typescript: the same with `a: number`
    - tsx: the same as typescript
    - python `def f(a):\n    b = a + 1\n    c = g(b)\n    return c\n`
    - go `package p\nfunc f(a int) int {\n\tb := a + 1\n\tc := g(b)\n\treturn c\n}`
    - rust `fn f(a: i32) -> i32 {\n    let b = a + 1;\n    let c = g(b);\n    return c;\n}`
    - java `class K {\n  int f(int a) {\n    int b = a + 1;\n    int c = g(b);\n    return c;\n  }\n}`
    - c `int f(int a) {\n  int b = a + 1;\n  int c = g(b);\n  return c;\n}`
  - `ignores names that are not values`: in JS `function f(a){ return console.log(a) }`, the only exit has `callee:'log'` and `argIndex:0`. There are no `local:console` values.

- [ ] **Step 2: Run it and confirm it fails**

- [ ] **Step 3: Write each `flow.scm` and implement `localFlow`**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: value flow inside functions for 7 languages`.

---

### Task 7: Call-flow trace with gaps

**Files:**
- Create: `src/flow/trace.ts`
- Modify: `src/git/repo.ts` (`grep`)
- Test: `test/flow/trace.test.ts`, `test/git/repo.test.ts`

**Interfaces:**
- Consumes: `CommitGraph` (Task 5).
- Produces:

```ts
export interface TraceEdge { src: string; dst: string; trust: Trust }
export interface Clue { literal: string; hits: { path: string; line: number }[] }
export interface Gap { at: string; kind: 'unresolved-call' | 'no-callers'; name: string; path: string; line: number; clues: Clue[] }
export interface FlowPath { start: string; direction: 'forward' | 'backward'; nodes: string[]; edges: TraceEdge[]; gaps: Gap[] }
export function traceFlow(g: CommitGraph, start: string, direction: 'forward' | 'backward', maxDepth: number): FlowPath;
export function addClues(repo: Repo, g: CommitGraph, path: FlowPath, maxHits?: number): Promise<FlowPath>; // default 10
// Repo:
grep(commit: string, literal: string, max: number): Promise<{ path: string; line: number }[]>; // git grep -n -F -I --null
```

**Rules:**
- **Traversal:**
  - Forward is a BFS over outgoing `calls` edges; backward is a BFS over incoming ones.
  - Nodes are listed in BFS order, and each node is visited once.
- **Gaps:**
  - Forward: every unresolved `call` ref whose `src` is on the path.
  - Backward: every node on the path with no incoming `calls`, where the node is a function or method. Its `name` is the symbol name, and its line is the `startLine`.
- **Clues:**
  - Read the gap's source line from the blob.
  - String literals of length 3 to 80 are taken from it with `/(["'`])((?:\\.|(?!\1).){3,80})\1/g`.
  - Each literal is grepped in the commit. The gap's own line is excluded.

- [ ] **Step 1: Write the failing tests**
  - Fixture TS repo:
    - `a()` calls `b()`, `b` calls `c()` and calls `unknownFn('user.created')`
    - `c` calls `a` (a cycle)
    - another file has `on('user.created', h)`
  - `forward from a`: nodes `[a,b,c]` (ids). There are 3 edges, and the trace finishes despite the cycle. There is 1 gap with kind `unresolved-call` and name `unknownFn`.
  - After `addClues`, that gap's clue is `{literal:'user.created'}`, with one hit in the other file.
  - `backward from b with maxDepth 1`: nodes `[b,a]`.
  - `repo.grep` returns the path and line, and handles a path containing `:`.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: call-flow trace with gaps and string-literal clues`.

---

### Task 8: Before/after flows and later-PR rewrites

**Files:**
- Create: `src/flow/compare.ts`, `src/stack/rewrites.ts`
- Test: `test/flow/compare.test.ts`, `test/stack/rewrites.test.ts`

**Interfaces:**
- Consumes: `FlowPath` (Task 7), `SymbolChange`.
- Produces:

```ts
export type DiffState = 'added' | 'removed' | 'same';
export interface FlowDiff { nodes: { id: string; state: DiffState }[]; edges: (TraceEdge & { state: DiffState })[] }
export function idMapFrom(changes: SymbolChange[]): Map<string, string>; // baseId -> id for moved/renamed
export function compareFlows(before: FlowPath, after: FlowPath, idMap: Map<string, string>): FlowDiff;
export interface Rewrite { id: string; qualifiedName: string; path: string; introducedIn: number; rewrittenIn: number; kind: ChangeKind }
export function findRewrites(layers: { index: number; changes: SymbolChange[] }[]): Rewrite[];
```

**Rules:**
- **compareFlows:** before-ids are mapped through `idMap`. Ids that appear only in after are `added`, only in before `removed`, and in both `same`. Output is sorted by id.
- **findRewrites:**
  - A symbol is "introduced" in layer *i* when its change kind is `added` or `modified`.
  - It is "rewritten" in a later layer *j* when that layer has a change of kind `modified`, `removed`, `renamed` or `moved` whose `baseId ?? id` is the tracked id.
  - Ids are carried through renames and moves, so a symbol keeps being tracked after it changes id.
  - `format-only` and `comment-only` changes are ignored.
  - There is one Rewrite per pair (symbol, later layer).

- [ ] **Step 1: Write the failing tests**
  - `compareFlows`:
    - before nodes `[a,b]`, edge a→b; after nodes `[a,c]`, edge a→c.
    - Expected nodes `a:same`, `b:removed`, `c:added`; edges a→b `removed`, a→c `added`.
    - With `idMap {b→c}`, b and c are both `same`.
  - `findRewrites`:
    - Layer 0 adds X, layer 1 modifies X, and layer 2 renames X to Y.
    - Expected rewrites: X `(0→1, modified)` and X `(0→2, renamed)`.
    - A layer-1 `format-only` change of X produces no rewrite.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: before/after flow diff and later-PR rewrite detection`.

---

### Task 9: Spec items, exact-match links, coverage

**Files:**
- Create: `src/spec/parse.ts`, `src/spec/link.ts`
- Test: `test/spec/parse.test.ts`, `test/spec/link.test.ts`

**Interfaces:**
- Produces:

```ts
export interface SpecItem { id: string; hash: string; kind: 'heading' | 'list' | 'task'; level: number; text: string; line: number; parent: string | null; done?: boolean }
export function parseSpec(markdown: string): SpecItem[];
export interface SpecLink { item: string; target: string; via: 'path' | 'symbol' | 'spec-id'; trust: 'likely'; evidence: string }
export interface LinkContext {
  paths: string[]; symbols: GraphSymbol[]; changedIds: Set<string>;
  texts: { layer: number; text: string }[]; // commit messages and PR bodies
}
export function linkSpec(items: SpecItem[], ctx: LinkContext): SpecLink[];
export function specCoverage(items: SpecItem[], links: SpecLink[], changedIds: Set<string>, changedPaths: Set<string>):
  { status: Record<string, 'covered' | 'not-touched'>; notInSpec: string[] };
```

**Item IDs (my call, §11):**
- **Headings** are numbered by position.
  - If the first heading is the only H1, it is the title, with id `S0`, and numbering starts at H2.
  - Otherwise the top-most level present is level 1.
  - Examples: `S1`, `S2.1`.
- **List items** under a heading are `<heading id>:<n>`, and nested items add `.<m>`, for example `S1:2.1`.
- **Items before any heading** go under `S0`.
- Checkboxes (`- [ ]`, `- [x]`) have kind `task` and a `done` field.
- `hash` is the first 8 hex characters of the sha1 of the text, after lower-casing it, collapsing whitespace and removing `` *_` `` characters.
- Fenced code blocks (```` ``` ```` or `~~~`) are skipped.
- No markdown library is used (ruling).

**Linking rules:**
- **Paths:** a code span, or a bare token containing `/`, matches a path exactly. A code span such as `a.ts` matches only if exactly one path ends with `/a.ts`. Target `file:<path>`.
- **Symbols:**
  - A code span matches a symbol's `name` or `qualifiedName`. A bare token matches only when it looks like code (dotted, contains `_`, or camelCase with an inner capital).
  - If a name matches more than 3 symbols, keep only the changed ones. If still more than 3, skip it.
  - Target: the symbol id.
- **Spec IDs:** an item's id found in a layer text (`\bS\d+(?:\.\d+)*(?::\d+(?:\.\d+)*)?\b`) links the item to `layer:<n>`.
- **Coverage:**
  - An item is `covered` when it, or any descendant, links to a changed symbol, to a changed path's file, or to a layer.
  - `notInSpec` lists the changed symbol ids that no `path` or `symbol` link reaches, sorted.

- [ ] **Step 1: Write the failing tests**
  - `parse.test.ts` uses this spec:

```
# Title
Intro.
## Goals
- Fast `indexCommit`
- [ ] Supports `src/a.ts`
  - nested
```

  followed by a fenced block containing `## not a heading` and `- not an item`, then `## Non-goals` and `### Detail`.
    - The ids are `['S0','S1','S1:1','S1:2','S1:2.1','S2','S2.1']`.
    - `S1:2` has kind `task` and `done:false`.
    - Changing `Intro.` leaves every id and hash unchanged.
  - `link.test.ts`:
    - `S1:1` links to the symbol `indexCommit`.
    - `S1:2` links to `file:src/a.ts`.
    - A commit text `implements S1:1` gives a `spec-id` link to `layer:0`.
    - The code span `` `main` `` with 5 unchanged `main` symbols gives no link.
    - Coverage: `S1` is `covered` (through its child), and `S2` is `not-touched`.
    - A changed symbol with no link appears in `notInSpec`.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: spec items, exact-match links and coverage`.

---

### Task 10: Tests as evidence, risk signals

**Files:**
- Create: `src/analysis/tests.ts`, `src/analysis/risk.ts`
- Test: `test/analysis/tests.test.ts`, `test/analysis/risk.test.ts`

**Interfaces:**
- Consumes: `CommitGraph`, `Config`, `SymbolChange`.
- Produces:

```ts
export function isTestPath(path: string, cfg: Config): boolean;
export function isTestSymbol(s: GraphSymbol, cfg: Config): boolean; // test path, or any qualifiedName segment matches tests.names
export interface TestEvidence { units: string[]; testedBy: Map<string, string[]> } // target -> test unit ids, sorted, max 20
export function testEvidence(g: CommitGraph, cfg: Config, maxDepth?: number): TestEvidence; // default 8
export interface RiskSignal { kind: 'size' | 'callers' | 'sensitive-path' | 'untested'; detail: string }
export function riskSignals(g: CommitGraph, changes: SymbolChange[], ev: TestEvidence, cfg: Config): Map<string, RiskSignal[]>;
```

**Rules:**
- **Test units:** every test file's `file:` id, plus every function or method symbol that `isTestSymbol` accepts.
- **Reach:** BFS from each unit over outgoing `calls` and `references` edges, up to `maxDepth`. It does not walk into other units. Every link found is `likely`, because the tool never runs code.
- **Risk signals:**
  - **size:** `endLine - startLine + 1 > risk.maxLines`, with detail `<n> lines`.
  - **callers:** incoming `calls` edges `>= risk.minCallers`, with detail `<n> callers`.
  - **sensitive-path:** the path matches a `sensitivePaths` glob, with the glob as detail.
  - **untested:** a function or method change that is not a test and has no `testedBy`, with detail `no test reaches this`.
- Changes of kind `removed`, `format-only` or `comment-only` get no signals.

- [ ] **Step 1: Write the failing tests**
  - Fixture:
    - `src/a.ts` has `export function a(){ b() }` and `function b(){ a() }`, a cycle.
    - `src/c.ts` has `export function c(){}`.
    - `test/a.test.ts` has `import {a} from '../src/a'; it('x', () => a())`.
    - `src/lib.rs` has `mod tests { fn it_works(){} }`.
  - Expected:
    - `testedBy` has a and b, each `[file:test/a.test.ts]`, and not c. The BFS finishes despite the cycle.
    - `isTestSymbol(tests.it_works)` is true.
    - `riskSignals` for a modified `c` includes `untested`.
    - A path `src/auth/x.ts` gives `sensitive-path` with detail `**/auth/**`.
    - With `minCallers: 2`, `a` gives `callers` with detail `2 callers` (its callers are `b` and the test file).

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: tests as evidence and risk signals`.

---

### Task 11: Entry points and "how do you get here" paths

**Files:**
- Create: `queries/{javascript,typescript,python,go,rust,java}/entries.scm`, `src/analysis/entries.ts`
- Modify: `src/graph/types.ts` (`EntryFact`; `FileFacts.entries`), `src/lang/registry.ts` (`entries: Query | null`, first found in `queryDirs`), `src/index/extract.ts`, `src/index/version.ts` (bump to 6)
- Test: `test/index/extract.test.ts`, `test/analysis/entries.test.ts`

**Interfaces:**
- Produces:

```ts
export interface EntryFact { name: string | null; line: number; kind: 'main' | 'registered' } // name null = the file itself
export interface EntryPoint { id: string; kind: 'main' | 'registered' | 'no-callers' }
export function findEntries(g: CommitGraph, cfg: Config): EntryPoint[];
export interface EntryPath { nodes: string[]; trust: Trust } // entry ... target; trust = weakest edge
export function entryPaths(g: CommitGraph, target: string, entries: EntryPoint[], max: number): EntryPath[];
```

**`entries.scm` captures:**
- `@entry.registered`: the identifier naming a registered function.
  - It is either a callback passed to a registration call, or the name of a function carrying a registration decorator or annotation.
  - Use `#match?` for the registration names.
- `@entry.main`: a file-level main block, such as Python's `if __name__ == "__main__":`.

**Registration patterns:**
- **JS/TS:** an identifier argument of a member call to `get|post|put|patch|delete|use|on|handle|command|action|schedule`.
- **Python:** a function whose decorator text matches `route|get|post|put|delete|command|task|schedule|on_|listener`.
- **Go:** the identifier argument of `HandleFunc|Handle|HandlerFunc`.
- **Java:** a method annotated with `Mapping|Scheduled|EventListener|Command|Bean`.
- **Rust:** a fn with an attribute matching `main|get|post|put|delete|command|test` (the `test` match is filtered out later as a test).
- **C:** no file.

**Rules:**
- **main:** a function symbol named `main`, plus every `main` EntryFact (the file id).
- **registered:** resolve the name to a symbol in the same file first. Otherwise, use the only symbol with that name in the commit. Otherwise drop it.
- **no-callers:** a function or method with no incoming `calls` or `references` edge.
- Test symbols and test files are never entries.
- **Paths:** a BFS backward over incoming `calls` edges, at most 12 deep.
  - Expansion stops at an entry, and one path is kept per distinct entry.
  - The shortest paths come first, ties go by entry id, and at most `max` are returned.
  - A target that is itself an entry gives `[[target]]`.

- [ ] **Step 1: Write the failing tests**
  - `extract.test.ts` › `registered entries`: each fixture gives the expected `entries` list of `{name, kind}`.
    - js `router.post('/x', h)` → `[{name:'h',kind:'registered'}]`
    - python `@app.route('/x')\ndef h(): pass\n` → h
    - go `http.HandleFunc("/x", h)` → h
    - java `class C { @GetMapping("/x") void h(){} }` → h
    - rust `#[get("/x")]\nfn h(){}` → h
    - python `if __name__ == "__main__":\n    run()\n` → `[{name:null,kind:'main'}]`
  - `entries.test.ts` uses a TS fixture:
    - `main()` calls `a()`, and `a` calls `b()`.
    - `app.get('/x', handler)` registers `handler`, which calls `b`.
    - `b` and `a` are in a cycle (`b` calls `a`).
    - There is a second file with an unrelated `function handler(){}` that is never registered.
  - Expected:
    - `entryPaths(b)` gives `[[handler,b],[main,a,b]]`.
    - The unrelated `handler` is not `registered`. It is `no-callers` only if nothing calls it.
    - `entryPaths(main)` gives `[[main]]`.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: entry points from per-language queries and shortest entry paths`.

---

### Task 12: Change groups and mechanical edits

**Files:**
- Create: `src/analysis/groups.ts`, `src/analysis/mechanical.ts`
- Modify: `src/index/extract.ts` (export `symbolTokens`)
- Test: `test/analysis/groups.test.ts`, `test/analysis/mechanical.test.ts`

**Interfaces:**
- Consumes: `CommitGraph`, `Config`, `isTestPath`/`isTestSymbol` (Task 10), `getChangedPaths` (Task 2).
- Produces:

```ts
export function symbolTokens(lang: LoadedLanguage, source: string, sym: Pick<SymbolFact, 'startLine' | 'endLine' | 'name'>): string[]; // own code leaves, as for codeHash
export function editSignature(baseTokens: string[], headTokens: string[]): string; // '' if equal
export function editSignatures(repo: Repo, store: Store, layers: GroupLayer[]): Promise<Map<string, string>>; // modified symbols only
export interface GroupLayer { index: number; diffBaseSha: string; headSha: string; changes: SymbolChange[]; changedPaths: string[] }
export interface ChangeItem { id: string; layers: number[]; kind: ChangeKind | 'file'; path: string; name: string }
export type GroupClass = 'behaviour' | 'rename-move' | 'wiring' | 'tests' | 'cosmetic';
export interface ChangeGroup { id: string; class: GroupClass; items: ChangeItem[]; mechanical?: { count: number; removed: string[]; added: string[] } }
export function changeGroups(a: { layers: GroupLayer[]; head: CommitGraph; base: CommitGraph; signatures: Map<string, string>; cfg: Config }):
  { groups: ChangeGroup[]; collapsed: string[] };
```

**Rules:**
- **editSignature:** the multiset difference of the tokens, written as sorted `-tok` entries then sorted `+tok` entries, joined by a space.
- **Items:**
  - Every change becomes an item; a symbol changed in several layers is one item, with `layers` listing them.
  - Each changed path with no symbol change becomes a `file` item, with id `file:<path>`.
  - Paths matching `cfg.collapsed` are left out of items and listed in `collapsed`.
- **Mechanical edits:**
  - Modified items that share a non-empty signature, at least `mechanicalMin` times, become one `rename-move` group.
  - That group has a `mechanical` field holding the count and the removed and added tokens.
  - These items are taken out before connecting the rest.
- **Connections:**
  - Two items connect through `calls`, `references` or `contains` edges between them. Edges come from the head graph, and from the base graph with ids mapped by `idMapFrom`.
  - Two items also connect when they both reference the same type, class or interface symbol.
  - Connected components become groups.
- **Classes:**
  - All moved or renamed → `rename-move`.
  - All tests → `tests`.
  - All `file` items → `wiring`.
  - All `format-only` or `comment-only` → `cosmetic`.
  - Anything else → `behaviour`.
- **Order:** behaviour, rename-move, wiring, tests, cosmetic. Within a class, larger groups come first, then the first path. Group ids are `g1`, `g2` and so on, in that order.

- [ ] **Step 1: Write the failing tests**
  - `mechanical.test.ts`:
    - `editSignature(['x','=','foo','(',')'],['x','=','bar','(',')'])` is `'-foo +bar'`.
    - With equal inputs it is `''`.
  - `groups.test.ts` uses a fixture stack: base, then one layer that:
    - renames the call `foo()` to `bar()` inside 4 functions in 4 files
    - modifies `p()` and `q()`, where `p` calls `q`
    - adds `test/p.test.ts`
    - edits `config.yaml` and `package-lock.json`
  - Expected:
    - One group with class `rename-move` and `mechanical.count === 4`.
    - One `behaviour` group with items `{p,q}`.
    - One `tests` group.
    - One `wiring` group holding `file:config.yaml`.
    - `collapsed` equals `['package-lock.json']`.
    - Group order puts behaviour first.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: change groups with mechanical edit collapsing`.

---

### Task 13: Bite-sized steps (§8.9)

**Files:**
- Create: `src/analysis/steps.ts`
- Modify: `src/config/config.ts` (add `steps: { maxLines: 150, maxItems: 8 }` to `Config` and to `DEFAULT_CONFIG`), `src/index/extract.ts` (export `symbolBlocks`)
- Test: `test/analysis/steps.test.ts`, `test/config/config.test.ts`

**Interfaces:**
- Consumes: `ChangeGroup`, `ChangeItem` (Task 12), `CommitGraph` (Task 5), `Config` (Task 4), `EntryPoint` ids.
- Produces:

```ts
export function flowOrder(ids: string[], g: CommitGraph, entries: Set<string>): string[];
export function symbolBlocks(lang: LoadedLanguage, source: string, sym: Pick<SymbolFact, 'startLine' | 'endLine' | 'name'>): { startLine: number; endLine: number }[]; // top-level statements of the body
export function largeSymbolRanges(repo: Repo, g: CommitGraph, ids: string[], maxLines: number): Promise<Map<string, { startLine: number; endLine: number }[]>>;
export interface ReviewStep {
  id: string;            // `<group id>.s<n>`, e.g. `g1.s2`
  group: string; items: string[];
  range?: { startLine: number; endLine: number }; // set only for a sub-step of one large symbol
  lines: number; dependsOn: string[];             // earlier step ids
}
export function splitGroups(a: { groups: ChangeGroup[]; head: CommitGraph; base: CommitGraph; entries: Set<string>; ranges: Map<string, { startLine: number; endLine: number }[]>; cfg: Config }): ReviewStep[];
```

**Rules (spec §8.9; the budget is my call):**
- **flowOrder:**
  - A DFS preorder over `calls` edges, kept inside `ids`.
  - It starts from the ids with no caller inside the set. Roots are sorted with entries first, then by path and start line.
  - Ids not reached (cycles) are appended, sorted by path and line.
- **Item size:** the item's line span in the head graph. Otherwise use the base graph (for removed items). Otherwise 1 (for `file` items).
- **One step per group:** a group within budget (`lines <= steps.maxLines` and `items <= steps.maxItems`), a `cosmetic` group, and a group with `mechanical` set each become exactly one step.
- **Splitting a larger group:**
  - Walk its items in `flowOrder`, and start a new step before an item when either:
    - adding it would break the budget; or
    - it has no `calls`/`references` edge, in either direction, to any item in the current step, and the current step already holds at least half of `maxLines` or half of `maxItems`.
- **One item over `maxLines`:**
  - If `ranges` holds blocks for it, the item becomes consecutive sub-steps. Each sub-step merges its blocks up to `maxLines`, and its `range` is set.
  - Otherwise it is a single step on its own.
- **`symbolBlocks`:**
  - Find the definition node by its rows, and take its body: the field `body`, or the last named child that is a block.
  - Return one range per named child statement of the body, skipping comments.
- **`largeSymbolRanges`:** reads each blob once, and returns blocks only for symbols longer than `maxLines`.
- **dependsOn:** an earlier step that holds an item which an item in this step `calls` or `references`.
- **Order:** steps follow group order. Within a group they follow walk order, and each group's step numbers start at `s1`.

- [ ] **Step 1: Write the failing tests**
  - `flowOrder` with `main` (an entry) → a → b, plus b → a (a cycle), and an unrelated `z`: gives `[main,a,b,z]`.
  - Small group: a group of 2 items, 40 lines in total, gives one step `g1.s1` holding both items.
  - Budget split: a behaviour group holds a chain a → b → c → d, each 60 lines, with `maxLines: 150`.
    - The steps are `g1.s1 = [a,b]` and `g1.s2 = [c,d]`.
    - `g1.s2.dependsOn` is `['g1.s1']`, because b calls c.
  - Connectivity cut: a group holds `{a→b}` plus an unconnected `x`, sizes 50, 30 and 20, with `maxLines: 150`.
    - Walk order is a, b, x. When x is reached, the step holds 80 lines, which is at least half of 150, and x has no edge to a or b.
    - The steps are therefore `[a,b]` and `[x]`.
  - Large symbol: an item of 320 lines, with ranges `[1-100],[101-200],[201-320]` and `maxLines: 150`, gives 3 sub-steps with the same `items`, `range`s in order, and ids `.s1`–`.s3`.
  - A `mechanical` group of 14 items and a `cosmetic` group each give exactly one step.
  - `symbolBlocks` on JS `function f(){\n  a();\n  // c\n  b();\n}`: gives `[{startLine:2,endLine:2},{startLine:4,endLine:4}]`.
  - `config.test.ts`: `DEFAULT_CONFIG.steps` equals `{ maxLines: 150, maxItems: 8 }`.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: split large change groups into bite-sized review steps`.

---

### Task 14: Suggested reading path

**Files:**
- Create: `src/analysis/reading.ts`
- Test: `test/analysis/reading.test.ts`

**Interfaces:**
- Consumes: `SpecItem`, `SpecLink` (Task 9), `ChangeGroup` (Task 12), `flowOrder` and `ReviewStep` (Task 13), `CommitGraph`, `EntryPoint` (Task 11).
- Produces:

```ts
export type ReadingOrder = 'steps' | 'spec' | 'tests-first' | 'by-pr';
export interface ReadingStep { id: string; layer: number; group: string; step: string; spec: string | null }
export function readingPath(a: { items: SpecItem[]; links: SpecLink[]; groups: ChangeGroup[]; steps: ReviewStep[]; head: CommitGraph; entries: Set<string> }, order: ReadingOrder): ReadingStep[];
```

**Rules (my call, §11):**
- **`steps` order (the default):** steps in their given order, with each step's items in `flowOrder`. `spec` is the first linked spec item in document order, or null.
- **`spec` order:**
  - Go through the spec items in document order. For each, take its directly linked items, skipping any already emitted.
  - Arrange them in group order, then `flowOrder` within each group, with `spec` set to the item id.
  - Then all unlinked items in group order, with `spec: null`.
- **`tests-first` order:** the `tests` groups' items first, then the same as `spec`.
- **`by-pr` order:** by lowest layer, then group order, then `flowOrder`.
- **Every order:**
  - `cosmetic` groups are left out.
  - A `file` item takes its place by path.
  - `layer` is the item's lowest layer.
  - `step` is the id of the step holding the item. An item split into sub-steps appears once, under its first sub-step.

- [ ] **Step 1: Write the failing tests**
  - `readingPath('spec')`:
    - The spec item `S1` links to `b`, and `S2` links to `a`. A group holds `{a,b}`, and another group holds `{c}`, which is unlinked.
    - The reading path is `b(S1)`, `a(S2)`, `c(null)`.
  - `readingPath('steps')` with steps `g1.s1=[c]` and `g1.s2=[a]`: gives `c` then `a`, each carrying its `step`.
  - `tests-first` puts the test group's items first.
  - `by-pr` puts layer 0 items before layer 1 items.
  - A cosmetic group's items never appear.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: suggested reading path with steps, spec, tests-first and by-PR orders`.

---

### Task 15: `analyze`, `trace`, `paths` and `local` commands

**Files:**
- Create: `src/analysis/analyze.ts`
- Modify: `src/cli/main.ts`, `docs/superpowers/plans/2026-10-30-roadmap.md` (move language servers to a plan after Plan 5)
- Test: `test/analysis/analyze.test.ts`, `test/cli/main.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces:

```ts
export interface StackAnalysis {
  report: StackReport;
  areas: Area[]; areaEdges: AreaEdge[];
  changed: string[]; neighbours: Record<string, number>;
  groups: ChangeGroup[]; collapsed: string[];
  steps: ReviewStep[];
  rewrites: Rewrite[];
  entries: EntryPoint[];
  tests: { units: string[]; testedBy: Record<string, string[]> };
  risks: Record<string, RiskSignal[]>;
  spec?: { items: SpecItem[]; links: SpecLink[]; status: Record<string, 'covered' | 'not-touched'>; notInSpec: string[] };
  readingPath: ReadingStep[];
}
export function analyzeStack(repo: Repo, store: Store, opts: { top: string; base?: string; fetch: boolean; gh: GhRunner; specPath?: string; cfg: Config; order: ReadingOrder }): Promise<StackAnalysis>;
```

**Wiring:**
- The head graph is the top layer's head, and the base graph is the stack base.
- `changed` holds the ids from every layer's changes that exist in the head.
- Layer texts are the commit messages (`git log --format=%B` per commit; add `Repo.commitMessages(shas): Promise<string[]>`) plus the PR body.
- Steps come from `splitGroups`, with `ranges` from `largeSymbolRanges(repo, head, <changed ids>, cfg.steps.maxLines)`.

**CLI commands:**
- `analyze <top> [--base b] [--no-fetch] [--spec file] [--config file] [--order steps|spec|tests-first|by-pr] [--repo dir]` prints the `StackAnalysis` JSON. The default order is `steps`.
- `trace <symbolId> [--rev r] [--backward] [--depth n] [--before rev] [--repo dir]` prints a `FlowPath`, with clues added.
  - With `--before`, it also traces at that rev and prints `{ before, after, diff }`.
  - The diff uses `idMapFrom(diffSymbols(...))`.
- `paths <symbolId> [--rev r] [--max n] [--repo dir]` prints `EntryPath[]`.
- `local <symbolId> [--rev r] [--repo dir]` prints a `LocalFlow`.
- Every command indexes the rev it needs first, and uses `guarded`.

- [ ] **Step 1: Write the failing tests**
  - `analyze.test.ts` on `makeThreeLayerStack`, with no spec and no test files:
    - The result has no `spec`.
    - Every changed function has an `untested` risk.
    - `readingPath` is non-empty, and every entry has `spec: null` and a `step`.
    - `steps` cover every non-cosmetic group.
    - `groups` cover every changed id that is not cosmetic.
  - With a spec file that names a changed symbol in a code span: `spec.status` has at least one `covered` item.
  - `main.test.ts` runs the CLI (`node bin/review-canvas.mjs`) with `REVIEW_CANVAS_GH=/usr/bin/false` and `REVIEW_CANVAS_HOME=<tmp>`:
    - `analyze <top> --no-fetch` exits 0 with JSON that has `readingPath`.
    - `paths <id>` exits 0 with a JSON array.
    - `trace sym:nope` exits 1 with a one-line `error:`.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement, and update the roadmap: the Plan 2 row (language servers move to a plan after Plan 5; add bite-sized steps), the Plan 3 row (agent step titles and "after this step" lines), and the Plan 4 row (step-through mode)**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Check it on a real repo**
  - Run `node bin/review-canvas.mjs analyze <a branch> --no-fetch --repo /path/to/sample-repo` twice.
  - Record both wall times in the report. The second run should take a few seconds or less (§10).

- [ ] **Step 6: Commit** with message `feat: analyze, trace, paths and local commands`.
