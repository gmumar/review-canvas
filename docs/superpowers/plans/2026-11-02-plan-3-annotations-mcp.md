# Plan 3: Annotations, Grounding and MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the reviewer's own local AI agent read the stack and write grounded text through MCP: descriptions, "why" labels, spec links, gap links, answers, and titles for groups and steps. Every write is checked against the AST before it is saved.

**Architecture:**
- A `ReviewSession` holds one analysed stack: the analysis, the head and base graphs, and the spec.
- An annotation store lives in the same SQLite file as the index. Every write is keyed by a target id and the target's content hash, so it shows as stale when that code changes.
- A grounding validator checks every agent write.
- An MCP server (official TypeScript SDK) exposes read tools, write tools and prompts. It runs over Streamable HTTP on a localhost server that needs a session token, plus a stdio launcher that bridges to it.
- Plan 4 extends the same HTTP server with the canvas.

**Tech Stack:**
- Node 24 (type stripping, `node:sqlite`, `node:http`), TypeScript 5.9 (typecheck only), vitest.
- New: `@modelcontextprotocol/sdk` and `zod`. Pin exact versions: check `npm view <pkg> version`, and use the newest 1.x of the SDK with the zod major it declares as a peer or dependency.

**Spec:** `docs/superpowers/specs/2026-10-30-visual-review-canvas-design.md` (§3, §4, §5.3, §5.4, §5.5, §6, §7.5, §7.6, §8.7 questions, §8.8 aids 2 and 3, §8.9). Follow-ups: `docs/superpowers/plans/2026-11-02-plan-2-followups.md` (items marked Plan 3).

## Global Constraints

- Prefix every shell command with `export PATH="$HOME/.nvm/versions/node/v24.16.0/bin:$PATH";`
- **Source rules:**
  - Code runs on Node type stripping, so use only erasable syntax: no `enum`, no `namespace`, no constructor parameter properties.
  - Relative imports end in `.ts`, and type-only imports use `import type`.
- **Dependencies:** only the two new ones listed above, with exact pinned versions.
- **No AI in the tool:** the tool never calls an AI service. The agent connects to the tool, never the other way round (§2 non-goals).
- **Grounding (§3, §7.5):**
  - Every agent write names the code it is about.
  - Writes that cite missing code are rejected, with a reason the agent can act on.
- **Trust:** agent-proposed links are stored and shown with trust `ai`.
- **Server binding (§7.6):** the server binds to `127.0.0.1` only. Every MCP request needs `Authorization: Bearer <token>`.
- **Offline:** tests never use the network beyond localhost, and never call real `gh` (`REVIEW_CANVAS_GH=/usr/bin/false`).
- **Node IDs:** reuse Plan 1–2 IDs (`file:`, `sym:`, `dir:`, `area:`, `layer:`). New ids:
  - `group:<key>` and `step:<key>`. The key is the first 12 hex characters of sha1 over the sorted item ids. For a sub-step, append `@<start>-<end>`. This keeps them stable across re-analysis.
  - `gap:<at>|<name>|<line>`.
  - `question:<n>`.
  - `edge:<src>-><dst>`.
- **Annotations survive re-indexing:** annotation tables are never dropped on an `INDEX_VERSION` rebuild.
- `npm test` and `npm run typecheck` pass at the end of every task.
- Work on branch `plan-3-annotations-mcp`, created from `main`.
- Commit messages end with a `Co-Authored-By:` line naming the model that wrote the commit.

## Review Focus

1. **Typos or wrong-area names in agent text.**
   - A backticked identifier that matches nothing, but is close to a real symbol, is rejected with "did you mean".
   - A real symbol outside the cited area and its neighbours is rejected and must be cited.
   - Prose words like `null` or `HTTP` that match nothing and are close to nothing pass.
   - Pinned in Task 2.
