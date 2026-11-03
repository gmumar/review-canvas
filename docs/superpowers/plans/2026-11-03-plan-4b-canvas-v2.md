# Plan 4b: Canvas v2 (drill-down, Dusk look) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the nested, everything-at-once canvas with drill-down screens, each one digestible unit. Add step-through as the main path and slide-over panels, all in the Dusk look.

**Architecture:** The server gains `buildScreen()`. It turns the session into one screen at a time: a cards screen for root, folders, areas and files; a focus screen for one function; a flow screen for a traced path. It also gains `screenForStep()`, which maps a review step to a screen plus the items to light. The web app is rebuilt around a `Screen` router (breadcrumb, history, Esc to go up), a small React Flow canvas per screen, and slide-over drawers. The analysis, MCP, annotation store and REST routes stay as they are. The old canvas and panel layout are deleted.

**Tech Stack:** TypeScript (Node type stripping on the server), React 19, @xyflow/react 12, elkjs 0.12 (small graphs, main thread), highlight.js. `@fontsource/inter` and `@fontsource/jetbrains-mono` are bundled by esbuild, so the fonts work offline.

**Spec:** docs/superpowers/specs/2026-10-30-visual-review-canvas-design.md. §8.0 is binding and overrides §8.1–8.3. The mockups are at claude.ai/artifact/LV2HrChFuNQVoXfdBGxVsn.

## Global Constraints

- Offline. The bundle makes no external requests, fonts included. CSP stays `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`. Add `font-src 'self'` only if the fonts need it.
- Dusk tokens, as CSS variables in `web/styles.css` `:root`:
  - `--bg #11131A`
  - `--panel #161922`
  - `--card #1D212D`
  - `--card-2 #2B3142`
  - `--drawer #1A1E29`
  - `--border #2A3040`
  - `--border-2 #2E3446`
  - `--text #ECEEF3`
  - `--muted #A0A7B8`
  - `--faint #5C6480`
  - `--accent #93A2FF`
  - `--on-accent #10131C`
  - `--accent-soft #252B47`
  - `--accent-ring rgba(147,162,255,0.12)`
  - `--edge #4B5370`
  - `--add #7EE2A8`
  - `--add-bg rgba(126,226,168,0.08)`
  - `--del #FF9C9C`
  - `--del-bg rgba(255,156,156,0.08)`
  - `--risk-bg #3A2A15`
  - `--risk-fg #F6C681`
  - PR pills, as background/text pairs, cycling: `#15304A/#94D2FF`, `#3B1D35/#F6AAD6`, `#173829/#93E2B4`, `#3A2E14/#F2D08A`
  - Radii: cards 16 px, panels and drawers 20 px (18 px for a drawer), buttons and inputs 12 px (10 px for small ones), pills 999 px.
  - Shadows: cards `0 1px 0 rgba(255,255,255,0.04) inset, 0 10px 28px rgba(0,0,0,0.35)`; drawers `-12px 0 40px rgba(0,0,0,0.45)`.
  - Fonts: `Inter` for text (14 px base), `JetBrains Mono` for code and paths.
- A screen shows at most `MAX_CARDS = 8` changed cards. Unchanged children fold into one chip.
- Click targets are at least 44 px for icon buttons. Every clickable element is a real `<button>` or `<a>`. Text contrast is at least 4.5:1.
- Untrusted text (code, agent text, spec) renders as React text. The one exception is highlight.js output in the diff, which must start from escaped source, as it does today.
- Tests: the server code and pure web logic are unit-tested in vitest (node env; ruling AC still holds for components). Before calling a UI task done, the implementer runs `node scripts/shot.mjs` (Task 2) and looks at the screenshots.
- Run commands with `export PATH="$HOME/.nvm/versions/node/v24.16.0/bin:$PATH"` and `REVIEW_CANVAS_GH=/usr/bin/false`. Never write to or delete anything in `/path/to/sample-repo`, `/path/to/sample-repo-2` or `~/.cache`. Real-repo checks use a scratch `REVIEW_CANVAS_HOME`.

