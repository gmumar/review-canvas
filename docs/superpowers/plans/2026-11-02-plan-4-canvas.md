# Plan 4: Server API and Canvas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One command (`review-canvas serve <top>`) opens a local web page. It shows the stack on an infinite canvas, from areas down to line diffs, with three tones, stack layers, the spec panel, flow highlight, the reading path, bite-sized step-through, the understanding aids, and live updates from agent writes.

**Architecture:**
- **Server:** the Plan 3 HTTP server gains a JSON API under `/api/` and a server-sent-events stream for live updates. It also serves a static bundle from `dist/web/`.
- **Browser:** a React + React Flow (`@xyflow/react`) app in `web/`, bundled by esbuild. It never loads anything from the network.
- **Graph view:** the server builds a clustered view for the current expansion state, at most 2,000 elements (§7.7). The browser lays it out with ELK.
- **Testing:** UI logic sits in pure modules that vitest tests. React components get a build and serve smoke test, and the user tests them by hand.

**Tech Stack:**
- Existing: Node 24, TypeScript 5.9, vitest.
- New runtime dependencies, at exact pinned versions: `react`, `react-dom`, `@xyflow/react`, `elkjs`, `diff`, `highlight.js`.
- New dev dependencies, at exact pinned versions: `esbuild`, `@types/react`, `@types/react-dom`, `@types/diff` (if `diff` ships no types).
- Pick each version with `npm view <pkg> version`, and use the newest stable.

**Spec:** `docs/superpowers/specs/2026-10-30-visual-review-canvas-design.md`: §3 (offline, form), §7.7, §8.1–§8.6, §8.7 (questions UI only), §8.8 aids 1, 2, 3 and 5 (UI), §8.9 (step-through), §10. Follow-ups: `docs/superpowers/plans/2026-11-02-plan-3-followups.md` ("Needed by Plan 4").

## Global Constraints

- Prefix every shell command with `export PATH="$HOME/.nvm/versions/node/v24.16.0/bin:$PATH";`
- **Server code (`src/`):**
  - Node type stripping, so use only erasable syntax.
  - Relative imports end in `.ts`, and type-only imports use `import type`.
- **Web code (`web/`):**
  - TSX bundled by esbuild into `dist/web/` (git-ignored).
  - Typechecked by a separate `tsconfig.web.json` (`jsx: react-jsx`, `lib: dom`), run as part of `npm run typecheck`.
- **Offline (§3):**
  - The page loads only same-origin assets: no CDN, no web fonts from the network, no external URLs.
  - All CSS is bundled.
- **API security:**
  - Every `/api/*` route requires the bearer token and passes the Plan 3 Host and Origin checks.
  - `GET /` and the static files need no token. They pass the Host check.
  - `index.html` is served with `<meta name="rc-token" content="<token>">` injected. The browser reads the token from there. A cross-origin page cannot read it.
- **Element cap (§7.7, §10):** a graph view response holds at most 2,000 nodes plus edges.
- **Trust styles (§5.1):** `certain` is a solid line, `likely` is dashed, and `ai` is dotted with an "AI" badge. AI text is always labelled.
- **Tones (§8.2):**
  - Changed nodes are coloured by PR layer.
  - Neighbours are clear but uncoloured.
  - Everything else is faded, at 35% opacity.
- **Tests:** the network is used only for localhost, and `REVIEW_CANVAS_GH=/usr/bin/false`.
- `npm test` and `npm run typecheck` pass at the end of every task.
- Work on branch `plan-4-canvas`, created from `main`.
- Commit messages end with a `Co-Authored-By:` line naming the model that wrote the commit.

## Review Focus

1. **Large repos.** A view that would exceed 2,000 elements collapses the least relevant expanded parts first, and sets `truncated: true`. It never sends more than the cap. Pinned in Task 2.
2. **Removed symbols.** Diffs, node details and traces for a symbol deleted by the stack still work, by reading from the base. Pinned in Task 3.
3. **No spec, no tests, no AI annotations yet.** Every panel renders an empty state, not an error, and every API returns a well-formed empty result. Pinned in Tasks 3 and 4.
4. **A bad or missing token in the browser.** The page shows "Not authorised — restart review-canvas serve", rather than a blank screen. Pinned in Task 4.
5. **Live updates while the page is open.** An agent write appears without a reload, and a dropped event stream reconnects. Pinned in Task 8.