2. **Re-proposing a rejected link.** It is refused with "previously rejected by the reviewer". Pinned in Task 2.
3. **Large repos.** List outputs (`search_symbols`, `get_overview`, `list_pending`) are capped at `limit` (default 200), with `truncated: true`. They never dump the whole repo. Pinned in Task 5.
4. **Requests without the token, or with a non-localhost `Origin`.** These get 401 or 403, and nothing runs. Pinned in Task 7.
5. **Annotations after the code changes.** A description written for an old version of a symbol is still returned, but marked `stale: true`. `list_pending` lists the symbol again. Pinned in Tasks 1 and 4.

---

### Task 1: Annotation store with staleness

**Files:**
- Create: `src/annotations/store.ts`, `src/annotations/hash.ts`
- Modify: `src/store/store.ts` (expose the underlying `DatabaseSync` as `store.db`, so modules can add their own tables)
- Test: `test/annotations/store.test.ts`, `test/annotations/hash.test.ts`

**Interfaces:**
- Produces:

```ts
export type AnnotationKind = 'description' | 'edge-label' | 'spec-link' | 'gap-link' | 'entry-point'
  | 'group-title' | 'step-title' | 'narration' | 'answer';
export interface Citation { node?: string; path?: string; startLine?: number; endLine?: number }
export interface Annotation {
  id: number; kind: AnnotationKind; target: string; commit: string; contentHash: string;
  text: string; data: Record<string, unknown>; citations: Citation[];
  author: 'agent' | 'reviewer'; status: 'active' | 'accepted' | 'rejected'; createdAt: number;
}
export interface Question { id: number; target: string; commit: string; text: string; createdAt: number }
export interface AnnotationStore {
  add(a: Omit<Annotation, 'id' | 'createdAt' | 'status'>): Annotation;   // supersedes an older active row of the same kind+target (+ data.item for spec-link)
  list(filter?: { kind?: AnnotationKind; target?: string; status?: Annotation['status'] }): Annotation[];
  setStatus(id: number, status: 'accepted' | 'rejected'): Annotation;
  wasRejected(kind: AnnotationKind, target: string, key: string): boolean; // key = data.item for spec-link, data.to for gap-link
  addQuestion(target: string, commit: string, text: string): Question;
  questions(): (Question & { answer: Annotation | null })[];
}
export function openAnnotations(db: DatabaseSync): AnnotationStore;
// hash.ts
export function contentHash(g: CommitGraph, target: string): string | null; // null if target unknown
export function isStale(g: CommitGraph, a: Pick<Annotation, 'target' | 'contentHash'>): boolean;
```

**Content hash rules:**
- `sym:` uses the symbol's `textHash`.
- `file:` uses the blob sha.
- `area:<dir>` uses the sha1 of the sorted `path:blob` pairs of the files under `dir`.
- `edge:<src>-><dst>` uses the content hash of `src`.
- `group:`, `step:`, `gap:`, `question:` and `spec:` use the key itself, since these keys already encode their content.
- An unknown target gives null.

**Superseding:** `add` marks the previous active row of the same (kind, target, and spec item for spec links) as `superseded`. This is an internal status. `superseded` rows are never listed.

**Tables:** `annotations` and `questions`. They are created with `CREATE TABLE IF NOT EXISTS`, and they are not in the derived set that an `INDEX_VERSION` rebuild drops.