## Review Focus

1. **A repo with more than 8 changed areas or files, or one with no folders.** Grouping falls back to paging. No screen ever shows more than 8 changed cards, and none is empty.
2. **A step whose items span several areas.** `screenForStep` picks their nearest common ancestor screen, lights only those items, and never shows an empty screen.
3. **A removed function, which exists only in the base.** Its focus screen and drawer still work, using base callers and callees and the diff.
4. **Going back.** Browser back, Esc and breadcrumb clicks all return to the exact previous screen from the cache, with no relayout flash. Esc first closes an open drawer, then goes up.
5. **A live agent write while you are on a screen.** Only the current screen refetches, debounced. Your position and any open drawer stay.

---

### Task 1: Screen model on the server

**Files:**
- Create: `src/view/screen.ts`, `test/view/screen.test.ts`
- Modify: `src/server/api.ts` (routes), `src/grounding/validate.ts` (only if `dir:.` is not yet an accepted description target)

**Interfaces (produces):**
```ts
export const MAX_CARDS = 8;
export type CardKind = 'dir' | 'area' | 'file' | 'symbol' | 'more';
export interface Card {
  id: string; kind: CardKind; label: string;            // label: 'services/', 'parser.py', 'parse_document()'
  desc?: { text: string; stale: boolean };              // agent description of the node
  tone: Tone; changes: number; steps: number; layers: number[];
  risk?: string;                                        // first risk signal's short text
  drill: boolean;                                       // has a screen of its own
  start?: boolean;                                      // holds the first step's first item
  path?: string;                                        // file path for symbols
  plus?: number; minus?: number;                        // symbols only
}
export interface ScreenLink { src: string; dst: string; count: number; trust: Trust; kind: 'calls' | 'references' | 'imports' }
export interface ScreenStub { from: string; to: string; label: string; count: number }  // `to` = screen id to jump to
export interface Crumb { id: string; label: string }
export interface Headline { title: string | null; text: string }
export interface CardsScreen { kind: 'cards'; at: string; crumbs: Crumb[]; headline: Headline; cards: Card[]; unchanged: Card[]; links: ScreenLink[]; stubs: ScreenStub[]; page: { index: number; total: number } }
export interface Part { stepId: string | null; n: string; title: string | null; lines: number; range: { start: number; end: number } | null }
export interface FocusScreen { kind: 'focus'; at: string; crumbs: Crumb[]; headline: Headline; focus: Card & { parts: Part[] }; callers: Card[]; callees: Card[]; siblings: Card[]; links: ScreenLink[] }
export type Screen = CardsScreen | FocusScreen;
export function buildScreen(s: ReviewSession, at: string, opts: { layers: LayerMode; page?: number }): Screen;   // throws HttpError-compatible Error('unknown screen') for unknown ids
export function screenForStep(s: ReviewSession, stepId: string): { at: string; lit: string[] };
```
Screen ids are `root`, `dir:<path>`, `area:<id>`, `file:<path>` and `sym:<id>`.