---

### Task 1: Server preparation (Plan 3 follow-ups)

**Files:**
- Modify: `src/server/http.ts`, `src/server/questions-route.ts`, `src/session/session.ts`, `src/analysis/areas.ts`, `src/mcp/read-tools.ts`
- Create: `src/server/util.ts`
- Test: `test/server/http.test.ts`, `test/session/session.test.ts`, `test/analysis/areas.test.ts`, `test/mcp/read-tools.test.ts`

**Interfaces:**
- Produces:

```ts
// util.ts
export function authorized(req: IncomingMessage, token: string): boolean;              // timingSafeEqual bearer check
export function readJson(req: IncomingMessage, maxBytes?: number): Promise<unknown>;   // default 1 MiB; over → throws 'body too large'
export function sendJson(res: ServerResponse, status: number, value: unknown): void;
// http.ts
export function addRoute(method: string, pattern: string, handler: RouteHandler, opts?: { auth?: boolean }): void;
// `pattern` may end in `/*`; the rest is ctx.params.rest. Routes are looked up live (no copy at start). auth defaults to true.
// RouteContext gains: params: { rest?: string }; url: URL.
export function addStatic(handler: RouteHandler): void; // fallback for GET when no route matches (used by Task 4)
// questions-route.ts
export function registerQuestionRoute(): void;   // idempotent; replaces the side-effect import
// session.ts
select(nodes: string[]): void;                    // sets selection, emits 'selection'
review(...)                                        // now also emits 'annotation'
annotationsFor(target: string): (Annotation & { stale: boolean })[]; // active + accepted, any kind
// events: setMaxListeners(100)
```

**Rules:**
- **Route lookup order:** exact match first, then the longest `/*` prefix.
- **401 response:** auth routes without the token return 401 JSON `{error:'unauthorised'}`.
- **`buildAreas`:** when the root would be a single area and it has subdirectories with at least `minFiles` files, split the root one level anyway (ruling Y).
- **Description fixes:** fix the `get_change_groups` text so it shows the real limit, and fix the `limitArg` default text (ruling Z).

- [ ] **Step 1: Write the failing tests**
  - A `/*` route receives `params.rest`.
  - A route added after `startServer` is reachable.
  - A route with `auth:false` needs no token.
  - `readJson` over the limit throws `body too large`.
  - `select` emits `'selection'`, and `review` emits `'annotation'`.
  - `annotationsFor` returns a description with `stale`.
  - `buildAreas` on 3 dirs × 10 files with root count < 150 gives one area per dir.
  - The `get_change_groups` description contains `50`.

- [ ] **Step 2: Run them and confirm they fail.** Step 3: Implement. Step 4: Run all tests and the typecheck. Step 5: Commit with message `refactor: server helpers, live routes, session events for the canvas`.

---

### Task 2: Graph view API and layout spike

**Files:**
- Create: `src/view/graph-view.ts`, `scripts/spike-layout.mjs`, `docs/superpowers/plans/2026-11-02-plan-4-spike.md` (results)
- Modify: `package.json` (add `elkjs`)
- Test: `test/view/graph-view.test.ts`

**Interfaces:**
- Consumes: `ReviewSession` (analysis, head, base, annotations), `areaOf`, `neighbours`, `isCollapsed`.
- Produces:

```ts
export type LayerMode = { kind: 'stack' } | { kind: 'one'; layer: number } | { kind: 'upTo'; layer: number };
export interface ViewNode {
  id: string; kind: 'area' | 'file' | 'symbol'; label: string; parent: string | null; // area for files, file for symbols
  tone: 'changed' | 'neighbour' | 'faded'; layers: number[]; changeKind?: string;
  description?: { text: string; stale: boolean }; risks: number; childCount: number; expanded: boolean;
}
export interface ViewEdge { id: string; src: string; dst: string; kind: 'calls' | 'references' | 'imports'; trust: Trust; count: number; label?: string }
export interface GraphView { nodes: ViewNode[]; edges: ViewEdge[]; truncated: boolean }
export function buildView(s: ReviewSession, opts: { expand: string[]; layers: LayerMode }): GraphView;
```

**Rules:**
- **Level 1 (nothing expanded):** every area is a node, and edges are `areaEdges`. Aggregate them, with `count` = calls + references + imports and `kind` = the dominant kind.
- **Initial view (§8.2):** the areas that hold changed nodes are always expanded.
- **Expanding an area** shows its files. Files that hold changed or neighbour symbols are expanded too, and show those symbols (level 2). Faded files show as file nodes only.
- **Expanding a file** shows all its symbols.
- **Edges** between visible nodes come from real graph edges, rolled up to the nearest visible ancestor. Self-loops are dropped, and duplicates are merged with a `count`. The trust is the weakest member's trust.
- **Edge labels:** a symbol-to-symbol call edge with an `edge-label` annotation gets `label`.
- **Tone:**
  - `changed`: ids changed in the selected layers (`LayerMode`).
  - `neighbour`: within `cfg.neighbourHops` of a changed id.
  - `faded`: everything else.
  - An area or file takes the strongest tone among its children.
- **Collapsed paths (`cfg.collapsed`)** show as one file node with `label` `<n> generated/vendored files` inside their area, and are never expanded.
- **Cap:** if nodes + edges > 2000:
  - Collapse expanded faded files first, then expanded neighbour-only areas.
  - Then drop faded nodes' edges.
  - Set `truncated: true`.
  - Never drop changed nodes.

**Spike (`scripts/spike-layout.mjs`):**
- Build views for two repos:
  - the real repo `/path/to/sample-repo`, branch `feature-branch`, with a scratch `REVIEW_CANVAS_HOME`;
  - a synthetic repo of about 4k files, generated in the scratchpad from `node_modules` sources plus a fake stack.
- Run ELK layered layout in Node on each view: `algorithm: 'layered'`, hierarchical, so areas and files are compound nodes.
- Record into the spike doc: element counts, JSON size, and layout time.
- Target: layout under 1.5 s for a 2,000-element view. If it is slower, record it and set `elk.layered.thoroughness: 1`, then re-measure.
- The spike doc ends with the layout options to use in Task 5.

- [ ] **Step 1: Write the failing tests** on `makeThreeLayerStack`:
  - With no expansion, every changed node's area is expanded, and changed symbols appear with `tone:'changed'` and their `layers`.
  - With `{kind:'one', layer: 0}`, symbols changed only in layer 1 are not `changed`.
  - Edges never repeat an `(src,dst,kind)` triple, and never point at a node that isn't visible.
  - **Cap test:** a hand-built session with 3,000 faded files expanded gives `nodes + edges <= 2000`, `truncated: true`, and every changed node still present.
  - A collapsed path shows as a single `generated/vendored` file node.

- [ ] **Step 2: Run them and confirm they fail.** Step 3: Implement, run the spike, and write the spike doc. Step 4: Run all tests and the typecheck. Step 5: Commit with message `feat: clustered graph view with element cap; layout spike`.

---

### Task 3: Detail and action APIs, live events

**Files:**
- Create: `src/server/api.ts`, `src/view/diff.ts`
- Modify: `src/cli/main.ts` (call `registerApi()` before `startServer`), `package.json` (`diff`)
- Test: `test/server/api.test.ts`, `test/view/diff.test.ts`

**Interfaces:**
- Produces: `export function registerApi(): void`. Every route is token-protected and returns JSON.

| Route | Returns |
|---|---|
| `GET /api/stack` | base, source, notes, layers (index, branch, pr {number,title,url}, counts by change kind), steps count |
| `GET /api/view?expand=a,b&layers=stack\|one:N\|upto:N` | `GraphView` |
| `GET /api/node/*` | node facts, plus `at: 'head'\|'base'`, tone, description(s) via `annotationsFor`, risks, `testedBy`, spec items linking it, groups/steps containing it, questions on it |
| `GET /api/diff/*` | `SymbolDiff` (below) |
| `GET /api/spec` | `specView()` or `{ spec: null }` |
| `GET /api/groups` | `{ groups: groupsView(), steps: stepsView() }` |
| `GET /api/reading?order=steps\|spec\|tests-first\|by-pr` | `ReadingStep[]` (recomputed for that order) with narration annotations attached |
| `GET /api/trace?id=&dir=forward\|backward&before=0\|1` | `FlowPath` with clues. With `before=1`: `{ before, after, diff }` (Plan 2 `compareFlows`) |
| `GET /api/paths/*` | `EntryPath[]` (`cfg.maxEntryPaths`) |
| `GET /api/tests/*` | test units reaching the id, `trust:'likely'` |
| `POST /api/select` | `{nodes}` sets `session.select` and returns `{ok:true}` |
| `POST /api/review` | `{id, status}` calls `session.review` and returns the annotation |
| `GET /api/events` | `text/event-stream`. Each session event is `event: <name>\ndata: <json>\n\n`. A `: ping` comment every 15 s. Listeners are removed on close. |

```ts
// diff.ts
export interface DiffLine { kind: 'same' | 'add' | 'del'; base?: number; head?: number; text: string }
export interface SymbolDiff { id: string; path: string; basePath?: string; lang: string | null; kind: string; lines: DiffLine[]; formatOnly: boolean }
export function symbolDiff(s: ReviewSession, id: string): Promise<SymbolDiff>; // base text vs head text of the symbol (via SymbolChange baseId/basePath); added → all add; removed → all del
```

- **Errors:** an unknown id returns 404 `{error:'not found: <id>'}`.
- **Removed symbols:** these read from the base (Review Focus 2).

- [ ] **Step 1: Write the failing tests** using real HTTP against `startServer` on the fixture session:
  - Each GET returns 200 with the expected top-level keys.
  - No token gives 401.
  - `/api/diff/<modified id>` has at least one `add` and one `del` line.
  - `/api/diff/<removed id>` is all `del`.
  - `/api/spec` with no spec gives `{spec:null}`.
  - `POST /api/select` produces one `selection` event on `/api/events`; read the stream with fetch.
  - `/api/trace?before=1` has a `diff`.

- [ ] **Step 2: Run them and confirm they fail.** Step 3: Implement. Step 4: Run all tests and the typecheck. Step 5: Commit with message `feat: canvas API routes and live event stream`.

---

### Task 4: Web build and app shell

**Files:**
- Create:
  - `web/index.html`, `web/main.tsx`, `web/app.tsx`, `web/api.ts`, `web/events.ts`, `web/styles.css`
  - `scripts/build-web.mjs`, `tsconfig.web.json`
  - `src/server/static.ts`
- Modify:
  - `package.json`: dependencies; scripts `build:web`; `typecheck` runs both tsconfigs; `test` runs `build:web` first via `pretest`.
  - `.gitignore` (`dist/`)
  - `src/cli/main.ts`: `serve` calls `registerStatic()`, and builds the web bundle if `dist/web/index.html` is missing.
- Test: `test/server/static.test.ts`, `test/web/api.test.ts`

**Interfaces:**
- **`scripts/build-web.mjs`:**
  - esbuild bundles `web/main.tsx` into `dist/web/app.js`, with `bundle`, `minify`, `sourcemap: 'linked'`, `format: 'esm'` and `loader {'.css':'css'}`.
  - It copies `web/index.html`, and writes `dist/web/app.css`.
- **`src/server/static.ts`:** `registerStatic(distDir?)`, implemented with `addStatic`.
  - `GET /` serves `index.html`, with the token meta injected before `</head>`.
  - Other paths serve files from `dist/web` with the right content type.
  - Path traversal returns 404.
- **`web/api.ts`:**
  - `token()` reads the meta.
  - `api<T>(path, init?)` adds the bearer header and throws `ApiError(status)`.
  - Exports typed calls for every route in Task 3. Request and response types come from shared type-only imports of `src/` files; esbuild strips types.
- **`web/events.ts`:**
  - `subscribe(onEvent)` uses fetch streaming on `/api/events` with the bearer header.
  - It parses SSE and reconnects with backoff of 1 s, 2 s, 5 s, then a maximum of 10 s.
  - It returns `unsubscribe`.
- **`web/app.tsx` shell layout:**
  - top bar: stack name, layer selector, reading order selector, step-through toggle;
  - left panel: spec, then groups/steps, then reading path, with tabs;
  - centre: canvas;
  - right panel: node detail and diff;
  - placeholders for the components that Tasks 5–8 fill.
  - **On a 401 from `/api/stack`,** it renders exactly `Not authorised — restart review-canvas serve`.

- [ ] **Step 1: Write the failing tests**
  - `static.test.ts`:
    - `GET /` contains `<div id="root">` and `name="rc-token" content="<token>"`.
    - `GET /app.js` returns 200 `text/javascript`.
    - `GET /../package.json` returns 404.
    - A wrong Host gives 403.
  - `web/api.test.ts`, under vitest jsdom or a plain unit test with a stubbed `fetch` and `document`:
    - `api('/api/stack')` sends `Authorization: Bearer <meta token>`.
    - The SSE parser splits two events across chunk boundaries correctly.
  - **Offline check:** the built `dist/web/app.js` and `index.html` contain no `http://` or `https://` URLs other than `localhost`/`127.0.0.1`. Assert this with a regex, allowing licence comments, which are stripped by `legalComments: 'none'`.

- [ ] **Step 2: Run them and confirm they fail.** Step 3: Implement. Step 4: Run all tests and the typecheck, then run `npm run build:web`. Step 5: Commit with message `feat: web bundle, static serving with token, app shell`.

---

### Task 5: Canvas: zoom levels, tones, layers

**Files:**
- Create: `web/canvas/elements.ts`, `web/canvas/layout.ts`, `web/canvas/Canvas.tsx`, `web/canvas/nodes.tsx`, `web/canvas/edges.tsx`
- Test: `test/web/elements.test.ts`, `test/web/layout.test.ts`

**Interfaces:**

```ts
// elements.ts (pure)
export const LAYER_COLOURS: string[]; // 10 distinct colours, colour-blind-safe order
export function levelForZoom(zoom: number): 1 | 2 | 3; // <0.35 → 1, <0.9 → 2, else 3
export function edgeStyle(trust: Trust): { strokeDasharray?: string; badge?: 'AI' }; // certain solid, likely '6 4', ai '2 3' + badge
export function visibleEdges(view: GraphView, level: 1 | 2 | 3, focus: Set<string>): ViewEdge[]; // §8.3: level 1 all area edges; level 2 only edges touching changed nodes or focus; level 3 all
export function toFlow(view: GraphView, positions: Map<string, { x: number; y: number; w: number; h: number }>, state: { level: 1|2|3; focus: Set<string>; dim: Set<string> | null }): { nodes: FlowNode[]; edges: FlowEdge[] };
// layout.ts
export function layout(view: GraphView): Promise<Map<string, { x: number; y: number; w: number; h: number }>>; // elkjs (bundled worker-less), options from the spike doc; areas/files as compound nodes
```

**Canvas behaviour:**
- **React Flow** with `onlyRenderVisibleElements`, plus a minimap and controls.
- **Expanding:** double-clicking an area or file expands it by re-fetching `/api/view?expand=...`. Collapse via the node's button.
- **Selecting:** clicking a node selects it, posts `/api/select`, and opens the right panel.
- **Layer selector:** changes `layers` and re-fetches the view.
- **Opening view:** the canvas opens fitted to the changed nodes (§8.2).
- **Faded nodes** render at 0.35 opacity.
- **Node labels:** areas show their description line, or "needs description" when they have none or it is stale. Changed symbols show a coloured layer band, and a risk dot when `risks > 0`.

- [ ] **Step 1: Write the failing tests**
  - `levelForZoom` boundaries: 0.34 → 1, 0.35 → 2, 0.89 → 2, 0.9 → 3.
  - `edgeStyle` values.
  - `visibleEdges` at level 2 hides an edge between two faded nodes and shows a changed–neighbour edge.
  - `toFlow` puts dimmed nodes at opacity 0.15 and faded nodes at 0.35, and sets compound parents with `parentId`.
  - `layout` on a 3-area view returns a position for every node, and a child lies inside its parent's box.

- [ ] **Step 2: Run them and confirm they fail.** Step 3: Implement. Step 4: Run all tests and the typecheck. Step 5: Commit with message `feat: canvas with zoom levels, tones and stack layers`.

---

### Task 6: Node panel, line diff, spec panel, questions

**Files:**
- Create: `web/panels/NodePanel.tsx`, `web/panels/DiffView.tsx`, `web/panels/SpecPanel.tsx`, `web/panels/highlight.ts`, `web/panels/spec-state.ts`
- Modify: `package.json` (`highlight.js`)
- Test: `test/web/spec-state.test.ts`, `test/web/highlight.test.ts`

**Behaviour:**
- **NodePanel** shows:
  - name, path:lines, tone and layers;
  - the description, labelled "AI", with a stale marker and a "needs description" placeholder;
  - risks as small chips;
  - "tested by" (likely);
  - spec items, groups and steps;
  - questions with their answers, labelled "AI";
  - an "Ask the agent" box that posts to `/api/questions`;
  - "Open diff" for symbols.
- **DiffView:**
  - Unified line diff from `/api/diff`, with base/head line numbers.
  - Syntax highlighting through `highlight.js/lib/core`, with only python, javascript, typescript, go, rust, java and c registered.
  - Format-only diffs are collapsed behind "format-only change — show".
- **SpecPanel:**
  - Items are nested by `parent`, with a status chip: covered, not touched, or possibly contradicted. A "Not in spec" list follows.
  - Clicking an item sets the canvas `dim` to everything except its linked nodes. Clicking a node highlights its spec items.
  - AI links show "AI" plus accept and reject buttons that post to `/api/review`.
  - With no spec, it shows "No spec loaded — pass --spec <file>".

```ts
// spec-state.ts (pure)
export function specTree(items: SpecItem[]): { id: string; depth: number; item: SpecItem }[]; // document order with depth
export function linkedNodes(spec: SpecViewDto, itemId: string): Set<string>; // item and its descendants' link targets
export function itemsForNode(spec: SpecViewDto, nodeId: string): string[];
// highlight.ts
export function languageFor(path: string): string | null; // by extension, same map as src/lang/registry.ts
export function highlightLine(text: string, lang: string | null): string; // escaped HTML
```

- [ ] **Step 1: Write the failing tests**
  - `specTree` depths for the Plan 2 parse fixture.
  - `linkedNodes` includes a child item's link.
  - `itemsForNode` covers the reverse direction.
  - `languageFor('a.rs') === 'rust'`.
  - `highlightLine('<b>', null)` escapes to `&lt;b&gt;`.

- [ ] **Step 2: Run them and confirm they fail.** Step 3: Implement. Step 4: Run all tests and the typecheck. Step 5: Commit with message `feat: node panel, syntax-highlighted line diff, spec panel, questions`.

---

### Task 7: Flow highlight, before/after, entry paths, tests

**Files:**
- Create: `web/flow/flow-state.ts`, `web/flow/FlowControls.tsx`, `web/panels/PathsPanel.tsx`
- Test: `test/web/flow-state.test.ts`

**Behaviour:**
- **Flow controls** on a selected symbol: trace forward, trace backward, and a before/after toggle (§8.5, §8.8 aid 1).
- **Trace display:**
  - The traced path lights up and everything else dims.
  - Gaps show as broken links with a "needs agent" marker. Gap links that the agent filled show as dotted "AI" edges.
  - If a path node isn't visible, the view is re-fetched with the needed areas and files expanded.
- **Before/after overlay:** `removed` nodes and edges are dashed red, `added` are solid green, and `same` are neutral.
- **PathsPanel** ("How do you get here", aid 3):
  - Lists the entry paths as clickable chains. Clicking one highlights that path.
  - A path through a faded area collapses to the area name.
  - It also lists the "Tested by" units, marked likely, or "No test reaches this".

```ts
// flow-state.ts (pure)
export function expansionFor(view: GraphView, ids: string[], s: { fileOf(id: string): string; areaOf(path: string): string }): string[]; // expand list needed to show ids
export function flowHighlight(path: FlowPathDto): { nodes: Set<string>; edges: Set<string>; gaps: { at: string; key: string }[] };
export function overlayClass(state: 'added' | 'removed' | 'same'): string;
export function collapsePath(nodes: string[], visible: Set<string>, areaOf: (id: string) => string): string[]; // consecutive hidden nodes → their area id once
```

- [ ] **Step 1: Write the failing tests**
  - `expansionFor` returns the area and file for a hidden symbol.
  - `flowHighlight` edge keys match the `ViewEdge` ids format (`src->dst:kind`).
  - `collapsePath(['a','x1','x2','b'], {a,b}, ...)` gives `['a','area:x','b']`.

- [ ] **Step 2: Run them and confirm they fail.** Step 3: Implement. Step 4: Run all tests and the typecheck. Step 5: Commit with message `feat: flow highlight, before/after overlay, entry paths and tests panel`.

---

### Task 8: Groups, steps, step-through, reading path, live updates

**Files:**
- Create: `web/panels/GroupsPanel.tsx`, `web/panels/ReadingPanel.tsx`, `web/steps/step-state.ts`, `web/live.ts`
- Test: `test/web/step-state.test.ts`, `test/web/live.test.ts`

**Behaviour:**
- **GroupsPanel:**
  - Groups appear with their AI title, or their class until one exists. Mechanical groups show "×N".
  - Each group's steps show the AI title and "after this step…" line, or the item names until those exist.
  - Clicking a group outlines its nodes on the canvas (§8.8 aid 2).
- **Step-through mode (§8.9):**
  - It shows one step at a time. Everything else is dimmed, and the canvas is fitted to the step.
  - It shows "step 3 of 7", with prev/next controls and the arrow keys.
  - A sub-step opens its symbol's diff at `range`.
  - "Seen" ticks per step are saved in `localStorage`, keyed by head sha. Plan 5 moves them to the store.
- **ReadingPanel:** lists the reading path for the chosen order (§8.6), with narration labelled "AI". Clicking an entry focuses its node and step.
- **Live updates:**
  - `annotation`, `question` and `selection` events update the open panels, and the view's descriptions and labels, without a reload.
  - A small "live" dot shows the connection state.

```ts
// step-state.ts (pure)
export interface StepState { steps: StepDto[]; index: number }
export function stepLabel(s: StepState): string;            // 'step 3 of 7'
export function move(s: StepState, delta: number): StepState; // clamps
export function stepFocus(step: StepDto): Set<string>;       // its items
export function seenKey(headSha: string): string;            // 'rc-seen:<sha>'
// live.ts (pure reducer)
export function applyEvent(state: LiveState, ev: { event: string; data: unknown }): LiveState; // annotation → replace by target+kind; question → append; selection → set
```

- [ ] **Step 1: Write the failing tests**
  - `stepLabel({steps: 7 items, index: 2}) === 'step 3 of 7'`.
  - `move` clamps at both ends.
  - `applyEvent` with an `annotation` event replaces an older description for the same target.
  - A `question` event appends.

- [ ] **Step 2: Run them and confirm they fail.** Step 3: Implement. Step 4: Run all tests and the typecheck. Step 5: Commit with message `feat: change groups, step-through mode, reading path and live updates`.

---

### Task 9: `serve` opens the browser; end-to-end check; README

**Files:**
- Modify: `src/cli/main.ts`
- Create: `README.md` (usage)
- Test: `test/cli/serve.test.ts`

**Rules:**
- **Opening the page (§3 "Form"):** `serve` opens `<url>/` in the default browser after start-up, using `open` on macOS, `xdg-open` on Linux and `start` on Windows. `--no-open` disables it, and so does the env var `REVIEW_CANVAS_NO_OPEN=1`, which tests set.
- **Printed line:** `serve` prints `review-canvas: open <url>/`.
- **README** content:
  - install;
  - `review-canvas serve <top-branch> [--spec spec.md]`;
  - connecting an agent: `review-canvas mcp`, plus an example MCP client config for Claude Code (`claude mcp add review-canvas -- review-canvas mcp --repo <dir>`);
  - the three MCP prompts;
  - the offline guarantee.

- [ ] **Step 1: Write the failing test**
  - With `REVIEW_CANVAS_NO_OPEN=1`, the `serve` output contains `review-canvas: open http://127.0.0.1:`.
  - `GET /` on that URL returns the page with the token meta.
  - `GET /api/view` with the token returns nodes.

- [ ] **Step 2: Run it and confirm it fails.** Step 3: Implement.

- [ ] **Step 4: End-to-end check on the real repo**
  - Run `serve feature-branch --no-fetch --no-open` on `/path/to/sample-repo`, with a scratch `REVIEW_CANVAS_HOME`.
  - Fetch `/`, `/app.js`, `/api/stack`, `/api/view`, `/api/groups`, and `/api/diff` for one changed symbol.
  - Record the sizes and timings. Never modify that repo.

- [ ] **Step 5: Run all tests and the typecheck, then commit** with message `feat: serve opens the canvas; README`.