- [ ] **Step 1: Write the failing tests**
  - Adding a description, then listing it by target, returns one row with `status: 'active'`.
  - Adding a second description for the same target leaves only the new one listed.
  - `setStatus(id,'rejected')`, then `wasRejected('spec-link', target, 'S1:2')`, is true.
  - `addQuestion` gives `question:1`-style ids. `questions()` returns `answer` null until an `answer` annotation targets `question:<id>`.
  - Reopening the store with a different `indexVersion` keeps the annotations.
  - `contentHash`:
    - for a `sym:` id it equals that symbol's `textHash`;
    - for `edge:a->b` it equals the hash of `a`;
    - for an unknown id it is null.
  - `isStale`: after editing the symbol in a fixture (`makeRepo`: commit, index, change body, commit, index), the old annotation is stale on the new graph and not stale on the old one.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: annotation store with content-hash staleness`.

---

### Task 2: Grounding validator

**Files:**
- Create: `src/grounding/validate.ts`
- Test: `test/grounding/validate.test.ts`

**Interfaces:**
- Consumes: `CommitGraph`, `neighbours` (Plan 2), `Citation`, `AnnotationStore.wasRejected` (Task 1).
- Produces:

```ts
export interface WriteRequest {
  kind: AnnotationKind; target: string; text: string; citations: Citation[];
  link?: { from: string; to: string };   // for spec-link (from = spec item id), gap-link, entry-point
  data?: Record<string, unknown>;        // saved on the annotation, e.g. { item, relation } or { after }
}
export type Verdict = { ok: true } | { ok: false; reason: string };
export interface GroundingContext {
  g: CommitGraph; specItems: Set<string>; validTargets: Set<string>; // group:/step:/gap:/question: ids that exist now
  annotations: AnnotationStore; lineCounts: Map<string, number>;
}
export function validateWrite(ctx: GroundingContext, w: WriteRequest): Verdict;
export function suggest(g: CommitGraph, name: string, max?: number): string[]; // "refreshToken in auth/token.ts"
```

**Rules, applied in order. The first failure wins.**
1. **The target exists.**
   - The target must be a graph node (`sym:`, `file:`, `area:` for an existing area dir, `dir:`), an `edge:` whose src and dst both exist, or an id in `validTargets`.
   - Otherwise: `target <id> not found`.
2. **Citations.**
   - There must be at least one citation, except for `group-title`, `step-title` and `narration`, which cite their own items implicitly.
   - Each citation must resolve. A `node` must exist. A `path` must be a file in the commit. Its range must satisfy 1 ≤ startLine ≤ endLine ≤ the file's last line; the last line comes from the max `endLine` of the file's symbols, or a line count passed in. The plan's ruling: pass `lineCounts: Map<path, number>` in the `GroundingContext`, built by the session.
   - Otherwise: `citation <x> not found at <commit7>`.
3. **Backticked identifiers.**
   - Take every `` `token` `` in the text that matches `/^[A-Za-z_$][\w$.]*$/`. Strip `()` before testing.
   - The allowed set is: symbols in the cited nodes' files, the cited nodes' 1-hop neighbours, and the target's own file. A token passes if it equals the `name` or `qualifiedName` of a symbol in that set.
   - **Exists elsewhere in the repo:** reject with `` `X` is in <path>, outside the cited code; cite it ``.
   - **Exists nowhere, but `suggest` finds a name within edit distance 2:** reject with `` `X` not found; did you mean `Y` in <path>? ``.
   - **Otherwise:** pass (prose, keywords, external names).
4. **Links.**
   - `spec-link`: `link.from` must be in `specItems` and `link.to` must be a node. Otherwise `spec item <id> not found` or `node <id> not found`. If `wasRejected` → `previously rejected by the reviewer`.
   - `gap-link`: `target` is a gap id in `validTargets`, and `link.to` must be a node. The same rejected check applies.
   - `entry-point`: the target must be a function or method symbol.

- [ ] **Step 1: Write the failing tests** (on a `makeRepo` fixture with `auth/token.ts` containing `refreshToken` and `other/x.ts` containing `helper`):
  - A description of `refreshToken` citing it, with text ``uses `refreshToken` ``, is ok.
  - Text ``calls `refreshTokn` `` is rejected with exactly `` `refreshTokn` not found; did you mean `refreshToken` in auth/token.ts? ``.
  - Text ``uses `helper` `` while citing only `refreshToken` (no edge between them) is rejected with `` `helper` is in other/x.ts, outside the cited code; cite it ``.
  - Text ``returns `null` over `HTTP` `` is ok.
  - A citation `{path:'auth/token.ts', startLine: 1, endLine: 999}` is rejected with a message containing `not found at`.
  - A spec-link to a missing item gives `spec item S9 not found`. After a reviewer rejection, the same link gives `previously rejected by the reviewer`.
  - An unknown target gives `target sym:nope not found`.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: grounding validator for agent writes`.