**Decisions:**
- **Children of `root`:** the changed areas. If there are more than 8, group them by their first path segment into `dir:` cards, recursively, until each level has 8 or fewer. If grouping can't get under 8 (all areas share one folder), page them: 7 cards plus a `more` card that points to `page+1`.
- **Children of `dir:`:** the areas and sub-folders under it, using the same rule. Children of `area:` are its files, then the same rule using the folders inside the area, then pages. Children of `file:` are its symbols. Children of `sym:` are not shown as cards; a symbol gets a focus screen.
- **Changed and unchanged:** a card is changed when its subtree has tone `changed`. Unchanged children go in `unchanged`, sorted by label, with at most 40.
- **Card order:** the reading order of `steps` (the first step that touches each card), then label.
- **`steps`:** the number of distinct steps with an item inside the card's subtree. `changes`: the changed symbols and files inside it.
- **`links`:** aggregated graph edges between the subtrees of two cards, with `count` summed and the weakest trust kept.
- **`stubs`:** edges from a card's subtree to a node outside the screen's scope, grouped by the target's ancestor at the root's children level (its top-level card id). Keep at most 6, sorted by count.
- **Headline title:** `s.describe(at)?.text`. On root, use `s.describe('dir:.')`.
- **Headline text** follows the template `` `${changes} changes across ${n} ${noun}, in ${steps} steps. Start with step ${k} in ${label}.` ``. The noun is `areas`, `files` or `functions`. Leave out the "Start with…" part when no step starts inside this screen. When the count is 1, use the singular ("1 change", "1 step").
- **Focus screen:**
  - `callers` and `callees` are direct `calls`/`references` neighbours in head. For a removed symbol, use base.
  - `siblings` are the other symbols in the same file.
  - `parts` are the steps with a `range` for this symbol, ordered by range start, numbered `${k}a`, `${k}b`, …, where k is that step's 1-based index. With no such steps there is one part, the whole symbol.
  - `plus`/`minus` come from `symbolDiff`. To avoid recomputing it, `buildScreen` may be async: change the signature to `Promise<Screen>` and update the interface above to match.
- **`screenForStep`:**
  - One symbol item → `{at: sym, lit: [sym]}`.
  - Otherwise → the deepest screen whose children contain every item's card, with `lit` = the ids of the cards that hold the items.
  - Removed items resolve through the base.
- **Routes:**
  - `GET /api/screen?at=&layers=&page=` returns a Screen.
  - The step objects in `/api/groups` gain `at` and `lit`.
  - Unknown `at` → 404.

- [ ] **Step 1: Write the failing tests** in `test/view/screen.test.ts`. Use the existing fixture helpers (see `test/view/graph-view.test.ts` for how a session is faked or built). Cover:
  - `root` with 3 changed areas shows 3 cards and a headline text containing "3 areas".
  - With 12 changed areas, no screen has more than 8 changed cards, and every card is reachable.
  - Every area sharing one folder pages with a `more` card.
  - `file:` shows its symbols. `sym:` is a focus screen with callers and callees from a known edge.
  - A large symbol with sub-steps has `parts.length > 1`, numbered `"<k>a"`.
  - A removed symbol gives a focus screen without throwing.
  - `screenForStep` for a one-symbol step and for a two-area step returns their common ancestor and both cards as `lit`.
  - An unknown `at` throws.
  - The route returns 200 and a 404 for an unknown id, and `/api/groups` steps carry `at`.
