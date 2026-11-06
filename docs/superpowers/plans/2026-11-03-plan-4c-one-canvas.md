# Plan 4c: One canvas, everything visible, expand in place

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Replace the drill-down screens with one animated canvas. The whole repo is always visible as nested boxes. Clicking a box expands it in place and compacts everything else. Whatever belongs to the step or flow being reviewed stays expanded.

**Why:** The user tried the drill-down canvas: "clicking through the cards is making me confused. The point of the canvas was that we can show everything all the time … clicking into something should compact everything else and expand what was clicked and keep things that are relevant to the flow being reviewed expanded as well. Also use animations to show nesting and how things are connected." The user asked for no prototype.

**Architecture:**
- **Server:** `buildTree()` in a new `src/view/tree.ts` reuses the screen model's entities (src/view/screen.ts `makeModel`: ents, grouping, stats, cardOf, linksAmong). Export what is needed. Given the open set and the keep set, it returns one nested tree of visible nodes plus links between them.
- **Web:** web/canvas2/ renders the tree with React Flow sub-flows (`parentId`) and lays it out with ELK's compound layout. Changes animate by tweening node boxes over 300 ms, so edges follow every frame.
- **Kept as they are:** drawers, step bar, spec and the Dusk look. Deleted: the cards, focus and flow screens and the screen cache.

**Spec:** docs/superpowers/specs/2026-10-30-visual-review-canvas-design.md. This plan's "Decisions" section supersedes §8.0's drill-down bullets ("Screens, not one map", "One digestible unit per screen", "Function screen", "Flow screen"). Tones, steps, drawers and the look stay.

## Global Constraints
- These carry over from Plan 4b unchanged: offline; CSP; the Dusk tokens; fonts; untrusted text rendered as text; buttons are real `<button>`s; the test commands; read-only real repos with a scratch `REVIEW_CANVAS_HOME`.
- React Flow nodes must take clicks. Keep `.react-flow__node { pointer-events: all }`. Check with `node scripts/click-check.mjs <url> <selector>`.
- A tree response has at most 600 visible nodes. When an open node would exceed that, its children beyond the cap fold into one `+N more` child, which can be opened.

## Decisions
- **Ids:** these follow screen.ts: `root`, `dir:`, `area:`, `files:`, `file:`, `sym:`.
- **Visible set:**
  - The root's children are always visible.
  - A node's children are visible when the node is open.
  - A node is open when it is in `open`, or when it is an ancestor of any id in `keep`.
  - Children come from the same grouping screen.ts `layout()` uses, with every child included (changed and unchanged, like scope 'all') and no paging.
- **Node fields:**
  - `id`, `kind`, `label`, `parent`, `open: boolean`, `tone`, `changes`, `steps`, `layers`, `lines?`, `risk?`, `desc?`, `childCount`
  - `kept: boolean`: on the keep path
- **Links:** for every graph edge (calls, references, imports; head plus removed-in-base), map each endpoint to its deepest visible ancestor, and drop self-loops. Aggregate by pair:
  - `count` and `kinds` are kept per pair.
  - `trust` is the weakest across the pair's edges.
  - `names` holds up to 5 target labels, e.g. "GraphDiscrepancyDetector, load_nodes_from_file".
  - `flow: boolean` is true when both raw endpoints are in `keep`.
- **Route:** `GET /api/tree?open=<comma ids>&keep=<comma ids>&layers=` returns `{ nodes: TreeNode[], links: TreeLink[] }`. Each list is capped at 50 ids; unknown ids are ignored.
- **Click:**
  - Clicking a closed box opens it. Its siblings and their subtrees close, except kept ones. The path to the box stays open.
  - Clicking an open box closes it.
  - Clicking a function opens the detail drawer, and makes `keep` the function plus its direct callers and callees (replacing what earlier clicks kept). They expand wherever they live.
  - Esc closes the drawer first, then clears the keep set, then closes the deepest open box.