---

### Task 3: Review session

**Files:**
- Create: `src/session/session.ts`, `src/session/keys.ts`
- Modify: `src/analysis/analyze.ts` (follow-up: filter collapsed paths out of `findRewrites` input)
- Test: `test/session/session.test.ts`, `test/analysis/analyze.test.ts`

**Interfaces:**
- Consumes: `analyzeStack` (Plan 2), `loadGraph`, `openAnnotations` and `contentHash` (Task 1), `validateWrite` (Task 2).
- Produces:

```ts
export function groupKey(itemIds: string[]): string;                       // 'group:' + sha1(sorted ids joined by '\n').slice(0,12)
export function stepKey(itemIds: string[], range?: { startLine: number; endLine: number }): string; // 'step:' + ... + '@s-e'
export function gapKey(gap: Gap): string;                                  // 'gap:<at>|<name>|<line>'
export interface ReviewSession {
  repo: Repo; store: Store; cfg: Config; analysis: StackAnalysis; head: CommitGraph; base: CommitGraph;
  specPath: string | null; annotations: AnnotationStore; events: EventEmitter; // 'annotation', 'question', 'selection'
  selection: { nodes: string[] } | null;
  lineCounts: Map<string, number>;
  write(w: WriteRequest, author?: 'agent' | 'reviewer'): Verdict & { annotation?: Annotation }; // validate, then save with commit = head.commit, contentHash; emits 'annotation'
  ask(target: string, text: string): Question;          // emits 'question'
  review(id: number, status: 'accepted' | 'rejected'): Annotation;
  groupsView(): (ChangeGroup & { key: string; title: string | null; stale: boolean })[];
  stepsView(): (ReviewStep & { key: string; title: string | null; after: string | null })[];
  specView(): { items: SpecItem[]; links: (SpecLink | (SpecLink & { annotationId: number; relation: 'implements' | 'contradicts' }))[];
                status: Record<string, 'covered' | 'not-touched' | 'possibly-contradicted'>; notInSpec: string[] } | null;
  describe(target: string): { text: string; stale: boolean; author: string } | null;
  close(): void;
}
export function openSession(opts: { repoDir: string; top: string; base?: string; specPath?: string; fetch: boolean; gh: GhRunner; configFile?: string; order?: ReadingOrder }): Promise<ReviewSession>;
```

**Rules:**
- **specView:**
  - It merges the active and accepted `spec-link` annotations into the links, with `trust: 'ai'` and `via: 'symbol'`.
  - An item with an active or accepted `contradicts` link has status `possibly-contradicted`.
  - A node reached by an `implements` link is removed from `notInSpec`.
- **groupsView and stepsView:** take their titles from the latest active `group-title` or `step-title` annotation for that key. A step title annotation stores `data.after`.
- **validTargets:** the group, step, gap and question keys that exist now. Gap keys come from forward `traceFlow` on each changed function, at depth 1.
- **lineCounts:** read from blobs only for files that are cited. The session caches them, filling the cache lazily on first use.
- **Follow-up:** `findRewrites` receives only layers whose changes are filtered by `isCollapsed`.