- [ ] **Step 2:** Run `npx vitest run test/view/screen.test.ts` and confirm it FAILS (module missing).
- [ ] **Step 3:** Implement `src/view/screen.ts` and the routes.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck` and confirm both PASS.
- [ ] **Step 5:** Commit: `feat: drill-down screen model and step-to-screen mapping`.

### Task 2: Dusk shell, fonts, router, screenshot script

**Files:**
- Create: `web/router.ts`, `web/shell/TopBar.tsx`, `web/shell/Rail.tsx`, `scripts/shot.mjs`, `test/web/router.test.ts`
- Modify: `web/styles.css` (rewrite to Dusk tokens), `web/app.tsx` (new layout), `web/api.ts` (Screen DTOs and `getScreen(at, layers, page)`), `scripts/build-web.mjs` (font files loader), `package.json` (`@fontsource/inter`, `@fontsource/jetbrains-mono`, pinned exact)
- Delete: nothing yet. The old canvas stays mounted until Task 3 replaces it.

**Interfaces (produces):**
- `web/router.ts` holds a pure state machine plus a thin history binding:
  ```ts
  export interface Route { at: string; page: number }
  export function parseHash(hash: string): Route;            // '#/sym:abc?page=2' → {at:'sym:abc', page:2}; '' → {at:'root', page:1}
  export function toHash(r: Route): string;
  export function parentOf(crumbs: { id: string }[], at: string): string | null;   // previous crumb, null at root
  export function useRoute(): [Route, (r: Route) => void];   // reads and writes location.hash; back and forward work
  ```
  Screen ids in the hash are `encodeURIComponent`-encoded.
- **`TopBar` props:** `crumbs`, `onCrumb(id)`, `layers`, `onLayers`, `stepBar: { index: number; total: number; title: string | null } | null`, `onStart()`, `onPrev()`, `onNext()`, `onExitSteps()`. It shows the logo, the breadcrumb, the PR segmented control ("PR 1 … PR n", "Whole stack"), and either "Start review · N steps ▶" or the step bar with dots. The layout matches the mockup.
- **`Rail` props:** `open: 'steps' | 'spec' | 'flows' | null` and `onOpen`. It shows three 44 px icon buttons. The drawer holding the panel content opens in Task 5; here the buttons only toggle state.
- **`scripts/shot.mjs <url> <out.png> [width height]`:** runs Chrome headless with `--headless=new --virtual-time-budget=8000 --window-size` and a throwaway `--user-data-dir` under `os.tmpdir()`. The Chrome path is `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` on darwin, or `google-chrome` otherwise. It is used by implementers and the controller; it has no test.

**Decisions:** layout = top bar 64 px, then a row of a 72 px rail and the main area (padding `4px 24px 24px 0`). The main area holds one rounded panel (`--panel`, radius 20, border `--border`) where screens render. There is no right column; drawers overlay.

- [ ] **Step 1:** Write `test/web/router.test.ts`, covering `parseHash`/`toHash` round-trips for each id kind (including ids with `#`, `/` and `:`), the default route, page parsing, and `parentOf`.
- [ ] **Step 2:** Confirm it FAILS.
- [ ] **Step 3:** Implement the router, the styles, the fonts (import `@fontsource/inter/400.css`, `500`, `600`, `700` and `@fontsource/jetbrains-mono/400.css`, `600` from `web/main.tsx`; esbuild `loader: { '.woff2': 'file', '.woff': 'file' }`), TopBar, Rail and the new app layout around the existing canvas.
- [ ] **Step 4:** Run `npm test` and typecheck, both PASS. The existing offline-bundle test must still pass, with fonts emitted as files under `dist/web`. Run `node scripts/shot.mjs` against a fixture serve and look at it.
- [ ] **Step 5:** Commit: `feat: Dusk shell, bundled fonts, hash router`.

### Task 3: Cards screen

**Files:**
- Create: `web/screens/CardsView.tsx`, `web/screens/cards-layout.ts`, `web/screens/screen-cache.ts`, `test/web/cards-layout.test.ts`, `test/web/screen-cache.test.ts`
- Modify: `web/app.tsx` (route `kind:'cards'` screens here)
- Delete: `web/canvas/*` and `test/web/elements.test.ts`/`layout.test.ts` once nothing imports them. Keep `litToDim`'s logic only if CardsView needs it; otherwise delete it.

**Interfaces (produces):**
- `cards-layout.ts: layoutCards(screen: CardsScreen): Promise<{ pos: Map<string, {x:number;y:number;w:number;h:number}>; width: number; height: number }>` uses ELK `layered`, direction `RIGHT`, `elk.layered.thoroughness: 1`. Card size is fixed at 232×(150, or 176 when `risk` is set). Spacing: 72 between layers, 32 between nodes. Cards with no links are placed in a row after the linked ones.
- `screen-cache.ts: createScreenCache(max = 30)` → `{ get(key), set(key, value), clear() }`. It is an LRU, keyed `${at}|${layers}|${page}`, and stores `{screen, layout}`.
- `CardsView` props: `screen`, `layout`, `lit: Set<string> | null`, `onOpen(id)`, `onStub(to)`.

**Decisions:**
- **Rendering:** React Flow with `fitView` (padding 0.2, maxZoom 1.1), pan and zoom on, no minimap. A card is a custom node rendering the mockup card as a `<button>`:
  - a dot plus the mono label
  - the description, clamped to 2 lines
  - pills: the step count (accent-soft) and the PR pills
  - the risk chip
  - "Look inside ›" when `drill`
  - an accent border when `start`
  - `more` cards say "+N more" and open the next page
