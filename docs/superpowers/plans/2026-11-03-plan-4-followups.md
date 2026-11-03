# Plan 4: Follow-ups

These come from Plan 4's task reviews and its final whole-branch review (2026-11-03). Nothing here blocks use of the canvas. Items marked **(Plan 5)** belong with Plan 5's work.

## Behaviour gaps
- **(Plan 5) Seen ticks are lost on restart.** Step "seen" ticks live in `localStorage`. `serve` picks a random port by default, so each restart is a new browser origin and the ticks are gone. Move seen markers into the annotation store.
- **(Plan 5) Diff ignores the layer selector.** `symbolDiff` always compares the stack base with the top head, so a single PR's diff is not shown in a stack.
- **(Plan 5) No seen count.** The Groups panel does not show how many steps are marked seen (§8.7, §8.9).
- **Double fetch.** The view is fetched and laid out twice on mount and on every layer change.
- **Spec panel.** The App fetches the spec once, so its copy goes stale. `itemsForNode` misses links to `file:` targets.
- **Unused events.** `question` events are ignored by the live reducer.
- **Main-thread layout.** ELK runs on the page (ruling AL) and freezes it for 0.2–0.7s at the 2,000-element cap. A same-origin worker file would fix this.
- **Flow errors.** The FlowControls error message is not cleared when a direction is turned off.
- **Opener.** A browser opener that exits non-zero fails silently. The Windows opener (`explorer.exe url`) has not been tried on Windows.
- **Static.** HEAD is not served. A stale `dist/web` is not rebuilt; `serve` only builds it when `index.html` is missing.
- **Server details.** `/mcp` is registered `auth:false` because it checks the token itself; add a comment. `session.select` uses `this`. The 1 MiB body cap also applies to `/mcp`. `/api/paths` and `/api/tests` return 404 for removed symbols. The diff 404 is detected by an error-message prefix.
- **Canvas.** The layer band shows only the first PR for nodes in several PRs. `FlowNodeData.level` is unused.
- **Highlighting.** Highlighting is per line, so multi-line strings and comments may be mis-coloured (ruling AM).

## Code quality
- `src/view/` and `src/server/` import helpers from `src/mcp/read-tools.ts`, which inverts the layers. Move `known`, `nodeTone` and `readLines` to a shared module.
- `web/api.ts` DTOs are hand-written. They match the server today, but nothing ties them together.
- `test/cli/serve.test.ts` repeats the spawn/env/cleanup block three times.

## Test gaps
- React components have no tests (ruling AC). These were never run in a real browser: trace-keeping, flow-button reset, Esc and pane-click clearing, fallback highlight, fit-to-changed, double-click expand, minimap.
- The `buildView` cap steps 1–3, tone roll-up, `risks`, `childCount` and `description` are untested.
- No test covers a filled gap that is not in the view.
- No test covers removing SSE listeners after abort, or a 401 on `/api/diff`, `/api/trace`, `/api/paths` and `/api/tests`.
- No test covers longest-prefix precedence between two `/*` routes. Route tests change global route tables without cleanup.
- The offline regex test ignores protocol-relative URLs, CSS `@import` and the source map. The CSP is the runtime net.
- The layout spike did not measure an edge-heavy view at 2,000 elements.

## Rulings made during Plan 4 (each with its cost if wrong)
- **AA.** Live updates use SSE over fetch, not WebSocket. Cost: browser-to-server traffic still uses POST.
- **AB.** `web/api.ts` defines DTO aliases from `src` types. Cost: none.
- **AC.** There are no jsdom component tests. Cost: component bugs are found by the user.
- **AE.** The ViewEdge id is `${src}->${dst}:${kind}`. Cost: none.
- **AF.** As a last resort, the cap drops faded file and symbol nodes in open areas. Cost: those nodes are invisible in huge expanded areas.
- **AG.** ELK `thoroughness=1`. Cost: slightly more edge crossings.
- **AH.** The elkjs licence (EPL-2.0) is acceptable for a personal tool. Cost: a licence check if the tool is ever published.
- **AI.** Response shapes: `/api/reading` returns `{order,steps}`, `/api/paths/*` returns `{id,paths}`, `/api/tests/*` returns `{id,tests,trust}`. Cost: a rename.
- **AJ / AK.** The offline test allow-lists inert URL strings in the bundle; CSP `default-src 'self'` enforces offline at runtime. Cost: none beyond the regex.
- **AL.** ELK runs on the main thread. Cost: a brief freeze on big views.
- **AM.** Per-line highlighting. Cost: odd colours in block comments.
- **AN.** Removed flow nodes light their nearest visible container, and gaps are listed, not drawn. Cost: removed steps are less visual.
- **AO.** Step-through disables the other tabs. Cost: you must turn it off to use Paths or Spec.
- **AP.** Seen ticks are deferred to Plan 5. Cost: ticks are lost on restart.
- **AQ.** The token sits in an unauthenticated `GET /`. Host/Origin checks block other sites. Cost: any local process can use the API, as it could already through the server info file.
- **AR.** The diff layer selector is deferred to Plan 5. Cost: no per-PR diff in stacks.

## Seen at merge
- **Flaky test.** One test failed once in a full run, then passed in three straight runs. It was not identified. Likely a timing-sensitive serve or SSE test.
- **Esc key.** Esc in the question box also clears the canvas highlight.
- **Leaked test servers.** A test run left two `serve feat-3` processes running on temp fixtures, probably the flaky run. The serve tests must kill the child process on failure or timeout.