- [ ] **Step 1: Write the failing tests** on `makeThreeLayerStack` plus a spec file that names a changed symbol:
  - `openSession` returns an analysis with `steps.length > 0`.
  - `groupKey(['b','a']) === groupKey(['a','b'])`.
  - `write` of a valid description emits one `'annotation'` event, and `describe(target)` returns it with `stale: false`.
  - An invalid write returns `{ok:false}` and saves nothing.
  - An agent `spec-link` with `data.relation: 'contradicts'` turns that item's status into `possibly-contradicted`.
  - A `step-title` annotation shows up in `stepsView()` with `title` and `after`.
  - `analyze.test.ts`: a change under a collapsed path appears in no `rewrites`.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: review session joining analysis, annotations and grounding`.

---

### Task 4: `list_pending` and description scope

**Files:**
- Create: `src/session/pending.ts`
- Test: `test/session/pending.test.ts`

**Interfaces:**
- Consumes: `ReviewSession` (Task 3).
- Produces:

```ts
export interface Pending {
  descriptions: string[];   // in-scope targets with no description, or a stale one
  gaps: string[];           // gap keys with no active/accepted gap-link
  questions: number[];      // unanswered question ids
  unlinked: string[];       // notInSpec ids (empty when no spec)
  groups: string[];         // group keys with no title (excluding cosmetic)
  steps: string[];          // step keys with no title
  truncated: boolean;
}
export function listPending(s: ReviewSession, limit?: number): Pending; // default limit 200 per list
export function descriptionScope(s: ReviewSession): string[]; // areas, then changed + neighbour symbols and their files (§5.5); sorted, deduped
```

- [ ] **Step 1: Write the failing tests**
  - On a fresh session, `descriptions` contains every `area:` id and every changed symbol id, and no symbol outside changed and neighbour ids.
  - After a valid description for a changed symbol, that id leaves the list.
  - After the symbol changes in a new commit (re-open the session on the new top), it is listed again because the description is stale.
  - An asked question is listed until it is answered.
  - With `limit: 1`, each list has at most 1 entry and `truncated` is true.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: pending work list with description scope`.

---

### Task 5: MCP server with read tools

**Files:**
- Modify: `package.json`, `package-lock.json` (add the SDK and zod at exact versions)
- Create: `src/mcp/server.ts`, `src/mcp/read-tools.ts`, `src/mcp/format.ts`
- Test: `test/mcp/read-tools.test.ts`

**Interfaces:**
- Consumes: `ReviewSession`, `listPending`, `traceFlow`, `addClues`, `readLocalFlow`, `entryPaths`, `testEvidence`, `neighbours`.
- Produces:

```ts
export function createMcpServer(s: ReviewSession): McpServer; // registers read tools (this task), write tools + prompts (Task 6)
export function jsonResult(value: unknown): { content: { type: 'text'; text: string }[] };
export function capList<T>(items: T[], limit: number): { items: T[]; truncated: boolean };
```

**Read tools.** Names follow §7.6. All inputs are zod schemas. Every list takes `limit`, which defaults to 200.

| Tool | Input | Output (JSON) |
|---|---|---|
| `get_stack` | — | base, notes, layers (index, branch, pr, change counts by kind), steps with titles |
| `get_overview` | `limit?` | areas with description and stale flag, areaEdges, changed count |
| `get_node` | `id` | symbol/file facts, description, tone (`changed`/`neighbour`/`faded`), risks, testedBy |
| `get_source` | `id` or `path`+`startLine`+`endLine` | `{ path, startLine, endLine, code }` with lines prefixed `N\| ` |
| `get_neighbors` | `id`, `hops?` (default 1) | ids with hop and edge kinds |
| `search_symbols` | `query`, `limit?` | symbols whose name or qualifiedName contains the query (case-insensitive); exact matches first |
| `trace_flow` | `id`, `direction`, `depth?` | `FlowPath` with clues and gap keys, plus `local` (`readLocalFlow` of the start, if it is a function) |
| `get_spec` | — | `specView()` or `{ spec: null }` |
| `get_selection` | — | `s.selection` |
| `list_pending` | `limit?` | `Pending` |
| `get_change_groups` | — | `groupsView()` and `stepsView()` |
| `get_entry_paths` | `id`, `max?` | `EntryPath[]` |
| `get_tests_for` | `id` | the test units that reach `id`, `trust: 'likely'` |

An unknown id returns `isError: true` with `not found: <id>`.