- **Links:** edges with a count label ("6 calls") in `--edge`; dashed when `trust` is `ai`.
- **Stubs:** small pills at the screen's right edge reading "→ db/ (3)", which navigate to `to`.
- **Headline:** above the canvas, inside the panel: the `Overview` eyebrow on root and the folder or file name elsewhere, the title (26 px, 650), and the text (15 px, `--muted`).
- **Below the canvas:** the "+N unchanged" chip, which toggles showing `unchanged` as faded (opacity 0.38) non-drill cards in a wrapped row, plus the legend.
- **Lit:** when `lit` is set, cards outside it fade to opacity 0.38.
- **Clicks:** `drill` → navigate to `id`; a symbol card → navigate to `sym:`.
- **Cache:** a cache hit renders immediately; the fetch only fills the cache.

- [ ] **Step 1:** Write tests for `layoutCards` (positions don't overlap; unlinked cards come after linked ones; the result is deterministic for the same input) and for the cache (LRU eviction, key format).
- [ ] **Step 2:** Confirm they FAIL.
- [ ] **Step 3:** Implement. Remove the old canvas code paths from `app.tsx`.
- [ ] **Step 4:** Run `npm test`, typecheck, a screenshot of root and of an area on the fixture, and look at both.
- [ ] **Step 5:** Commit: `feat: drill-down cards screen`.

### Task 4: Focus screen and flow screen

**Files:**
- Create: `web/screens/FocusView.tsx`, `web/screens/FlowView.tsx`, `web/screens/flow-chain.ts`, `test/web/flow-chain.test.ts`
- Modify: `web/app.tsx`, `web/api.ts` (reuse `/api/trace` DTOs)

**Interfaces (produces):**
- **FocusView props:** `screen: FocusScreen`, `lit`, `onOpen(id)`, `onPart(part)`.
  - It uses a fixed three-column flex layout, not ELK: "Called by" (200 px) → arrow → focus card (300 px, accent border and ring) → arrow → "Calls" (200 px). "Also in <file>" sits faded at the bottom.
  - Caller and callee cards show the mono name and `path · changed in PR n` / `unchanged` / `link inferred by AI`. The AI-inferred ones get a dashed border.
  - The focus card shows `+plus −minus` in `--add`/`--del`, the description, and "Read it in N parts" with part buttons (`n`, title or "Part n", lines).
- **`flow-chain.ts`:** `chainOf(path: FlowPathDto): { id: string; label: string; file: string; changed: boolean; trust: Trust }[]` gives the path's nodes in order (BFS order from `start`; branches go after the main chain). It is tested.
- **FlowView props:** `start: string`, `dir: 'forward' | 'backward'`.
  - It fetches `/api/trace` and renders the chain as a horizontal, wrapping row of function cards with arrows.
  - It has a "Before / After" toggle; the before view uses the trace's `before`.
  - Gaps render as a dashed "needs agent" pill. Filled gaps render as an AI-dashed arrow.
  - Clicking a card navigates to its focus screen.
  - Route: `#/flow:<sym id>?dir=forward`. Extend `parseHash`/`toHash` with an optional `dir`, plus a test.

- [ ] **Step 1:** Write tests for `chainOf` (linear, branching and gap cases) and the router `flow:` round-trip.
- [ ] **Step 2:** Confirm they FAIL.
- [ ] **Step 3:** Implement. The focus card gets "Trace forward" and "Trace backward" buttons, which navigate to the flow screen.
- [ ] **Step 4:** Run `npm test`, typecheck, and screenshots of a focus screen and a flow screen.
- [ ] **Step 5:** Commit: `feat: function focus screen and flow screen`.

### Task 5: Drawers and step-through

**Files:**
- Create: `web/shell/Drawer.tsx`, `web/shell/RailDrawer.tsx`, `web/steps/step-nav.ts`, `test/web/step-nav.test.ts`
- Modify: `web/app.tsx`, `web/panels/*` (restyle and slim the existing panels to live in drawers), `web/steps/step-state.ts`
- Delete: panels that no longer have a home: `GroupsPanel` folds into the Steps drawer, and `ReadingPanel` into the Steps drawer's order selector.

**Interfaces (produces):**
- **`Drawer`:** a right overlay. It is 420 px by default, resizable by dragging its left edge (320–900 px, width kept in `localStorage` inside try/catch), positioned `top: 76px; right: 36px; bottom: 36px`, with radius 18, `--drawer`, and the drawer shadow.
  - Its header has a title, a full-screen toggle (fills the main panel) and a close button.
  - It contains the current NodePanel content restyled: the AI description with an "AI" badge, the diff (opened at the part's range when a part was clicked), questions and answers, and the "Ask the agent" input.
- **`RailDrawer`:** a left overlay, 360 px wide, opening from the rail. It holds one of:
  - **Steps:** every group with its steps as rows, with title, line count and seen tick, plus the reading-order select.
  - **Spec:** the existing SpecPanel, restyled.
  - **Flows:** the entry paths list from the existing PathsPanel, restyled. Choosing one navigates to the flow screen.
- **`step-nav.ts`:**
  ```ts
  export interface StepNav { index: number; total: number }
  export function startNav(steps: { key: string }[]): StepNav | null;
  export function move(nav: StepNav, delta: 1 | -1): StepNav;   // clamps at the ends
  export function dots(nav: StepNav, max = 12): ('done' | 'current' | 'todo')[];  // compresses when total > max
  ```

**Decisions:**
- **Starting:** "Start review" sets nav to step 1, navigates to its `at`, and lights its `lit`.
- **The step bar:** prev and next move through the steps. The headline area shows "After this step: <after>" when the step has one. Leaving the step bar (×) keeps the current screen.
- **Esc order:** an open drawer closes first, then an open rail drawer, then the screen goes up a level.
- **What opens the detail drawer:** clicking a focus part opens it at that range; clicking a caller or callee card's name opens the focus screen, not the drawer.
- **Seen ticks:** stay in `localStorage`, keyed by head sha plus step key, as today (ruling AP; Plan 5 moves them).

- [ ] **Step 1:** Write `test/web/step-nav.test.ts` (start, clamping, dots compression with 30 steps).
- [ ] **Step 2:** Confirm it FAILS.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`, typecheck, and screenshots of step 1, the drawer open, and the Steps drawer open.
- [ ] **Step 5:** Commit: `feat: slide-over drawers and step-through`.

### Task 6: Live updates, clean-up, real-repo check, README

**Files:**
- Modify: `web/app.tsx`, `web/live.ts` (keep the store-matching reducer), `README.md`
- Delete: every web module no longer imported. Check with `grep -r` from `web/main.tsx` outward. Also delete their tests.

**Decisions:**
- **Live updates:** an annotation event refetches the current screen (debounced 300 ms) and replaces its cache entry. Other cache entries are marked stale and refetched on their next visit. An open drawer refetches its node.
- **Performance target:** on `sample-repo-2` (`serve <its top branch> --no-fetch --no-open`, scratch `REVIEW_CANVAS_HOME`), `/api/screen` for root and for one area each return in under 150 ms warm. Record the numbers in the report.
- **README:** a short "Using the canvas" section covering where to start, drilling down, step-through, drawers and the keys (Esc, ←/→ for prev/next step when the step bar is on).
  - Add ←/→ key handling in `app.tsx`.
  - Ignore keys while focus is in an input or textarea; this also fixes the Plan 4 Esc-in-textarea follow-up.

- [ ] **Step 1:** Write a test for `screen-cache` stale marking (or extend the existing one) and for the key handler's input-focus guard, as a pure function `shouldHandleKey(target)`.
- [ ] **Step 2:** Confirm it FAILS.
- [ ] **Step 3:** Implement and delete the dead code.
- [ ] **Step 4:** Run `npm test` and typecheck, the real-repo timing, and screenshots of root, an area, a function and step 3.
- [ ] **Step 5:** Commit: `feat: live screen refresh, keyboard, cleanup; README`.