- **Step-through:** the current step's items replace `keep`, and the canvas fits to the kept boxes. Leaving step mode clears `keep`.
- **Flows:** "Trace forward" or "Trace backward" in the drawer puts the trace's nodes in `keep`. Their links render with `animated: true` (React Flow's moving dash) in the accent colour.
- **Look:**
  - An open box shows a header (dot, name, risk badge, "N steps", PR pills, "N lines changed"), with its children inside.
  - A closed box is compact: name, a change dot, and a tiny line count, about 160×44, sized from its name.
  - Changed boxes have an accent outline. Unchanged boxes are plain grey.
  - Kept boxes get the accent ring.
- **Animation:** on every tree change, compute the new ELK layout and tween each node's x, y, width and height from old to new over 300 ms (ease-out).
  - New nodes fade and scale in from their parent's centre.
  - Removed nodes fade out at their last position.
  - Edges re-render each frame.
  - Honour `prefers-reduced-motion`: no tween.
- **Layout:** ELK layered, direction RIGHT, `elk.hierarchyHandling: INCLUDE_CHILDREN`, thoroughness 1, padding 16 (top 56 for the header). The view fits on first load and when the keep set changes; it does not refit on plain expand/collapse.
- **Breadcrumb:** shows the open path of the last clicked box. Clicking a crumb collapses everything below it.
- **Changes / Everything switch:** removed. Everything is always visible now.

## Tasks

### Task 1: Tree model and route (server)
**Files:** Create `src/view/tree.ts` and `test/view/tree.test.ts`. Modify `src/view/screen.ts` (export the model pieces only) and `src/server/api.ts`.

**Produces:**
- `buildTree(s: ReviewSession, opts: { open: string[]; keep: string[]; layers: LayerMode }): Promise<{ nodes: TreeNode[]; links: TreeLink[] }>`
- The types `TreeNode` and `TreeLink`, with the fields from Decisions.

**Tests:**
- Root's children are always present.
- An open area shows its files; a closed one does not.
- A kept symbol opens every ancestor.
- Links lift to the deepest visible ancestor and merge per pair, with names and the weakest trust.
- `flow` is set only between kept endpoints.
- The 600-node cap folds children into `+N more`.
- Unknown ids are ignored.
- The route returns 200 and parses its comma lists.

Commit: `feat: tree model for one canvas`.

### Task 2: One canvas (web)
**Files:**
- Create in web/canvas2/: `TreeCanvas.tsx`, `tree-layout.ts` (ELK compound, pure, async), `tween.ts` (pure interpolation plus a rAF hook), `open-state.ts` (pure click/esc/keep reducers).
- Create tests in test/web/.
- Modify `web/app.tsx`, `web/api.ts` and `web/styles.css`.
- Delete web/screens/* and their tests, and the Changes/Everything switch in TopBar.

**Tests (pure):**
- open-state: a click opens and closes siblings but not kept ones; clicking an open box closes it; the Esc order; a function click adds its callers and callees to keep.
- tree-layout: children sit inside their parent's box with no overlaps, and the result is deterministic.
- tween: endpoints are exact, the midpoint is interpolated, entering nodes start at the parent's centre, and reduced motion jumps straight to the end.

**Wiring:**
- The drawer, step bar, rail drawers, live refresh (debounced refetch of /api/tree) and keys keep working.
- Step mode sets keep. Trace buttons in the drawer set keep and animate flow edges.

**Checks:**
- Screenshot the real repo with scripts/shot.mjs at root, with one area open, and in step 3.
- Run scripts/click-check.mjs with the box selector.
- Look at all of them before committing.

Commit: `feat: one animated canvas with expand-in-place`.

### Task 3: Clean-up and docs
- Remove the server's /api/screen, the parts of screen.ts no longer used, and their tests. Keep anything tree.ts and /api/groups still use.
- Update the README's canvas section.
- Update spec §8.0 with a short note pointing at this plan's Decisions.

Commit: `chore: remove drill-down screens; docs`.