- [ ] **Step 1: Write the failing tests**
  - Use the SDK `Client` connected through `InMemoryTransport.createLinkedPair()` to `createMcpServer(session)` on the three-layer fixture.
  - `listTools` includes every name above.
  - `get_stack` has 3 layers.
  - `get_source` on a changed symbol returns code whose first line starts with `<startLine>| `.
  - `search_symbols` with `limit: 1` returns 1 item and `truncated: true` when more match.
  - `get_node('sym:nope')` returns `isError: true`.
  - `trace_flow` returns `nodes[0] === id`.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Install the dependencies (pinned) and implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: MCP server with read tools`.

---

### Task 6: MCP write tools and prompts

**Files:**
- Create: `src/mcp/write-tools.ts`, `src/mcp/prompts.ts`
- Modify: `src/mcp/server.ts`
- Test: `test/mcp/write-tools.test.ts`

**Interfaces:**
- Consumes: `ReviewSession.write`, `groupKey`, `stepKey` and `gapKey` (Task 3), `validateWrite` (Task 2).

**Write tools.** Each one calls `s.write` and returns `{ ok: true, id }`, or `isError: true` with the validator's reason as the text.

| Tool | Input | Annotation |
|---|---|---|
| `set_description` | `target`, `text`, `citations` | `description` |
| `set_edge_label` | `src`, `dst`, `text`, `citations` | `edge-label`, target `edge:<src>-><dst>` |
| `propose_spec_link` | `item`, `node`, `relation` (`implements`/`contradicts`), `reason`, `citations` | `spec-link`, target `node`, `data {item, relation}` |
| `propose_gap_link` | `gap`, `to`, `evidence`, `citations` | `gap-link`, target `gap`, `data {to}` |
| `answer_question` | `question` (number), `text`, `citations` | `answer`, target `question:<n>` |
| `narrate_path_step` | `step` (step key), `text` | `narration` |
| `name_change_group` | `group` (group key), `title` | `group-title` |
| `set_step_title` | `step`, `title`, `after` | `step-title`, `data {after}` |
| `propose_entry_point` | `id`, `reason`, `citations` | `entry-point` |

**Prompts (§7.6).** Each returns a user message with exact instructions to call the tools in order.
- `prep_stack_for_review`:
  1. `get_stack`
  2. `list_pending`
  3. for each step, `get_source` of its items, then `set_step_title`
  4. `name_change_group` for each group
  5. `set_description` for pending descriptions
  6. `propose_spec_link` for unlinked changes
- `fill_in_the_gaps`: `list_pending`, then handle each list.
- `answer_my_review_questions`: `list_pending.questions`, then for each, `get_node`/`get_source`, then `answer_question`.
- Every prompt text includes: "Cite every node you mention; backtick code names; never guess. If a write is rejected, read the reason and retry."

- [ ] **Step 1: Write the failing tests** (InMemory client on the fixture session)
  - `set_description` with a valid citation gives `ok`. Then `get_node` shows the description.
  - `set_description` with a misspelt backticked name gives `isError` and the "did you mean" text.
  - `name_change_group` with an unknown key gives `isError` with `target group:... not found`.
  - `set_step_title` on the first step's key, then `get_change_groups`, shows the title.
  - `answer_question` for a question asked through `session.ask` gives `ok`, and `list_pending.questions` becomes empty.
  - `listPrompts` has the 3 prompt names. `getPrompt('prep_stack_for_review')` text contains `set_step_title`.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: MCP write tools with grounding and review prompts`.

---

### Task 7: Local HTTP server with token, and the `serve` command

**Files:**
- Create: `src/server/http.ts`, `src/server/info.ts`
- Modify: `src/cli/main.ts`
- Test: `test/server/http.test.ts`

**Interfaces:**
- Produces:

```ts
export interface RunningServer { url: string; token: string; port: number; close(): Promise<void> }
export function startServer(s: ReviewSession, opts?: { port?: number; token?: string }): Promise<RunningServer>; // 127.0.0.1 only; random 32-hex token
export function writeServerInfo(repoDir: string, info: { url: string; token: string; pid: number }): Promise<string>; // <store dir>/server.json, mode 0600
export function readServerInfo(repoDir: string): Promise<{ url: string; token: string; pid: number } | null>;
```

**Routes:**
- `POST/GET/DELETE /mcp` use the SDK's Streamable HTTP server transport in stateful mode. Each MCP session id maps to its own transport, connected to a fresh `createMcpServer(s)`. The `ReviewSession` itself is shared.
- `GET /health` returns `{ok:true}`, with no token needed.
- Plan 4 adds more routes. Keep a small router, `routes: Map<string, handler>`, that Plan 4 can extend through an exported `addRoute(method, path, handler)`.

**Security:**
- **Token:** a missing or wrong bearer token on `/mcp` gives 401.
- **Origin:** an `Origin` header that is present and not `http://127.0.0.1:<port>` or `http://localhost:<port>` gives 403.
- **Host:** a `Host` header that is not `127.0.0.1:<port>` or `localhost:<port>` gives 403. This blocks DNS rebinding.

**CLI:** `serve <top> [--base b] [--spec file] [--config file] [--no-fetch] [--port n] [--repo dir]` does the following:
- opens the session and starts the server;
- writes the server info;
- prints `review-canvas serving <url>` and `MCP: <url>/mcp  token: <token>`;
- keeps running until SIGINT, then closes everything and deletes `server.json`.

- [ ] **Step 1: Write the failing tests**
  - `startServer` on the fixture session, then an SDK `Client` with `StreamableHTTPClientTransport` and the bearer header, can call `get_stack`.
  - No token gives 401. Header `Origin: http://evil.example` gives 403. `Host: evil.example` gives 403.
  - `/health` gives 200.
  - The server listens on `127.0.0.1` (check `server.address().address`).
  - `writeServerInfo`, then `readServerInfo`, round-trips, and the file mode is `0o600`.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Commit** with message `feat: localhost MCP server with session token and serve command`.

---

### Task 8: stdio launcher, `ask` command, end-to-end check

**Files:**
- Create: `src/mcp/stdio-bridge.ts`
- Modify: `src/cli/main.ts`
- Test: `test/mcp/stdio-bridge.test.ts`, `test/cli/serve.test.ts`

**Interfaces:**
- Produces:

```ts
export function bridgeStdio(info: { url: string; token: string }): Promise<void>; // StdioServerTransport <-> StreamableHTTPClientTransport, raw JSON-RPC both ways; exits when either side closes
```

**CLI commands:**
- `mcp [--repo dir]` reads `server.json` and bridges stdio to it. If no server is running, it exits 1 with `error: no review-canvas server running in this repo; run review-canvas serve first`.
- `ask <target> <question...> [--repo dir]` posts to `POST /api/questions` on the running server. This route is added here, needs the token, takes `{target, text}`, and returns the `Question`. It prints the question id. This route is how questions are asked until Plan 4's UI exists.

- [ ] **Step 1: Write the failing tests**
  - **Bridge:** start a server in-process, then run `bridgeStdio` against it through an SDK `Client` over a `StdioClientTransport` that spawns `node bin/review-canvas.mjs mcp --repo <fixture>`. The fixture's `server.json` points at the in-process server. `listTools` works through the bridge.
  - **No server:** `node bin/review-canvas.mjs mcp --repo <fixture>` exits 1 with the exact message above.
  - **serve:** spawn `serve <top> --no-fetch --port 0 --repo <fixture>` with `REVIEW_CANVAS_GH=/usr/bin/false` and a temp `REVIEW_CANVAS_HOME`. Wait for the `MCP:` line. `ask <changed symbol id> "why?"` prints an id, and `list_pending` (over HTTP) shows that question. Then SIGINT; the process exits 0 and `server.json` is gone.

- [ ] **Step 2: Run them and confirm they fail**

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all tests and the typecheck, and confirm they pass**

- [ ] **Step 5: Real-repo check**
  - On `/path/to/sample-repo`, branch `feature-branch`, run `serve feature-branch --no-fetch` with a scratch `REVIEW_CANVAS_HOME`.
  - Connect a client and call `get_stack`, `list_pending` and `get_overview`.
  - Record the start-up time and the size of each response. Never modify that repo.

- [ ] **Step 6: Commit** with message `feat: stdio MCP launcher and ask command`.
